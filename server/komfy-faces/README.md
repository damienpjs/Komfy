# komfy-faces

ComfyUI custom node that merges the faces of a take with several
characters, each face taken from the upscale pass made with that
character's LoRA. Komfy uses it in **Upscale a video ▸ Duo**
(both upscales and the merge in one run) and **Upscale a video ▸ Faces
only** (the merge alone, on passes already made).

## Why one pass per character

`ltx-2-mlx` fuses every LoRA into the model weights, so two character LoRAs
in one pass pull every face toward both characters. One LoRA per pass keeps
its own character and damages the others. Measured on 2026-11-28 on a
113-frame selfie of two characters, upscaled x2 to 1024×1536 (ArcFace
similarity to the start image, higher is closer):

| Clip | Character 1 | Character 2 |
|---|---|---|
| Upscale with character 1's LoRA | **0.863** | 0.472 |
| Upscale with character 2's LoRA | 0.749 | **0.727** |
| Composite (this node) | 0.862 | 0.719 |

Character 2's LoRA gave character 1 her blue eyes. The composite keeps each
character's best face, with no visible seam.

## The method

1. **The take**: one low-resolution take with every character (first and
   last image, voice). No identity LoRA is needed there.
2. **One x2 upscale per character**: `KomfyLTX25UpscaleMLX` with that
   character's LoRA at 1.5, the same prompt and seed. The video
   conditioning keeps the passes aligned pixel for pixel: same motion, same
   mouth, same framing. About 40 min each for 4.7 s on an M3 Max.
3. **The composite** (`KomfyFaceComposite`, about a minute):
   - Faces are detected on clip 1 (RetinaFace, insightface `buffalo_l`).
     Each face gets one ArcFace embedding, the normalized sum of its crops
     in every clip: on the selfie it separated the two faces better than
     clip 1 alone or each character's own clip (worst-frame margin 1.12
     against 0.92 and 1.05).
   - Detections are linked into tracks by box overlap. Each frame, faces
     and characters are paired by the Hungarian method on recognition
     scores averaged along the track over ±4 frames. Recognition decides,
     not the track, so two faces that cross do not swap as long as both
     stay readable.
   - Under `min_similarity`, the `threshold` mode leaves a face as in clip
     1. The `closest` mode still gives it to a character when the face
     leads its second most similar character by `margin`, on the scores
     averaged over ±4 frames or over the whole track: a face recognized
     front on keeps its character in profile, and reference photos that
     only weakly match the take still sort the faces. A stranger looks
     about as unlike every reference, so it gets no lead. The log counts
     the frames given this way.
   - A character missing for up to 12 frames (a profile, a hand) gets an
     interpolated box. Past that, no mask: clip 1 shows through. Boxes are
     averaged over ±2 frames against jitter.
   - Masks are ellipses on the face box, 1.15 × 1.2 and raised by 8 % of
     its height (face and hairline), feathered by 2 % of the face height.
     They are painted far to near (smaller face first), then each face's
     core (1.1 × 1.15) once more: a face's own pixels always come from its
     own clip, and where two faces overlap, the nearer one wins.
   - Clip 1 is the base layer: background, bodies, hair beyond the mask,
     and any face that matches no reference. The result is encoded with
     libx264 (CRF 14), clip 1's audio copied, the API graph in the mp4
     `prompt` tag like every Komfy render.

The same merge works by hand in any compositing editor: clip 2 over clip 1,
an elliptical mask tracked on character 2's face (face and hairline),
feathered by about 2 % of the face height, and the face nearest the camera
kept on top wherever the two masks touch.

## Inputs

| Input | Notes |
|---|---|
| `video_1` / `reference_1` | Character 1's pass (also the base layer) and a photo of its face |
| `video_2` / `reference_2` | Character 2's pass and a photo of its face |
| `video_3` / `reference_3` | Optional third character (the app offers two) |
| `mask_scale` | Size of the pasted area around each face (1 = face and hairline) |
| `feather` | Edge softness in % of the face height (2) |
| `min_similarity` | A face at least this similar to a reference gets that character (0.3; strangers score about 0.2) |
| `assignment` | Under the threshold: `threshold` leaves the face as in clip 1, `closest` still gives it to the character it resembles clearly more than the others (optional, `threshold` by default) |
| `margin` | `closest` only: the lead a face under the threshold needs over its second most similar character, on scores averaged over a few frames or over its whole track (0.08, a first guess) |
| `save_masks` | Also writes `…_masks.mp4`, each character's area tinted, to check who got which face |

Reference photos: a sharp, front-facing face; when a photo shows several
faces, the largest one is used. A tight close-up works too: RetinaFace
misses a face that fills most of the picture, so when nothing is found the
picture is searched again inside a grey border. A batch of photos is averaged. They only
tell the characters apart: nothing is pasted from them. The clips must
share their size and frame count (passes of the same take). The node stops
with an error otherwise, when two references show the same face, or when a
character is recognized on no frame; the passes are kept either way, so
Faces only can redo the merge without them being upscaled again.

## Install

```bash
ln -s "<repo>/server/komfy-faces" <comfy-data-dir>/custom_nodes/komfy-faces
```

Then restart ComfyUI. Needs, in ComfyUI's Python, `insightface`,
`onnxruntime` and OpenCV (installed with ReActor, otherwise
`pip install insightface onnxruntime opencv-python-headless`; scipy comes
with ComfyUI), plus the
`buffalo_l` models, `det_10g.onnx` and `w600k_r50.onnx`, in
`models/insightface/models/buffalo_l`. When one of them is missing, the
node is not registered (the reason is printed in ComfyUI's log) and Komfy
flags both workflows as missing it, before any upscale runs; insightface
never gets to download anything. It runs on the CPU and leaves ComfyUI's
loaded models alone. insightface releases its pretrained models for
non-commercial research use.
