# Komfy

Mobile remote (iOS/Android) for a local ComfyUI instance: follow and control
the queue, launch embedded workflows (with LoRAs), browse the output
gallery, remix an image from its recipe. UI in English and French
(selector in Settings).

> Personal project: the embedded workflows are tailored to a specific
> setup (Krea 2 and FIBO 2.0 for images, Impact Pack detectors, LTX 2.5
> video through MLX, so Apple Silicon only, VoxCPM2 voice). The code (API
> client, graph patching, remix, gallery) is generic and reusable for other
> workflows.

Stack: Expo SDK 54 (React Native + TypeScript), Expo Router, Zustand,
TanStack Query, i18next. Network: **Tailscale only**. The types in
[`src/api/types.ts`](./src/api/types.ts) transcribe responses captured from a
real ComfyUI server (0.27.0) — none of them are guessed; the capture notes
themselves (`docs/api-notes.md`) are local working files, not published.

## Architecture

<img src="./docs/architecture.png" width="100%"
     alt="Komfy architecture, C4 container view. On the phone, the Expo app builds graphs from the embedded workflows and keeps its settings and presets in AsyncStorage. Every call crosses the Tailscale tailnet, with no LAN mode and no port forwarding. On the local machine, the app queues graphs on ComfyUI (port 8188, no authentication), which loads the komfy-listing, komfy-ltx-mlx, komfy-faces and komfy-voxcpm custom nodes and reads models and writes outputs on disk. A standalone Node supervisor (port 8189, token) starts, stops and tails ComfyUI.">

## Prerequisites

Server side:

- **ComfyUI** installed, with the models referenced by the manifests in
  `src/workflows/` (KREA2 Turbo diffusion model, or its GGUF build
  (`Krea-2-Turbo-Q8_0.gguf` in `models/unet`, half the memory, needs
  ComfyUI-GGUF) offered next to it in the KREA2 model pickers, as a
  Standard / GGUF switch on text-to-image, Qwen VAE/CLIP, depth-control
  LoRA, AnyPaint outpainting LoRA, Ultralytics detectors, ESRGAN-family upscalers: see each workflow file);
- **FIBO 2.0** for Quick edit (whole image and zone), from
  [Comfy-Org/Fibo-2.0](https://huggingface.co/Comfy-Org/Fibo-2.0), about
  25 GB, natively supported since ComfyUI 0.45.2:
  `diffusion_models/fibo2_edit_turbo_bf16.safetensors` in
  `models/diffusion_models/`, `text_encoders/qwen3vl_4b_bf16.safetensors` in
  `models/text_encoders/` and `vae/flux2-vae.safetensors` in `models/vae/`.
  Take the bf16 files, not the `int8_convrot` ones (NVIDIA kernels). The
  weights are under CC BY-NC 4.0: non-commercial use only;
- **Custom nodes** (the Create screen flags any that are missing):
  - [ComfyUI-Impact-Pack](https://github.com/ltdrdata/ComfyUI-Impact-Pack)
    and [Impact-Subpack](https://github.com/ltdrdata/ComfyUI-Impact-Subpack)
    — Detect & Replace, Draw & Replace and Inpaint (detection,
    MaskToSEGS, DetailerForEach, mask blur);
  - [ComfyUI_UltimateSDUpscale](https://github.com/ssitu/ComfyUI_UltimateSDUpscale)
    — Upscale;
  - comfyui-krea2edit and [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes)
    for Edit (KJNodes sizes the output canvas from the source image) and
    Quick edit's zone mode (crop around the zone, paste it back);
  - comfyui-krea2-controlnet and
    [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux)
    — Depth (Depth Anything V2 preprocessor);
  - Outpainting:
    [krea2-anypaint](https://github.com/alexw5702-afk/krea2-anypaint)
    (validated at commit `675be5a`) plus its LoRA
    `krea2_anypaint_rank32.safetensors` from
    [yijunwang2/krea2-anypaint](https://huggingface.co/yijunwang2/krea2-anypaint),
    placed in `models/loras/krea2/`;
  - Video (LTX 2.5, Apple Silicon only: text, image, image + voice,
    keyframes from a first to a last image, layout, person replacement, x2 video
    upscale): the bundled
    [`server/komfy-ltx-mlx`](./server/komfy-ltx-mlx) nodes plus
    [ltx-2-mlx](https://github.com/dgrauet/ltx-2-mlx) 0.18+ and an LTX 2.5
    MLX pack (`dgrauet/ltx-2.5-mlx-q8` on 64 GB), see step 5 below;
  - Video upscale with two characters (one x2 pass per character LoRA,
    each face merged from its own pass): the bundled
    [`server/komfy-faces`](./server/komfy-faces) node plus insightface and
    its `buffalo_l` models in ComfyUI's Python (installed with ReActor),
    see step 5 below;
  - Voice (VoxCPM2: a line said in a cloned voice, in French, English and
    28 other languages, with an emotion or the tone of a clip, a clip said
    again in another voice, or a new voice designed from a description,
    then fed to the talking video): the bundled
    [`server/komfy-voxcpm`](./server/komfy-voxcpm) node plus
    [VoxCPM](https://github.com/OpenBMB/VoxCPM) in its own virtualenv, and
    optionally [CosyVoice](https://github.com/FunAudioLLM/CosyVoice) for
    converting clips and tone clips from another voice, see step 6 below;
  - Voice isolation (the speech of a clip without its music or background
    noise), ambience extraction and mixing, and loudness normalization: the same
    [`server/komfy-voxcpm`](./server/komfy-voxcpm) package, plus
    [python-audio-separator](https://github.com/nomadkaraoke/python-audio-separator)
    and a Mel-Band Roformer model in their own virtualenv for the isolation
    (normalization needs only ffmpeg), see step 6 below;
    Text-to-video can optionally convert the generated speech to a saved
    voice while retaining its background sound. The Audio card also offers
    ambience extraction, voice replacement and a new spoken line over a
    supplied background. These use the same installed voice and separation engines.
- **Tailscale** connected (see Security).

Development / phone side:

- **Node 20+** and npm;
- **Expo Go** (SDK 54 build) on the phone — or a native build (see
  [Native build](#native-build-standalone-app)) — and **Tailscale** connected
  to the same tailnet as the server;
- an Expo account (free) only for EAS Update publishing;
- for a native build only: **Xcode + CocoaPods** (iOS, macOS host) or the
  **Android SDK** (Android).

## Server setup (once)

Works on any OS with a local ComfyUI install (macOS / Linux / Windows) —
nothing below assumes a Mac.

1. **Tailscale** installed and connected on the server and the phone (same
   tailnet). Server IP: `tailscale ip -4` → `100.x.y.z`.
2. **ComfyUI** launched listening on the Tailscale interface **only**
   (never `0.0.0.0`, never port forwarding or a public tunnel). The repo
   ships launch scripts that wrap the right command per OS:

   ```bash
   # macOS / Linux
   npm run comfy                 # or: bash scripts/start-comfy.sh
   ```
   ```powershell
   # Windows
   .\scripts\start-comfy.ps1
   ```

   Both read `COMFY_DIR`, `VENV_PY` and `BASE_DIR` from the environment (the
   defaults point at the maintainer's tree — override them for your install,
   e.g. `COMFY_DIR=/opt/ComfyUI VENV_PY=/opt/ComfyUI/.venv/bin/python3 …`).
   The canonical command they run is:

   ```bash
   <venv-python> main.py \
     --listen $(tailscale ip -4) --port 8188 \
     --preview-method auto \
     --bf16-text-enc \
     --base-directory <comfy-data-dir> \
     --user-directory <comfy-data-dir>/user_tailscale
   ```

   `--bf16-text-enc` runs the text encoders in bf16 instead of the default
   fp16 — the safe choice for large encoders, whose activations can overflow
   in fp16 and yield black / NaN output. It is safe for the workflows shipped
   here: KREA2's Qwen3-VL encoder is fp8-scaled (weights stay fp8, bf16 only
   sets the compute dtype, which is Qwen's native dtype) and conditioning is
   accumulated in fp32, so their output is unaffected.

   **Per-OS notes:**

   - **macOS (Apple Silicon / MPS):** the script exports
     `PYTORCH_MPS_HIGH_WATERMARK_RATIO=0` and `PYTORCH_ENABLE_MPS_FALLBACK=1`
     — Metal-only tuning, gated behind a `uname = Darwin` check.
   - **Linux (NVIDIA / CUDA):** nothing extra to export, the default
     attention backend is fine; AMD uses ROCm, otherwise `--cpu`.
   - **Windows:** run the PowerShell twin `scripts/start-comfy.ps1`; the venv
     Python is `.venv\Scripts\python.exe`.
   - **`--extra-model-paths-config`** is optional (and was a macOS-only path
     in older setups): add it **only** if models live outside
     `<comfy-data-dir>/models`, otherwise they appear **duplicated** in the
     dropdowns. Config location: macOS
     `~/Library/Application Support/Comfy Desktop/…`, Windows
     `%APPDATA%\ComfyUI\…`, Linux `~/.config/ComfyUI/…`.

   (The `comfy` skill in `.agents/skills/` knows how to rediscover and
   relaunch this configuration on the maintainer's macOS setup.)

3. **Listing extension** (full gallery) — symlink then restart ComfyUI:

   ```bash
   # macOS / Linux
   ln -s "<repo>/server/komfy-listing" <comfy-data-dir>/custom_nodes/komfy-listing
   ```
   ```powershell
   # Windows (PowerShell, Developer Mode or admin)
   New-Item -ItemType SymbolicLink `
     -Path <comfy-data-dir>\custom_nodes\komfy-listing `
     -Target <repo>\server\komfy-listing
   ```

   Details: [server/komfy-listing/README.md](./server/komfy-listing/README.md).
   Without it, the gallery falls back to the current session's history.

   For video inputs, link [`server/komfy-pyav-quiet`](./server/komfy-pyav-quiet)
   the same way. It has no nodes: it keeps PyAV from relaying FFmpeg logs to
   Python, which can deadlock ComfyUI while it decodes an HEVC video (a
   CapCut or iPhone export, for instance).

4. **Remote power** (optional) — turn ComfyUI on/off from the phone and watch
   its console live. Install the supervisor as a boot service, then pair:

   ```bash
   # macOS / Linux / Windows — pick one:
   bash server/supervisor/install/install-macos.sh
   bash server/supervisor/install/install-linux.sh
   pwsh -File server\supervisor\install\install-windows.ps1

   npm run pair    # prints a QR to scan in the app (Settings ▸ Server power)
   ```

   The supervisor is a **dependency-free** Node service that listens on the
   Tailscale IP (port `8189`) and owns the ComfyUI process lifecycle — so it
   answers even when ComfyUI is down. It reuses `scripts/start-comfy.*` to
   launch, and streams `<BASE_DIR>/logs/comfyui.log` to the in-app console.
   Details: [server/supervisor/README.md](./server/supervisor/README.md).

5. **LTX 2.5 through MLX** (optional, Apple Silicon): the LTX 2.5
   workflows of the Video section run the MLX port out of process (about
   16× faster than LTX 2.5 on PyTorch MPS). Install the runtime and a pack, then symlink the node and
   restart ComfyUI:

   ```bash
   git clone https://github.com/dgrauet/ltx-2-mlx ~/ltx-2-mlx
   (cd ~/ltx-2-mlx && uv sync --all-extras)
   hf download dgrauet/ltx-2.5-mlx-q8 --local-dir ~/models/ltx/ltx-2.5-mlx-q8
   ln -s "<repo>/server/komfy-ltx-mlx" <comfy-data-dir>/custom_nodes/komfy-ltx-mlx
   ```

   The nodes unload ComfyUI's models before each render, stream the CLI's
   progress and phase into the queue and write the `.mp4`, its recipe
   embedded, to the output folder. The video pipeline: a Krea still, then
   **Image + voice** for a cheap lip-synced draft (about 2.5 min at
   512×768, character
   LoRA fused in; an optional last image and a few seconds of silence after
   the voice make it a first-last frame that talks), then **Upscale a
   video x2** on the chosen take (about
   38 min, audio kept). "Use" in the viewer chains each step, prefilled.
   Details (pack discovery, env overrides, memory levers):
   [server/komfy-ltx-mlx/README.md](./server/komfy-ltx-mlx/README.md).

   **Layout to Render** (experimental) takes a 3D preview video, an
   appearance reference and up to two optional guide images. It needs a
   [separate MLX build and Layout adapter](./server/komfy-ltx-mlx/README.md#layout-to-render).

   **Genjutsu** (experimental) replaces a person in a video and keeps their
   movements, on the original set, in another mood or in a new place. The first
   frame is edited by the workflow, or by you from the image it hands over. It needs
   the Layout to Render install, the KREA2 Edit and Depth Anything V2 nodes, and
   a [person detector](./server/komfy-ltx-mlx/README.md#genjutsu-replace-a-person-in-a-clip).

   A take with two characters, each with its own LoRA, goes through
   **Upscale a video ▸ Duo** instead: one x2 pass per character
   LoRA (a LoRA drifts every face toward its character), then each face
   taken from its own pass, recognized against a photo of each character.
   Twice the upscale time, plus about a minute; **Faces only** redoes the
   merge on passes already made. It needs one more node:

   ```bash
   ln -s "<repo>/server/komfy-faces" <comfy-data-dir>/custom_nodes/komfy-faces
   ```

   with insightface and its `buffalo_l` models in ComfyUI's Python (see
   [server/komfy-faces/README.md](./server/komfy-faces/README.md), which
   also describes the masking step by step).

6. **Voice with VoxCPM2** (optional): **Generate a voice** in the Video
   section says a line in a cloned voice, in French, English or 28 other
   languages (detected from the text). The tone comes from an emotion
   (eight chips plus free words) or from a tone clip, a few seconds said the
   way the line should sound, which VoxCPM2 continues with the new text.
   Two more modes: **Convert a clip** says the speech of a clip (30 s at
   most) again in a saved voice (CosyVoice3), and **Create a voice** saves
   a recording as a new voice or designs one from a description.
   Install VoxCPM2 in its own virtualenv (about 5 GB with the Whisper model
   that transcribes tone clips), put one or more voice samples in
   `models/voices`, symlink the node and restart ComfyUI:

   ```bash
   mkdir -p ~/Documents/voxcpm && cd ~/Documents/voxcpm
   uv venv -p 3.11 .venv
   uv pip install -p .venv/bin/python voxcpm soundfile faster-whisper
   HF_HUB_DISABLE_XET=1 .venv/bin/hf download openbmb/VoxCPM2 --local-dir checkpoints
   HF_HUB_DISABLE_XET=1 .venv/bin/hf download Systran/faster-whisper-small --local-dir asr
   mkdir -p <comfy-data-dir>/models/voices
   cp my-voice-25s.wav <comfy-data-dir>/models/voices/me.wav
   ln -s "<repo>/server/komfy-voxcpm" <comfy-data-dir>/custom_nodes/komfy-voxcpm
   ```

   A sample is 10 to 25 s of one person speaking, no music. A new sample can
   also be picked in the form and saved under a name, which writes it to
   `models/voices`. A tone clip spoken by someone else is first converted
   into the chosen voice with CosyVoice3 (its own virtualenv, optional:
   without it, only clips already in the chosen voice work). The clip comes
   back as an mp4 (its waveform over the speech, recipe embedded); "Use" in
   the viewer sends it to **Image + voice** as the voice, or back to
   **Generate a voice** as the tone of the next line. About 15 s per line
   on an M3 Max. Other locations: `KOMFY_VOXCPM_DIR`, `KOMFY_COSYVOICE_DIR`.
   CosyVoice install and details:
   [server/komfy-voxcpm/README.md](./server/komfy-voxcpm/README.md).

   The Audio card also holds **Isolate a voice**, which keeps the speech of
   a clip (an audio file or the sound of a video, 10 minutes at most) and
   drops the music or noise behind it, and **Normalize an audio**, which
   brings a clip to -16, -14 or -23 LUFS with ffmpeg's loudnorm (nothing to
   install). The isolation runs a Mel-Band Roformer vocals model (about
   0.9 GB, roughly 0.7x real time on an M3 Max) in its own virtualenv:

   ```bash
   mkdir -p ~/Documents/voice-isolate && cd ~/Documents/voice-isolate
   uv venv -p 3.11 .venv
   uv pip install -p .venv/bin/python "audio-separator[cpu]==0.49.1"
   .venv/bin/audio-separator --model_file_dir models --download_model_only \
     -m vocals_mel_band_roformer.ckpt
   ```

   A sung track stays (a singer is a voice to the model), and so does
   everyone who speaks. Other location: `KOMFY_ISOLATE_DIR`.

   **Create a sound effect** (Audio card) runs Stable Audio 3 small-sfx,
   which ComfyUI supports natively: two files from
   [Comfy-Org/stable-audio-3](https://huggingface.co/Comfy-Org/stable-audio-3),
   `checkpoints/stable_audio_3_small_sfx.safetensors` and
   `text_encoders/t5gemma_b_b_ul2.safetensors`, into the matching `models/`
   folders. The graph ends on `KomfySoundEffect` from the same
   `komfy-voxcpm` package, which decodes in float32 (bfloat16 adds a hiss on
   MPS) and returns the same waveform mp4. About half a second per clip on
   an M3 Max once loaded.

## App setup (development)

```bash
npm install
npm start          # Metro announced on the Tailscale IP → works on Wi-Fi AND 4G/5G
```

On first launch a setup wizard asks for the server URL: **scan the pairing QR**
(`npm run pair`, fills the URL + supervisor token in one shot), paste the code,
or type it by hand (`http://<tailscale-ip>:8188` — a bare IP/host gets `:8188`
added). Editable later in Settings; persisted on the phone.

`npm start` announces Metro on the **Tailscale IP** (a single URL, at home
and on cellular — like the API). ⚠️ Known pitfalls:

- **always scan the QR code of the current session** — Expo Go's
  "Recently opened" history keeps old LAN URLs (`exp://192.168…`) that
  fail on mobile data (long-press to delete them);
- check that Expo Go is allowed to use cellular data
  (iOS Settings → Cellular);
- `npm run start:lan`: local-IP fallback when Tailscale is down.

EAS Update publishing (below) removes the question entirely: the bundle
then comes from Expo's CDN.

## Publishing without the server running (EAS Update + Expo Go)

The app is pure JS: no native build needed, Expo Go is enough.
Once published, it launches from Expo Go **without** a dev server.

First time (Expo account required, free):

```bash
npm i -g eas-cli
eas login
eas init                  # links the project (projectId in app.json)
eas update:configure      # adds updates.url + runtimeVersion
eas update --branch main --message "v1"
```

Then on the iPhone: open the URL printed by the command once (or
`exp://u.expo.dev/<projectId>?channel-name=main`) — it then stays in Expo
Go's history. On every change: `eas update --branch main`.

To install Komfy as a real app instead (own icon, no Expo Go), see the next
section.

## Native build (standalone app)

The same code also builds as a standalone app with the JS bundle embedded.
`ios/` and `android/` are generated from `app.json` by `expo prebuild` and
git-ignored — change `app.json` (or a config plugin in `plugins/`), never the
native folders.

**iOS** (macOS host, Xcode + CocoaPods, iPhone paired with the Mac once by
cable):

```bash
npm run ios            # debug build (expo run:ios), JS served by Metro
npm run native         # Release build installed and launched on the iPhone
npm run native:check   # only list what npm run native still needs
```

`native` first checks everything the build needs (Xcode, its licence and iOS
SDK, CocoaPods, a signing certificate, the Apple account signed into Xcode,
the iPhone: paired, reachable, Developer Mode on) and stops with the list of
fixes when something is missing, rather than failing minutes into
xcodebuild. It then runs the chain `expo run:ios` hides, one step per line
with its own progress: `expo prebuild`, `pod install`, `xcodebuild` (signed
for your team), `devicectl` install and launch, over Wi-Fi once paired. A
failed step prints its error lines and, for known failures (free-team app
limit, untrusted certificate, locked iPhone, missing team…), what to do.

- `ios/` is regenerated only when what it comes from changed: `app.json`
  and the files it points at, `plugins/`, `package.json`, the lockfile. An
  unchanged project rebuilds incrementally; `-- --clean` forces it.
- Signing team: the only one in Xcode is used as is; with several, it asks
  once and remembers the choice in `.expo/native-ios/team` (or pass
  `-- --team <ID>`, or set `APPLE_TEAM_ID`). Nothing personal is committed.
- iPhone: with several reachable, it asks; `-- --device <name or UDID>`
  picks one directly.
- `-- --mode debug` builds Debug instead, which loads the JS from Metro
  (`npm start`).

Logs of every step land in `.expo/native-ios/logs/`.

A **free personal Apple team** is enough: the
[`withoutPushEntitlement`](./plugins/withoutPushEntitlement.js) config plugin
strips the `aps-environment` entitlement that expo-notifications adds — Komfy
only schedules local notifications, and personal teams cannot provision
Push. (Personal-team builds expire after 7 days; rebuild to renew.)

**Android** (Android SDK, device with USB debugging):

```bash
npm run android        # expo run:android — package com.dagobert.komfy
```

The runtime permissions (media library, camera for the pairing QR, audio) are
declared in `app.json`.

The native app registers the `komfy://` scheme: scanning the pairing QR with
the OS camera opens it and applies the setup directly.

## Adding a workflow

Workflows are embedded as code and versioned in the repo (the `add-workflow`
skill walks through these steps and checks the graph against the live
`/object_info`):

1. In ComfyUI: Settings → Dev mode → **Save (API Format)**.
2. Create `src/workflows/<id>.ts`: paste the graph, write the manifest
   (name, icon, description, `saveNodeId`, patchable fields — see
   [krea2-text2img.ts](./src/workflows/krea2-text2img.ts) as a model).
   Field kinds: `text`, `number`, `seed`, `select`, `model`, `modelSource`,
   `dimensions`, `image`, `mask`, `outpaint`, `loras`, `zones`. A `model` field offers
   the files actually installed on the server (its target's `/object_info`
   enum, optional family `filter` regex) instead of freezing a filename;
   `modelSource` generalizes it to a whole model (checkpoint, or diffusion
   model + CLIP + VAE). `ggufLoader` adds the GGUF files to a `model` field
   and `variantSwitch` shows it as a Standard / GGUF switch; `advanced: true`
   on any field folds it behind "Advanced settings". `extraTargets` on a
   `text`, `number`, `seed` or `model` field patches the same value into
   several nodes (one prompt and seed for every pass of a multi-character
   upscale). A `mask` field lets the user paint an area over the
   picture held by another field (`sourceKey`) and uploads it as a PNG.
   An `outpaint` field grows the canvas of that picture on any side (drag
   handles, typed pixels, ratio and zoom presets) and patches the scale,
   pad and restore nodes from one geometry plan (`outpaint.ts`).
   User-facing manifest strings are i18n keys — add them to
   [src/i18n/en.ts](./src/i18n/en.ts) and [fr.ts](./src/i18n/fr.ts).
3. Register it in [src/workflows/index.ts](./src/workflows/index.ts), and
   give it an entry in one of the engine cards of
   [src/workflows/catalog.ts](./src/workflows/catalog.ts).
4. Check the `class_type`s and model filenames against the real server's
   `GET /object_info` (rule: never guess).
5. `npm test`: the new manifest joins the per-workflow tests (validation,
   patch, remix); review its new snapshot, then `npx jest -u` to record it.

Bonus: an embedded workflow automatically becomes **remixable** — the
gallery's "Create a variant" button matches images generated with it
(even with different node IDs) and pre-fills the form.

The Create tab opens on four engine cards: Krea 2, FIBO 2.0, LTX 2.5 and
Audio (sections Voice, Sound effects, Audio processing). A card with several workflows opens its engine screen, one row per
workflow (a family such as Repaint a zone reopens on its last-used mode); a
card with a single workflow opens it directly. Every workflow is checked
against the connected server (`/object_info/{NodeName}`): a card says when
some or all of its workflows miss a custom node or a model file, and each
row names exactly what to install. Cards and rows stay tappable, since
`POST /prompt` remains the final judge.

When a job runs on another engine than the previous one, the app first
calls `POST /free` so ComfyUI unloads the previous engine's models between
the two jobs. Without it, ComfyUI 0.45.5 keeps them until the new ones are
loaded and the Mac swaps (measured: a Krea 2 render after FIBO 2.0 took
233 s instead of 140 s). With a mixed queue already waiting, the unload
happens after the running job rather than right before the new one.

## Tests and CI

```bash
npm test               # Jest: workflows, API client, WebSocket, stores, hooks, i18n
npm run test:coverage  # same, with the coverage floors
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint, zero warning
npm run test:server    # ruff + pytest on server/komfy-* (pip install -r server/requirements-test.txt)
```

Every pull request to `develop` runs the same checks on GitHub Actions
([.github/workflows/ci.yml](./.github/workflows/ci.yml)), plus `expo-doctor`.

- **Workflows**: each embedded manifest is patched with a filled-in form and
  the diff against its frozen graph is snapshotted, field by field; every
  select option must leave no link to a missing node, and remix must find the
  workflow back from its own graph renumbered. After a deliberate manifest
  change, read the snapshot diff, then `npx jest -u`.
- **Real-time**: the WebSocket hook, the execution store and the job progress
  replay the traffic of a KREA 2 job and an LTX 2.5 render (phases,
  binary previews) from [test/fixtures/ws.ts](./test/fixtures/ws.ts).
- **App–server contract**: [test/fixtures/ltx-contract.json](./test/fixtures/ltx-contract.json)
  (frame grid, keyframes JSON, LoRA list) is checked by Jest on the app side
  and by pytest on the node side.
- **Server packs**: ComfyUI, torch and the GPU are stubbed out
  ([server/tests/conftest.py](./server/tests/conftest.py)); the LTX phases
  are read from a fake CLI.
- **Coverage**: 90 % of lines and statements in `src/workflows` and
  `src/api`; elsewhere (hooks, stores, utils) the line coverage must not drop
  below the PR base ([scripts/coverage-gate.mjs](./scripts/coverage-gate.mjs)).
  Screens and components carry no threshold.

Out of CI: tests on the iPhone and real KREA 2 / LTX 2.5 renders, which need
the Mac and ComfyUI. Run them by hand before a `develop` → `main` release.

## Security

The ComfyUI API has **no authentication**: all security is network access
control, provided by Tailscale (WireGuard, explicitly enrolled devices).

- Bind to the Tailscale IP only — never `0.0.0.0`, never internet
  exposure (router, ngrok…).
- Tailnet restricted to the server + phone(s); optional: ACL on port 8188.
- No secret in the repo or the app; the server URL lives in AsyncStorage.
- The native iOS build allows plain HTTP (`NSAllowsArbitraryLoads`), because
  ComfyUI and the supervisor are reached as `http://<tailscale-ip>`: the
  traffic is encrypted by the WireGuard tunnel, not by TLS — one more reason
  never to point the app at a server outside the tailnet.
- The `komfy-listing` extension makes no outgoing calls. Deletion is soft
  (move to a per-root `.komfy-trash`); the only permanent removal is the
  explicit, confirmed "Empty trash" action in Settings.
- The **supervisor** (remote on/off) binds to the Tailscale IP only (port
  8189) and guards start/stop + the log stream with a bearer **token**
  generated on first run (`server/supervisor/.token`, git-ignored, delivered
  to the phone by the pairing QR — never committed). Its `/health` (up/down)
  is unauthenticated by design; it only ever runs the fixed `start-comfy.*`
  script, so there is no command-injection surface.
- Useful periodic check: port 8188 must be unreachable from a device
  outside the tailnet.

## Responsible use

Komfy is a remote control for **your own** ComfyUI instance: what gets
generated is entirely determined by the models and workflows you choose to
run. The embedded Detect & Replace workflow regenerates a zone of a source
image — by default the detected faces, but any zone the chosen detector can
find; it is intended for creative work on your own photos or with the
**explicit consent** of the people depicted. The same holds for the
two-character video upscale, which recognizes faces against reference
photos (locally, on the server). Do not use them to impersonate or
deceive, or to produce non-consensual or intimate imagery of real people —
such use is illegal in many jurisdictions and contrary to the intent of this
project.

## Structure

```
komfy/
├── src/app/              # screens (Expo Router): (tabs)/index (Create)·activity·library·settings, engine/[key], workflow/[id], ws-log, comfy-console
├── src/api/              # client.ts, supervisor.ts, ws.ts (WebSocket), types.ts, queryClient.ts
├── src/i18n/             # i18next setup + en/fr dictionaries (default: English)
├── src/workflows/        # manifests + frozen API graphs, patch.ts, match.ts (remix), requeue.ts, requirements.ts (availability)
├── src/components/       # UI (queue cards, pickers, viewer, MaskEditor, OutpaintEditor, ZonesField, SetupWizard, ServerPowerCard, PairingScanner…)
├── src/store/            # Zustand: settings, connection, supervisor, execution, toast, output/field/batch prefs + presets (named per-workflow form presets, phone-local)
├── src/hooks/            # useQueue, useGallery, useLoras, useRemix, useHealthCheck, useSupervisor(+Logs), useAvailability
├── src/utils/            # pathTree (explorer), pngMetadata (tEXt chunks), pairing (QR/deep-link setup code), maskRaster + png (JS mask rasterizer/PNG encoder), describeJob, saveToPhotos…
├── src/theme/tokens.ts   # style guide — no hardcoded styles elsewhere
├── server/komfy-listing/ # ComfyUI extension (recursive output+input listing, trash)
├── server/supervisor/    # standalone Node service: remote ComfyUI on/off + live console
├── server/komfy-ltx-mlx/ # ComfyUI node: LTX 2.5 video through the ltx-2-mlx CLI (Apple Silicon)
├── server/komfy-faces/   # ComfyUI node: merges each character's face from its own upscale pass (insightface)
├── server/komfy-voxcpm/  # ComfyUI nodes: voice cloning in 30 languages, emotion or tone clip, with VoxCPM2; voice isolation (Mel-Band Roformer) and loudness (ffmpeg); own virtualenvs
├── server/komfy-pyav-quiet/ # ComfyUI pack, no nodes: keeps PyAV's log relay off (HEVC decoder/GIL deadlock)
├── server/tests/         # pytest on the komfy-* packs, ComfyUI stubbed (no GPU)
├── test/                 # Jest helpers and fixtures (WS traffic, app–server contract); unit tests sit in src/**/__tests__/
├── .github/workflows/    # CI on pull requests to develop
├── AGENTS.md             # conventions for coding agents (CLAUDE.md only imports it)
├── .agents/              # agent skills and hook, shared; .claude/ and .codex/ only point to them
├── scripts/              # start-comfy.sh/.ps1 + comfy.js (launch), expo-start.js (Metro on Tailscale), pair.js (QR), native-ios.js (npm run native), coverage-gate.mjs (CI)
├── plugins/              # Expo config plugins (withoutPushEntitlement — free Apple team builds)
├── docs/architecture.png # architecture diagram (C4 container view)
└── docs/diagram/         # its source: model.mjs, rendered by render.mjs (Chromium)
                          # (rest of docs/ = local notes, git-ignored)
```
