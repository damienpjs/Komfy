"""komfy-listing: the file operations behind the app's gallery, on a real
temporary folder. The confinement checks are the security boundary of the
pack: nothing may reach outside input/ and output/."""

import io
import os

import pytest
from PIL import Image

from conftest import load_pack

listing = load_pack("komfy-listing")


@pytest.fixture
def roots(tmp_path):
    out, inp = tmp_path / "output", tmp_path / "input"
    (out / "komfy").mkdir(parents=True)
    (out / "komfy" / "a.png").write_bytes(b"a")
    (out / "empty").mkdir()
    (out / ".hidden").write_bytes(b"h")
    inp.mkdir()
    (inp / "photo.jpg").write_bytes(b"p")
    return {"output": str(out), "input": str(inp)}


def test_lists_files_and_empty_folders(roots):
    entries = listing.list_files_recursive(roots["output"], "output")
    paths = {e["path"]: e for e in entries}
    assert set(paths) == {"output/komfy/a.png", "output/empty"}
    assert paths["output/komfy/a.png"]["size"] == 1
    assert paths["output/empty"]["dir"] is True


def test_never_lists_through_a_link_outside_the_root(roots, tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text("x")
    os.symlink(secret, os.path.join(roots["output"], "leak.txt"))
    os.symlink(tmp_path, os.path.join(roots["output"], "up"))
    paths = {e["path"] for e in listing.list_files_recursive(roots["output"], "output")}
    assert "output/leak.txt" not in paths
    assert not any(p.startswith("output/up") for p in paths)


@pytest.mark.parametrize("rel", ["", "../secret", "komfy/../../x", ".komfy-trash/a.png"])
def test_refuses_targets_outside_the_root(roots, rel):
    target, err = listing._safe_target(os.path.realpath(roots["output"]), rel)
    assert target is None and err


def test_trash_then_empty(roots):
    moved, errors = listing.move_to_trash(roots, ["output/komfy/a.png", "output/nope.png", "output/../x", "temp/a"])
    assert moved == ["output/komfy/a.png"]
    assert errors == {"output/nope.png": "not found", "output/../x": "path outside the root folder", "temp/a": "unknown root"}
    assert listing.trash_info(roots)["output"] == {"count": 1, "bytes": 1}
    assert listing.empty_trash(roots, only="output") == {"output": {"count": 1, "bytes": 1}}
    assert listing.trash_info(roots)["output"] == {"count": 0, "bytes": 0}


def test_moves_across_roots_with_a_suffix_on_collision(roots):
    with open(os.path.join(roots["input"], "a.png"), "wb"):
        pass
    moved, errors = listing.move_paths(roots, ["output/komfy/a.png"], "input")
    assert moved == ["output/komfy/a.png"] and errors == {}
    assert sorted(os.listdir(roots["input"])) == ["a (1).png", "a.png", "photo.jpg"]


def test_refuses_impossible_moves(roots):
    assert listing.move_paths(roots, ["output/komfy"], "output/komfy/sub")[1] == {"output/komfy": "destination inside the moved folder"}
    assert listing.move_paths(roots, ["output/komfy/a.png"], "output/komfy")[1] == {"output/komfy/a.png": "already in this folder"}
    assert listing.move_paths(roots, ["output/komfy/a.png"], "temp")[1] == {"output/komfy/a.png": "invalid destination root"}
    assert "invalid destination" in listing.move_paths(roots, ["output/komfy/a.png"], "output/../x")[1]["output/komfy/a.png"]
    assert listing.move_paths(roots, ["output/komfy/a.png"], "output/komfy/a.png")[1] == {"output/komfy/a.png": "destination is not a folder"}


@pytest.mark.parametrize(
    "name, problem",
    [("", "empty name"), (".x", "start with a dot"), ("a/b", "cannot contain"), ("a:b", "cannot contain"), ("é" * 128, "too long"), ("ok name", None)],
)
def test_name_problems(name, problem):
    got = listing.name_problem(name)
    assert (got is None) if problem is None else (problem in got)


def test_renames_in_place_keeping_the_extension(roots):
    assert listing.rename_path(roots, "output/komfy/a.png", " b.png ") == ("output/komfy/b.png", None, None)
    assert listing.rename_path(roots, "output/komfy/b.png", "b.jpg")[2] == "extension"
    assert listing.rename_path(roots, "output/komfy/b.png", "b.png") == ("output/komfy/b.png", None, None)
    assert listing.rename_path(roots, "output/komfy", "renders") == ("output/renders", None, None)
    assert listing.rename_path(roots, "output/renders", "empty")[2] == "exists"
    assert listing.rename_path(roots, "output/nope", "x")[2] == "not_found"
    assert listing.rename_path(roots, "output/../x", "x")[2] == "invalid_path"
    assert listing.rename_path(roots, "temp/x", "x")[2] == "invalid_path"
    assert listing.rename_path(roots, "output/renders", "a/b")[2] == "invalid_name"


def test_makes_folders_inside_the_root_only(roots):
    assert listing.make_dir(roots, "output/new/sub") == ("output/new/sub", None)
    assert os.path.isdir(os.path.join(roots["output"], "new", "sub"))
    assert listing.make_dir(roots, "output/komfy/a.png") == (None, "a file with the same name already exists")
    assert listing.make_dir(roots, "output/../x")[1] == "path outside the root folder"
    assert listing.make_dir(roots, "temp/x") == (None, "unknown root")


def test_saves_uploads_like_core_comfyui(roots):
    base = roots["input"]
    assert listing.save_upload(base, "", "photo.jpg", b"p") == ("photo.jpg", None)
    assert listing.save_upload(base, "", "photo.jpg", b"other") == ("photo (1).jpg", None)
    assert listing.save_upload(base, "sub", "../../evil.jpg", b"e") == ("evil.jpg", None)
    assert listing.save_upload(base, "../out", "a.jpg", b"e") == (None, "subfolder outside the input folder")
    assert listing.save_upload(base, "", ".env", b"e") == (None, "invalid filename")


def test_leaves_srgb_and_profile_less_pictures_alone():
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), "red").save(buf, "PNG")
    assert listing.to_srgb(buf.getvalue()) is None
    assert listing.to_srgb(b"not an image") is None


def _jpeg_size(data):
    img = Image.open(io.BytesIO(data))
    assert img.format == "JPEG"
    return img.size


def test_thumbnails_pictures_by_their_short_side(tmp_path):
    tall = tmp_path / "tall.png"
    Image.new("RGBA", (832, 1216), (255, 0, 0, 0)).save(tall)
    assert _jpeg_size(listing.thumbnail(str(tall), side=512)) == (512, 748)
    # Transparent pixels land on mid gray, not black.
    corner = Image.open(io.BytesIO(listing.thumbnail(str(tall), side=64))).getpixel((0, 0))
    assert all(abs(c - 128) < 8 for c in corner)
    # Never upscaled.
    assert _jpeg_size(listing.thumbnail(str(tall), side=1024)) == (832, 1216)


def test_thumbnails_apply_the_exif_orientation(tmp_path):
    photo = tmp_path / "photo.jpg"
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90° clockwise to display
    Image.new("RGB", (1200, 800), "blue").save(photo, exif=exif)
    assert _jpeg_size(listing.thumbnail(str(photo), side=400)) == (400, 600)


def _fake_clip_frame(path, height, side):
    return Image.new("RGB", (270, 480), "green"), None


def test_thumbnails_clips_without_asking_pillow(tmp_path, monkeypatch):
    # ultralytics patches Image.open: a clip there raised ModuleNotFoundError
    # (pi_heif), which the old UnidentifiedImageError fallback let through.
    clip = tmp_path / "clip.MP4"
    clip.write_bytes(b"\x00\x00\x00\x18ftypisom")

    def patched_open(*args, **kwargs):
        raise ModuleNotFoundError("No module named 'pi_heif'")

    monkeypatch.setattr(listing.Image, "open", patched_open)
    monkeypatch.setattr(listing, "_video_thumbnail", _fake_clip_frame)
    data = listing.thumbnail(str(clip), height=480)
    monkeypatch.undo()
    assert _jpeg_size(data) == (270, 480)


def test_thumbnails_an_unknown_file_pillow_refuses_as_a_clip(tmp_path, monkeypatch):
    odd = tmp_path / "clip.bin"
    odd.write_bytes(b"not a picture")
    monkeypatch.setattr(listing, "_video_thumbnail", _fake_clip_frame)
    assert _jpeg_size(listing.thumbnail(str(odd), height=480)) == (270, 480)
