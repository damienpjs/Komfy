"""Komfy: LTX 2.5 on Apple Silicon through MLX (ComfyUI custom node).

ComfyUI runs LTX 2.5 on PyTorch MPS about 16 times slower than the MLX port
(dgrauet/ltx-2-mlx). This node keeps ComfyUI as Komfy's single backend (queue,
history, gallery, remix) and delegates the generation itself to the
`ltx-2-mlx` CLI, run in a separate process with its own virtualenv:

  - ComfyUI's own models are unloaded first, so the MLX process gets the
    unified memory (a 22B q8 pack does not fit next to a loaded KREA2);
  - the child process returns every byte to the OS when it exits, which an
    in-process MLX pipeline would not guarantee;
  - tqdm progress from the child is parsed into ComfyUI's progress bar (so
    the Komfy queue shows a real percentage) and its phase markers into
    `komfy.phase` messages (cf. _send_phase, _run), and an Interrupt from the
    app terminates the child's whole process group.

`KomfyLTX25MLX` covers four Komfy workflows, always on the distilled plan:
no image = text to video, `first_image` = image to video, `first_image` +
`last_image` = first/last frame (`--image PATH 0 S --image PATH last S`),
`first_image` + `last_image` + `keyframes` = keyframes in between (one more
`--image PATH FRAME S guide` each, plus optional Prompt Relay `--segment`s,
cf. keyframes.py), `first_image` + `voice` = talking video (`a2v --distilled`, the clip length
following the voice plus `silence_after`, the LoRAs fused through
a2v_lora.py), with an optional `last_image` end anchor as well. LoRAs:
`lora_name` plus the optional `extra_loras` JSON list, all fused together.
`KomfyLTX25UpscaleMLX` upscales a clip x2 (`ic-lora` with the
Pixel-Spatial-Upscaler IC-LoRA and an optional identity LoRA), the source's
audio muxed back, and returns the clip as VIDEO (one upscale per character
LoRA, then komfy-faces' KomfyFaceComposite). `KomfyLTX25LayoutMLX` guides
both stages with a layout clip and an appearance reference. `KomfyGenjutsuSource`
and `KomfyGenjutsuMLX` replace a person in a clip with the same adapter, the
clip's own depth being the layout (people.py finds and follows the person);
`KomfyClipFrame` hands over the frame they start from, to edit it by hand. All
renders embed the API graph in the mp4's `prompt` tag.

Character references (optional `ref_1`..`ref_3`): the photos are laid out on
a reference sheet (reference_sheet.py), looped into a static video at the
output size, and the render switches to `ltx-2-mlx ic-lora` with the
Ingredients IC-LoRA and that video as `--video-conditioning`. Text to video
only: with a start image the clip leaves it after frame 0, so the node
refuses the combination. `audio=False` and `tile_frames` do not apply
there. ic-lora runs Lightricks' Ingredients recipe: one stage at full size on the dev transformer with the pack's distilled LoRA
fused at 0.5 (measured on 0.18 with a 2.5 pack: the default distilled
two-stage plan gives a mosaic, the distilled single stage copies the sheet).
It always renders audio. Needs ltx-2-mlx 0.17+ for IC-LoRA on 2.5 packs.

Configuration (environment of the ComfyUI process, all optional):
  KOMFY_LTX_MLX_BIN    path to the ltx-2-mlx executable
                       (default ~/ltx-2-mlx/.venv/bin/ltx-2-mlx)
  KOMFY_LTX_MLX_PACKS  extra folders holding model packs, os.pathsep-separated

Install: symlink this folder into custom_nodes/ (see README.md), then
restart ComfyUI.
"""

import glob
import hashlib
import json
import math
import mimetypes
import os
import queue
import re
import shlex
import shutil
import signal
import subprocess
import tempfile
import threading
import wave

import numpy as np
from PIL import Image, ImageFilter, ImageOps

import comfy.model_management as mm
import comfy.utils
import folder_paths

from . import keyframes as kf
from . import people
from .reference_sheet import build_sheet, tensor_to_uint8

HOME = os.path.expanduser("~")
DEFAULT_BIN = os.path.join(HOME, "ltx-2-mlx", ".venv", "bin", "ltx-2-mlx")
LAYOUT_BIN = os.path.join(HOME, "ltx-2-mlx-layout", ".venv", "bin", "ltx-2-mlx")
LAYOUT_LORA = "ltx-2.5-22b-ic-lora-layout-to-render-1.0.safetensors"
# Ingredients was trained on 121-frame clips: the length used when the
# duration is left to the prompt (ic-lora has no predicted duration).
REFS_DEFAULT_SECONDS = 5.0
NO_PACK = "(no LTX MLX pack found)"
NO_LORA = "None"
# A pack folder carries one of these next to its safetensors (the pitfall
# noted in the Rushes pilot: pointing the CLI at a wrong path makes it try a
# HuggingFace download instead of failing).
PACK_MARKERS = ("split_model.json", "embedded_config.json")
# Homebrew locations: the child needs ffmpeg, and a ComfyUI started by a
# launchd agent or the Komfy supervisor often has a bare PATH.
EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"]
TQDM_RE = re.compile(r"(\d+)/(\d+)\s*\[")
# Phase markers the CLI prints around each step ("[Encoding prompt] ...").
PHASE_RE = re.compile(r"^\[([^\]]+)\] \.\.\.\s*$")
# Custom WS event telling the app what the render is doing (cf. _send_phase).
PHASE_EVENT = "komfy.phase"
# Voice to video: the a2v wrapper that fuses a LoRA (a2v has no --lora flag).
A2V_LORA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "a2v_lora.py")
# Genjutsu: the ic-lora wrapper that freezes the source's soundtrack.
LAYOUT_VOICE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "layout_voice.py")
VOICE_MAX_SECONDS = 20.0
# Appended to the prompt when a voice drives the clip. Measured: without a
# speaking description (and with "a mocking half smile") the mouth stayed
# shut in every mode; spelling out the articulation made the lips follow.
LIP_SYNC_HINT = (
    " The lips clearly follow the spoken words, the mouth opens on every"
    " syllable, the head stays steady."
)
# x2 video upscale: the Pixel-Spatial-Upscaler IC-LoRA of the 2.5 pack.
UPSCALE_LORA_HINT = "pixel-spatial-upscaler-x2"
LOG_TAIL = 60


# Voice files are served back to the app through ComfyUI's /view, which takes
# the type from Python's mimetypes table. That table maps .m4a (what Voice
# Memos records) to audio/mp4a-latm, a type the iPhone's player refuses from
# a URL ("Cannot Open"), so the voice could not be played in the form.
# audio/mp4 is the registered type for an MPEG-4 audio file. Process-wide,
# set once when ComfyUI loads this node.
mimetypes.add_type("audio/mp4", ".m4a")


# --------------------------------------------------------------------------
# Model pack discovery
# --------------------------------------------------------------------------

def _is_pack(path):
    return (
        os.path.isdir(path)
        and any(os.path.isfile(os.path.join(path, m)) for m in PACK_MARKERS)
        and bool(glob.glob(os.path.join(path, "*.safetensors")))
    )


def _local_roots():
    roots = []
    env = os.environ.get("KOMFY_LTX_MLX_PACKS", "")
    roots += [p for p in env.split(os.pathsep) if p]
    roots += [
        os.path.join(folder_paths.models_dir, "ltx_mlx"),
        os.path.join(HOME, "models"),
        os.path.join(HOME, "checkpoints"),
        os.path.join(HOME, "ltx-2-mlx"),
        os.path.join(HOME, "ltx-2-mlx", "models"),
    ]
    return roots


def _hf_hub_dir():
    if os.environ.get("HF_HUB_CACHE"):
        return os.environ["HF_HUB_CACHE"]
    hf_home = os.environ.get("HF_HOME", os.path.join(HOME, ".cache", "huggingface"))
    return os.path.join(hf_home, "hub")


def _discover_packs():
    """Label -> absolute pack folder. Local folders are labelled by their
    basename (deduplicated with a suffix), HuggingFace cache snapshots by
    their repo id."""
    found = []  # (label, path)
    for root in _local_roots():
        if _is_pack(root):
            found.append((os.path.basename(root.rstrip(os.sep)), root))
            continue
        if not os.path.isdir(root):
            continue
        try:
            children = sorted(os.listdir(root))
        except OSError:
            continue
        for name in children:
            child = os.path.join(root, name)
            if _is_pack(child):
                found.append((name, child))
            elif os.path.isdir(child) and not name.startswith("."):
                try:
                    for sub in sorted(os.listdir(child)):
                        if _is_pack(os.path.join(child, sub)):
                            found.append((sub, os.path.join(child, sub)))
                except OSError:
                    pass
    for repo in sorted(glob.glob(os.path.join(_hf_hub_dir(), "models--*ltx*mlx*"))):
        repo_id = os.path.basename(repo)[len("models--"):].replace("--", "/", 1)
        snaps = sorted(glob.glob(os.path.join(repo, "snapshots", "*")), key=os.path.getmtime, reverse=True)
        for snap in snaps:
            if _is_pack(snap):
                found.append((repo_id, snap))
                break

    packs, seen_paths = {}, set()
    for label, path in found:
        real = os.path.realpath(path)
        if real in seen_paths:
            continue
        seen_paths.add(real)
        unique, n = label, 2
        while unique in packs:
            unique, n = f"{label} ({n})", n + 1
        packs[unique] = real
    return packs


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------

def _round_to(value, multiple):
    return max(multiple, int(round(value / multiple)) * multiple)


def _frames_for(duration, fps):
    """LTX frame grid: 8k + 1 pixel frames, at least 9."""
    k = max(1, int(round(duration * fps / 8.0)))
    return 8 * k + 1


def _save_png(image_tensor, folder, name):
    arr = np.clip(255.0 * image_tensor.cpu().numpy(), 0, 255).astype(np.uint8)
    path = os.path.join(folder, name)
    Image.fromarray(arr).save(path)
    return path


def _child_env():
    env = os.environ.copy()
    # ComfyUI's own interpreter settings must not leak into the MLX venv.
    for key in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"):
        env.pop(key, None)
    env["PYTHONUNBUFFERED"] = "1"
    # A pack is always passed as a local folder: never let a typo turn into
    # a 75 GB download.
    env["HF_HUB_OFFLINE"] = "1"
    env["PATH"] = os.pathsep.join(EXTRA_PATH + [env.get("PATH", "")])
    return env


def _read_stream(stream, out):
    """Splits the child's merged output on \\r and \\n (tqdm redraws with \\r)."""
    buf = b""
    while True:
        chunk = stream.read1(4096) if hasattr(stream, "read1") else stream.read(4096)
        if not chunk:
            break
        buf += chunk
        parts = re.split(rb"[\r\n]", buf)
        buf = parts.pop()
        for part in parts:
            if part.strip():
                out.put(part.decode("utf-8", "replace"))
    if buf.strip():
        out.put(buf.decode("utf-8", "replace"))
    out.put(None)


def _terminate(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=15)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait()


def _count_frames(path, env):
    ffprobe = shutil.which("ffprobe", path=env["PATH"])
    if not ffprobe:
        return None
    res = subprocess.run(
        [ffprobe, "-v", "error", "-select_streams", "v:0", "-count_packets",
         "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", path],
        capture_output=True, text=True, env=env,
    )
    try:
        return int(res.stdout.strip())
    except ValueError:
        return None


def _default_ingredients(loras):
    return _default_lora(loras, "ingredients", "2.5")


def _dev_recipe(pack):
    """ic-lora flags of the Ingredients recipe for a pack: single stage, dev
    transformer, the pack's distilled LoRA at 0.5."""
    dev = os.path.join(pack, "transformer-dev.safetensors")
    distilled = sorted(glob.glob(os.path.join(pack, "*distilled-lora*.safetensors")))
    if not os.path.isfile(dev) or not distilled:
        # A distilled-only pack (e.g. a converted community checkpoint) has
        # neither: references stay on a pack that ships the dev transformer.
        raise RuntimeError(
            f"Character references need the pack's transformer-dev.safetensors and its "
            f"distilled LoRA (*distilled-lora*.safetensors) in {pack}. A distilled-only "
            f"pack cannot render them: pick the official LTX 2.5 pack for references"
        )
    return ["--single-stage", "--dev-transformer", "transformer-dev.safetensors",
            "--distilled-lora", distilled[0], "--distilled-lora-strength", "0.5"]


def _sheet_video(refs, width, height, frames, fps, folder, env):
    """Writes the reference sheet as a static mp4 of `frames` frames."""
    ffmpeg = shutil.which("ffmpeg", path=env["PATH"])
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found: needed to build the reference video")
    sheet = build_sheet([tensor_to_uint8(r) for r in refs], width, height)
    png = os.path.join(folder, "sheet.png")
    Image.fromarray(sheet).save(png)
    mp4 = os.path.join(folder, "sheet.mp4")
    res = subprocess.run(
        [ffmpeg, "-y", "-v", "error", "-loop", "1", "-framerate", str(fps), "-i", png,
         "-frames:v", str(frames), "-c:v", "libx264", "-preset", "veryfast", "-crf", "12",
         "-pix_fmt", "yuv420p", mp4],
        capture_output=True, text=True, env=env,
    )
    if res.returncode != 0 or not os.path.isfile(mp4):
        raise RuntimeError("Could not encode the reference video:\n" + res.stderr[-800:])
    return mp4


def _frames_covering(seconds, fps):
    """Smallest LTX frame count (8k + 1) whose length covers `seconds`."""
    k = max(1, math.ceil((seconds * fps - 1) / 8.0))
    return 8 * k + 1


def _write_wav(audio, path):
    """ComfyUI AUDIO ({"waveform": [B, C, T], "sample_rate"}) as 16-bit WAV.
    Returns the duration in seconds."""
    rate = int(audio["sample_rate"])
    samples = audio["waveform"][0].detach().cpu().float().numpy()  # [C, T]
    pcm = (np.clip(samples, -1.0, 1.0).T * 32767.0).astype("<i2")
    with wave.open(path, "wb") as out:
        out.setnchannels(samples.shape[0])
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.tobytes())
    return samples.shape[1] / float(rate)


def _prepare_voice(raw, seconds, normalize, folder, env):
    """The voice track a2v gets: loudness-normalized (a phone recording at
    -25 dB mean barely moved the lips; about -18 dB did), then padded with
    silence to `seconds` (a2v rejects a track shorter than the clip)."""
    ffmpeg = shutil.which("ffmpeg", path=env["PATH"])
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found: needed to prepare the voice")
    filters = (["loudnorm=I=-16:TP=-1.5:LRA=11"] if normalize else []) + [
        f"apad=whole_dur={seconds:.3f}"]
    out = os.path.join(folder, "voice.wav")
    res = subprocess.run(
        [ffmpeg, "-y", "-v", "error", "-i", raw, "-af", ",".join(filters), "-ar", "48000", out],
        capture_output=True, text=True, env=env,
    )
    if res.returncode != 0 or not os.path.isfile(out):
        raise RuntimeError("Could not prepare the voice:\n" + res.stderr[-800:])
    return out


def _finalize(src, dst, graph, env, audio_from=None, encode_audio=False):
    """Moves the CLI's mp4 to `dst`, re-muxed without re-encoding: the API
    graph goes into the `prompt` tag (where ComfyUI's SaveVideo puts it), so
    the recipe outlives the server history, and `audio_from` (the source of
    an upscale) supplies the audio track. Without ffmpeg, or if the re-mux
    fails, the file is kept as is, except when the audio was required."""
    ffmpeg = shutil.which("ffmpeg", path=env["PATH"])
    cmd = [ffmpeg or "ffmpeg", "-y", "-v", "error", "-i", src]
    if audio_from:
        cmd += ["-i", audio_from, "-map", "0:v", "-map", "1:a" if encode_audio else "1:a?"]
    else:
        cmd += ["-map", "0"]
    cmd += ["-c", "copy"]
    if encode_audio:
        cmd += ["-c:a", "aac", "-b:a", "256k"]
    if graph:
        cmd += ["-movflags", "use_metadata_tags", "-metadata", "prompt=" + json.dumps(graph)]
    cmd += [dst]
    res = subprocess.run(cmd, capture_output=True, text=True, env=env) if ffmpeg else None
    if res is not None and res.returncode == 0 and os.path.isfile(dst):
        os.remove(src)
        return
    if audio_from:
        raise RuntimeError("Could not mux the source audio back:\n"
                           + (res.stderr[-800:] if res else "ffmpeg not found"))
    print("[komfy-ltx-mlx] recipe not embedded: "
          + (res.stderr[-300:] if res else "ffmpeg not found"))
    shutil.move(src, dst)


def _resolve_pack(model_pack):
    packs = _discover_packs()
    if model_pack not in packs:
        raise RuntimeError(
            f"LTX MLX pack '{model_pack}' not found. Searched: "
            + ", ".join(_local_roots() + [_hf_hub_dir()])
            + ". Set KOMFY_LTX_MLX_PACKS to the folder holding it."
        )
    return packs[model_pack]


def _binary():
    binary = os.environ.get("KOMFY_LTX_MLX_BIN", DEFAULT_BIN)
    if not os.access(binary, os.X_OK):
        raise RuntimeError(f"ltx-2-mlx executable not found at {binary} (set KOMFY_LTX_MLX_BIN)")
    return binary


def _output_path(prefix, w, h):
    """(absolute .mp4 path, stem, subfolder, folder) under ComfyUI's output."""
    full_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
        prefix, folder_paths.get_output_directory(), w, h)
    os.makedirs(full_folder, exist_ok=True)
    stem = f"{filename}_{counter:05}_"
    return os.path.join(full_folder, stem + ".mp4"), stem, subfolder, full_folder


def _default_lora(loras, *needles):
    for name in loras:
        low = name.lower()
        if all(n in low for n in needles):
            return name
    return NO_LORA


def _resolve_loras(lora_name, lora_strength, extra_loras):
    """(path, strength) of every LoRA to fuse: lora_name first, then the
    extra_loras JSON list, in order. Raises on a malformed list or a file
    missing from models/loras."""
    wanted = []
    if lora_name and lora_name != NO_LORA:
        wanted.append((lora_name, float(lora_strength)))
    text = (extra_loras or "").strip()
    if text:
        try:
            items = json.loads(text)
        except ValueError as e:
            raise ValueError(f"extra_loras is not valid JSON: {e}") from None
        if not isinstance(items, list):
            raise ValueError("extra_loras must be a JSON list")
        for item in items:
            name = item.get("name") if isinstance(item, dict) else None
            strength = item.get("strength", 1.0) if isinstance(item, dict) else None
            if not isinstance(name, str) or not name.strip() or isinstance(strength, bool) \
                    or not isinstance(strength, (int, float)) or not math.isfinite(strength):
                raise ValueError(f"extra_loras: bad entry {item!r} (expected name + strength)")
            wanted.append((name.strip(), float(strength)))
    resolved = []
    for name, strength in wanted:
        path = folder_paths.get_full_path("loras", name)
        if not path:
            raise RuntimeError(f"LoRA '{name}' not found in models/loras")
        resolved.append((path, strength))
    return resolved


def _keyframe_source(name):
    """Annotated filename of a keyframe image (`a.png` in the input folder,
    `sub/a.png [output]` for a gallery picture sent by "Use in") → absolute
    path, kept inside its root folder."""
    roots = {
        "input": folder_paths.get_input_directory(),
        "output": folder_paths.get_output_directory(),
        "temp": folder_paths.get_temp_directory(),
    }
    root = "input"
    for candidate in roots:
        suffix = f" [{candidate}]"
        if name.endswith(suffix):
            name, root = name[: -len(suffix)], candidate
            break
    base = os.path.realpath(roots[root])
    path = os.path.realpath(os.path.join(base, name))
    if not path.startswith(base + os.sep):
        raise ValueError(f"Keyframe image outside the {root} folder: {name}")
    if not os.path.isfile(path):
        raise ValueError(f"Keyframe image not found in the {root} folder: {name}")
    return path


def _keyframe_png(path, folder, n):
    """The keyframe as an upright RGB PNG (LoadImage applies the EXIF
    rotation, the CLI would not)."""
    with Image.open(path) as img:
        out = os.path.join(folder, f"key-{n}.png")
        ImageOps.exif_transpose(img).convert("RGB").save(out)
    return out


def _extract_frame(video, index, png, env):
    ffmpeg = shutil.which("ffmpeg", path=env["PATH"])
    if not ffmpeg:
        print("[komfy-ltx-mlx] ffmpeg not found: last frame not saved")
        return False
    res = subprocess.run(
        [ffmpeg, "-y", "-v", "error", "-i", video, "-vf", f"select=eq(n\\,{index})",
         "-vsync", "0", "-frames:v", "1", png],
        capture_output=True, text=True, env=env,
    )
    return res.returncode == 0 and os.path.isfile(png)


# --------------------------------------------------------------------------
# Live feedback: phases
# --------------------------------------------------------------------------

def _send_phase(phase, stage=None, stages=None):
    """Tells the client that submitted the job what the render is doing:
    `{"prompt_id", "node", "phase", "stage"?, "stages"?}` as a
    `komfy.phase` WS message, routed like ComfyUI's own `progress` (to the
    submitting sid). The phases: prepare, loading, encoding, denoising (one
    per stage), decoding, saving. A KSampler needs none of this: its steps
    are the whole job. Here the denoising is a fraction of it, the rest
    (Gemma, the 22B transformer, the VAE decode) has no step count, and the
    app would otherwise sit on a finished bar for minutes. Best effort: a
    ComfyUI without these internals just gets no phases."""
    try:
        from server import PromptServer
        srv = PromptServer.instance
        try:
            from comfy_execution.utils import get_executing_context
            ctx = get_executing_context()
        except ImportError:
            ctx = None
        data = {
            "prompt_id": ctx.prompt_id if ctx else srv.last_prompt_id,
            "node": ctx.node_id if ctx else srv.last_node_id,
            "phase": phase,
        }
        if stage is not None:
            data["stage"], data["stages"] = stage, stages
        srv.send_sync(PHASE_EVENT, data, srv.client_id)
    except Exception as e:  # noqa: BLE001 (feedback must never fail a render)
        print(f"[komfy-ltx-mlx] phase not sent: {e}")


def _child_phase(label):
    """Phase of a CLI marker ("Loading transformer (x)" -> loading), or None."""
    low = label.lower()
    if low.startswith(("loading", "attaching")):
        return "loading"
    if low.startswith("encoding"):
        return "encoding"
    if low.startswith("decoding"):
        return "decoding"
    return None


# --------------------------------------------------------------------------
# Node
# --------------------------------------------------------------------------

def _ambience_node():
    # Custom node packs can be installed and loaded independently. Resolve the
    # optional audio pack through ComfyUI's registry after both have loaded.
    try:
        from nodes import NODE_CLASS_MAPPINGS
    except ImportError:
        return None
    return NODE_CLASS_MAPPINGS.get("KomfyAudioAmbience")


class KomfyLTX25MLX:
    """LTX 2.5 text/image/first-last-frame to video + audio, through MLX."""

    @classmethod
    def INPUT_TYPES(cls):
        packs = list(_discover_packs().keys()) or [NO_PACK]
        loras = [NO_LORA] + folder_paths.get_filename_list("loras")
        mixer = _ambience_node()
        voices = mixer.conversion_presets() if mixer else ["None"]
        return {
            "required": {
                "model_pack": (packs, {"tooltip": "ltx-2-mlx model pack (LTX 2.5 q8 recommended on 64 GB)"}),
                "prompt": ("STRING", {"multiline": True, "default": ""}),
                "width": ("INT", {"default": 768, "min": 128, "max": 3840, "step": 32}),
                "height": ("INT", {"default": 512, "min": 128, "max": 3840, "step": 32}),
                "fit_to_image": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "With a first image: keep the longer side, derive the other from the image ratio (no crop)",
                }),
                "duration": ("FLOAT", {
                    "default": 5.0, "min": 0.0, "max": 20.0, "step": 0.5,
                    "tooltip": "Seconds. 0 = predicted from the prompt by the LTX 2.5 duration head",
                }),
                "frame_rate": ("INT", {"default": 24, "min": 8, "max": 50}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 2**31 - 1, "control_after_generate": True}),
                "first_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.05}),
                "last_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.05}),
                "lora_name": (loras,),
                "lora_strength": ("FLOAT", {"default": 1.0, "min": -2.0, "max": 2.0, "step": 0.05}),
                "audio": ("BOOLEAN", {"default": True}),
                "low_ram": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "Stream transformer blocks from disk: lower peak memory, slower",
                }),
                "tile_frames": ("INT", {
                    "default": 1, "min": 1, "max": 8,
                    "tooltip": "Temporal tiles: caps attention memory on long clips (1 = off)",
                }),
                "save_last_frame": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "Also save the last clean frame as PNG, to start the next segment from it",
                }),
                "filename_prefix": ("STRING", {"default": "komfy/ltx25"}),
            },
            "optional": {
                "voice_preset": (voices, {
                    "default": "None",
                    "tooltip": "Text to video: convert the generated speech into this saved voice",
                }),
                "ambience_db": ("FLOAT", {
                    "default": 0.0, "min": -60.0, "max": 12.0, "step": 1.0,
                    "tooltip": "When converting the voice, the background level relative to the generated audio",
                }),
                "first_image": ("IMAGE",),
                "last_image": ("IMAGE",),
                # LoRAs after lora_name, all fused together (`--lora` repeated):
                # JSON [{"name": path under models/loras, "strength": float}].
                # A string, not combos: the count is free, and an empty value
                # leaves the render exactly as with lora_name alone.
                "extra_loras": ("STRING", {
                    "default": "",
                    "tooltip": 'More LoRAs, applied with lora_name: [{"name": "x.safetensors", "strength": 1.0}]',
                }),
                "ref_1": ("IMAGE", {"tooltip": "Character reference photo: switches the render to the Ingredients IC-LoRA"}),
                "ref_2": ("IMAGE",),
                "ref_3": ("IMAGE",),
                # A path under models/loras, not a list: a combo would make the
                # server reject every render when the gated LoRA is not installed,
                # even without references. Resolved only when a photo is plugged.
                "ingredients_lora": ("STRING", {"default": _default_ingredients(loras)}),
                "ingredients_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 2.0, "step": 0.05}),
                "reference_strength": ("FLOAT", {
                    "default": 1.0, "min": 0.0, "max": 1.0, "step": 0.05,
                    "tooltip": "Strength of the reference sheet video (ic-lora --video-conditioning)",
                }),
                "voice": ("AUDIO", {
                    "tooltip": "A voice to speak: switches the render to ltx-2-mlx a2v (distilled). "
                               "Needs a first image; the clip length follows the voice",
                }),
                "voice_normalize": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "Bring the voice to about -16 LUFS before the render (quiet phone recordings barely move the lips)",
                }),
                "lip_sync_hint": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "With a voice: append a sentence describing the articulation to the prompt",
                }),
                # Keyframes between the first and the last image, as JSON (cf.
                # keyframes.py): {"opening": str, "keys": [{"image", "frame",
                # "strength", "prompt"}]}. Empty = the plain first/last render.
                "keyframes": ("STRING", {
                    "default": "",
                    "tooltip": "Keyframes in between: JSON {opening, keys: [{image, frame, strength, prompt}]}",
                }),
                "silence_after": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 10.0, "step": 0.5,
                    "tooltip": "With a voice: seconds of silence added after it, lengthening the clip "
                               "(time to close the mouth and reach the last image)",
                }),
            },
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ()
    FUNCTION = "generate"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/LTX MLX"

    @classmethod
    def IS_CHANGED(cls, keyframes="", voice_preset="None", audio=True, **_):
        """Keyframe pictures are files named in a string, not LoadImage nodes
        (whose own IS_CHANGED hashes their file): without this, a picture
        regenerated at the same path would let ComfyUI serve the old clip
        from its cache. Size and mtime of each file are enough."""
        try:
            timeline = kf.parse(keyframes)
        except ValueError:
            return keyframes
        has_preset = audio and voice_preset not in ("None", "")
        if timeline is None and not has_preset:
            return ""
        digest = hashlib.sha256()
        for key in timeline[1] if timeline else []:
            digest.update(key.image.encode())
            try:
                st = os.stat(_keyframe_source(key.image))
                digest.update(f"{st.st_size}:{st.st_mtime_ns}".encode())
            except (OSError, ValueError):
                pass  # generate() reports the missing file
        if has_preset:
            path = folder_paths.get_full_path("voices", voice_preset)
            if path:
                try:
                    st = os.stat(path)
                    digest.update(f"{voice_preset}:{st.st_size}:{st.st_mtime_ns}".encode())
                except OSError:
                    pass  # generate() reports the missing file
        return digest.hexdigest()

    def generate(self, model_pack, prompt, width, height, fit_to_image,
                 duration, frame_rate, seed, first_strength, last_strength, lora_name,
                 lora_strength, audio, low_ram, tile_frames, save_last_frame, filename_prefix,
                 first_image=None, last_image=None, ref_1=None, ref_2=None, ref_3=None,
                 ingredients_lora=NO_LORA, ingredients_strength=1.0, reference_strength=1.0,
                 voice=None, voice_normalize=True, lip_sync_hint=True, silence_after=0.0,
                 extra_loras="", keyframes="", komfy_graph=None, voice_preset="None", ambience_db=0.0):
        pack = _resolve_pack(model_pack)
        binary = _binary()
        if not prompt.strip():
            raise ValueError("The prompt is empty")
        if last_image is not None and first_image is None:
            raise ValueError("A last image needs a first image")
        refs = [r for r in (ref_1, ref_2, ref_3) if r is not None]
        if refs and ingredients_lora.strip() in ("", NO_LORA):
            raise ValueError("Character references need the Ingredients IC-LoRA (ingredients_lora)")
        if refs and first_image is not None:
            # Measured on 0.18: with a start image the clip leaves it after
            # frame 0 and films the sheet. Fail before a 13-minute render.
            raise ValueError("Character references work in text to video only: remove the first image")
        mixer = speaker = None
        if audio and voice_preset not in ("None", ""):
            if first_image is not None or voice is not None:
                raise ValueError("A saved voice preset is supported in text to video only")
            mixer = _ambience_node()
            if mixer is None:
                raise RuntimeError("The voice preset needs the updated komfy-voxcpm node pack")
            speaker = mixer.check_conversion(voice_preset, ambience_db)
        # Resolved before anything heavy: a missing file fails in a second.
        loras = _resolve_loras(lora_name, lora_strength, extra_loras)
        voice_seconds = None
        if voice is not None:
            # a2v --distilled takes the same --image anchors as generate
            # (measured 2026-11-22: a last image holds, the lips still follow
            # the voice as long as the prompt does not ask for a closed mouth).
            if first_image is None or refs:
                raise ValueError("A voice needs a start image (and no references)")
            voice_seconds = voice["waveform"].shape[-1] / float(voice["sample_rate"])
            if voice_seconds + silence_after > VOICE_MAX_SECONDS:
                raise ValueError(
                    f"The voice lasts {voice_seconds:.1f} s"
                    + (f" plus {silence_after:g} s of silence" if silence_after > 0 else "")
                    + f": keep the total under {VOICE_MAX_SECONDS:g} s")

        timeline = kf.parse(keyframes)
        keys, relay, key_paths = [], [], []
        if timeline is not None:
            opening, keys = timeline
            if first_image is None or refs or voice is not None:
                raise ValueError("Keyframes need a first image (and no voice or references)")
            if duration <= 0:
                raise ValueError("Keyframes sit on frame numbers: set a duration (not 0)")
            frames = _frames_for(duration, frame_rate)
            kf.check(keys, frames, last_image is not None)
            relay = kf.segments(opening, keys, frames)
            if relay and tile_frames > 1:
                # The CLI's Prompt Relay is not compatible with modality tiling.
                raise ValueError("Keyframe prompts do not work with temporal tiles: set tiles to 1")
            # Resolved now: a missing picture fails before the models unload.
            key_paths = [_keyframe_source(k.image) for k in keys]

        # The distilled plan samples stage 1 at half resolution, whose sides
        # must stay multiples of 32: full size in multiples of 64.
        mult = 64
        if fit_to_image and first_image is not None:
            img_h, img_w = int(first_image.shape[1]), int(first_image.shape[2])
            long_side = max(width, height)
            if img_w >= img_h:
                width, height = long_side, long_side * img_h / img_w
            else:
                width, height = long_side * img_w / img_h, long_side
        w, h = _round_to(width, mult), _round_to(height, mult)

        out_path, stem, subfolder, full_folder = _output_path(filename_prefix, w, h)

        tmpdir = tempfile.mkdtemp(prefix="komfy-ltx-", dir=folder_paths.get_temp_directory())
        try:
            _send_phase("prepare")
            env = _child_env()
            frames = _frames_for(duration, frame_rate) if duration > 0 else None
            if refs and frames is None:
                frames = _frames_for(REFS_DEFAULT_SECONDS, frame_rate)
            if voice is not None:
                # The voice (plus the silence asked after it) sets the length;
                # it is normalized and padded to cover every frame. Distilled
                # only: measured with a character LoRA, the CFG plans speak in
                # voice-over instead of the lips.
                frames = _frames_covering(voice_seconds + silence_after, frame_rate)
                raw = os.path.join(tmpdir, "voice-raw.wav")
                _write_wav(voice, raw)
                track = _prepare_voice(raw, frames / frame_rate + 0.3, voice_normalize, tmpdir, env)
                if loras:
                    python = os.path.join(os.path.dirname(binary), "python")
                    if not os.access(python, os.X_OK):
                        raise RuntimeError(f"No python next to {binary}: needed to fuse the LoRA into a2v")
                    cmd = [python, A2V_LORA]
                    for path, strength in loras:
                        cmd += [path, f"{strength:g}"]
                    cmd += ["--"]
                else:
                    cmd = [binary, "a2v"]
                cmd += ["--distilled", "--audio", track]
                if lip_sync_hint:
                    prompt = prompt.rstrip() + LIP_SYNC_HINT
            elif refs:
                cmd = [binary, "ic-lora"] + _dev_recipe(pack)
            else:
                cmd = [binary, "generate", "--distilled"]
            raw_out = os.path.join(tmpdir, "render.mp4")
            cmd += [
                "--model", pack,
                "--prompt", prompt,
                "-H", str(h), "-W", str(w),
                "--frame-rate", str(frame_rate),
                "--seed", str(seed),
                "--output", raw_out,
            ]
            if frames:
                cmd += ["--frames", str(frames)]
            if first_image is not None:
                cmd += ["--image", _save_png(first_image[0], tmpdir, "first.png"), "0", f"{first_strength:g}"]
            if last_image is not None:
                cmd += ["--image", _save_png(last_image[0], tmpdir, "last.png"), "last", f"{last_strength:g}"]
            for n, (key, path) in enumerate(zip(keys, key_paths), 1):
                cmd += ["--image", _keyframe_png(path, tmpdir, n), str(key.frame), f"{key.strength:g}", "guide"]
            for text, length in relay:
                cmd += ["--segment", text, str(length)]
            if refs:
                ingredients = folder_paths.get_full_path("loras", ingredients_lora.strip())
                if not ingredients:
                    raise RuntimeError(f"Ingredients IC-LoRA '{ingredients_lora}' not found in models/loras")
                cmd += ["--lora", ingredients, f"{ingredients_strength:g}"]
                sheet = _sheet_video(refs, w, h, frames, frame_rate, tmpdir, env)
                cmd += ["--video-conditioning", sheet, f"{reference_strength:g}"]
            if voice is None:
                for path, strength in loras:
                    cmd += ["--lora", path, f"{strength:g}"]
            if not audio and not refs and voice is None:
                cmd += ["--no-audio"]
            if low_ram:
                cmd += ["--low-ram"]
            if tile_frames > 1 and not refs and voice is None:
                cmd += ["--tile-frames", str(tile_frames)]

            print("[komfy-ltx-mlx] " + shlex.join(cmd))
            mm.unload_all_models()
            mm.soft_empty_cache()

            # The distilled plan (generate, a2v) runs two denoising stages,
            # half size then full size; the references' recipe runs one.
            _run(cmd, env, tmpdir, stages=1 if "--single-stage" in cmd else 2)

            if not os.path.isfile(raw_out):
                raise RuntimeError(f"ltx-2-mlx exited without writing {raw_out}")
            if mixer is not None:
                _send_phase("mixing")
                try:
                    track = mixer.convert_soundtrack(raw_out, speaker, tmpdir, seed, ambience_db)
                    _send_phase("saving")
                    _finalize(raw_out, out_path, komfy_graph, env, audio_from=track, encode_audio=True)
                except mm.InterruptProcessingException:
                    raise
                except Exception as exc:
                    # Preserve the expensive render if its soundtrack cannot be
                    # converted. The job reports the actual conversion error.
                    original = os.path.join(full_folder, stem + "original.mp4")
                    if os.path.isfile(out_path):
                        shutil.move(out_path, os.path.join(tmpdir, "failed-mix.mp4"))
                    recipe = json.loads(json.dumps(komfy_graph)) if komfy_graph else None
                    for node in (recipe or {}).values():
                        if node["class_type"] == "KomfyLTX25MLX":
                            node["inputs"]["voice_preset"] = "None"
                    _finalize(raw_out, original, recipe, env)
                    raise RuntimeError(f"Voice conversion failed. Original video saved as {original}: {exc}") from exc
            else:
                _send_phase("saving")
                _finalize(raw_out, out_path, komfy_graph, env)

            results = [{"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"}]
            if save_last_frame:
                count = frames or _count_frames(out_path, env)
                if count:
                    # With an end anchor the very last frame comes out
                    # corrupted (Rushes pilot): take the one before it.
                    index = max(0, count - (2 if last_image is not None else 1))
                    png = os.path.join(full_folder, stem + "last.png")
                    if _extract_frame(out_path, index, png, env):
                        results.append({"filename": stem + "last.png", "subfolder": subfolder, "type": "output"})
            return {"ui": {"images": results, "animated": (True,)}}
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)


def _video_source(video, folder):
    source = video.get_stream_source()
    if isinstance(source, str):
        return source
    path = os.path.join(folder, "source.mp4")
    with open(path, "wb") as f:
        f.write(source.read())
    return path


def _layout_command(pack):
    """The Layout CLI call both layout workflows start from, on both stages."""
    name = _default_lora(folder_paths.get_filename_list("loras"), LAYOUT_LORA)
    adapter = folder_paths.get_full_path("loras", name) if name != NO_LORA else None
    if not adapter:
        raise RuntimeError(f"Layout to Render requires {LAYOUT_LORA} under models/loras")
    # 0.18 uses -1 for the last frame. Keep the newer CLI separate.
    binary = os.environ.get("KOMFY_LTX_LAYOUT_BIN", LAYOUT_BIN)
    if not os.access(binary, os.X_OK):
        raise RuntimeError(f"Layout CLI missing at {binary}. Set KOMFY_LTX_LAYOUT_BIN (see node README)")
    return [binary, "ic-lora", "--model", pack, "--low-ram", "--stage-2-ic-lora", "--lora", adapter, "1.0"]


def _driven_by(command, track, seconds, folder, env):
    """The Layout call with a soundtrack frozen in both stages: the lips keep
    the source's timing. The engine wants a track that covers the clip."""
    python = os.path.join(os.path.dirname(command[0]), "python")
    if not os.access(python, os.X_OK):
        raise RuntimeError(f"No python next to {command[0]}: needed to follow the source's sound")
    padded = os.path.join(folder, "driving.wav")
    res = subprocess.run([_ffmpeg(env), "-y", "-v", "error", "-i", track, "-af", "apad",
                          "-t", f"{seconds + 1:.3f}", padded], capture_output=True, text=True, env=env)
    if res.returncode != 0:
        raise RuntimeError("ffmpeg could not prepare the source's sound:\n" + res.stderr[-800:])
    return [python, LAYOUT_VOICE, padded, "--", *command[1:]]


class KomfyLTX25LayoutMLX:
    """Keep the layout's camera and timing through both denoising stages."""

    @classmethod
    def INPUT_TYPES(cls):
        packs = list(_discover_packs()) or [NO_PACK]
        optional = {}
        for n, frame, strength in [(1, 32, 1.0), (2, 72, 0.7)]:
            optional[f"guide_{n}"] = ("IMAGE",)
            optional[f"frame_{n}"] = ("INT", {"default": frame, "min": 1})
            optional[f"strength_{n}"] = ("FLOAT", {"default": strength, "min": 0.0, "max": 1.0, "step": 0.05})
        return {
            "required": {
                "model_pack": (packs,),
                "video": ("VIDEO",),
                "reference": ("IMAGE",),
                "prompt": ("STRING", {"multiline": True, "default": ""}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 2**31 - 1, "control_after_generate": True}),
                "filename_prefix": ("STRING", {"default": "komfy/ltx25-layout"}),
            },
            "optional": optional,
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ()
    FUNCTION = "render"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/LTX MLX"

    def render(self, model_pack, video, reference, prompt, seed, filename_prefix,
               guide_1=None, frame_1=32, strength_1=1.0, guide_2=None, frame_2=72, strength_2=0.7,
               komfy_graph=None):
        if not prompt.strip():
            raise ValueError("The prompt is empty")
        w, h = video.get_dimensions()
        frames = int(video.get_frame_count())
        fps = float(video.get_frame_rate())
        if w <= 0 or h <= 0 or w % 64 or h % 64:
            raise ValueError(f"Layout size {w}x{h}: both dimensions must be multiples of 64")
        if frames < 9 or (frames - 1) % 8:
            raise ValueError(f"Layout has {frames} frames: export 8k + 1 frames (9, 17, ..., 129)")
        if not fps.is_integer() or fps <= 0:
            raise ValueError(f"Export the layout at a whole number of frames per second, got {fps:g}")
        guides = [(guide_1, frame_1, strength_1), (guide_2, frame_2, strength_2)]
        previous = None
        for image, frame, _ in guides:
            if image is None:
                continue
            if not 0 < frame < frames:
                raise ValueError(f"Guide frame {frame} must be between 1 and {frames - 1}")
            if previous is not None and frame - previous < kf.MIN_GAP:
                raise ValueError(f"Put the second guide at least {kf.MIN_GAP} frames after the first")
            previous = frame

        pack = _resolve_pack(model_pack)
        command = _layout_command(pack)

        _send_phase("prepare")
        env = _child_env()
        env["LTX2_LORA_MODE"] = "unfused"
        out_path, stem, subfolder, _ = _output_path(filename_prefix, w, h)
        with tempfile.TemporaryDirectory(prefix="komfy-layout-", dir=folder_paths.get_temp_directory()) as folder:
            raw = os.path.join(folder, "render.mp4")
            cmd = command + [
                "--video-conditioning", _video_source(video, folder), "1.0",
                "--image", _save_png(reference[0], folder, "reference.png"), "-1", "1.0", "guide",
                "--prompt", prompt, "-W", str(w), "-H", str(h), "--frames", str(frames),
                "--frame-rate", str(int(fps)), "--seed", str(seed), "--output", raw,
            ]
            for image, frame, strength in guides:
                if image is not None:
                    path = _save_png(image[0], folder, f"guide-{frame}.png")
                    cmd += ["--image", path, str(frame), f"{strength:g}", "guide"]
            print("[komfy-ltx-mlx] " + shlex.join(cmd))
            mm.unload_all_models()
            mm.soft_empty_cache()
            _run(cmd, env, folder, stages=2)
            if not os.path.isfile(raw):
                raise RuntimeError(f"ltx-2-mlx exited without writing {raw}")
            _send_phase("saving")
            _finalize(raw, out_path, komfy_graph, env)
            results = [{"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"}]
            return {"ui": {"images": results, "animated": (True,)}}


# --------------------------------------------------------------------------
# Genjutsu: replace a person in a clip
# --------------------------------------------------------------------------

NO_DETECTOR = "(no person detector found)"
TRANSCRIBE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "transcribe.py")
# Words already quoted in the prompt win over the transcript.
QUOTED_RE = re.compile(r'"[^"]{2,}"|“[^”]{2,}”|«[^»]{2,}»')
SET_SOURCE = "source"
SET_RESTYLE = "restyle"
SET_NEW = "new"
FRAME_PIXELS = 1024 * 1024


def _ffmpeg(env):
    ffmpeg = shutil.which("ffmpeg", path=env["PATH"])
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found: needed to read and write the clip")
    return ffmpeg


def _render_size(width, height, megapixels):
    """Render size closest to the source's ratio at that pixel budget. Every
    side is a multiple of 64: stage 1 runs at half resolution."""
    ratio = width / height
    w = _round_to(math.sqrt(megapixels * 1e6 * ratio), 64)
    return w, _round_to(w / ratio, 64)


def _read_frames(path, env, w, h, fps=None, start=0.0, count=None):
    """uint8 `[N, H, W, 3]` RGB frames, scaled to cover w x h and cropped.
    ffmpeg applies a phone clip's rotation, unlike the container's own size."""
    filters = ([f"fps={fps}"] if fps else []) + [
        f"scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos", f"crop={w}:{h}"]
    cmd = [_ffmpeg(env), "-v", "error", "-ss", f"{start:g}", "-i", path, "-map", "0:v:0",
           "-vf", ",".join(filters)]
    if count:
        cmd += ["-frames:v", str(count)]
    res = subprocess.run(cmd + ["-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, env=env)
    if res.returncode != 0:
        raise RuntimeError("Could not read the clip:\n" + res.stderr.decode("utf-8", "replace")[-800:])
    n = len(res.stdout) // (w * h * 3)
    return np.frombuffer(res.stdout, np.uint8, n * w * h * 3).reshape(n, h, w, 3)


def _write_frames(frames, path, env, fps, crf):
    """H.264 clip of RGB frames, tagged BT.709 so that no player guesses."""
    first = next(frames)
    h, w = first.shape[:2]
    with tempfile.TemporaryFile() as errors:
        proc = subprocess.Popen(
            [_ffmpeg(env), "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}",
             "-r", str(fps), "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv",
             "-c:v", "libx264", "-crf", str(crf), "-pix_fmt", "yuv420p", "-colorspace", "bt709",
             "-color_primaries", "bt709", "-color_trc", "bt709", path],
            stdin=subprocess.PIPE, stderr=errors, env=env)
        try:
            proc.stdin.write(first.tobytes())
            for frame in frames:
                proc.stdin.write(frame.tobytes())
            proc.stdin.close()
        except BrokenPipeError:
            pass
        except BaseException:
            proc.kill()
            proc.wait()
            raise
        if proc.wait() != 0:
            errors.seek(0)
            raise RuntimeError("Could not write the clip:\n" + errors.read().decode("utf-8", "replace")[-800:])


def _extract_audio(path, start, seconds, folder, env):
    """The soundtrack under the frames used, or None for a silent clip."""
    out = os.path.join(folder, "source.wav")
    res = subprocess.run(
        [_ffmpeg(env), "-y", "-v", "error", "-ss", f"{start:g}", "-i", path, "-t", f"{seconds:.3f}",
         "-map", "0:a:0", "-ar", "48000", out], capture_output=True, env=env)
    if res.returncode != 0 or not os.path.isfile(out) or os.path.getsize(out) < 1000:
        return None
    return out


def _whisper():
    """(python, model folder) of the Whisper the voice nodes use, checked."""
    root = os.environ.get("KOMFY_VOXCPM_DIR", os.path.join(HOME, "Documents", "voxcpm"))
    python, model = os.path.join(root, ".venv", "bin", "python"), os.path.join(root, "asr")
    if not os.access(python, os.X_OK) or not os.path.isfile(os.path.join(model, "model.bin")):
        raise RuntimeError(f"Transcription needs Whisper in {root} (see the komfy-voxcpm README). "
                           "Turn it off to go on")
    return python, model


def _transcribe(audio, folder, env):
    """The words of a WAV file, empty when nobody speaks."""
    python, model = _whisper()
    res = subprocess.run([python, TRANSCRIBE, model, audio], capture_output=True, text=True, env=env, cwd=folder)
    if res.returncode != 0:
        raise RuntimeError("Transcription failed:\n" + res.stderr[-800:])
    heard = json.loads(res.stdout.strip().splitlines()[-1])
    print(f"[komfy-ltx-mlx] transcript ({heard['language']}): {heard['text']}")
    return heard["text"]


def _with_speech(prompt, speech):
    """The prompt with the words of the source, so that the lips follow them."""
    if not speech or QUOTED_RE.search(prompt):
        return prompt
    words = speech.replace('"', "'")
    return f'{prompt.rstrip()} The words spoken, with clear lip movements: "{words}"'


def _detectors():
    folder = os.path.join(folder_paths.models_dir, "ultralytics", "segm")
    names = sorted(os.listdir(folder)) if os.path.isdir(folder) else []
    return [n for n in names if "person" in n.lower() and n.endswith(".pt")]


def _people_masks(detector, frames):
    """Masks of the people of every frame, with progress and interruption."""
    bar = comfy.utils.ProgressBar(len(frames))
    found = []
    for frame in frames:
        if mm.processing_interrupted():
            raise mm.InterruptProcessingException()
        found.append(detector(frame))
        bar.update_absolute(len(found), len(frames))
    return found


def _detector(name):
    path = os.path.join(folder_paths.models_dir, "ultralytics", "segm", name)
    if name not in _detectors():
        raise RuntimeError(f"Person detector missing: {path}")
    return people.Detector(path)


class KomfyGenjutsuSource:
    """Cuts and sizes the clip for LTX, and follows the person to replace."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO",),
            "person": ([people.EVERYONE, "1", "2", "3"], {
                "tooltip": "Counted from the left on the first frame used"}),
            "start": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.1}),
            "duration": ("FLOAT", {"default": 5.0, "min": 0.5, "max": 10.0, "step": 0.1}),
            "megapixels": ("FLOAT", {"default": 0.4, "min": 0.2, "max": 1.0, "step": 0.05}),
            "frame_rate": ("INT", {"default": 24, "min": 8, "max": 30}),
            "detector": (_detectors() or [NO_DETECTOR],),
            "transcribe": ("BOOLEAN", {
                "default": True, "tooltip": "Whisper reads the words said in the clip into the video prompt"}),
        }}

    RETURN_TYPES = ("GENJUTSU_SHOT", "IMAGE", "IMAGE", "INT", "INT")
    RETURN_NAMES = ("shot", "frames", "first_frame", "width", "height")
    FUNCTION = "prepare"
    CATEGORY = "Komfy/LTX MLX"

    def prepare(self, video, person, start, duration, megapixels, frame_rate, detector, transcribe):
        _send_phase("prepare")
        if transcribe:
            _whisper()
        import torch

        env = _child_env()
        with tempfile.TemporaryDirectory(prefix="komfy-genjutsu-", dir=folder_paths.get_temp_directory()) as folder:
            path = _video_source(video, folder)
            png = os.path.join(folder, "size.png")
            if not _extract_frame(path, 0, png, env):
                raise RuntimeError("Could not read the clip's first frame")
            with Image.open(png) as img:
                w, h = _render_size(*img.size, megapixels)
            frames = _read_frames(path, env, w, h, frame_rate, start, _frames_for(duration, frame_rate))
            if len(frames) < 9:
                raise ValueError(f"The clip has {len(frames)} frames after {start:g} s: at least 9 are needed")
            frames = frames[:8 * ((len(frames) - 1) // 8) + 1]
            track = _extract_audio(path, start, len(frames) / frame_rate, folder, env)
            speech = _transcribe(track, folder, env) if transcribe and track else ""
            audio = None
            if track:
                with open(track, "rb") as f:
                    audio = f.read()

        found = _people_masks(_detector(detector), frames)
        if not found[0]:
            raise ValueError("Nobody large enough on the first frame: start the clip later")
        everyone = people.follow(found, people.EVERYONE, (h, w))
        chosen = people.follow(found, person, (h, w))
        shot = {"frames": frames, "person": chosen, "others": everyone & ~chosen, "alone": person,
                "fps": frame_rate, "audio": audio, "speech": speech, "detector": detector}
        images = torch.from_numpy(frames.astype(np.float32) / 255.0)
        return (shot, images, images[:1], w, h)


class KomfyClipFrame:
    """The image KomfyGenjutsuSource starts from, whole and up to 1 MP, to be
    edited by hand. Same seek and same resampling: it is the very same frame."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO",),
            "start": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.1}),
            "frame_rate": ("INT", {"default": 24, "min": 8, "max": 30}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "extract"
    CATEGORY = "Komfy/LTX MLX"

    @classmethod
    def IS_CHANGED(cls, **_):
        """Always run: from the cache, ComfyUI would name the file saved the
        first time, which may have been moved or deleted since."""
        return float("nan")

    def extract(self, video, start, frame_rate):
        import torch

        env = _child_env()
        # An image edit costs its pixels: a 4K frame would not fit.
        fit = f"min(1,sqrt({FRAME_PIXELS}/(iw*ih)))"
        with tempfile.TemporaryDirectory(prefix="komfy-frame-", dir=folder_paths.get_temp_directory()) as folder:
            png = os.path.join(folder, "frame.png")
            res = subprocess.run(
                [_ffmpeg(env), "-v", "error", "-ss", f"{start:g}", "-i", _video_source(video, folder),
                 "-map", "0:v:0", "-vf", f"fps={frame_rate},scale='trunc(iw*{fit})':'trunc(ih*{fit})':flags=lanczos",
                 "-frames:v", "1", png], capture_output=True, text=True, env=env)
            if res.returncode != 0:
                raise RuntimeError("Could not read the clip:\n" + res.stderr[-800:])
            if not os.path.isfile(png):
                raise ValueError(f"The clip has no image at {start:g} s")
            with Image.open(png) as img:
                frame = np.asarray(img.convert("RGB"), np.float32) / 255.0
        return (torch.from_numpy(frame[None]),)


class KomfyGenjutsuMLX:
    """Films the reference still with the movements of the source clip.

    The clip's depth drives Layout to Render on both stages, the still being
    the clip's first frame with its person already replaced. The set is then
    the source's own pixels (`source`), what the render drew over the full
    depth (`restyle`), or a place the depth says nothing about (`new`: only
    the people are left in it).
    """

    @classmethod
    def INPUT_TYPES(cls):
        packs = list(_discover_packs()) or [NO_PACK]
        loras = [NO_LORA] + folder_paths.get_filename_list("loras")
        return {
            "required": {
                "model_pack": (packs,),
                "shot": ("GENJUTSU_SHOT",),
                "depth": ("IMAGE",),
                "reference": ("IMAGE",),
                "prompt": ("STRING", {"multiline": True, "default": ""}),
                "background": ([SET_RESTYLE, SET_SOURCE, SET_NEW],),
                "source_audio": ("BOOLEAN", {
                    "default": True, "tooltip": "Keep the source's sound, the lips following it"}),
                "lora_name": (loras, {"tooltip": "Character LoRA (LTX 2.5)"}),
                "lora_strength": ("FLOAT", {"default": 1.0, "min": -2.0, "max": 2.0, "step": 0.05}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 2**31 - 1, "control_after_generate": True}),
                "filename_prefix": ("STRING", {"default": "komfy/genjutsu"}),
            },
            "optional": {"extra_loras": ("STRING", {"default": ""})},
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ()
    FUNCTION = "render"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/LTX MLX"

    def render(self, model_pack, shot, depth, reference, prompt, background, source_audio,
               lora_name, lora_strength, seed, filename_prefix, extra_loras="", komfy_graph=None):
        if not prompt.strip():
            raise ValueError("The prompt is empty")
        prompt = _with_speech(prompt, shot["speech"])
        frames, fps = shot["frames"], shot["fps"]
        count, h, w = frames.shape[:3]
        if len(depth) != count:
            raise ValueError(f"The depth has {len(depth)} frames, the clip {count}")
        loras = _resolve_loras(lora_name, lora_strength, extra_loras)
        command = _layout_command(_resolve_pack(model_pack))

        _send_phase("prepare")
        env = _child_env()
        env["LTX2_LORA_MODE"] = "unfused"
        out_path, stem, subfolder, full_folder = _output_path(filename_prefix, w, h)
        with tempfile.TemporaryDirectory(prefix="komfy-genjutsu-", dir=folder_paths.get_temp_directory()) as folder:
            layout = os.path.join(folder, "depth.mp4")
            subjects = shot["person"] | shot["others"] if background == SET_NEW else None
            _write_frames(_depth_frames(depth, w, h, subjects), layout, env, fps, crf=10)
            raw = os.path.join(folder, "render.mp4")
            track = None
            if source_audio and shot["audio"]:
                track = os.path.join(folder, "source.wav")
                with open(track, "wb") as f:
                    f.write(shot["audio"])
                command = _driven_by(command, track, count / fps, folder, env)
            cmd = command + [arg for path, strength in loras for arg in ("--lora", path, f"{strength:g}")]
            cmd += [
                "--video-conditioning", layout, "1.0",
                "--image", _save_png(reference[0], folder, "reference.png"), "-1", "1.0", "guide",
                "--prompt", prompt, "-W", str(w), "-H", str(h), "--frames", str(count),
                "--frame-rate", str(fps), "--seed", str(seed), "--output", raw,
            ]
            print("[komfy-ltx-mlx] " + shlex.join(cmd))
            mm.unload_all_models()
            mm.soft_empty_cache()
            _run(cmd, env, folder, stages=2)
            if not os.path.isfile(raw):
                raise RuntimeError(f"ltx-2-mlx exited without writing {raw}")

            _send_phase("saving")
            picture = raw
            if background == SET_SOURCE:
                try:
                    picture = self._over_source(shot, raw, folder, env)
                except mm.InterruptProcessingException:
                    raise
                except Exception as exc:
                    # The render took a quarter of an hour: keep it.
                    kept = os.path.join(full_folder, stem + "render.mp4")
                    _finalize(raw, kept, komfy_graph, env)
                    raise RuntimeError(f"Set not put back. Render saved as {kept}: {exc}") from exc
            if track is None and picture != raw:
                track = raw  # the sound LTX made
            _finalize(picture, out_path, komfy_graph, env, audio_from=track, encode_audio=track is not None)
        results = [{"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"}]
        return {"ui": {"images": results, "animated": (True,)}}

    def _over_source(self, shot, raw, folder, env):
        frames = shot["frames"]
        count, h, w = frames.shape[:3]
        render = _read_frames(raw, env, w, h)
        if len(render) != count:
            raise RuntimeError(f"{len(render)} frames rendered for {count}")
        found = _people_masks(_detector(shot["detector"]), render)
        if shot["alone"] == people.EVERYONE:
            standing = people.follow(found, people.EVERYONE, (h, w))
        else:
            standing = np.stack([people.same_place(m, p) for m, p in zip(found, shot["person"])])
        out = os.path.join(folder, "over-source.mp4")
        _write_frames(people.restore_set(frames, render, shot["person"], shot["others"], standing),
                      out, env, shot["fps"], crf=14)
        return out


def _depth_frames(depth, w, h, subjects=None):
    """The depth maps at the render's size; `subjects` keeps only the people,
    everything else at the far end."""
    for n in range(len(depth)):
        frame = tensor_to_uint8(depth[n:n + 1])
        if frame.shape[:2] != (h, w):
            frame = np.asarray(Image.fromarray(frame).resize((w, h), Image.BILINEAR))
        if subjects is not None:
            soft = Image.fromarray(subjects[n].astype(np.uint8) * 255).filter(ImageFilter.GaussianBlur(1.5))
            frame = (frame * (np.asarray(soft, np.float32)[..., None] / 255.0)).astype(np.uint8)
        yield frame


class KomfyLTX25UpscaleMLX:
    """x2 upscale of an LTX clip (pixels, motion and mouth kept frame for
    frame), with an optional identity LoRA, through ltx-2-mlx ic-lora.

    Recipe validated on 2026-11-21: one stage at twice the source size with
    the Pixel-Spatial-Upscaler x2 IC-LoRA at 1.0 and the source as
    `--video-conditioning` at 1.0. A character LoRA on top sharpens the face
    toward the character (1.0 a clear gain, 1.2 to 1.5 marginal); the mouth
    shapes stay those of the source, so a lip-synced take stays in sync. The
    source's audio is muxed back without re-encoding. About 38 min for 4.4 s
    at 1024x1536 on an M3 Max with free memory.

    Also returns the upscaled clip as VIDEO, so a multi-character graph can
    chain one upscale per character LoRA into KomfyFaceComposite.
    """

    @classmethod
    def INPUT_TYPES(cls):
        packs = list(_discover_packs().keys()) or [NO_PACK]
        loras = [NO_LORA] + folder_paths.get_filename_list("loras")
        return {
            "required": {
                "model_pack": (packs, {"tooltip": "ltx-2-mlx model pack (LTX 2.5)"}),
                "video": ("VIDEO", {"tooltip": "The clip to upscale (an LTX output: 8k + 1 frames)"}),
                "prompt": ("STRING", {
                    "multiline": True, "default": "",
                    "tooltip": "Describe the clip, ideally the prompt it was made with",
                }),
                "lora_name": (loras, {"tooltip": "Identity LoRA (e.g. the character LoRA of the source take)"}),
                "lora_strength": ("FLOAT", {"default": 1.0, "min": -2.0, "max": 2.0, "step": 0.05}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 2**31 - 1, "control_after_generate": True}),
                "low_ram": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "Stream transformer blocks from disk: lower peak memory, slower",
                }),
                "filename_prefix": ("STRING", {"default": "komfy/ltx25-upscale"}),
            },
            "optional": {
                # A path under models/loras, not a list (same reason as the
                # Ingredients LoRA: a combo would reject every render when it
                # is missing). The default is found by name.
                "upscaler_lora": ("STRING", {"default": _default_lora(loras, UPSCALE_LORA_HINT, "2.5")}),
                "upscaler_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 2.0, "step": 0.05}),
            },
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "upscale"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/LTX MLX"

    def upscale(self, model_pack, video, prompt, lora_name, lora_strength, seed, low_ram,
                filename_prefix, upscaler_lora=None, upscaler_strength=1.0, komfy_graph=None):
        pack = _resolve_pack(model_pack)
        binary = _binary()
        if not prompt.strip():
            raise ValueError("The prompt is empty")
        if upscaler_lora is None:
            # Optional input left out of the graph (the Komfy workflow does):
            # look the IC-LoRA up by name, as the widget default does.
            upscaler_lora = _default_lora(folder_paths.get_filename_list("loras"), UPSCALE_LORA_HINT, "2.5")
        upscaler = folder_paths.get_full_path("loras", upscaler_lora.strip()) \
            if upscaler_lora.strip() not in ("", NO_LORA) else None
        if not upscaler:
            raise RuntimeError(
                "Pixel-Spatial-Upscaler x2 IC-LoRA not found in models/loras "
                "(ltx-2.5-22b-ic-lora-pixel-spatial-upscaler-x2-1.0.safetensors, see the node README)")

        src_w, src_h = video.get_dimensions()
        fps = int(round(float(video.get_frame_rate())))
        count = int(video.get_frame_count())
        if count < 9:
            raise ValueError(f"The clip has {count} frames: at least 9 are needed")
        # LTX clips already hold 8k + 1 frames; anything else is trimmed down.
        frames = 8 * ((count - 1) // 8) + 1
        w, h = _round_to(2 * src_w, 32), _round_to(2 * src_h, 32)
        out_path, stem, subfolder, _ = _output_path(filename_prefix, w, h)

        tmpdir = tempfile.mkdtemp(prefix="komfy-ltx-up-", dir=folder_paths.get_temp_directory())
        try:
            _send_phase("prepare")
            env = _child_env()
            source = _video_source(video, tmpdir)
            raw_out = os.path.join(tmpdir, "upscale.mp4")
            cmd = [
                binary, "ic-lora", "--single-stage",
                "--model", pack,
                "--prompt", prompt,
                "-W", str(w), "-H", str(h),
                "--frames", str(frames),
                "--frame-rate", str(fps),
                "--seed", str(seed),
                "--lora", upscaler, f"{upscaler_strength:g}",
            ]
            if lora_name != NO_LORA:
                lora_path = folder_paths.get_full_path("loras", lora_name)
                if not lora_path:
                    raise RuntimeError(f"LoRA '{lora_name}' not found in models/loras")
                cmd += ["--lora", lora_path, f"{lora_strength:g}"]
            cmd += ["--video-conditioning", source, "1.0", "--output", raw_out]
            if low_ram:
                cmd += ["--low-ram"]

            print("[komfy-ltx-mlx] " + shlex.join(cmd))
            mm.unload_all_models()
            mm.soft_empty_cache()
            _run(cmd, env, tmpdir, stages=1)
            if not os.path.isfile(raw_out):
                raise RuntimeError(f"ltx-2-mlx exited without writing {raw_out}")
            _send_phase("saving")
            _finalize(raw_out, out_path, komfy_graph, env, audio_from=source)
            results = [{"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"}]
            from comfy_api.input_impl import VideoFromFile

            return {"ui": {"images": results, "animated": (True,)}, "result": (VideoFromFile(out_path),)}
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)


def _run(cmd, env, cwd, stages=1):
    """Runs the CLI, its tqdm bars feeding ComfyUI's progress bar. Also
    reports the phases (_send_phase: one `denoising` per stage, out of
    `stages`)."""
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, cwd=cwd,
        start_new_session=True,
    )
    lines = queue.Queue()
    reader = threading.Thread(target=_read_stream, args=(proc.stdout, lines), daemon=True)
    reader.start()

    tail, done = [], False
    bar = {"pbar": None, "total": None, "n": -1}
    denoise = {"stage": 0, "total": None, "n": -1}

    def handle(line):
        m = TQDM_RE.search(line)
        if m:
            n, total = int(m.group(1)), int(m.group(2))
            if "Denoising" in line:
                if total != denoise["total"] or n < denoise["n"]:
                    denoise["stage"] += 1
                    _send_phase("denoising", denoise["stage"], max(stages, denoise["stage"]))
                denoise.update(total=total, n=n)
            if bar["pbar"] is None or total != bar["total"] or n < bar["n"]:
                bar.update(pbar=comfy.utils.ProgressBar(total), total=total, n=-1)
            if n != bar["n"]:
                bar["pbar"].update_absolute(n, total)
                bar["n"] = n
                print(f"[komfy-ltx-mlx] {line.strip()}")
            return
        phase = PHASE_RE.match(line.strip())
        if phase and _child_phase(phase.group(1)):
            _send_phase(_child_phase(phase.group(1)))
        print(f"[komfy-ltx-mlx] {line.rstrip()}")
        tail.append(line.rstrip())
        del tail[:-LOG_TAIL]

    try:
        while not done:
            if mm.processing_interrupted():
                _terminate(proc)
                raise mm.InterruptProcessingException()
            try:
                line = lines.get(timeout=0.25)
            except queue.Empty:
                continue
            if line is None:
                done = True
                continue
            handle(line)
        proc.wait()
    except BaseException:
        if proc.poll() is None:
            _terminate(proc)
        raise
    if proc.returncode != 0:
        raise RuntimeError(f"ltx-2-mlx failed (exit {proc.returncode}):\n" + "\n".join(tail[-25:]))


NODE_CLASS_MAPPINGS = {
    "KomfyLTX25MLX": KomfyLTX25MLX,
    "KomfyLTX25LayoutMLX": KomfyLTX25LayoutMLX,
    "KomfyGenjutsuSource": KomfyGenjutsuSource,
    "KomfyClipFrame": KomfyClipFrame,
    "KomfyGenjutsuMLX": KomfyGenjutsuMLX,
    "KomfyLTX25UpscaleMLX": KomfyLTX25UpscaleMLX,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "KomfyLTX25MLX": "LTX 2.5 (MLX) · Komfy",
    "KomfyLTX25LayoutMLX": "LTX 2.5 Layout to Render (MLX) · Komfy",
    "KomfyGenjutsuSource": "Genjutsu source · Komfy",
    "KomfyClipFrame": "Frame of a clip · Komfy",
    "KomfyGenjutsuMLX": "Genjutsu: replace a person (LTX 2.5, MLX) · Komfy",
    "KomfyLTX25UpscaleMLX": "LTX 2.5 video upscale x2 (MLX) · Komfy",
}
