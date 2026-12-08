# komfy-pyav-quiet

ComfyUI custom node pack with no nodes. It keeps PyAV from relaying
FFmpeg's log messages to Python, which can freeze ComfyUI for good while it
decodes a video.

## The freeze

Importing `torchvision.io` calls `av.logging.set_level(av.logging.ERROR)`.
From then on, every FFmpeg error message goes through a callback that takes
Python's GIL. FFmpeg's frame-threaded decoders log from their own threads
(HEVC runs 16 of them on an M3 Max).

When ComfyUI's worker thread frees a decoder, it waits for those threads
while it holds the GIL. If one of them is logging an error at that moment,
it waits for the GIL. Neither side moves again:

- the ComfyUI process stays alive and keeps port 8188,
- every HTTP request is reset, the app sees the server as offline,
- CPU is at 0 %, memory is fine, nothing shows in the log.

It was seen loading a 15 s HEVC export from CapCut for an upscale. H.264
files (the LTX outputs) decode with far fewer threads, which is why they
rarely trigger it. The attention mode plays no part.

## The fix

PyAV's default callback never touches Python. At load time this pack puts
it back and replaces `av.logging.set_level` so that a pack imported later
cannot install the GIL-taking callback again.

Trade-off: FFmpeg's messages no longer reach Python's logging, so some
PyAV exceptions carry less detail. To debug a decode error, start ComfyUI
with `KOMFY_PYAV_LOGS=1`: the pack then leaves PyAV alone.

If ComfyUI is already frozen, the supervisor reports it as `frozen` and the
app offers a forced restart (Settings, Server power).

## Install

```bash
ln -s "$PWD/server/komfy-pyav-quiet" ~/Documents/ComfyUI/custom_nodes/komfy-pyav-quiet
```

Then restart ComfyUI. The log shows
`[komfy-pyav-quiet] PyAV log relay off` once it is active.
