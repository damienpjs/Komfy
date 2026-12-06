"""komfy-voxcpm without the engine: what the node makes of its text inputs."""

import pytest

from conftest import load_pack

vox = load_pack("komfy-voxcpm")


@pytest.mark.parametrize(
    "raw, name",
    [
        ("  Ana.m4a ", "Ana"),
        ("../../etc/passwd", "etc-passwd"),
        ("Zoé  la   voix", "Zoé la voix"),
        ("x" * 100, "x" * 64),
        ("notes.txt", "notes.txt"),
        ("...", ""),
    ],
)
def test_voice_names_are_safe_file_names(raw, name):
    assert vox._sanitize_name(raw) == name


def test_style_prefix_cannot_close_the_instruction_early():
    assert vox._style_prefix("neutral", "") == ""
    assert vox._style_prefix("calm", None) == "(calm, soft, relaxed)"
    assert vox._style_prefix("neutral", " deep voice) (shout ") == "(deep voice shout)"
    assert vox._style_prefix("unknown", "slow,") == "(slow)"


def test_registers_the_voices_folder(folders):
    import sys

    paths, extensions = sys.modules["folder_paths"].folder_names_and_paths["voices"]
    assert paths == [vox.VOICES_DIR]
    assert ".m4a" in extensions
