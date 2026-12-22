"""Genjutsu: sizes, who is followed, how the set is put back, the CLI call."""

import importlib.util
import shutil
import sys
import types
import wave
from pathlib import Path

import numpy as np
import pytest
from conftest import load_pack

pytest.importorskip("scipy")
ltx = load_pack("komfy-ltx-mlx")
people = ltx.people
H, W = 60, 100


def box(x, width=16):
    mask = np.zeros((H, W), bool)
    mask[10:50, max(0, x):x + width] = True
    return mask


class Images:
    """The slice of a torch IMAGE batch the nodes read."""

    def __init__(self, array):
        self.array = array

    def __len__(self):
        return len(self.array)

    def __getitem__(self, key):
        return Images(self.array[key])

    def cpu(self):
        return self

    def numpy(self):
        return self.array


@pytest.mark.parametrize("source, budget, expected", [
    ((1080, 1920), 0.4, (448, 768)),
    ((1920, 1080), 0.6, (1024, 576)),
    ((512, 768), 0.4, (512, 768)),
])
def test_render_size_is_a_multiple_of_64(source, budget, expected):
    assert ltx._render_size(*source, budget) == expected


def test_follow_counts_from_the_left_and_survives_a_missed_detection():
    # Detections come in any order, and one frame misses the left person.
    found = [[box(60), box(10)], [box(12), box(58)], [box(56)], [box(54), box(16)]]
    left = people.follow(found, "1", (H, W))
    assert [np.nonzero(m)[1].min() for m in left] == [10, 12, 12, 16]
    assert [np.nonzero(m)[1].min() for m in people.follow(found, "2", (H, W))] == [60, 58, 56, 54]
    assert np.array_equal(people.follow(found, people.EVERYONE, (H, W))[2], box(56))


def test_follow_drops_someone_who_left_and_refuses_a_missing_rank():
    gone = [[box(10)]] + [[]] * (people.HOLD + 1)
    masks = people.follow(gone, "1", (H, W))
    assert masks[people.HOLD].any() and not masks[-1].any()
    with pytest.raises(ValueError, match="Person 2 not found"):
        people.follow(gone, "2", (H, W))


def test_same_place_ignores_the_other_person():
    assert np.array_equal(people.same_place([box(60), box(13)], box(10)), box(13))
    assert not people.same_place([box(60)], box(10)).any()


def test_the_set_and_the_other_person_keep_their_source_pixels(monkeypatch):
    monkeypatch.setattr(people, "GROW", 2)
    monkeypatch.setattr(people, "FEATHER", 0.5)
    monkeypatch.setattr(people, "RING", 6)
    source = [np.full((H, W, 3), 100, np.uint8)] * 3
    render = [np.full((H, W, 3), 80, np.uint8)] * 3
    for frame in render:
        frame[box(20)] = 40
    none = np.zeros((H, W), bool)
    out = list(people.restore_set(source, render, [box(20)] * 3, [box(70)] * 3, [box(20)] * 3))
    assert len(out) == 3
    # The render is darker than the source: the person is brought up with it.
    assert out[1][30, 28].tolist() == [50, 50, 50]
    assert (out[1][:, 60:] == 100).all()
    # Nobody to replace: the source comes back untouched.
    assert np.array_equal(next(people.restore_set(source, render, [none], [none], [none])), source[0])


def test_new_set_leaves_only_the_people_in_the_depth():
    depth = Images(np.ones((1, H, W, 3), np.float32))
    assert next(ltx._depth_frames(depth, W, H)).min() == 255
    alone = next(ltx._depth_frames(depth, W, H, box(20)[None]))
    assert alone[30, 28].tolist() == [255] * 3 and alone[30, 80].tolist() == [0] * 3


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg")
def test_frames_survive_a_round_trip(tmp_path):
    env = ltx._child_env()
    frames = np.zeros((9, 64, 128, 3), np.uint8)
    frames[..., 0] = 200
    path = str(tmp_path / "clip.mp4")
    ltx._write_frames(iter(frames), path, env, 24, crf=10)
    back = ltx._read_frames(path, env, 128, 64)
    assert back.shape == frames.shape
    assert np.abs(back.astype(int) - frames).max() <= 6
    assert ltx._read_frames(path, env, 64, 64, fps=24, count=5).shape == (5, 64, 64, 3)
    assert ltx._extract_audio(path, 0, 0.3, str(tmp_path), env) is None


def shot(audio=b"wav"):
    person = np.stack([box(20)] * 9)
    return {"frames": np.zeros((9, H, W, 3), np.uint8), "person": person, "others": ~person & False,
            "alone": "1", "fps": 24, "audio": audio, "speech": "", "detector": "person.pt"}


def render_args(**changes):
    return {"model_pack": "pack", "shot": shot(), "depth": Images(np.ones((9, H, W, 3), np.float32)),
            "reference": Images(np.ones((1, H, W, 3), np.float32)), "prompt": "A man talks",
            "background": ltx.SET_SOURCE, "source_audio": True, "lora_name": "None", "lora_strength": 1.0,
            "seed": 42, "filename_prefix": "genjutsu", **changes}


@pytest.fixture
def pipeline(monkeypatch, tmp_path):
    """The render without the CLI, ffmpeg or the detector: what was saved."""
    saved = []
    monkeypatch.setattr(ltx, "_layout_command", lambda pack: ["cli", "ic-lora"])
    monkeypatch.setattr(ltx, "_driven_by", lambda command, track, *a: ["driven", Path(track).name, *command])
    monkeypatch.setattr(ltx, "_resolve_pack", lambda name: "/pack")
    monkeypatch.setattr(ltx, "_output_path", lambda *a: (str(tmp_path / "g.mp4"), "g", "", str(tmp_path)))
    monkeypatch.setattr(ltx, "_write_frames", lambda frames, path, *a, **k: list(frames))
    monkeypatch.setattr(ltx, "_save_png", lambda image, folder, name: "still.png")
    monkeypatch.setattr(ltx.KomfyGenjutsuMLX, "_over_source", lambda self, *a: "over.mp4")

    def run(cmd, env, folder, stages):
        assert stages == 2 and env["LTX2_LORA_MODE"] == "unfused"
        assert cmd[cmd.index("--image") + 1:][:4] == ["still.png", "-1", "1.0", "guide"]
        assert cmd[cmd.index("--frames") + 1] == "9"
        Path(cmd[cmd.index("--output") + 1]).touch()
        saved.append(cmd[:2])

    monkeypatch.setattr(ltx, "_run", run)
    monkeypatch.setattr(ltx, "_finalize", lambda src, dst, graph, env, audio_from=None, encode_audio=False:
                        saved.append((Path(src).name, Path(dst).name, audio_from and Path(audio_from).name)))
    return saved


@pytest.mark.parametrize("changes, expected", [
    ({}, ("over.mp4", "g.mp4", "source.wav")),
    ({"source_audio": False}, ("over.mp4", "g.mp4", "render.mp4")),
    ({"shot": shot(audio=None)}, ("over.mp4", "g.mp4", "render.mp4")),
    ({"background": "restyle"}, ("render.mp4", "g.mp4", "source.wav")),
    ({"background": "new", "source_audio": False}, ("render.mp4", "g.mp4", None)),
])
def test_picture_and_sound_saved_for_each_set(pipeline, changes, expected):
    result = ltx.KomfyGenjutsuMLX().render(**render_args(**changes))
    # The sound kept is the sound the lips followed.
    follows = ["driven", "source.wav"] if expected[2] == "source.wav" else ["cli", "ic-lora"]
    assert pipeline == [follows, expected]
    assert result["ui"]["images"][0]["filename"] == "g.mp4"


def test_a_failed_set_keeps_the_render(pipeline, monkeypatch):
    def fail(self, *a):
        raise RuntimeError("no detector")

    monkeypatch.setattr(ltx.KomfyGenjutsuMLX, "_over_source", fail)
    with pytest.raises(RuntimeError, match="Render saved as"):
        ltx.KomfyGenjutsuMLX().render(**render_args())
    assert pipeline[1:] == [("render.mp4", "grender.mp4", None)]


def test_the_soundtrack_replaces_the_sound_ic_lora_makes(monkeypatch):
    calls = []
    engine = types.SimpleNamespace(create_noised_state=lambda **k: calls.append(k))
    pipeline = types.ModuleType("ltx_pipelines_mlx")
    pipeline.cli, pipeline.ic_lora = types.SimpleNamespace(), engine
    voice = types.ModuleType("ltx_pipelines_mlx.a2vid_two_stage")
    voice.encode_source_audio = None
    blocks = types.ModuleType("ltx_pipelines_mlx.utils.blocks")
    blocks.snap_num_frames = None
    for name, module in {"": pipeline, ".a2vid_two_stage": voice, ".utils": types.ModuleType("utils"),
                         ".utils.blocks": blocks}.items():
        monkeypatch.setitem(sys.modules, "ltx_pipelines_mlx" + name, module)
    spec = importlib.util.spec_from_file_location("layout_voice", ltx.LAYOUT_VOICE)
    wrapper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(wrapper)

    tokens, used = np.zeros((1, 150, 128)), []
    state = wrapper._freezing(engine.create_noised_state, tokens, used)
    state(base_shape=(1, 5376, 128), conditionings=[], sigma=1.0, initial_latent=None)
    state(base_shape=(1, 150, 128), conditionings=[], sigma=0.9, initial_latent="stage 1")
    assert "frozen" not in calls[0] and calls[0]["initial_latent"] is None
    assert calls[1]["frozen"] and calls[1]["initial_latent"] is tokens and used == [True]


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_the_driving_track_is_padded_to_cover_the_clip(tmp_path):
    env, track = ltx._child_env(), str(tmp_path / "short.wav")
    with wave.open(track, "wb") as f:
        f.setnchannels(1), f.setsampwidth(2), f.setframerate(16000)
        f.writeframes(b"\0\0" * 8000)
    command = ltx._driven_by([sys.executable, "ic-lora", "--model", "m"], track, 2.0, str(tmp_path), env)
    assert command[1:2] + command[3:] == [ltx.LAYOUT_VOICE, "--", "ic-lora", "--model", "m"]
    with wave.open(command[2]) as f:
        assert f.getnframes() / f.getframerate() == pytest.approx(3.0, abs=0.01)


@pytest.mark.parametrize("prompt, speech, expected", [
    ("A man talks.", "Salut", 'A man talks. The words spoken, with clear lip movements: "Salut"'),
    ("A man talks.", "", "A man talks."),
    ('He says: "Bonjour"', "Salut", 'He says: "Bonjour"'),
    ("Il dit : « Bonjour »", "Salut", "Il dit : « Bonjour »"),
])
def test_the_transcript_joins_the_prompt_unless_words_are_quoted(prompt, speech, expected):
    assert ltx._with_speech(prompt, speech) == expected


def test_a_missing_whisper_fails_before_reading_the_clip(monkeypatch, tmp_path):
    monkeypatch.setenv("KOMFY_VOXCPM_DIR", str(tmp_path))
    with pytest.raises(RuntimeError, match="Turn it off"):
        ltx.KomfyGenjutsuSource().prepare(None, "1", 0, 5, 0.4, 24, "person.pt", True)


@pytest.mark.parametrize("changes, message", [
    ({"prompt": " "}, "prompt is empty"),
    ({"depth": Images(np.ones((5, H, W, 3), np.float32))}, "5 frames, the clip 9"),
])
def test_rejects_bad_inputs_before_loading_models(changes, message):
    with pytest.raises(ValueError, match=message):
        ltx.KomfyGenjutsuMLX().render(**render_args(**changes))


def test_a_missing_detector_is_reported_to_the_app():
    choices = ltx.KomfyGenjutsuSource.INPUT_TYPES()["required"]["detector"][0]
    assert choices == [ltx.NO_DETECTOR]
    assert sys.modules.get("ultralytics") is None


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg")
def test_the_extracted_frame_is_the_one_the_render_starts_from(monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "torch", types.SimpleNamespace(from_numpy=lambda a: a))
    monkeypatch.setattr(ltx, "_video_source", lambda video, folder: video)
    env = ltx._child_env()
    # 30 fps, one shade per frame: a wrong seek or resampling shows.
    frames = np.stack([np.full((64, 128, 3), 20 + 6 * n, np.uint8) for n in range(30)])
    path = str(tmp_path / "clip.mp4")
    ltx._write_frames(iter(frames), path, env, 30, crf=4)
    for start in (0, 0.3, 0.5):
        frame, = ltx.KomfyClipFrame().extract(path, start, 24)
        used = ltx._read_frames(path, env, 128, 64, 24, start, 1)
        assert frame.shape == (1, 64, 128, 3)
        assert np.abs(frame * 255 - used).max() <= 1
    monkeypatch.setattr(ltx, "FRAME_PIXELS", 2048)
    assert ltx.KomfyClipFrame().extract(path, 0, 24)[0].shape == (1, 32, 64, 3)
    with pytest.raises(ValueError, match="no image at 9 s"):
        ltx.KomfyClipFrame().extract(path, 9, 24)
