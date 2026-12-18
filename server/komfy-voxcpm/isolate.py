"""Komfy: a voice isolated from its background (ComfyUI custom node).

`KomfyVoiceIsolate` keeps the speech of a clip (an audio file or the sound
of a video) and drops what is behind it: music, street noise, hum. One pass
of a Mel-Band Roformer vocals model (Kimberley Jensen's
`vocals_mel_band_roformer.ckpt`, through python-audio-separator), the best
vocals score of the models audio-separator lists (SDR 12.6 against 11.8
for BS-Roformer and 10.8 for Demucs v4).

Measured on a 25 s French line mixed with a synth chord and pink noise
(2026-12-09, M3 Max): -7.8 dB SI-SDR in the mix, 16.3 dB out of this pass;
a second pass through the Mel-Roformer denoiser added nothing (16.27 dB
both ways), so there is none. About 17 s for the 25 s, the GPU shared with
a ComfyUI render.

Known limits: a sung track stays (to the model, a singer is a voice), and
several people speaking all stay.

The result is an mp4 (the same waveform video as KomfyVoxCPM), so the
gallery, remix and "Use in" handle it like a generated voice: kept as a
saved voice, said again in another voice, or given to the talking video.

Runs out of process, in its own virtualenv, like VoxCPM2 (see __init__.py).

Configuration (environment of the ComfyUI process, optional):
  KOMFY_ISOLATE_DIR   .venv (audio-separator) and models (the weights)
                      (default ~/Documents/voice-isolate)
"""

import json
import os
import shutil
import tempfile

import folder_paths

from . import (
    HOME,
    HERE,
    _child_env,
    _output_path,
    _render_clip,
    _run,
    _to_wav,
    _venv_python,
    _write_wav,
)

ISOLATE_RUNNER = os.path.join(HERE, "isolate_runner.py")
ISOLATE_ENGINE = "Mel-Band Roformer"
ISOLATE_MODEL = "vocals_mel_band_roformer.ckpt"
# The model, its config and audio-separator's model list (read on every
# load, fetched when absent), in <dir>/models.
ISOLATE_WEIGHTS = (ISOLATE_MODEL, "vocals_mel_band_roformer.yaml", "download_checks.json")
# The model runs at about 0.7x real time on an M3 Max: ten minutes already
# take about seven, and ComfyUI holds the whole decoded clip in memory.
ISOLATE_MAX_SECONDS = 600.0


def _isolate_paths():
    root = os.path.expanduser(os.environ.get("KOMFY_ISOLATE_DIR", os.path.join(HOME, "Documents", "voice-isolate")))
    return root, _venv_python(root), os.path.join(root, "models")


def _isolate_problem():
    """None when the isolation can run, else what is missing (shown to the user)."""
    _, python, models = _isolate_paths()
    if not os.path.isfile(python):
        return f"no virtualenv at {python} (set KOMFY_ISOLATE_DIR?)"
    for name in ISOLATE_WEIGHTS:
        if not os.path.isfile(os.path.join(models, name)):
            return f"no {name} in {models}"
    return None


def _isolate_choices():
    problem = _isolate_problem()
    return [ISOLATE_ENGINE] if problem is None else [f"unavailable: {problem}"]


def _separate(mix, voice, folder, env, ambience=None):
    root, python, models = _isolate_paths()
    job = {"models": models, "model": ISOLATE_MODEL, "input": mix, "output": voice}
    if ambience is not None:
        job["ambience"] = ambience
    job_path = os.path.join(folder, "isolate-job.json")
    with open(job_path, "w", encoding="utf-8") as f:
        json.dump(job, f)
    _run([python, ISOLATE_RUNNER, job_path], env, root, "Voice isolation")
    if not os.path.isfile(voice) or (ambience is not None and not os.path.isfile(ambience)):
        raise RuntimeError("The isolation exited without writing its requested stems")


class KomfyVoiceIsolate:
    """The voice of a clip, without its music or background noise."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "engine": (_isolate_choices(), {
                    "tooltip": "Mel-Band Roformer when its virtualenv and weights are found; "
                               "otherwise what is missing (see README)",
                }),
                "audio": ("AUDIO", {"tooltip": "The clip: an audio file or the sound of a video, "
                                               "10 minutes at most"}),
                "filename_prefix": ("STRING", {"default": "komfy/voice-isolate"}),
            },
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ()
    FUNCTION = "isolate"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/Voice"

    def isolate(self, engine, audio, filename_prefix, komfy_graph=None):
        problem = _isolate_problem()
        if problem is not None:
            raise RuntimeError(f"Voice isolation is not installed: {problem}. "
                               "See server/komfy-voxcpm/README.md")
        tmpdir = tempfile.mkdtemp(prefix="komfy-isolate-", dir=folder_paths.get_temp_directory())
        try:
            env = _child_env()
            raw = os.path.join(tmpdir, "clip-raw.wav")
            seconds = _write_wav(audio, raw)
            if seconds > ISOLATE_MAX_SECONDS:
                raise ValueError(f"The clip lasts {seconds / 60:.1f} min: the voice is isolated from "
                                 f"{ISOLATE_MAX_SECONDS / 60:.0f} min at most, cut it first")
            out_path, stem, subfolder = _output_path(filename_prefix)
            # The rate and layout the model was trained on.
            mix = _to_wav(raw, os.path.join(tmpdir, "mix.wav"), env, channels=2, rate=44100)
            voice = os.path.join(tmpdir, "voice.wav")
            print(f"[komfy-voxcpm] isolating the voice of a {seconds:.1f} s clip ({engine})")
            _separate(mix, voice, tmpdir, env)
            _render_clip(voice, out_path, komfy_graph, tmpdir, env)
            results = [{"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"}]
            return {"ui": {"images": results, "animated": (True,)}}
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)
