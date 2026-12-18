"""Separate a soundtrack and mix its ambience with converted or new speech."""

import math
import os
import shutil
import subprocess
import tempfile
import wave

import folder_paths
import numpy as np

from . import (
    DEVICES,
    NO_VOICE,
    SPEAKER_MAX_SECONDS,
    VC_SOURCE_MAX_SECONDS,
    _child_env,
    _convert,
    _cosy_problem,
    _ffmpeg,
    _install_problem,
    _output_path,
    _render_clip,
    _synthesize,
    _to_wav,
    _wav_seconds,
    _write_wav,
)
from .isolate import ISOLATE_MAX_SECONDS, _isolate_problem, _separate

RATE = 44100
MIN_AMBIENCE_DB = -60.0
MAX_AMBIENCE_DB = 12.0
PEAK = 0.89
TASKS = ("extract", "convert", "say")


def _read_samples(path, env, channels=2, tempo=1.0):
    cmd = [_ffmpeg(env), "-v", "error", "-i", path]
    if tempo != 1.0:
        # Chain atempo for the full range of ratios while preserving pitch.
        factors = []
        while tempo < 0.5:
            factors.append(0.5)
            tempo /= 0.5
        while tempo > 2.0:
            factors.append(2.0)
            tempo /= 2.0
        cmd += ["-af", ",".join(f"atempo={factor:.10f}" for factor in [*factors, tempo])]
    cmd += ["-ac", str(channels), "-ar", str(RATE), "-f", "f32le", "-"]
    result = subprocess.run(cmd, capture_output=True, env=env)
    if result.returncode:
        raise RuntimeError("Could not read the audio:\n" + result.stderr.decode(errors="replace")[-800:])
    samples = np.frombuffer(result.stdout, dtype="<f4").reshape(-1, channels).copy()
    if not samples.size or not np.isfinite(samples).all():
        raise ValueError("The audio contains no usable samples")
    return samples


def _write_samples(path, samples):
    pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(path, "wb") as out:
        out.setnchannels(samples.shape[1])
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm.tobytes())
    return path


def _fit_samples(samples, length):
    return np.pad(samples[:length], ((0, max(0, length - len(samples))), (0, 0)))


def _rms(samples):
    return float(np.sqrt(np.mean(np.square(samples, dtype=np.float64))))


def _mix(voice, ambience, ambience_db):
    """Keep the original ambience's level at 0 dB and pad the shorter track."""
    length = max(len(voice), len(ambience))
    mixed = _fit_samples(voice, length) + _fit_samples(ambience, length) * 10 ** (ambience_db / 20)
    peak = float(np.max(np.abs(mixed)))
    if peak > PEAK:
        mixed *= PEAK / peak
    return mixed


def _check_gain(ambience_db):
    if not math.isfinite(ambience_db) or not MIN_AMBIENCE_DB <= ambience_db <= MAX_AMBIENCE_DB:
        raise ValueError(f"Ambience gain must be between {MIN_AMBIENCE_DB:g} and {MAX_AMBIENCE_DB:g} dB")


def _speaker(voice):
    if voice == NO_VOICE:
        raise ValueError("Pick a saved voice")
    path = folder_paths.get_full_path("voices", voice)
    if not path:
        raise ValueError(f"Voice '{voice}' not found in models/voices")
    return path


def _require_isolation():
    problem = _isolate_problem()
    if problem:
        raise RuntimeError(f"Voice isolation is not installed: {problem}. See server/komfy-voxcpm/README.md")


def _stems(source, folder, env, max_seconds):
    mix = _to_wav(source, os.path.join(folder, "mix.wav"), env, channels=2, rate=RATE)
    seconds = _wav_seconds(mix)
    if not 0 < seconds <= max_seconds:
        raise ValueError(f"The clip lasts {seconds:.1f} s: keep it within {max_seconds:g} s")
    voice = os.path.join(folder, "isolated-voice.wav")
    ambience = os.path.join(folder, "ambience.wav")
    _separate(mix, voice, folder, env, ambience=ambience)
    return voice, ambience


def _convert_mix(source, speaker, folder, env, seed, ambience_db):
    voice, ambience = _stems(source, folder, env, VC_SOURCE_MAX_SECONDS)
    original = _read_samples(voice, env, channels=1)
    background = _read_samples(ambience, env)
    peak = float(np.max(np.abs(original)))
    if peak < 1e-4:
        raise ValueError("No voice found in the clip")
    driving = _write_samples(os.path.join(folder, "driving-voice.wav"), original * (PEAK / peak))
    converted = _convert(driving, speaker, folder, env, seed, "the isolated voice")
    ratio = _wav_seconds(converted) / (len(background) / RATE)
    if ratio <= 0:
        raise RuntimeError("Voice conversion returned an empty clip")
    speech = _fit_samples(_read_samples(converted, env, channels=1, tempo=ratio), len(background))
    level = _rms(speech)
    if level < 1e-8:
        raise RuntimeError("Voice conversion returned silence")
    speech *= _rms(original) / level
    return _write_samples(os.path.join(folder, "mixed.wav"), _mix(speech, background, ambience_db))


class KomfyAudioAmbience:
    """Extract background sound, replace its speech, or add a new spoken line."""

    @classmethod
    def voice_presets(cls):
        return [NO_VOICE] + folder_paths.get_filename_list("voices")

    @classmethod
    def conversion_presets(cls):
        # LTX can still run normally when either audio engine is missing.
        return [NO_VOICE] if _isolate_problem() or _cosy_problem() else cls.voice_presets()

    @classmethod
    def check_conversion(cls, voice, ambience_db):
        _check_gain(ambience_db)
        _require_isolation()
        problem = _cosy_problem()
        if problem:
            raise RuntimeError(f"CosyVoice3 is not installed: {problem}. See server/komfy-voxcpm/README.md")
        _ffmpeg(_child_env())
        return _speaker(voice)

    @classmethod
    def convert_soundtrack(cls, source, speaker, folder, seed, ambience_db):
        """Used by the LTX text-to-video node after its video process exits."""
        return _convert_mix(source, speaker, folder, _child_env(), seed, ambience_db)

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "task": (list(TASKS), {"default": "extract"}),
                "audio": ("AUDIO", {"tooltip": "An audio file or the sound of a video"}),
                "voice": (cls.voice_presets(),),
                "text": ("STRING", {"default": "", "multiline": True}),
                "ambience_db": ("FLOAT", {
                    "default": 0.0, "min": MIN_AMBIENCE_DB, "max": MAX_AMBIENCE_DB, "step": 1.0,
                    "tooltip": "Background level relative to the source (0 dB keeps its level)",
                }),
                "seed": ("INT", {"default": 0, "min": 0, "max": 2**31 - 1}),
                "filename_prefix": ("STRING", {"default": "komfy/audio-ambience"}),
            },
            "hidden": {"komfy_graph": "PROMPT"},
        }

    @classmethod
    def IS_CHANGED(cls, task, voice, **_):
        if task == "extract" or voice == NO_VOICE:
            return ""
        path = folder_paths.get_full_path("voices", voice)
        if path:
            try:
                st = os.stat(path)
                return f"{st.st_size}:{st.st_mtime_ns}"
            except OSError:
                pass  # generate() reports the missing file
        return ""

    RETURN_TYPES = ()
    FUNCTION = "generate"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/Voice"

    def generate(self, task, audio, voice, text, ambience_db, seed, filename_prefix,
                 komfy_graph=None):
        if task not in TASKS:
            raise ValueError(f"Unknown ambience task '{task}'")
        _check_gain(ambience_db)
        speaker = None
        if task == "extract":
            _require_isolation()
        elif task == "convert":
            speaker = self.check_conversion(voice, ambience_db)
        else:
            if not text.strip():
                raise ValueError("The text to say is empty")
            problem = _install_problem()
            if problem:
                raise RuntimeError(f"VoxCPM2 is not installed: {problem}. See server/komfy-voxcpm/README.md")
            speaker = _speaker(voice)
            device = os.environ.get("KOMFY_VOXCPM_DEVICE", "auto").strip().lower()
            if device not in DEVICES:
                raise ValueError(f"KOMFY_VOXCPM_DEVICE={device} is not one of {', '.join(DEVICES)}")

        env = _child_env()
        _ffmpeg(env)
        folder = tempfile.mkdtemp(prefix="komfy-ambience-", dir=folder_paths.get_temp_directory())
        try:
            raw = os.path.join(folder, "source.wav")
            seconds = _write_wav(audio, raw)
            limit = VC_SOURCE_MAX_SECONDS if task == "convert" else ISOLATE_MAX_SECONDS
            if not 0 < seconds <= limit:
                raise ValueError(f"The clip lasts {seconds:.1f} s: keep it within {limit:g} s")
            if task == "extract":
                _, ambience = _stems(raw, folder, env, limit)
                result = _read_samples(ambience, env)
                peak = float(np.max(np.abs(result)))
                if peak > 1:
                    result /= peak
                mixed = _write_samples(os.path.join(folder, "mixed.wav"), result)
            elif task == "convert":
                mixed = self.convert_soundtrack(raw, speaker, folder, seed, ambience_db)
            else:
                sample = _to_wav(speaker, os.path.join(folder, "speaker.wav"), env, SPEAKER_MAX_SECONDS)
                speech = _synthesize(text.strip(), sample, None, "", 2.0, 10, seed, device, folder, env)
                mixed = _write_samples(os.path.join(folder, "mixed.wav"), _mix(
                    _read_samples(speech, env, channels=1), _read_samples(raw, env), ambience_db))
            out_path, stem, subfolder = _output_path(filename_prefix)
            _render_clip(mixed, out_path, komfy_graph, folder, env)
            return {"ui": {"images": [{"filename": stem + ".mp4", "subfolder": subfolder,
                                       "type": "output"}], "animated": (True,)}}
        finally:
            shutil.rmtree(folder, ignore_errors=True)
