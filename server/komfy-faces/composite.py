"""Face composite of aligned character clips (pure logic, no ComfyUI import).

Every clip is the same take upscaled with one character's LoRA: the frames
line up pixel for pixel, and each clip renders its own character best (a
character LoRA also drifts the other faces toward its character). The
composite keeps clip 1 as the base layer (background, bodies, hair) and
pastes, frame by frame, each character's face from that character's clip.

Pipeline, measured on 2026-11-28 (selfie duo, 1024x1536, 113 frames):

1. Faces are detected on clip 1 (RetinaFace, insightface buffalo_l), and
   each face gets one ArcFace embedding: the normalized sum of its crops in
   every clip, which separated the two faces better than clip 1 alone or each
   character's own clip (worst-frame margin 1.12 vs 0.92 and 1.05).
2. Detections are linked into tracks by box overlap. A character is picked
   per frame by recognition against its reference photo (Hungarian
   assignment), on scores averaged along the track over a few frames: one
   bad frame does not swap two faces, and recognition, not the track,
   decides after a crossing. Under the similarity threshold a face stays as
   in clip 1, unless the "closest" mode is on: then it still goes to the
   character it resembles clearly more than the others (cf. assign).
3. Short gaps (a profile, a hand over the face) are interpolated, longer
   ones get no mask (clip 1 shows through), and boxes are smoothed.
4. Masks are feathered ellipses on each face box (1.15 x 1.2, raised by 8 %
   of the box: face and hairline), painted far to near (smaller face first),
   then each face's core again: a face's own pixels always come from its own
   clip, and where two faces overlap the nearer one wins.
"""

from dataclasses import dataclass

import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

# Mask geometry, relative to the face box (validated on the selfie duo).
OUTER_X, OUTER_Y, OUTER_RAISE = 1.15, 1.2, 0.08
CORE_X, CORE_Y, CORE_RAISE = 1.1, 1.15, 0.05
# Faces smaller than this share of the frame height are ignored (too small
# for recognition, and a character's face is never that small in practice).
MIN_FACE = 0.02
DET_THRESH = 0.5
IOU_LINK = 0.3
# A track survives this many frames without a detection.
TRACK_GAP = 3
# Recognition scores are averaged over +/- this many frames of a track.
SCORE_WINDOW = 4
# Boxes are averaged over +/- this many frames (jitter).
BOX_WINDOW = 2
# Missing frames interpolated between two known boxes (or held at an end).
MAX_GAP = 12
# How a face is given to a character (cf. assign): only above the
# similarity threshold, or also below it when the face is clearly closer to
# one character than to the others.
ASSIGN_THRESHOLD = "threshold"
ASSIGN_CLOSEST = "closest"
ASSIGN_MODES = [ASSIGN_THRESHOLD, ASSIGN_CLOSEST]
# Closest mode: the lead a face needs over its second most similar character.
# A guess, to be measured on a real take whose faces stay under the threshold.
DEFAULT_MARGIN = 0.08
# Mask preview colours (BGR), one per character.
PREVIEW_COLORS = [(255, 200, 0), (200, 0, 255), (0, 220, 255)]
PREVIEW_ALPHA = 0.45


@dataclass
class Face:
    box: np.ndarray  # x0, y0, x1, y1
    kps: np.ndarray  # 5 x 2 landmarks
    scores: np.ndarray  # cosine similarity to each character's reference
    track: int = -1


class FaceEngine:
    """RetinaFace detection + ArcFace embeddings (insightface buffalo_l)."""

    def __init__(self, root):
        # Imported here: the node package must load without insightface.
        from insightface.app import FaceAnalysis
        from insightface.utils import face_align

        self._align = face_align
        app = FaceAnalysis(
            name="buffalo_l", root=root, providers=["CPUExecutionProvider"],
            allowed_modules=["detection", "recognition"],
        )
        app.prepare(ctx_id=-1, det_size=(640, 640), det_thresh=DET_THRESH)
        self.det = app.det_model
        self.rec = app.models["recognition"]

    def detect(self, bgr):
        """(boxes N x 4, kps N x 5 x 2), faces under MIN_FACE dropped.

        RetinaFace misses a face that fills most of the picture (measured on
        1024x1024 portraits: half of the faces at about 70 % of the height
        went undetected). When nothing is found, the picture is framed in a
        grey border half its size on each side and searched again, the
        coordinates brought back to the original."""
        boxes, kps = self._raw(bgr)
        if len(boxes) == 0:
            pad = max(bgr.shape[:2]) // 2
            framed = cv2.copyMakeBorder(bgr, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(127, 127, 127))
            boxes, kps = self._raw(framed)
            boxes, kps = boxes - pad, kps - pad
        keep = (boxes[:, 3] - boxes[:, 1]) >= MIN_FACE * bgr.shape[0]
        return boxes[keep], kps[keep]

    def _raw(self, bgr):
        boxes, kps = self.det.detect(bgr, max_num=0, metric="default")
        if boxes is None or len(boxes) == 0 or kps is None:
            return np.zeros((0, 4)), np.zeros((0, 5, 2))
        return boxes[:, :4].astype(np.float64), kps.astype(np.float64)

    def embed(self, bgr_list, kps):
        """Normalized sum of one face's ArcFace embeddings across images."""
        crops = [self._align.norm_crop(img, landmark=kps, image_size=112) for img in bgr_list]
        feats = self.rec.get_feat(crops).reshape(len(crops), -1)
        feats /= np.linalg.norm(feats, axis=1, keepdims=True)
        total = feats.sum(axis=0)
        return total / np.linalg.norm(total)

    def reference(self, bgr_images):
        """Embedding of the largest face of each picture, averaged. None when
        no picture shows a face."""
        embs = []
        for img in bgr_images:
            boxes, kps = self.detect(img)
            if len(boxes) == 0:
                continue
            areas = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
            embs.append(self.embed([img], kps[int(np.argmax(areas))]))
        if not embs:
            return None
        total = np.sum(embs, axis=0)
        return total / np.linalg.norm(total)


def _iou(a, b):
    x0, y0 = max(a[0], b[0]), max(a[1], b[1])
    x1, y1 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def link_tracks(frames):
    """Gives every Face a track id, linking detections of consecutive frames
    by box overlap (Hungarian on IoU)."""
    next_id = 0
    alive = {}  # track id -> (last box, last frame)
    for t, faces in enumerate(frames):
        ids = [tid for tid, (_, last) in alive.items() if t - last <= TRACK_GAP]
        if ids and faces:
            iou = np.array([[_iou(alive[tid][0], f.box) for f in faces] for tid in ids])
            rows, cols = linear_sum_assignment(-iou)
            for r, c in zip(rows, cols):
                if iou[r, c] >= IOU_LINK:
                    faces[c].track = ids[r]
        for f in faces:
            if f.track < 0:
                f.track, next_id = next_id, next_id + 1
            alive[f.track] = (f.box, t)


def lead(scores, c):
    """How much more a face resembles character `c` than any other character
    (its score for `c` minus its best score for another one)."""
    others = np.delete(scores, c)
    return float(scores[c] - others.max()) if others.size else float(scores[c])


def assign(frames, n_chars, min_similarity, mode=ASSIGN_THRESHOLD, margin=DEFAULT_MARGIN):
    """Per character, per frame: the box of its face, or None.

    Scores are first averaged along each track (+/- SCORE_WINDOW frames),
    then each frame's faces and characters are paired by the Hungarian
    method. A pair at or above `min_similarity` is kept. Under it:

    - "threshold" mode leaves the pair out (clip 1 shows through);
    - "closest" mode keeps it when the face is clearly closer to that
      character than to any other: by at least `margin`, either on those
      averaged scores or on the scores averaged over the whole track (a face
      recognized front on keeps its character in profile). A stranger looks
      about as unlike every reference, so it does not get the lead.

    Returns (boxes, similarities of the kept pairs, number of pairs kept by
    lead under the threshold), each indexed by character."""
    by_track = {}
    for t, faces in enumerate(frames):
        for f in faces:
            by_track.setdefault(f.track, []).append((t, f))
    smoothed = {}
    whole = {}
    for track, items in by_track.items():
        times = np.array([t for t, _ in items])
        scores = np.array([f.scores for _, f in items])
        whole[track] = scores.mean(axis=0)
        for t, f in items:
            near = np.abs(times - t) <= SCORE_WINDOW
            smoothed[id(f)] = scores[near].mean(axis=0)

    boxes = [[None] * len(frames) for _ in range(n_chars)]
    sims = [[] for _ in range(n_chars)]
    by_lead = [0] * n_chars
    for t, faces in enumerate(frames):
        if not faces:
            continue
        score = np.array([smoothed[id(f)] for f in faces])  # faces x chars
        rows, cols = linear_sum_assignment(-score)
        for r, c in zip(rows, cols):
            if score[r, c] < min_similarity:
                if mode != ASSIGN_CLOSEST:
                    continue
                ahead = max(lead(score[r], c), lead(whole[faces[r].track], c))
                if ahead < margin:
                    continue
                by_lead[c] += 1
            boxes[c][t] = faces[r].box.copy()
            sims[c].append(float(faces[r].scores[c]))
    return boxes, sims, by_lead


def fill_and_smooth(seq):
    """Interpolates gaps of at most MAX_GAP frames (holds the nearest box at
    the clip's ends), then averages boxes over +/- BOX_WINDOW frames inside
    each run. Returns (boxes, number of filled frames)."""
    n = len(seq)
    known = [t for t, b in enumerate(seq) if b is not None]
    out = list(seq)
    filled = 0
    if not known:
        return out, 0
    for t in range(n):
        if out[t] is not None:
            continue
        prev = max((k for k in known if k < t), default=None)
        nxt = min((k for k in known if k > t), default=None)
        if prev is not None and nxt is not None and nxt - prev - 1 <= MAX_GAP:
            a = (t - prev) / (nxt - prev)
            out[t] = seq[prev] * (1 - a) + seq[nxt] * a
        elif prev is None and nxt is not None and nxt - t <= MAX_GAP:
            out[t] = seq[nxt].copy()
        elif nxt is None and prev is not None and t - prev <= MAX_GAP:
            out[t] = seq[prev].copy()
        else:
            continue
        filled += 1
    smooth = list(out)
    for t in range(n):
        if out[t] is None:
            continue
        lo, hi = t, t
        while lo > max(0, t - BOX_WINDOW) and out[lo - 1] is not None:
            lo -= 1
        while hi < min(n - 1, t + BOX_WINDOW) and out[hi + 1] is not None:
            hi += 1
        smooth[t] = np.mean([out[k] for k in range(lo, hi + 1)], axis=0)
    return smooth, filled


def _ellipse_mask(box, sx, sy, raise_, sigma, shape):
    """Feathered ellipse on a face box: (mask, y0, y1, x0, x1) of its region
    of interest, or None when it falls outside the frame."""
    h_img, w_img = shape
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2 - raise_ * h
    ax, ay = w / 2 * sx, h / 2 * sy
    pad = 3 * sigma + 2
    rx0, ry0 = int(max(0, np.floor(cx - ax - pad))), int(max(0, np.floor(cy - ay - pad)))
    rx1, ry1 = int(min(w_img, np.ceil(cx + ax + pad))), int(min(h_img, np.ceil(cy + ay + pad)))
    if rx1 <= rx0 or ry1 <= ry0:
        return None
    mask = np.zeros((ry1 - ry0, rx1 - rx0), np.float32)
    shift = 4  # sub-pixel precision of cv2.ellipse
    cv2.ellipse(
        mask, (int(round((cx - rx0) * 16)), int(round((cy - ry0) * 16))),
        (max(1, int(round(ax * 16))), max(1, int(round(ay * 16)))),
        0, 0, 360, 1.0, -1, cv2.LINE_AA, shift,
    )
    if sigma > 0:
        mask = cv2.GaussianBlur(mask, (0, 0), sigma)
    return mask, ry0, ry1, rx0, rx1


def compose(frames, boxes_t, mask_scale, feather, contributions=None):
    """One output frame. `frames[i]` is character i's clip (frame 0 = base),
    `boxes_t[i]` its face box or None, `feather` the blur sigma as a share
    of the face height. With `contributions` (one H x W float array per
    character), each character's final weight is accumulated there for the
    mask preview."""
    out = frames[0].astype(np.float32)
    shape = out.shape[:2]
    layers = sorted(
        (i for i, b in enumerate(boxes_t) if b is not None),
        key=lambda i: boxes_t[i][3] - boxes_t[i][1],
    )
    core = min(1.0, mask_scale)
    passes = (
        (OUTER_X * mask_scale, OUTER_Y * mask_scale, OUTER_RAISE, 1.0),
        (CORE_X * core, CORE_Y * core, CORE_RAISE, 0.8),
    )
    for sx, sy, raise_, blur in passes:
        for i in layers:
            box = boxes_t[i]
            sigma = max(1.0, feather * blur * (box[3] - box[1]))
            roi = _ellipse_mask(box, sx, sy, raise_, sigma, shape)
            if roi is None:
                continue
            m, y0, y1, x0, x1 = roi
            src = frames[i][y0:y1, x0:x1].astype(np.float32)
            dst = out[y0:y1, x0:x1]
            dst += (src - dst) * m[..., None]
            if contributions is not None:
                for c in contributions:
                    c[y0:y1, x0:x1] *= 1 - m
                contributions[i][y0:y1, x0:x1] += m
    return np.clip(out + 0.5, 0, 255).astype(np.uint8)


def preview(frame, contributions):
    """The composite with each character's share tinted in its colour."""
    out = frame.astype(np.float32)
    for i, c in enumerate(contributions):
        color = np.array(PREVIEW_COLORS[i % len(PREVIEW_COLORS)], np.float32)
        w = (c * PREVIEW_ALPHA)[..., None]
        out = out * (1 - w) + color * w
    return np.clip(out + 0.5, 0, 255).astype(np.uint8)
