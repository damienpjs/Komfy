"""Komfy: face composite of a multi-character take (ComfyUI custom node).

One LTX take with several characters is upscaled once per character, each
pass with that character's LoRA (KomfyLTX25UpscaleMLX). Each pass renders
its own character best and drifts the others toward it (measured: the second
character's LoRA gave the first one her blue eyes). `KomfyFaceComposite`
keeps the first clip as the base layer and pastes, frame by frame, each
character's face from its own clip, the character being recognized against
a reference photo (see composite.py for the pipeline and its measurements).

Needs insightface, onnxruntime, OpenCV and scipy in ComfyUI's Python, the
buffalo_l models in models/insightface (the ones ReActor installs) and
ffmpeg. Without one of the Python packages or model files the node is not
registered at all: /object_info then reports it as missing and the app
flags the workflows before anyone spends 80 minutes on the upscales. CPU
only: about a minute for 5 s at 1024x1536, while ComfyUI keeps its models
loaded.

Install: symlink this folder into custom_nodes/ (see README.md), then
restart ComfyUI.
"""

import importlib
import json
import os
import shutil
import subprocess
import tempfile
from fractions import Fraction

import numpy as np

import comfy.model_management as mm
import comfy.utils
import folder_paths

# Homebrew locations: a ComfyUI started by launchd often has a bare PATH.
EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"]
BUFFALO_FILES = ("det_10g.onnx", "w600k_r50.onnx")
# Modules the composite imports, imported for real at load time: a package
# that is present but broken (a native extension built against another numpy,
# a missing dependency of insightface) must keep the node unregistered too.
REQUIRED_MODULES = ("insightface.app", "insightface.utils.face_align", "onnxruntime", "cv2",
                    "scipy.optimize")
MAX_CHARACTERS = 3
# Two references closer than this probably show the same person (a warning);
# past IDENTICAL, both characters would compete for the same face and the
# pairing would follow detection order: refused.
SAME_PERSON = 0.5
IDENTICAL = 0.75
# The node runs after the upscales of a multi-character graph: every refusal
# says the passes are not lost and where to redo the merge, first, and short
# (the phone shows about 110 characters of an error).
KEPT = "Passes kept: {fix}, redo in Faces only."


def _env():
    env = os.environ.copy()
    env["PATH"] = os.pathsep.join(EXTRA_PATH + [env.get("PATH", "")])
    return env


def _insightface_root():
    """Folder holding models/buffalo_l, or None. Checked here so that
    insightface never starts a download on its own."""
    roots = []
    try:
        roots += folder_paths.get_folder_paths("insightface")
    except Exception:
        pass
    roots.append(os.path.join(folder_paths.models_dir, "insightface"))
    for root in roots:
        folder = os.path.join(root, "models", "buffalo_l")
        if all(os.path.isfile(os.path.join(folder, f)) for f in BUFFALO_FILES):
            return root
    return None


def _missing_requirements():
    """What keeps the node from running, checked once at load time."""
    # insightface imports albumentations, whose import pings PyPI for updates
    # (2 s timeout): not on this node's account (another node may still have
    # imported it first).
    os.environ.setdefault("NO_ALBUMENTATIONS_UPDATE", "1")
    missing = []
    for name in REQUIRED_MODULES:
        try:
            importlib.import_module(name)
        except Exception as e:
            missing.append(f"{name} ({type(e).__name__}: {e})")
    if _insightface_root() is None:
        missing.append("models/insightface/models/buffalo_l/{" + ",".join(BUFFALO_FILES) + "}")
    return missing


def _engine():
    from .composite import FaceEngine

    root = _insightface_root()
    if root is None:
        raise RuntimeError("insightface buffalo_l models not found (see the komfy-faces README)")
    return FaceEngine(root)


def _video_path(video, folder, n):
    source = video.get_stream_source()
    if isinstance(source, str):
        return source
    path = os.path.join(folder, f"clip-{n}.mp4")
    with open(path, "wb") as f:
        f.write(source.read())
    return path


def _bgr(image):
    """One ComfyUI IMAGE ([H, W, C] float RGB) as uint8 BGR."""
    rgb = np.clip(255.0 * image.cpu().numpy(), 0, 255).astype(np.uint8)
    return np.ascontiguousarray(rgb[..., :3][..., ::-1])


class _Clips:
    """The character clips read frame by frame, in step."""

    def __init__(self, paths):
        import cv2

        self.caps = [cv2.VideoCapture(p) for p in paths]
        for n, cap in enumerate(self.caps, 1):
            if not cap.isOpened():
                raise RuntimeError(f"Could not read the clip of character {n}")

    def __iter__(self):
        return self

    def __next__(self):
        frames = []
        for cap in self.caps:
            ok, frame = cap.read()
            frames.append(frame if ok else None)
        if all(f is None for f in frames):
            raise StopIteration
        if any(f is None for f in frames):
            raise ValueError(
                "The clips do not have the same number of frames: they must be "
                "upscales of the same take")
        return frames

    def close(self):
        for cap in self.caps:
            cap.release()


def _encoder(width, height, fps, audio_from, graph, dst, log, env):
    ffmpeg = shutil.which("ffmpeg", path=env["PATH"])
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found: needed to write the composite")
    cmd = [ffmpeg, "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
           "-s", f"{width}x{height}", "-r", fps, "-i", "-"]
    if audio_from:
        cmd += ["-i", audio_from, "-map", "0:v", "-map", "1:a?", "-c:a", "copy"]
    cmd += ["-c:v", "libx264", "-preset", "medium", "-crf", "14", "-pix_fmt", "yuv420p"]
    if graph:
        cmd += ["-movflags", "use_metadata_tags", "-metadata", "prompt=" + json.dumps(graph)]
    cmd += [dst]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=log, env=env)


def _ffmpeg_error(proc, log, what):
    proc.wait()
    log.seek(0)
    return RuntimeError(f"ffmpeg could not write the {what}:\n" + log.read().decode("utf-8", "replace")[-800:])


def _write(proc, log, what, frame):
    try:
        proc.stdin.write(frame.tobytes())
    except BrokenPipeError:
        raise _ffmpeg_error(proc, log, what) from None


def _close(proc, log, what):
    try:
        proc.stdin.close()
    except BrokenPipeError:
        pass
    if proc.wait() != 0:
        raise _ffmpeg_error(proc, log, what)


class KomfyFaceComposite:
    """Each character's face from its own clip, over the first clip."""

    @classmethod
    def INPUT_TYPES(cls):
        from .composite import ASSIGN_MODES, ASSIGN_THRESHOLD, DEFAULT_MARGIN

        return {
            "required": {
                "video_1": ("VIDEO", {
                    "tooltip": "Character 1's clip (upscaled with its LoRA): also the base layer, "
                               "background and bodies included"}),
                "reference_1": ("IMAGE", {"tooltip": "A photo of character 1's face (the largest face is used)"}),
                "video_2": ("VIDEO", {"tooltip": "The same take upscaled with character 2's LoRA"}),
                "reference_2": ("IMAGE", {"tooltip": "A photo of character 2's face"}),
                "mask_scale": ("FLOAT", {
                    "default": 1.0, "min": 0.5, "max": 2.0, "step": 0.05,
                    "tooltip": "Size of the pasted area around each face (1 = face and hairline)"}),
                "feather": ("FLOAT", {
                    "default": 2.0, "min": 0.0, "max": 10.0, "step": 0.5,
                    "tooltip": "Edge softness, in % of the face height"}),
                "min_similarity": ("FLOAT", {
                    "default": 0.3, "min": 0.0, "max": 1.0, "step": 0.05,
                    "tooltip": "A face at least this similar to a reference gets that character. "
                               "Under it, the assignment mode decides"}),
                "save_masks": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "Also save a preview with each character's area tinted"}),
                "filename_prefix": ("STRING", {"default": "komfy/face-composite"}),
            },
            "optional": {
                "video_3": ("VIDEO",),
                "reference_3": ("IMAGE",),
                # Optional, so that recipes saved before them still run.
                "assignment": (ASSIGN_MODES, {
                    "default": ASSIGN_THRESHOLD,
                    "tooltip": "threshold: a face under min_similarity stays as in clip 1. closest: "
                               "it still gets the character it resembles clearly more than the others"}),
                "margin": ("FLOAT", {
                    "default": DEFAULT_MARGIN, "min": 0.0, "max": 1.0, "step": 0.01,
                    "tooltip": "closest mode: how much more similar to that character than to "
                               "any other a face under the threshold must be"}),
            },
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "composite"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/Video"

    def composite(self, video_1, reference_1, video_2, reference_2, mask_scale, feather,
                  min_similarity, save_masks, filename_prefix, video_3=None, reference_3=None,
                  assignment=None, margin=None, komfy_graph=None):
        from .composite import (
            ASSIGN_CLOSEST, ASSIGN_MODES, ASSIGN_THRESHOLD, DEFAULT_MARGIN,
            Face, assign, compose, fill_and_smooth, link_tracks, preview,
        )

        assignment = assignment or ASSIGN_THRESHOLD
        if assignment not in ASSIGN_MODES:
            raise ValueError(f"Unknown assignment mode {assignment!r}")
        margin = DEFAULT_MARGIN if margin is None else float(margin)

        videos = [video_1, video_2]
        refs = [reference_1, reference_2]
        if (video_3 is None) != (reference_3 is None):
            raise ValueError("Character 3 needs both its clip and its reference photo")
        if video_3 is not None:
            videos.append(video_3)
            refs.append(reference_3)

        width, height = video_1.get_dimensions()
        for n, v in enumerate(videos[1:], 2):
            if tuple(v.get_dimensions()) != (width, height):
                raise ValueError(
                    f"Character {n}'s clip is {v.get_dimensions()[0]}x{v.get_dimensions()[1]}, "
                    f"character 1's {width}x{height}: they must be upscales of the same take")
        fps = Fraction(float(video_1.get_frame_rate())).limit_denominator(1001)
        env = _env()

        engine = _engine()
        ref_embs = []
        for n, ref in enumerate(refs, 1):
            emb = engine.reference([_bgr(img) for img in ref])
            if emb is None:
                raise ValueError(f"No face in character {n}'s reference photo. "
                                 + KEPT.format(fix="pick a front photo"))
            ref_embs.append(emb)
        ref_embs = np.stack(ref_embs)
        for a in range(len(ref_embs)):
            for b in range(a + 1, len(ref_embs)):
                sim = float(ref_embs[a] @ ref_embs[b])
                if sim > IDENTICAL:
                    raise ValueError(
                        f"References {a + 1} and {b + 1} show the same face ({sim:.2f}). "
                        + KEPT.format(fix="fix one"))
                if sim > SAME_PERSON:
                    print(f"[komfy-faces] references {a + 1} and {b + 1} look alike ({sim:.2f}): "
                          "the same person twice?")

        full_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
            filename_prefix, folder_paths.get_output_directory(), width, height)
        os.makedirs(full_folder, exist_ok=True)
        stem = f"{filename}_{counter:05}_"
        out_path = os.path.join(full_folder, stem + ".mp4")
        masks_path = os.path.join(full_folder, stem + "masks.mp4")

        tmpdir = tempfile.mkdtemp(prefix="komfy-faces-", dir=folder_paths.get_temp_directory())
        written = []
        try:
            paths = [_video_path(v, tmpdir, n) for n, v in enumerate(videos, 1)]
            count = int(video_1.get_frame_count())
            pbar = comfy.utils.ProgressBar(2 * count)

            # Pass 1: faces of clip 1, embedded across every clip.
            frames_faces = []
            clips = _Clips(paths)
            try:
                for frames in clips:
                    if mm.processing_interrupted():
                        raise mm.InterruptProcessingException()
                    if any(f.shape != frames[0].shape for f in frames):
                        raise ValueError("The clips do not have the same size")
                    boxes, kps = engine.detect(frames[0])
                    frames_faces.append([
                        Face(box=b, kps=k, scores=ref_embs @ engine.embed(frames, k))
                        for b, k in zip(boxes, kps)
                    ])
                    pbar.update(1)
            finally:
                clips.close()
            del engine
            total = len(frames_faces)

            link_tracks(frames_faces)
            boxes, sims, by_lead = assign(frames_faces, len(videos), min_similarity, assignment, margin)
            for n, seq in enumerate(boxes, 1):
                if not sims[n - 1]:
                    best = max((f.scores[n - 1] for fs in frames_faces for f in fs), default=0.0)
                    why = (f"{best:.2f} < {min_similarity:g}" if assignment != ASSIGN_CLOSEST
                           else f"best {best:.2f}, no lead of {margin:g}")
                    raise ValueError(f"Character {n} not recognized ({why}). "
                                     + KEPT.format(fix="sharper photo"))
                boxes[n - 1], filled = fill_and_smooth(seq)
                missing = sum(b is None for b in boxes[n - 1])
                lead_note = (f", {by_lead[n - 1]} of them under {min_similarity:g} by a lead of {margin:g}"
                             if by_lead[n - 1] else "")
                print(f"[komfy-faces] character {n}: recognized on {len(sims[n - 1])}/{total} frames "
                      f"(mean similarity {np.mean(sims[n - 1]):.2f}{lead_note}), {filled} interpolated, "
                      f"{missing} left as clip 1")

            # Pass 2: composite, written straight to ffmpeg.
            fps_arg = f"{fps.numerator}/{fps.denominator}"
            log = tempfile.TemporaryFile(dir=tmpdir)
            enc = _encoder(width, height, fps_arg, paths[0], komfy_graph, out_path, log, env)
            written.append(out_path)
            mask_enc, mask_log = None, None
            if save_masks:
                mask_log = tempfile.TemporaryFile(dir=tmpdir)
                mask_enc = _encoder(width, height, fps_arg, None, komfy_graph, masks_path, mask_log, env)
                written.append(masks_path)
            clips = _Clips(paths)
            try:
                for t, frames in enumerate(clips):
                    if mm.processing_interrupted():
                        raise mm.InterruptProcessingException()
                    if t >= total:
                        break
                    contrib = ([np.zeros((height, width), np.float32) for _ in videos]
                               if mask_enc else None)
                    out = compose(frames, [b[t] for b in boxes], mask_scale, feather / 100.0, contrib)
                    _write(enc, log, "composite", out)
                    if mask_enc:
                        _write(mask_enc, mask_log, "mask preview", preview(out, contrib))
                    pbar.update(1)
                _close(enc, log, "composite")
                enc = None
            except BaseException:
                for proc in (enc, mask_enc):
                    if proc:
                        if proc.poll() is None:
                            proc.kill()
                        proc.wait()
                raise
            finally:
                clips.close()
            if mask_enc:
                # Optional: a preview that fails to close never costs the composite.
                try:
                    _close(mask_enc, mask_log, "mask preview")
                except RuntimeError as e:
                    print(f"[komfy-faces] mask preview dropped: {e}")
                    save_masks = False
                    try:
                        os.remove(masks_path)
                    except OSError:
                        pass
            written = []
        finally:
            for path in written:  # left only by a failure
                try:
                    os.remove(path)
                except OSError:
                    pass
            shutil.rmtree(tmpdir, ignore_errors=True)

        results = [{"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"}]
        if save_masks:
            results.append({"filename": stem + "masks.mp4", "subfolder": subfolder, "type": "output"})
        from comfy_api.input_impl import VideoFromFile

        return {"ui": {"images": results, "animated": (True,)}, "result": (VideoFromFile(out_path),)}


_MISSING = _missing_requirements()
if _MISSING:
    print("[komfy-faces] KomfyFaceComposite not registered, missing: " + ", ".join(_MISSING)
          + " (see the komfy-faces README)")
    NODE_CLASS_MAPPINGS = {}
    NODE_DISPLAY_NAME_MAPPINGS = {}
else:
    NODE_CLASS_MAPPINGS = {"KomfyFaceComposite": KomfyFaceComposite}
    NODE_DISPLAY_NAME_MAPPINGS = {"KomfyFaceComposite": "Video face composite · Komfy"}
