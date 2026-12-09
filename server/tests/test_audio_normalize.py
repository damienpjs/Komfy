"""komfy-voxcpm's KomfyAudioNormalize: the loudnorm chains, and a real
ffmpeg pass when ffmpeg is installed (the waveform video left out)."""

import os
import shutil
import sys

import numpy as np
import pytest

from conftest import load_pack

load_pack("komfy-voxcpm")
norm = sys.modules["komfy_voxcpm.normalize"]


class _Tensor:
    def __init__(self, array):
        self.array = array

    def __getitem__(self, i):
        return _Tensor(self.array[i])

    def detach(self):
        return self

    def cpu(self):
        return self

    def float(self):
        return self

    def numpy(self):
        return self.array


def _tone(seconds, amplitude, rate=16000):
    t = np.arange(int(seconds * rate)) / rate
    wave = (amplitude * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    return {"waveform": _Tensor(wave[None, None, :]), "sample_rate": rate}


def test_keep_measures_then_applies_one_linear_gain():
    assert norm._loudnorm(-16, "keep") == "loudnorm=I=-16:TP=-1.5:LRA=50:print_format=json"
    measured = {"input_i": "-30.1", "input_tp": "-12.0", "input_lra": "3.2",
                "input_thresh": "-40.5", "target_offset": "0.2"}
    applied = norm._loudnorm(-16, "keep", measured)
    assert applied.startswith("loudnorm=I=-16:TP=-1.5:LRA=50:measured_I=-30.1:measured_TP=-12.0")
    assert ":offset=0.2:linear=true" in applied


def test_even_evens_the_level_out_before_the_loudness():
    assert norm._loudnorm(-23, "even").startswith(norm.EVEN_FILTER + ",loudnorm=I=-23:TP=-1.5:LRA=7")


def test_silence_reads_as_minus_infinity():
    assert norm._level("-inf") == float("-inf")
    assert norm._level("-16.4") == -16.4


def test_refuses_unknown_choices():
    with pytest.raises(ValueError, match="target"):
        norm.KomfyAudioNormalize().normalize(_tone(1, 0.1), "louder", "keep", "komfy/t")
    with pytest.raises(ValueError, match="evenness"):
        norm.KomfyAudioNormalize().normalize(_tone(1, 0.1), "voice", "flat", "komfy/t")


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")
@pytest.mark.parametrize("target, evenness", [("voice", "keep"), ("broadcast", "even")])
def test_brings_a_quiet_clip_to_its_target(monkeypatch, folders, target, evenness):
    seen = {}

    def render(speech, out_path, graph, folder, env):
        seen["lufs"] = float(norm._measure(norm._ffmpeg(env), speech, norm._loudnorm(-16, "keep"), env)["input_i"])

    monkeypatch.setattr(norm, "_render_clip", render)
    monkeypatch.setattr(norm, "_output_path", lambda prefix: (os.devnull, "x", ""))
    norm.KomfyAudioNormalize().normalize(_tone(6, 0.02), target, evenness, "komfy/t")
    assert seen["lufs"] == pytest.approx(norm.TARGETS[target], abs=1.0)


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")
def test_refuses_a_silent_clip(folders):
    with pytest.raises(ValueError, match="silent"):
        norm.KomfyAudioNormalize().normalize(_tone(2, 0.0), "voice", "keep", "komfy/t")
