"""komfy-ltx-mlx without MLX: input parsing, the phase messages the app
shows, and the contract with the app (test/fixtures/ltx-contract.json)."""

import json
import sys
import textwrap
from pathlib import Path
from types import SimpleNamespace

import pytest

from conftest import SERVER, load_pack

ltx = load_pack("komfy-ltx-mlx")
kf = sys.modules["komfy_ltx_mlx.keyframes"]
CONTRACT = json.loads((SERVER.parent / "test" / "fixtures" / "ltx-contract.json").read_text())


# -- Contract with the app ---------------------------------------------------

@pytest.mark.parametrize("case", CONTRACT["frameGrid"], ids=lambda c: f"{c['duration']}s@{c['fps']}")
def test_frame_grid_matches_the_app(case):
    assert ltx._frames_for(case["duration"], case["fps"]) == case["frames"]


def test_parses_the_keyframes_the_app_serializes():
    c = CONTRACT["keyframes"]
    opening, keys = kf.parse(c["serialized"])
    assert opening == "She turns to the window"
    assert [(k.image, k.frame, k.strength, k.prompt) for k in keys] == [
        ("a.png", 40, 1.0, "She smiles"),
        ("komfy/b.png [output]", 80, 0.6, ""),
    ]
    kf.check(keys, c["frames"], has_last=True)
    assert [list(s) for s in kf.segments(opening, keys, c["frames"])] == c["segments"]


def test_reads_the_lora_list_the_app_writes(folders):
    c = CONTRACT["extraLoras"]
    for lora in c["loras"]:
        path = folders["loras"] / lora["name"]
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"")
    resolved = ltx._resolve_loras(c["lora_name"], c["lora_strength"], c["extra_loras"])
    assert [(p.split("/loras/")[1], s) for p, s in resolved] == [(lo["name"], lo["strength"]) for lo in c["loras"]]


# -- Keyframes input ------------------------------------------------------------

def test_empty_keyframes_mean_none():
    assert kf.parse("") is None
    assert kf.parse(None) is None


@pytest.mark.parametrize(
    "text, message",
    [
        ("{bad", "not valid JSON"),
        ("[1]", "must be a JSON object"),
        ('{"opening": 3}', '"opening" must be a string'),
        (json.dumps({"keys": [{}] * 33}), "33 keys"),
        ('{"keys": [3]}', "bad key"),
        ('{"keys": [{"image": " ", "frame": 8}]}', "has no image"),
        ('{"keys": [{"image": "a", "frame": true}]}', "must be an integer"),
        ('{"keys": [{"image": "a", "frame": 0}]}', "must be an integer"),
        ('{"keys": [{"image": "a", "frame": 8, "strength": 2}]}', "between 0 and 1"),
        ('{"keys": [{"image": "a", "frame": 8, "prompt": 1}]}', "prompt must be a string"),
    ],
)
def test_refuses_malformed_keyframes(text, message):
    with pytest.raises(ValueError, match=message):
        kf.parse(text)


def test_refuses_keys_past_the_end_or_too_close():
    keys = kf.parse('{"keys": [{"image": "a", "frame": 200}]}')[1]
    with pytest.raises(ValueError, match="past the end"):
        kf.check(keys, 121, has_last=True)
    keys = kf.parse('{"keys": [{"image": "a", "frame": 116}]}')[1]
    with pytest.raises(ValueError, match="The last image"):
        kf.check(keys, 121, has_last=True)
    kf.check(keys, 121, has_last=False)


def test_no_segments_without_a_prompt():
    _, keys = kf.parse('{"keys": [{"image": "a", "frame": 40}]}')
    assert kf.segments("", keys, 121) == []
    assert kf.latent_index(0) == 0
    assert kf.latent_index(8) == 1
    assert kf.latent_index(9) == 2


# -- LoRAs ------------------------------------------------------------------

@pytest.mark.parametrize(
    "extra, message",
    [("{bad", "not valid JSON"), ('{"a": 1}', "must be a JSON list"), ('[{"name": "x", "strength": true}]', "bad entry")],
)
def test_refuses_a_malformed_lora_list(extra, message):
    with pytest.raises(ValueError, match=message):
        ltx._resolve_loras("None", 1, extra)


def test_refuses_a_lora_missing_on_disk():
    with pytest.raises(RuntimeError, match="not found"):
        ltx._resolve_loras("gone.safetensors", 1, "")
    assert ltx._resolve_loras("None", 1, "  ") == []
    assert ltx._default_lora(["a.safetensors", "ltx-2.5-pixel-spatial-upscaler-x2.safetensors"], "upscaler", "2.5").startswith("ltx")
    assert ltx._default_lora(["a.safetensors"], "nothing") == "None"


# -- Layout to Render -------------------------------------------------------

def layout_args(size=(512, 768), frames=129, fps=24):
    video = SimpleNamespace(
        get_dimensions=lambda: size, get_frame_count=lambda: frames,
        get_frame_rate=lambda: fps, get_stream_source=lambda: "/source.mp4",
    )
    return dict(model_pack="pack", video=video, reference=["look"], prompt="Push in",
                seed=42, filename_prefix="layout")


@pytest.mark.parametrize("clip, guides, message", [
    ({"size": (512, 736)}, {}, "multiples of 64"),
    ({"frames": 128}, {}, "8k"),
    ({"frames": 1}, {}, "8k"),
    ({"fps": 23.976}, {}, "whole number"),
    ({}, {"guide_1": ["a"], "frame_1": 129}, "between 1 and 128"),
    ({}, {"guide_1": ["a"], "guide_2": ["b"], "frame_2": 39}, "at least 8"),
])
def test_layout_rejects_bad_timing_before_loading_models(clip, guides, message):
    with pytest.raises(ValueError, match=message):
        ltx.KomfyLTX25LayoutMLX().render(**layout_args(**clip), **guides)


@pytest.mark.parametrize("guides", [{}, {"guide_1": ["a"], "guide_2": ["b"]}])
def test_layout_keeps_control_in_both_stages(monkeypatch, tmp_path, guides):
    args = layout_args()
    graph = {"1": {"class_type": "KomfyLTX25LayoutMLX"}}
    out = str(tmp_path / "layout.mp4")
    monkeypatch.setattr(ltx, "_resolve_pack", lambda name: "/pack")
    monkeypatch.setattr(ltx.folder_paths, "get_filename_list", lambda kind: [ltx.LAYOUT_LORA])
    monkeypatch.setattr(ltx.folder_paths, "get_full_path", lambda kind, name: "/adapter")
    monkeypatch.setenv("KOMFY_LTX_LAYOUT_BIN", sys.executable)
    monkeypatch.setattr(ltx, "_output_path", lambda *a: (out, "layout", "", str(tmp_path)))
    monkeypatch.setattr(ltx, "_save_png", lambda image, folder, name: image)

    def run(cmd, env, folder, stages):
        assert stages == 2 and "--stage-2-ic-lora" in cmd and "--low-ram" in cmd
        assert env["LTX2_LORA_MODE"] == "unfused"
        assert cmd[cmd.index("--video-conditioning") + 1] == "/source.mp4"
        assert cmd[cmd.index("--frames") + 1] == "129"
        expected = [["look", "-1", "1.0", "guide"]]
        if guides:
            expected += [["a", "32", "1", "guide"], ["b", "72", "0.7", "guide"]]
        assert [cmd[i + 1:i + 5] for i, arg in enumerate(cmd) if arg == "--image"] == expected
        Path(cmd[cmd.index("--output") + 1]).touch()

    def finalize(src, dst, recipe, env):
        assert recipe == graph and dst == out
        Path(src).rename(dst)

    monkeypatch.setattr(ltx, "_run", run)
    monkeypatch.setattr(ltx, "_finalize", finalize)
    result = ltx.KomfyLTX25LayoutMLX().render(**args, **guides, komfy_graph=graph)
    assert Path(out).is_file()
    assert result["ui"]["images"][0]["filename"] == "layout.mp4"


# -- Phases -----------------------------------------------------------------

@pytest.mark.parametrize("conversion_fails", [False, True])
def test_text_to_video_mixes_only_after_generation_and_preserves_a_failed_take(
        monkeypatch, tmp_path, conversion_fails):
    out = str(tmp_path / "take.mp4")
    seen = []

    def check_voice(voice, gain):
        assert voice == "saved.wav" and gain == -6
        seen.append("check")
        return "sample.wav"

    def convert(source, speaker, folder, seed, gain):
        assert Path(source).is_file()
        assert (speaker, seed, gain) == ("sample.wav", 42, -6)
        seen.append("mix")
        if conversion_fails:
            raise RuntimeError("converter failed")
        return "mixed.wav"

    mixer = SimpleNamespace(check_conversion=check_voice, convert_soundtrack=convert)
    monkeypatch.setattr(ltx, "_ambience_node", lambda: mixer)
    monkeypatch.setattr(ltx, "_resolve_pack", lambda name: "/pack")
    monkeypatch.setattr(ltx, "_binary", lambda: sys.executable)
    monkeypatch.setattr(ltx, "_output_path", lambda *a: (out, "take", "", str(tmp_path)))

    def run(cmd, env, folder, stages):
        seen.append("render")
        Path(cmd[cmd.index("--output") + 1]).touch()

    def finalize(src, dst, recipe, env, **kwargs):
        seen.append("save")
        if conversion_fails:
            assert recipe["1"]["inputs"]["voice_preset"] == "None"
            assert dst.endswith("original.mp4")
        else:
            assert kwargs == {"audio_from": "mixed.wav", "encode_audio": True}
            assert dst == out
        Path(src).rename(dst)

    monkeypatch.setattr(ltx, "_run", run)
    monkeypatch.setattr(ltx, "_finalize", finalize)
    graph = {"1": {"class_type": "KomfyLTX25MLX", "inputs": {"voice_preset": "saved.wav"}}}
    args = dict(model_pack="pack", prompt="Hello", width=384, height=640, fit_to_image=False,
                duration=3, frame_rate=24, seed=42, first_strength=1.0, last_strength=1.0,
                lora_name="None", lora_strength=1.0, audio=True, low_ram=False,
                tile_frames=1, save_last_frame=False, filename_prefix="take",
                voice_preset="saved.wav", ambience_db=-6, komfy_graph=graph)
    if conversion_fails:
        with pytest.raises(RuntimeError, match="Original video saved"):
            ltx.KomfyLTX25MLX().generate(**args)
        assert (tmp_path / "takeoriginal.mp4").is_file()
    else:
        assert ltx.KomfyLTX25MLX().generate(**args)["ui"]["images"][0]["filename"] == "take.mp4"
    assert seen == ["check", "render", "mix", "save"]
    assert graph["1"]["inputs"]["voice_preset"] == "saved.wav"


def test_phase_message_carries_the_running_prompt_and_node(prompt_server):
    ltx._send_phase("denoising", 1, 2)
    ltx._send_phase("decoding")
    assert prompt_server.sent == [
        ("komfy.phase", {"prompt_id": "prompt-from-server", "node": "node-from-server", "phase": "denoising", "stage": 1, "stages": 2}, "komfy-test"),
        ("komfy.phase", {"prompt_id": "prompt-from-server", "node": "node-from-server", "phase": "decoding"}, "komfy-test"),
    ]


def test_a_failing_server_never_fails_the_render(prompt_server, monkeypatch, capsys):
    def boom(*_args):
        raise RuntimeError("socket closed")

    monkeypatch.setattr(prompt_server, "send_sync", boom)
    ltx._send_phase("saving")
    assert "phase not sent: socket closed" in capsys.readouterr().out


@pytest.mark.parametrize(
    "label, phase",
    [("Loading transformer (q8)", "loading"), ("Attaching LoRA", "loading"), ("Encoding prompt", "encoding"), ("Decoding video", "decoding"), ("Saving", None)],
)
def test_cli_markers_map_to_phases(label, phase):
    assert ltx._child_phase(label) == phase


FAKE_CLI = textwrap.dedent(
    r"""
    import sys, time
    w = sys.stdout.write
    w("[Loading transformer (q8)] ...\n")
    w("[Encoding prompt] ...\n")
    for n in range(0, 9):
        w(f"\rDenoising: {n}/8 [00:0{n}<00:00]")
    w("\n")
    for n in range(0, 4):
        w(f"\rDenoising: {n}/3 [00:0{n}<00:00]")
    w("\n[Decoding video] ...\n")
    w("some log line\n")
    sys.stdout.flush()
    sys.exit(int(sys.argv[1]))
    """
)


@pytest.fixture
def fake_cli(tmp_path):
    script = tmp_path / "fake_cli.py"
    script.write_text(FAKE_CLI)
    return script


def test_run_reports_phases_stages_and_steps(fake_cli, prompt_server, progress_bars):
    ltx._run([sys.executable, str(fake_cli), "0"], env=None, cwd=None, stages=2)
    phases = [(d["phase"], d.get("stage"), d.get("stages")) for _e, d, _s in prompt_server.sent]
    assert phases == [
        ("loading", None, None),
        ("encoding", None, None),
        ("denoising", 1, 2),
        ("denoising", 2, 2),
        ("decoding", None, None),
    ]
    assert [b.total for b in progress_bars] == [8, 3]
    assert progress_bars[0].updates[-1][:2] == (8, 8)


def test_run_fails_with_the_log_tail(fake_cli, prompt_server):
    with pytest.raises(RuntimeError, match=r"exit 3\)[\s\S]*some log line"):
        ltx._run([sys.executable, str(fake_cli), "3"], env=None, cwd=None)


def test_registers_ltx_nodes():
    assert set(ltx.NODE_CLASS_MAPPINGS) == {
        "KomfyLTX25MLX", "KomfyLTX25LayoutMLX", "KomfyLTX25UpscaleMLX", "KomfyGenjutsuSource", "KomfyClipFrame", "KomfyGenjutsuMLX"}
    assert ltx._round_to(1000, 64) == 1024
    assert ltx._round_to(1, 64) == 64
