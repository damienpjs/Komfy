"""Komfy: an audio brought to a standard loudness (ComfyUI custom node).

`KomfyAudioNormalize` sets the loudness of a clip (an audio file or the
sound of a video) to a target in LUFS, the unit streaming services and
broadcasters measure, with true peaks kept under -1.5 dBTP so nothing
clips once encoded. ffmpeg's `loudnorm` (EBU R128) in two passes: the
first measures, the second applies. No model, nothing to install: ffmpeg
is already needed by the voice nodes, and it runs on the CPU in seconds.

Two ways to get there (`evenness`):
  - keep: one gain for the whole clip (loudnorm's linear mode), the
    dynamics untouched. Where reaching the target would push a peak over
    the ceiling, loudnorm switches to its dynamic mode on its own;
  - even: quiet and loud passages brought closer first (dynaudnorm, a
    slow gain that follows the level over a few seconds), for a voice
    that moves away from the mic or a clip cut from several sources. It
    also lifts the background in the pauses: on a noisy clip, isolate the
    voice first.

The result is the same waveform mp4 as the other voice nodes.
"""

import json
import os
import re
import shutil
import subprocess
import tempfile

import folder_paths

from . import _child_env, _ffmpeg, _output_path, _render_clip, _write_wav

# Integrated loudness targets (LUFS): what each is for is in the app's hint.
TARGETS = {"voice": -16.0, "loud": -14.0, "broadcast": -23.0}
EVENNESS = ("keep", "even")
TRUE_PEAK = -1.5
# The widest loudness range loudnorm accepts: in keep mode the range is
# left alone, so the linear mode holds whenever the peaks allow it.
KEEP_LRA = 50.0
EVEN_LRA = 7.0
# dynaudnorm: 200 ms frames smoothed over 15 of them (about 3 s), gain up
# to x10. Measured on a line whose first 12 s were 19 LU under the rest
# (2026-12-09): 3.4 LU apart after it, against no change with a 12 s window
# (400 ms x 31), too slow for a quiet sentence. Still slow enough to leave
# syllables alone.
EVEN_FILTER = "dynaudnorm=f=200:g=15:m=10:p=0.9"
# Below this the clip is silence (or nearly): nothing to bring up.
SILENCE_LUFS = -70.0
# loudnorm works at 192 kHz inside: the result comes back at this rate.
OUT_RATE = 48000
NORMALIZE_MAX_SECONDS = 1200.0

_JSON_RE = re.compile(r"\{[^{}]*\"input_i\"[^{}]*\}", re.S)


def _loudnorm(target, evenness, measured=None):
    """The filter chain: measure only (no `measured`), or apply."""
    lra = EVEN_LRA if evenness == "even" else KEEP_LRA
    norm = f"loudnorm=I={target:g}:TP={TRUE_PEAK:g}:LRA={lra:g}"
    if measured is None:
        norm += ":print_format=json"
    else:
        norm += (f":measured_I={measured['input_i']}:measured_TP={measured['input_tp']}"
                 f":measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}"
                 f":offset={measured['target_offset']}:linear=true:print_format=json")
    return f"{EVEN_FILTER},{norm}" if evenness == "even" else norm


def _measure(ffmpeg, src, chain, env):
    """loudnorm's JSON report (it prints it on stderr at the end)."""
    res = subprocess.run([ffmpeg, "-hide_banner", "-nostats", "-i", src, "-af", chain, "-f", "null", "-"],
                         capture_output=True, text=True, env=env)
    found = _JSON_RE.findall(res.stderr)
    if res.returncode != 0 or not found:
        raise RuntimeError("Could not measure the loudness:\n" + res.stderr[-800:])
    return json.loads(found[-1])


def _level(value):
    """A loudnorm figure as a float (it reports silence as -inf)."""
    try:
        return float(value)
    except (TypeError, ValueError):
        return float("-inf")


class KomfyAudioNormalize:
    """A clip at a standard loudness, its peaks under the ceiling."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio": ("AUDIO", {"tooltip": "The clip: an audio file or the sound of a video, "
                                               "20 minutes at most"}),
                "target": (list(TARGETS), {
                    "default": "voice",
                    "tooltip": "voice: -16 LUFS (podcasts, phones); loud: -14 LUFS (YouTube, "
                               "social networks); broadcast: -23 LUFS (TV, EBU R128)",
                }),
                "evenness": (list(EVENNESS), {
                    "default": "keep",
                    "tooltip": "keep: one gain for the whole clip; even: quiet and loud passages "
                               "brought closer first",
                }),
                "filename_prefix": ("STRING", {"default": "komfy/audio-normalize"}),
            },
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ()
    FUNCTION = "normalize"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/Voice"

    def normalize(self, audio, target, evenness, filename_prefix, komfy_graph=None):
        if target not in TARGETS:
            raise ValueError(f"target {target} is not one of {', '.join(TARGETS)}")
        if evenness not in EVENNESS:
            raise ValueError(f"evenness {evenness} is not one of {', '.join(EVENNESS)}")
        lufs = TARGETS[target]
        tmpdir = tempfile.mkdtemp(prefix="komfy-normalize-", dir=folder_paths.get_temp_directory())
        try:
            env = _child_env()
            ffmpeg = _ffmpeg(env)
            raw = os.path.join(tmpdir, "clip-raw.wav")
            seconds = _write_wav(audio, raw)
            if seconds > NORMALIZE_MAX_SECONDS:
                raise ValueError(f"The clip lasts {seconds / 60:.1f} min: "
                                 f"{NORMALIZE_MAX_SECONDS / 60:.0f} min at most, cut it first")
            before = _measure(ffmpeg, raw, _loudnorm(lufs, "keep"), env)
            if _level(before["input_i"]) < SILENCE_LUFS:
                raise ValueError("This clip is silent: there is no sound to bring up")
            measured = _measure(ffmpeg, raw, _loudnorm(lufs, evenness), env) if evenness == "even" else before
            out = os.path.join(tmpdir, "normalized.wav")
            res = subprocess.run(
                [ffmpeg, "-hide_banner", "-nostats", "-y", "-i", raw,
                 "-af", _loudnorm(lufs, evenness, measured),
                 "-ar", str(OUT_RATE), "-c:a", "pcm_s16le", out],
                capture_output=True, text=True, env=env,
            )
            found = _JSON_RE.findall(res.stderr)
            if res.returncode != 0 or not os.path.isfile(out):
                raise RuntimeError("Could not normalize the clip:\n" + res.stderr[-800:])
            after = json.loads(found[-1]) if found else {}
            print(f"[komfy-voxcpm] normalize {seconds:.1f} s to {lufs:g} LUFS ({evenness}): "
                  f"{before['input_i']} LUFS, peak {before['input_tp']} dBTP -> "
                  f"{after.get('output_i', '?')} LUFS, peak {after.get('output_tp', '?')} dBTP "
                  f"({after.get('normalization_type', '?')})")
            out_path, stem, subfolder = _output_path(filename_prefix)
            _render_clip(out, out_path, komfy_graph, tmpdir, env)
            results = [{"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"}]
            return {"ui": {"images": results, "animated": (True,)}}
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)
