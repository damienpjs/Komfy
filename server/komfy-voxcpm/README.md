# komfy-voxcpm

A ComfyUI custom node for **cloned voices** with
[VoxCPM2](https://huggingface.co/openbmb/VoxCPM2) (Apache 2.0) and
[CosyVoice3](https://github.com/FunAudioLLM/CosyVoice). It backs the Komfy
**Generate a voice** entry, in three tasks (`task`):

- **say** (the default, and what graphs made before `task` existed run): a
  line in a saved voice, in 30 languages, French and English included,
  detected from the text, with an emotion or a tone clip (below);
- **convert**: the speech of a clip (`source_audio`, an audio file or the
  sound of a video, 30 s at most) said again in the chosen voice by
  CosyVoice3's voice conversion: same words, rhythm and intonation, no text
  to type, no VoxCPM2 pass;
- **create**: a new voice sample. From a **description** (`design`, e.g. "a
  deep, slow male voice, slightly hoarse"), VoxCPM2 invents a voice and says
  `sample_text` in it, with no reference audio; each seed gives another
  voice and the take is not saved (the app's "Use in → Keep this voice"
  sends a keeper back as a recording). From a **recording** (`voice_audio`),
  the sample is saved as `models/voices/<save_voice_as>.wav`.

In the say task the tone comes from an **emotion** or from a **tone clip**:

- **Emotion**: the node writes a short English instruction before the text
  (`(sarcastic, mocking, exasperated)`), which VoxCPM2 reads as a direction
  and does not say. Optional free words (`style`) are added to it.
- **Tone clip**: a few seconds said the way the line should sound. VoxCPM2
  continues the clip with the new text (its prompt mode) while the voice
  sample still sets the timbre. A clip spoken by someone else would impose
  its own timbre, so by default it is first converted into the chosen voice
  with [CosyVoice3](https://github.com/FunAudioLLM/CosyVoice)'s voice
  conversion (`tone_from = other_voice`). Without a transcript, the clip is
  transcribed with faster-whisper.

The clip comes back as an mp4 (the waveform lit as it plays, AAC audio, the
API graph in the `prompt` tag), so it goes through the gallery, remix and
"Use in" like any clip: into the talking video as its voice, or back into
this node as the tone clip of the next line or as the clip to convert.

## How it runs

Both models run out of process, each in its own virtualenv:

1. the node writes a small job file and starts
   `<voxcpm>/.venv/bin/python runner.py job.json` (`.venv\Scripts\python.exe`
   on Windows) in its own process group; with a tone clip from another
   voice, `<cosyvoice>/.venv/bin/python vc_runner.py` runs first, from the
   CosyVoice checkout;
2. each child seeds Python, NumPy and PyTorch, loads its weights from disk
   (`HF_HUB_OFFLINE=1`, and CosyVoice's text normaliser, which would fetch
   from modelscope.cn, is never loaded: a render never downloads), writes
   one WAV and exits, so its memory goes back to the OS;
3. progress goes to ComfyUI's bar by phase (VoxCPM2 has no step callback);
   an Interrupt kills the child (process group on macOS and Linux,
   `taskkill /T` on Windows); a failure raises the tail of its log;
4. ffmpeg decodes every input (a saved m4a voice, an uploaded clip) to mono
   WAV and writes the mp4.

Timing on an M3 Max (2026-11-25): about 15 s per line with an emotion or a
clip in the same voice (VoxCPM2 on the GPU, model load included), about 50 s
when a clip from another voice is converted first (CosyVoice3 on the CPU).
The first line after a big image or video render can take 20 s more, while
the weights come back from disk. Those figures need the CPU threads that
`scripts/start-comfy.*` sets: a node pack that imports ultralytics otherwise
sets `OMP_NUM_THREADS=1` for the whole ComfyUI process, and the converted clip
then took 95 s (CosyVoice3 on one core). When starting ComfyUI another way,
export `OMP_NUM_THREADS` first. VoxCPM2 needs about 8 GB; ComfyUI runs one job
at a time, so it never competes with an image or LTX render.

## Installed or not

The required `engine` input lists `VoxCPM2` only when the virtualenv and the
weights (`config.json`, `model.safetensors`, `audiovae.pth`,
`tokenizer.json` in `checkpoints/`) are found. Otherwise its only entry names
what is missing, e.g. `unavailable: no virtualenv at /home/me/Documents/voxcpm/.venv/bin/python`.

- The Komfy app compares its workflow's `VoxCPM2` with that list, so the
  catalogue row is dimmed and the form shows the engine as missing.
- ComfyUI refuses a prompt sent anyway, with the entry above as the reason.
- The list is rebuilt on every `/object_info`: finishing the install needs no
  restart. Linking the package does (a new custom node).

Whisper (`asr/`) and CosyVoice3 are only needed for a tone clip: a render
that needs a missing one fails at once with what to install, and a typed
transcript or `same_voice` avoids them.

## Node

`KomfyVoxCPM` ("VoxCPM2 voice · Komfy", category `Komfy/Voice`).

| Input | Notes |
|---|---|
| `engine` | `VoxCPM2`, or what is missing (above) |
| `voice` | `None` + the files of `models/voices`. Cut to its first 30 s |
| `text` | The line, in any of the 30 languages |
| `tone_mode` | `emotion` (the next two inputs) or `clip` (the tone clip) |
| `emotion` | `neutral happy angry sad sarcastic surprised calm whispered` |
| `style` | Free words added to the emotion's instruction (pace, register, energy); parentheses are stripped |
| `tone_from` | `other_voice` (convert the clip into the chosen voice first) or `same_voice` (use it as is) |
| `tone_text` | What the tone clip says. Empty: Whisper transcribes the first 15 s. Typed: the whole clip is used, 30 s at most |
| `cfg` | Guidance, 1 to 4, default 2. Measured on the maintainer's voice: 1.5 slows the pace and drops more words, 3 changes little |
| `steps` | Diffusion steps, 4 to 30, default 10. 20 took about 40 % longer with no measured gain |
| `seed` | Seeds random, NumPy and PyTorch. The same seed gives the same take |
| `filename_prefix` | Default `komfy/voice` (the app sets its own) |
| `voice_audio` (optional) | The recording of the create task (AUDIO). In say and convert, a one-off sample used instead of `voice` (the app no longer sends one there) |
| `save_voice_as` (optional) | With `voice_audio`: also save it as `models/voices/<name>.wav`, required in the create task. A name taken by another sample is refused; the same sample saved again (a remix) is accepted |
| `tone_audio` (optional) | The tone clip (AUDIO), read in `clip` mode |
| `task` (optional) | `say` (default), `convert` or `create` |
| `source_audio` (optional) | The clip to convert (AUDIO), 30 s at most: CosyVoice3 reads no more |
| `create_from` (optional) | `description` (default, uses `design` + `sample_text`) or `recording` (uses `voice_audio`) |
| `design` (optional) | The voice to invent, free words; parentheses are stripped |
| `sample_text` (optional) | What the designed voice says: 15 to 25 s of speech makes a sample that clones well |

Bench notes (2026-11-25, two French voices, rated by ear): as emotions,
sarcastic and happy came out best, sad and whispered weak; with a tone clip
every take was rated good or top, sadness included. A raw clip from another
speaker kept that speaker's timbre (0.59 similarity to the chosen voice);
converted, 0.85 to 0.88.

## Install

Three pieces, each in its own folder. Paths below are the defaults; see
Configuration to move them. `HF_HUB_DISABLE_XET=1` avoids a download that
stalled on Hugging Face's Xet protocol.

**VoxCPM2** (required, about 5 GB):

```bash
mkdir -p ~/Documents/voxcpm && cd ~/Documents/voxcpm
uv venv -p 3.11 .venv
uv pip install -p .venv/bin/python voxcpm soundfile faster-whisper
HF_HUB_DISABLE_XET=1 .venv/bin/hf download openbmb/VoxCPM2 --local-dir checkpoints
HF_HUB_DISABLE_XET=1 .venv/bin/hf download Systran/faster-whisper-small --local-dir asr
```

**CosyVoice3** (optional, for tone clips from another voice, about 5 GB).
The repository pins its requirements for CUDA on Linux: drop those lines, and
build its old packages with an old setuptools (it also needs `pkg_resources`
at run time):

```bash
git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git ~/Documents/cosyvoice
cd ~/Documents/cosyvoice
uv venv -p 3.10 .venv
grep -v -E "extra-index|deepspeed|gradio|fastapi|grpcio|tensorboard|tensorrt|onnxruntime-gpu|uvicorn" requirements.txt > requirements-local.txt
echo "setuptools<70" > build-constraints.txt
uv pip install -p .venv/bin/python -r requirements-local.txt "setuptools<70" --build-constraint build-constraints.txt
HF_HUB_DISABLE_XET=1 .venv/bin/hf download FunAudioLLM/Fun-CosyVoice3-0.5B-2512 \
  --local-dir pretrained_models/Fun-CosyVoice3-0.5B \
  --exclude "llm.rl.pt" --exclude "speech_tokenizer_v3.batch.onnx" \
  --exclude "flow.decoder.estimator.fp32.onnx"
```

The three excluded files (about 4 GB) are a reinforcement-tuned LLM, a batch
tokenizer and a TensorRT source, none of which this node loads.

**The node**: one or more voice samples in `models/voices` (10 to 25 s of
one person speaking, no music), then link the package and restart ComfyUI:

```bash
mkdir -p <comfy-data-dir>/models/voices
cp my-voice-25s.wav <comfy-data-dir>/models/voices/me.wav
ln -s "<repo>/server/komfy-voxcpm" <comfy-data-dir>/custom_nodes/komfy-voxcpm
```

On Windows, use `.venv\Scripts\python.exe` and `.venv\Scripts\hf.exe` in the
commands above, and a directory junction (`mklink /J`) for the link.
ffmpeg must be on the PATH (on a Mac, the Homebrew folders are added for a
ComfyUI started with a bare PATH).

## Ambience and voice

`KomfyAudioAmbience` operates on the sound of an audio or video clip.
It has three tasks:

- `extract`: keep the background stem of Mel-Band Roformer, at its
  original level (up to 10 minutes);
- `convert`: isolate speech, convert it into a saved voice with CosyVoice3,
  fit its duration to the source and mix it back over the separated
  background (up to 30 s);
- `say`: generate a new line in a saved voice using VoxCPM2,
  then mix it over a supplied background. The longer track sets the length.

The `ambience_db` input changes the background level relative to the source:
0 dB keeps it, -6 dB helps when the background competes with the dialogue.
The mix is attenuated as a whole only to prevent clipping. The same
conversion pipeline is used by the optional saved voice of
`KomfyLTX25MLX` text-to-video, which keeps the video stream unchanged.
CosyVoice3 can change the emotional delivery, even when timing and words
are preserved. All three tasks reuse the installations below.

## Voice isolation

`KomfyVoiceIsolate` ("Isolate a voice · Komfy", isolate.py) keeps the speech
of a clip (an audio file or the sound of a video) and drops the music or the
background noise behind it. It backs the Komfy **Isolate a voice** entry.

One pass of Kimberley Jensen's Mel-Band Roformer vocals model
(`vocals_mel_band_roformer.ckpt`) through
[python-audio-separator](https://github.com/nomadkaraoke/python-audio-separator),
run like VoxCPM2: a child process in its own virtualenv
(`isolate_runner.py`), progress per chunk of sound, an Interrupt kills it.
The clip goes in as 44.1 kHz stereo, the voice comes out at -1 dBFS peak
(a plain gain), as the same waveform mp4 as the voices above.

Why this model: the best vocals score in audio-separator's list (SDR 12.6,
against 11.8 for BS-Roformer and 10.8 for Demucs v4). On a 25 s French line
mixed with a synth chord and pink noise (2026-12-09) it took the mix from
-7.8 to 16.3 dB SI-SDR; a second pass through the Mel-Roformer denoiser
added nothing (16.27 dB both ways), so there is none. About 17 s for those
25 s on an M3 Max with a ComfyUI render sharing the GPU.

Limits: a sung track stays (a singer is a voice to the model), every person
speaking stays, and so does the room's reverb.

| Input | Notes |
|---|---|
| `engine` | `Mel-Band Roformer`, or what is missing, as for VoxCPM2 |
| `audio` | The clip (AUDIO), 10 minutes at most |
| `filename_prefix` | Default `komfy/voice-isolate` (the app sets its own) |

The runner never downloads: audio-separator fetches a missing file on load,
so every HTTP request is refused and the error names the folder. The
`engine` list checks the three files it reads in `models/`:
`vocals_mel_band_roformer.ckpt`, `vocals_mel_band_roformer.yaml` and
`download_checks.json`.

**Install** (about 0.9 GB of weights, 1.5 GB of packages):

```bash
mkdir -p ~/Documents/voice-isolate && cd ~/Documents/voice-isolate
uv venv -p 3.11 .venv
uv pip install -p .venv/bin/python "audio-separator[cpu]==0.49.1"
.venv/bin/audio-separator --model_file_dir models --download_model_only \
  -m vocals_mel_band_roformer.ckpt
```

`[cpu]` is the right extra on a Mac too: it still runs on MPS. On a CUDA
machine use `[gpu]`.

## Loudness normalization

`KomfyAudioNormalize` ("Normalize an audio · Komfy", normalize.py) brings a
clip to a standard integrated loudness, its true peaks under -1.5 dBTP. It
backs the Komfy **Normalize an audio** entry. ffmpeg's `loudnorm` (EBU
R128) in two passes, no model and nothing to install beyond ffmpeg: a few
seconds on the CPU, in the ComfyUI process.

| Input | Notes |
|---|---|
| `audio` | The clip (AUDIO), 20 minutes at most. A silent clip is refused |
| `target` | `voice` -16 LUFS (podcasts, phones), `loud` -14 LUFS (YouTube, social networks), `broadcast` -23 LUFS (TV) |
| `evenness` | `keep`: one gain for the whole clip (loudnorm's linear mode, which switches to its dynamic mode on its own when a peak would cross the ceiling). `even`: `dynaudnorm` over about 3 s first, then loudnorm |
| `filename_prefix` | Default `komfy/audio-normalize` |

Measured on a line whose first 12 s were 19 LU under the rest (2026-12-09):
`keep` reached -16.4 LUFS with the gap untouched, `even` reached -16.0 LUFS
with both halves 0.4 LU apart. `even` also lifts the background in the
pauses: on a noisy clip, isolate the voice first.

## Sound effects

`KomfySoundEffect` ("Sound effect (FP32 decode) · Komfy", sfx.py) is the
last node of the Komfy **Create a sound effect** graph: Stable Audio 3
small-sfx, sampled by core ComfyUI nodes (CheckpointLoaderSimple,
CLIPLoader `stable_audio`, KSampler 8 steps, cfg 1, lcm, simple). It takes
the latent and the VAE and writes the clip as the same waveform mp4.

It replaces VAEDecodeAudio because, on MPS, ComfyUI decodes this VAE in
bfloat16, which adds a broadband hiss about 25 dB under the sound and raw
peaks up to +17 dBFS. The node decodes with a float32 copy of the VAE,
built once and cached (the global `--fp32-vae` flag would also change
every image VAE), then sets the peak at -1 dBFS with one gain for the
whole clip: the decode comes out anywhere between +17 dBFS (would clip)
and -16 dBFS (too quiet on a phone). A nearly silent clip is left alone.

| Input | Notes |
|---|---|
| `samples` | The sampled latent (LATENT), one clip per batch item |
| `vae` | The checkpoint's VAE |
| `filename_prefix` | Default `komfy/sound-effect` |

Models, nothing else to install (ComfyUI 0.45 and later):
`models/checkpoints/stable_audio_3_small_sfx.safetensors` and
`models/text_encoders/t5gemma_b_b_ul2.safetensors`, both from
[Comfy-Org/stable-audio-3](https://huggingface.co/Comfy-Org/stable-audio-3)
(Stability AI Community License).

## Configuration

Environment of the ComfyUI process, all optional:

| Variable | Default | Meaning |
|---|---|---|
| `KOMFY_VOXCPM_DIR` | `~/Documents/voxcpm` | Holds `.venv`, `checkpoints` (VoxCPM2) and `asr` (faster-whisper) |
| `KOMFY_VOXCPM_DEVICE` | `auto` | `auto` (CUDA, else MPS, else CPU), `cpu`, `cuda` or `mps` |
| `KOMFY_COSYVOICE_DIR` | `~/Documents/cosyvoice` | The CosyVoice checkout, with `.venv` and `pretrained_models/Fun-CosyVoice3-0.5B` |
| `KOMFY_ISOLATE_DIR` | `~/Documents/voice-isolate` | Holds `.venv` (audio-separator) and `models` (the Mel-Band Roformer) |

## Licences

VoxCPM2 and CosyVoice3 are Apache 2.0, faster-whisper is MIT and the Whisper
weights are MIT. VoxCPM2's model card forbids impersonation, fraud and
disinformation, and asks that AI-generated speech be labelled: clone a voice
only with its owner's consent.

python-audio-separator is MIT. The Mel-Band Roformer weights are a community
release (Kimberley Jensen), fetched from the UVR model repository: check
their terms before any use beyond a personal one.
