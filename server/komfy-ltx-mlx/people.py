"""Person masks of the Genjutsu workflow: detect, follow, put the set back.

The detector is the YOLO person segmentation model Komfy's detect and replace
workflow already uses (one mask per person). It runs on the CPU, about 0.1 s
per frame at 576x1024 on an M3 Max, so it takes no GPU memory from the render.

Everything but `Detector` is plain numpy and scipy, on `[H, W]` boolean masks
and uint8 RGB frames.
"""

import os

import numpy as np
from scipy.ndimage import gaussian_filter, maximum_filter, median_filter
from scipy.optimize import linear_sum_assignment

EVERYONE = "everyone"
# Smaller people are passers-by of the set, not characters.
MIN_AREA = 0.02
# Below this overlap with the previous frame, a detection is someone else.
MIN_IOU = 0.2
# Frames a followed person may go undetected before the mask is dropped.
HOLD = 12
# The mask grows by GROW pixels to take in hair, hands and what they hold (the
# detector leaves a phone out), its edge is feathered over FEATHER, and the
# tones are compared on a RING around. Measured at 576x1024: wider
# than 12, or a longer feather, shows more of the shadows the render redrew.
GROW = 12
FEATHER = 6
RING = 12


class Detector:
    def __init__(self, path):
        # ultralytics sets OMP_NUM_THREADS to 1 for the whole process on
        # import, which every child ComfyUI starts later would inherit.
        threads = os.environ.get("OMP_NUM_THREADS")
        from ultralytics import YOLO

        if threads is None:
            os.environ.pop("OMP_NUM_THREADS", None)
        else:
            os.environ["OMP_NUM_THREADS"] = threads
        self.model = YOLO(path)

    def __call__(self, frame):
        """The masks of the people large enough in one RGB frame."""
        found = self.model.predict(np.ascontiguousarray(frame[..., ::-1]), retina_masks=True,
                                   conf=0.35, device="cpu", verbose=False)[0]
        if found.masks is None:
            return []
        masks = [m.cpu().numpy() > 0.5 for m in found.masks.data]
        return [m for m in masks if m.mean() >= MIN_AREA]


def iou(a, b):
    union = np.count_nonzero(a | b)
    return np.count_nonzero(a & b) / union if union else 0.0


def union(masks, shape):
    out = np.zeros(shape, bool)
    for m in masks:
        out |= m
    return out


def _center_x(mask):
    return np.nonzero(mask)[1].mean()


def follow(found, which, shape):
    """`[N, H, W]` mask of the chosen person over the clip.

    `found` holds the masks of each frame. `which` is EVERYONE, or the rank of
    a person counted from the left on the first frame ("1", "2"...). Everyone
    present on the first frame is followed together, so two people crossing do
    not swap: a detection goes to the person it overlaps most.
    """
    if which == EVERYONE:
        return np.stack([union(masks, shape) for masks in found])
    rank = int(which) - 1
    last = sorted(found[0], key=_center_x) if found else []
    if rank >= len(last):
        raise ValueError(f"Person {which} not found: the first frame shows {len(last)}")
    missing = [0] * len(last)
    out = []
    for masks in found:
        seen = set()
        if masks:
            overlap = np.array([[iou(p, m) for m in masks] for p in last])
            for p, m in zip(*linear_sum_assignment(-overlap)):
                if overlap[p, m] >= MIN_IOU:
                    last[p] = masks[m]
                    missing[p] = 0
                    seen.add(p)
        for p in range(len(last)):
            if p not in seen:
                missing[p] += 1
        out.append(last[rank] if missing[rank] <= HOLD else np.zeros(shape, bool))
    return np.stack(out)


def same_place(masks, target):
    """The detection of a render standing where `target` stood in the source."""
    best = max(masks, key=lambda m: iou(m, target), default=None)
    return best if best is not None and iou(best, target) >= MIN_IOU else np.zeros_like(target)


def _grow(mask, pixels):
    return maximum_filter(mask, size=2 * pixels + 1)


def _tones(source, render, area, others):
    """Per channel gain bringing the render's set to the source's brightness,
    read on a ring around the replaced area, where both show the same set."""
    ring = _grow(area, RING) & ~area & ~others
    if np.count_nonzero(ring) < 200:
        return np.ones(3)
    return np.clip((source[ring].mean(0) + 1) / (render[ring].mean(0) + 1), 0.75, 1.33)


def restore_set(source, render, person, others, person_render):
    """The render inside the replaced person, the source everywhere else.

    The area covers both silhouettes, the old one and the new one: whatever
    the new person does not hide of the old one shows the set the render drew
    there, so nothing has to be erased from the source. `others` keeps its
    source pixels. All arguments are per frame sequences of the same length.
    """
    areas = [_grow(p | q, GROW) & ~o for p, q, o in zip(person, person_render, others)]
    gains = np.array([_tones(s, r, a, o) for s, r, a, o in zip(source, render, areas, others)])
    # Frame to frame differences of the set would make the person flicker.
    gains = median_filter(gains, size=(25, 1), mode="nearest")
    gains = gaussian_filter(gains, sigma=(6, 0), mode="nearest")
    for s, r, area, gain in zip(source, render, areas, gains):
        blend = gaussian_filter(area.astype(np.float32), FEATHER)[..., None]
        out = r.astype(np.float32) * gain.astype(np.float32) * blend + s.astype(np.float32) * (1 - blend)
        yield np.clip(out + 0.5, 0, 255).astype(np.uint8)
