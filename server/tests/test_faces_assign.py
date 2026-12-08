"""Face-to-character assignment of the komfy-faces composite (pure logic)."""

import importlib.util
import sys
import types
from pathlib import Path

import numpy as np
import pytest

pytest.importorskip("scipy")
try:
    import cv2  # noqa: F401
except ImportError:  # assign() never draws: a stub keeps OpenCV out of CI
    sys.modules["cv2"] = types.ModuleType("cv2")

_spec = importlib.util.spec_from_file_location("komfy_faces_composite", Path(__file__).resolve().parent.parent / "komfy-faces" / "composite.py")
composite = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(composite)
Face = composite.Face
assign = composite.assign
CLOSEST = composite.ASSIGN_CLOSEST
THRESHOLD = composite.ASSIGN_THRESHOLD


def face(scores, track, x=0.0):
    return Face(box=np.array([x, 0.0, x + 100.0, 100.0]), kps=np.zeros((5, 2)),
                scores=np.array(scores, dtype=float), track=track)


def clip(per_frame):
    """Frames from per-frame lists of (scores, track)."""
    return [[face(s, tr, x=200.0 * tr) for s, tr in faces] for faces in per_frame]


def kept(boxes, char):
    return [t for t, b in enumerate(boxes[char]) if b is not None]


def test_above_the_threshold_both_modes_agree():
    frames = clip([[([0.6, 0.1], 0), ([0.1, 0.5], 1)]] * 3)
    for mode in (THRESHOLD, CLOSEST):
        boxes, sims, by_lead = assign(frames, 2, 0.3, mode)
        assert kept(boxes, 0) == [0, 1, 2] and kept(boxes, 1) == [0, 1, 2]
        assert by_lead == [0, 0]
        assert boxes[0][0][0] == 0.0 and boxes[1][0][0] == 200.0


def test_threshold_mode_leaves_weak_faces_out():
    frames = clip([[([0.22, 0.08], 0), ([0.09, 0.24], 1)]] * 3)
    boxes, sims, by_lead = assign(frames, 2, 0.3, THRESHOLD)
    assert kept(boxes, 0) == [] and kept(boxes, 1) == []
    assert sims == [[], []]


def test_closest_mode_gives_weak_faces_to_the_clear_favourite():
    frames = clip([[([0.22, 0.08], 0), ([0.09, 0.24], 1)]] * 3)
    boxes, sims, by_lead = assign(frames, 2, 0.3, CLOSEST, margin=0.08)
    assert kept(boxes, 0) == [0, 1, 2] and kept(boxes, 1) == [0, 1, 2]
    assert boxes[0][0][0] == 0.0 and boxes[1][0][0] == 200.0
    assert by_lead == [3, 3]
    assert sims[0] == pytest.approx([0.22] * 3)


def test_closest_mode_leaves_a_stranger_out():
    # About as unlike both references: no lead, clip 1 shows through.
    frames = clip([[([0.20, 0.17], 0)]] * 3)
    boxes, _, by_lead = assign(frames, 2, 0.3, CLOSEST, margin=0.08)
    assert kept(boxes, 0) == [] and kept(boxes, 1) == []
    assert by_lead == [0, 0]


def test_closest_mode_keeps_a_track_through_its_weak_frames():
    # Recognized front on for 10 frames, then 20 frames in profile where the
    # lead over the other character is tiny: the whole track carries it.
    front = [[([0.6, 0.1], 0)]] * 10
    profile = [[([0.20, 0.18], 0)]] * 20
    frames = clip(front + profile)
    boxes, _, by_lead = assign(frames, 2, 0.3, THRESHOLD)
    assert kept(boxes, 0)[-1] < 25
    boxes, _, by_lead = assign(frames, 2, 0.3, CLOSEST, margin=0.08)
    assert kept(boxes, 0) == list(range(30))
    assert kept(boxes, 1) == []
    assert by_lead[0] > 0


def test_closest_mode_margin_zero_takes_any_lead():
    frames = clip([[([0.12, 0.11], 0)]])
    boxes, _, _ = assign(frames, 2, 0.3, CLOSEST, margin=0.0)
    assert kept(boxes, 0) == [0]
    boxes, _, _ = assign(frames, 2, 0.3, CLOSEST, margin=0.02)
    assert kept(boxes, 0) == []
