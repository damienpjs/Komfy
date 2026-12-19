"""Soundtrack level, sample count and routing, without loading audio models."""

import os
import sys
from pathlib import Path

import numpy as np
import pytest

from conftest import load_pack

vox = load_pack("komfy-voxcpm")
amb = sys.modules["komfy_voxcpm.ambience"]


def test_original_ambience_is_added_at_its_level_and_keeps_stereo():
    voice = np.array([[0.2], [0.1]], dtype=np.float32)
    background = np.array([[0.01, 0.02], [0.03, -0.02], [0.04, 0.05]], dtype=np.float32)
    natural = amb._mix(voice, background, 0)
    quiet = amb._mix(voice, background, -6)
    dry = amb._fit_samples(voice, len(background))
    np.testing.assert_allclose(natural - dry, background, atol=1e-7)
    np.testing.assert_allclose(quiet - dry, background * 10 ** (-6 / 20), atol=1e-7)
    assert natural.shape == (3, 2)


def test_mix_leaves_headroom_without_clipping_one_track():
    voice = np.ones((3, 1), dtype=np.float32)
    background = np.ones((3, 2), dtype=np.float32)
    np.testing.assert_allclose(amb._mix(voice, background, 0), amb.PEAK)


def test_replace_speech_fits_actual_background_length_and_level(monkeypatch, tmp_path):
    source_voice = np.full((100, 1), 0.1, dtype=np.float32)
    background = np.full((100, 2), 0.02, dtype=np.float32)
    converted = np.full((90, 1), 0.2, dtype=np.float32)
    monkeypatch.setattr(amb, "_stems", lambda *args: ("voice", "background"))
    monkeypatch.setattr(amb, "_convert", lambda *args: "converted")
    monkeypatch.setattr(amb, "_wav_seconds", lambda path: 102 / amb.RATE)
    rates = []

    def read(path, env, channels=2, tempo=1.0):
        rates.append(tempo)
        return {"voice": source_voice, "background": background, "converted": converted}[path].copy()

    def write(path, samples):
        if Path(path).name == "mixed.wav":
            assert samples.shape == background.shape
            np.testing.assert_allclose(samples[:90] - background[:90], 0.1 / np.sqrt(0.9), atol=1e-6)
            np.testing.assert_allclose(samples[90:], background[90:], atol=1e-6)
        return path

    monkeypatch.setattr(amb, "_read_samples", read)
    monkeypatch.setattr(amb, "_write_samples", write)
    result = amb._convert_mix("source", "speaker", str(tmp_path), {}, 42, 0)
    assert result.endswith("mixed.wav")
    assert rates[-1] == pytest.approx(1.02)


@pytest.mark.parametrize("task", ["extract", "convert", "say"])
def test_modes_route_the_source_and_render_only_the_final_audio(task, monkeypatch, tmp_path, folders):
    seen = []
    voice = "saved.wav"
    monkeypatch.setattr(amb, "_require_isolation", lambda: None)
    monkeypatch.setattr(amb, "_ffmpeg", lambda env: "ffmpeg")
    monkeypatch.setattr(amb, "_speaker", lambda name: voice)
    monkeypatch.setattr(amb, "_install_problem", lambda: None)
    monkeypatch.setattr(amb.KomfyAudioAmbience, "check_conversion", lambda *a: voice)
    monkeypatch.setattr(amb, "_write_wav", lambda audio, path: 5.0)
    monkeypatch.setattr(amb, "_stems", lambda *a: ("voice", "background"))
    monkeypatch.setattr(amb, "_to_wav", lambda *a: voice)
    monkeypatch.setattr(amb, "_synthesize", lambda *a: seen.append("say") or "speech")
    monkeypatch.setattr(amb, "_convert_mix", lambda *a: seen.append("convert") or "mixed.wav")
    monkeypatch.setattr(amb, "_read_samples", lambda path, *a, **k: np.zeros((5, 2), dtype=np.float32))
    monkeypatch.setattr(amb, "_write_samples", lambda path, samples: path)
    monkeypatch.setattr(amb, "_output_path", lambda prefix: (str(tmp_path / "out.mp4"), "out", "test"))
    monkeypatch.setattr(amb, "_render_clip", lambda path, *a: seen.append(os.path.basename(path)))
    result = amb.KomfyAudioAmbience().generate(task, {}, voice, "Hello", -6, 42, "test")
    assert seen == ([] if task == "extract" else [task]) + ["mixed.wav"]
    assert result["ui"]["images"][0]["filename"] == "out.mp4"
    assert not any(n.startswith("komfy-ambience-") for n in os.listdir(folders["temp"]))
