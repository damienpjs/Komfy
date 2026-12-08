"""Komfy: keeps PyAV's FFmpeg log relay off (ComfyUI custom node, no nodes).

Why: `torchvision.io` calls `av.logging.set_level(av.logging.ERROR)` when it
is imported, which swaps FFmpeg's log callback for one that takes the GIL.
FFmpeg's frame-threaded decoders (HEVC uses 16 threads on an M3 Max) log
from their own threads. When the worker thread frees a decoder, it waits for
those threads while holding the GIL; a decoder thread that is logging an
error at that moment waits for the GIL in turn. Neither moves again: the
process stays alive, holds port 8188, and answers nothing. Seen on
2026-12-08 loading a 15 s HEVC export from CapCut (sampled stacks: the
worker in `Stream.__dealloc__`, decoder threads in
`av.logging.log_callback` → `PyGILState_Ensure`).

PyAV's default callback (`nolog_callback`) never touches Python, so it
cannot deadlock. This pack restores it at load time and turns any later
`set_level(<int>)` into `set_level(None)`, since a pack imported after this
one may import torchvision again.

Trade-off: FFmpeg messages no longer reach Python's logging, so some PyAV
exceptions lose their detail text. Set KOMFY_PYAV_LOGS=1 before starting
ComfyUI to keep PyAV's behaviour (for debugging a decode error).

Install: symlink this folder into custom_nodes/, then restart ComfyUI.
"""

import logging
import os

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

_log = logging.getLogger("komfy.pyav_quiet")


def install(avlog):
    """Silences `avlog` (the `av.logging` module) and guards it against
    later `set_level` calls. Idempotent. Returns True when it changed it."""
    if getattr(avlog.set_level, "_komfy_quiet", False):
        return False
    original = avlog.set_level

    def set_level(level):
        # Any level other than None installs the GIL-taking callback.
        original(None)

    set_level._komfy_quiet = True
    set_level._komfy_original = original
    set_level.__doc__ = original.__doc__
    avlog.set_level = set_level
    original(None)
    return True


def _install_on_load():
    if os.environ.get("KOMFY_PYAV_LOGS") == "1":
        _log.info("[komfy-pyav-quiet] KOMFY_PYAV_LOGS=1: PyAV logging left as is")
        return
    try:
        import av.logging as avlog
    except ImportError:
        return  # no PyAV in this venv: nothing can deadlock
    if install(avlog):
        _log.info("[komfy-pyav-quiet] PyAV log relay off (avoids the decoder/GIL deadlock)")


_install_on_load()
