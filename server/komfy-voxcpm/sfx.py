"""Sound effects: the last node of a Stable Audio 3 graph (Komfy "Create a
sound effect").

`KomfySoundEffect` takes the sampled latent and the checkpoint's VAE and
does what VAEDecodeAudio + SaveAudio would, with three differences:

  - the VAE decodes in float32. On MPS, ComfyUI picks bfloat16 for the
    Stable Audio 3 VAE, and its decode then carries a broadband hiss about
    25 dB under the sound, with raw peaks up to +17 dBFS (measured on 16
    prompts). A float32 copy of the VAE is built once from the loaded
    weights and cached, so the server flag --fp32-vae (which would also
    apply to every image VAE) is not needed. Same output as that flag
    (correlation 0.9998), no measurable cost (0.5 s a clip once warm);
  - one gain for the whole clip (dynamics kept) sets its peak at -1 dBFS,
    as a sound library does. The decode comes out anywhere between +17
    dBFS (integer samples would clip) and about -16 dBFS (a door at -31
    LUFS, too quiet on a phone). A clip that is nearly silent (peak under
    -60 dBFS) is left as is: raising it would only raise noise;
  - the result is the same waveform mp4 as the voice nodes, so the gallery,
    viewer and remix handle it like any clip.

Models (ComfyUI native support, 0.45 and later): the checkpoint
`stable_audio_3_small_sfx.safetensors` in models/checkpoints and the text
encoder `t5gemma_b_b_ul2.safetensors` in models/text_encoders.
"""

import os
import shutil
import tempfile
import weakref

import folder_paths

from . import _child_env, _output_path, _render_clip, _write_wav

CEILING_DB = -1.0
# Below this peak the clip is left alone (nothing worth raising).
SILENCE_DB = -60.0

# Source VAE model -> its float32 copy, dropped with the checkpoint.
_FP32 = weakref.WeakKeyDictionary()


# torch, comfy.sd and comfy_extras are imported where they are used: the
# pack must load without them (the server tests stub ComfyUI, no torch).


def _fp32_vae(vae):
    import torch

    import comfy.sd

    if vae.vae_dtype == torch.float32:
        return vae
    key = vae.first_stage_model
    copy = _FP32.get(key)
    if copy is None:
        copy = comfy.sd.VAE(sd=vae.get_sd(), dtype=torch.float32)
        _FP32[key] = copy
    return copy


def _peak_normalized(audio, ceiling_db=CEILING_DB):
    wave = audio["waveform"]
    peak = float(wave.abs().amax())
    if peak > 10.0 ** (SILENCE_DB / 20.0):
        wave = wave * (10.0 ** (ceiling_db / 20.0) / peak)
    return {**audio, "waveform": wave}


class KomfySoundEffect:
    """A sampled Stable Audio 3 latent, decoded in float32, as a clip."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "samples": ("LATENT", {"tooltip": "The sampled audio latent"}),
                "vae": ("VAE", {"tooltip": "The Stable Audio 3 checkpoint's VAE"}),
                "filename_prefix": ("STRING", {"default": "komfy/sound-effect"}),
            },
            "hidden": {"komfy_graph": "PROMPT"},
        }

    RETURN_TYPES = ()
    FUNCTION = "save"
    OUTPUT_NODE = True
    CATEGORY = "Komfy/Audio"

    def save(self, samples, vae, filename_prefix, komfy_graph=None):
        from comfy_extras.nodes_audio import vae_decode_audio

        audio = vae_decode_audio(_fp32_vae(vae), samples)
        tmpdir = tempfile.mkdtemp(prefix="komfy-sfx-", dir=folder_paths.get_temp_directory())
        try:
            env = _child_env()
            results = []
            # One clip per latent of the batch.
            for i in range(audio["waveform"].shape[0]):
                one = _peak_normalized({**audio, "waveform": audio["waveform"][i:i + 1]})
                wav = os.path.join(tmpdir, f"sfx-{i}.wav")
                _write_wav(one, wav)
                out_path, stem, subfolder = _output_path(filename_prefix)
                _render_clip(wav, out_path, komfy_graph, tmpdir, env)
                results.append({"filename": stem + ".mp4", "subfolder": subfolder, "type": "output"})
            return {"ui": {"images": results, "animated": (True,)}}
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)
