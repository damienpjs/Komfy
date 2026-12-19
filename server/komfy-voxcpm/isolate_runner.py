"""Komfy: one voice isolation, run by the voice-isolate virtualenv.

Started by the KomfyVoiceIsolate node (isolate.py) with
`<voice-isolate>/.venv/<bin|Scripts>/python isolate_runner.py job.json`.
Reads a 44.1 kHz stereo WAV, keeps the vocals stem of a Mel-Band Roformer
(python-audio-separator), writes it as one WAV and exits, so every byte
goes back to the OS.

Never downloads: audio-separator fetches a missing model on load, so every
HTTP request is refused here and a missing file fails with what to install.

Progress goes to stdout as `@@progress N/100` lines, which the node turns
into ComfyUI's progress bar: the load, then one step per chunk of sound.
"""

import json
import logging
import os
import sys

# Leaves headroom under full scale once the voice is brought up.
PEAK = 0.89  # -1 dBFS


def progress(n, label=""):
    print(f"@@progress {int(n)}/100 {label}".rstrip(), flush=True)


def fail(message):
    print(message, flush=True)
    sys.exit(2)


def refuse_downloads(models):
    """Any HTTP request from audio-separator means a file is missing."""
    import requests

    def refuse(self, method, url, *args, **kwargs):
        raise RuntimeError(f"audio-separator tried to download {url}: put the weights in {models} "
                           "(see server/komfy-voxcpm/README.md, voice isolation)")

    requests.sessions.Session.request = refuse


def report_chunks(module, start, end):
    """The separator's chunk loop (a tqdm over the chunk starts) as progress."""

    def tracked(iterable, *args, **kwargs):
        items = list(iterable)
        for i, item in enumerate(items):
            progress(start + (end - start) * i / max(1, len(items)), f"chunk {i + 1}/{len(items)}")
            yield item

    module.tqdm = tracked


def main():
    with open(sys.argv[1], encoding="utf-8") as f:
        job = json.load(f)

    try:
        import numpy as np
        import soundfile as sf
        from audio_separator.separator import Separator
        from audio_separator.separator.architectures import mdxc_separator
    except ImportError as exc:
        fail(f"audio-separator is not importable in its virtualenv ({exc}). "
             "Install it with: uv pip install 'audio-separator[cpu]'")

    refuse_downloads(job["models"])
    progress(5, "loading the model")
    separate_ambience = "ambience" in job
    separator = Separator(
        log_level=logging.WARNING,
        model_file_dir=job["models"],
        output_dir=os.path.dirname(job["output"]),
        sample_rate=44100,
        **({"normalization_threshold": 1.0, "amplification_threshold": 0.0}
           if separate_ambience else {}),
    )
    separator.load_model(job["model"])
    progress(20, "model loaded")
    report_chunks(mdxc_separator, 20, 95)

    audio, rate = sf.read(job["input"], dtype="float32", always_2d=True)
    # Keep both stems on the mix's original scale. Lower the input to leave
    # headroom for the separator's individual stem peak normalization.
    gain = min(1.0, 0.5 / max(float(np.max(np.abs(audio))), 1e-10)) if separate_ambience else 1.0
    stems = separator.separate_numpy(audio * gain, rate)
    voice = next((v for k, v in stems.items() if k.lower() == "vocals"), None)
    if voice is None:
        fail(f"The model gave no vocals stem (stems: {', '.join(stems)})")
    voice = np.asarray(voice, dtype=np.float32)
    if separate_ambience:
        voice /= gain
        if voice.shape != audio.shape:
            fail(f"Separated voice shape {voice.shape} differs from the mix {audio.shape}")
        sf.write(job["output"], voice, rate, subtype="FLOAT")
        # A mixture-consistent residual preserves the original background,
        # including its stereo layout and relative loudness.
        sf.write(job["ambience"], audio - voice, rate, subtype="FLOAT")
        progress(100, "voice and ambience separated")
        return
    peak = float(np.max(np.abs(voice))) if voice.size else 0.0
    if peak < 1e-4:
        fail("No voice found in this clip: the model heard only background")
    # A voice under loud music comes out quiet: brought to -1 dBFS (a plain
    # gain, which changes nothing to what was separated).
    voice *= PEAK / peak
    sf.write(job["output"], voice, separator.sample_rate, subtype="PCM_16")
    print(f"{len(voice) / separator.sample_rate:.2f} s of voice, gain {PEAK / peak:.2f}", flush=True)
    progress(100, "done")


if __name__ == "__main__":
    main()
