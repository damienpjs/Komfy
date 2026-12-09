"""komfy-voxcpm's KomfyVoiceIsolate without the model: install check, the
length cap, and the job handed to the runner (a stand-in child here)."""

import json
import os
import sys

import numpy as np
import pytest

from conftest import load_pack

vox = load_pack("komfy-voxcpm")
iso = sys.modules["komfy_voxcpm.isolate"]


class _Tensor:
    """The slice of a torch tensor _write_wav reads."""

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


def _audio(seconds, rate=8000, channels=1):
    samples = np.zeros((1, channels, int(seconds * rate)), dtype=np.float32)
    return {"waveform": _Tensor(samples), "sample_rate": rate}


@pytest.fixture
def install(tmp_path, monkeypatch):
    """A complete install: the venv's python is this interpreter."""
    root = tmp_path / "voice-isolate"
    (root / ".venv" / "bin").mkdir(parents=True)
    (root / "models").mkdir()
    os.symlink(sys.executable, root / ".venv" / "bin" / "python")
    for name in iso.ISOLATE_WEIGHTS:
        (root / "models" / name).write_bytes(b"x")
    monkeypatch.setenv("KOMFY_ISOLATE_DIR", str(root))
    return root


def test_registered_next_to_the_voice_node():
    assert vox.NODE_CLASS_MAPPINGS["KomfyVoiceIsolate"] is iso.KomfyVoiceIsolate


def test_engine_names_what_is_missing(tmp_path, monkeypatch, install):
    assert iso._isolate_choices() == [iso.ISOLATE_ENGINE]
    (install / "models" / iso.ISOLATE_MODEL).unlink()
    assert iso._isolate_choices() == [f"unavailable: no {iso.ISOLATE_MODEL} in {install / 'models'}"]
    monkeypatch.setenv("KOMFY_ISOLATE_DIR", str(tmp_path / "nowhere"))
    assert iso._isolate_choices()[0].startswith("unavailable: no virtualenv at ")


def test_refuses_to_run_half_installed(tmp_path, monkeypatch):
    monkeypatch.setenv("KOMFY_ISOLATE_DIR", str(tmp_path / "nowhere"))
    with pytest.raises(RuntimeError, match="Voice isolation is not installed"):
        iso.KomfyVoiceIsolate().isolate(iso.ISOLATE_ENGINE, _audio(1), "komfy/t")


def test_refuses_a_clip_over_ten_minutes_before_any_child(install, monkeypatch):
    spawned = []
    monkeypatch.setattr(iso, "_run", lambda *a: spawned.append(a))
    with pytest.raises(ValueError, match="10.1 min"):
        iso.KomfyVoiceIsolate().isolate(iso.ISOLATE_ENGINE, _audio(606), "komfy/t")
    assert spawned == []


def test_hands_the_runner_a_stereo_44k_mix_and_renders_its_voice(install, monkeypatch, folders):
    seen = {}

    def to_wav(src, out, env, seconds=None, channels=1, rate=None):
        seen["decode"] = (channels, rate)
        with open(out, "wb") as f:
            f.write(b"wav")
        return out

    def run(cmd, env, cwd, what):
        seen["cmd"], seen["cwd"] = cmd, cwd
        with open(cmd[2], encoding="utf-8") as f:
            job = json.load(f)
        seen["job"] = job
        with open(job["output"], "wb") as f:
            f.write(b"voice")

    def render(speech, out_path, graph, folder, env):
        seen["render"] = (os.path.basename(speech), graph)
        with open(out_path, "wb") as f:
            f.write(b"mp4")

    monkeypatch.setattr(iso, "_to_wav", to_wav)
    monkeypatch.setattr(iso, "_run", run)
    monkeypatch.setattr(iso, "_render_clip", render)
    out_dir = os.path.join(str(folders["output"]), "komfy")
    os.makedirs(out_dir, exist_ok=True)
    monkeypatch.setattr(iso, "_output_path", lambda prefix: (
        os.path.join(out_dir, "isolate_00001_.mp4"), "isolate_00001_", "komfy"))
    graph = {"1": {"class_type": "KomfyVoiceIsolate", "inputs": {}}}
    result = iso.KomfyVoiceIsolate().isolate(iso.ISOLATE_ENGINE, _audio(2), "komfy/isolate", komfy_graph=graph)

    assert seen["decode"] == (2, 44100)
    assert seen["cmd"][:2] == [str(install / ".venv" / "bin" / "python"), iso.ISOLATE_RUNNER]
    assert seen["cwd"] == str(install)
    assert seen["job"]["model"] == iso.ISOLATE_MODEL
    assert seen["job"]["models"] == str(install / "models")
    assert seen["render"] == ("voice.wav", graph)
    (item,) = result["ui"]["images"]
    assert item["type"] == "output" and item["filename"].endswith(".mp4")
    assert os.path.isfile(os.path.join(str(folders["output"]), item["subfolder"], item["filename"]))
    # The temporary folder goes with the render.
    assert not any(n.startswith("komfy-isolate-") for n in os.listdir(folders["temp"]))
