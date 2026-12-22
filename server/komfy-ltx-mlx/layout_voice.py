"""`ltx-2-mlx ic-lora` driven by a soundtrack (Komfy, Genjutsu).

ic-lora makes its own sound: with a clip's words in the prompt the lips say
them, but at LTX's pace. `a2v --distilled` instead freezes the input track in
both stages, and the picture follows it. This wrapper gives ic-lora that same
frozen track, through the engine's own encoder, then hands the arguments to
the regular CLI. The track must cover the clip.

Run with the layout engine's python:
  python layout_voice.py AUDIO -- <ic-lora arguments>
"""

import sys

from ltx_pipelines_mlx import cli, ic_lora
from ltx_pipelines_mlx.a2vid_two_stage import encode_source_audio
from ltx_pipelines_mlx.utils.blocks import snap_num_frames


def _freezing(create, tokens, used):
    """`create_noised_state`, the audio state being the encoded track."""

    def state(*args, base_shape, conditionings, **kwargs):
        if tuple(base_shape) != tuple(tokens.shape) or conditionings:
            return create(*args, base_shape=base_shape, conditionings=conditionings, **kwargs)
        used.append(True)
        kwargs.update(initial_latent=tokens, frozen=True)
        return create(*args, base_shape=base_shape, conditionings=[], **kwargs)

    return state


def _patch(audio):
    generate, create = ic_lora.ICLoraPipeline.generate, ic_lora.create_noised_state

    def driven(self, *args, num_frames, frame_rate, **kwargs):
        frames, used = snap_num_frames(num_frames), []
        tokens = encode_source_audio(self, audio, num_frames=frames, frame_rate=frame_rate,
                                     start_time=0.0, max_duration=frames / frame_rate)
        ic_lora.create_noised_state = _freezing(create, tokens, used)
        try:
            out = generate(self, *args, num_frames=num_frames, frame_rate=frame_rate, **kwargs)
        finally:
            ic_lora.create_noised_state = create
        if not used:
            sys.exit("The soundtrack never reached the render: the ic-lora pipeline has changed")
        print(f"Soundtrack frozen in {len(used)} stage(s)", flush=True)
        return out

    ic_lora.ICLoraPipeline.generate = driven


def main():
    if len(sys.argv) < 4 or sys.argv[2] != "--":
        sys.exit("usage: layout_voice.py AUDIO -- <ic-lora arguments>")
    _patch(sys.argv[1])
    sys.argv = ["ltx-2-mlx", *sys.argv[3:]]
    cli.main()


if __name__ == "__main__":
    main()
