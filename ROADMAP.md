# Komfy roadmap

Mobile remote (iOS/Android) for the local ComfyUI pipeline (reference machine: MacBook Pro M3 Max 64 GB, MPS backend).

**Repo**: `komfy` · **Suggested working directory**: `~/komfy`
**Stack**: React Native + Expo SDK 54 (TypeScript) · **Network**: Tailscale only (see Security)

## Where `develop` stands (2026-12-06)

- **MVP (Sprints 1–5) shipped**, minus the on-device journeys and the first EAS Update publish, still open below.
- **25 embedded workflows** behind four engine cards on the Create screen: Krea 2, FIBO 2.0 (quick edit), LTX 2.5 and Audio (VoxCPM2 voices, Stable Audio 3 sound effects, voice isolation, ambience mixing, loudness). Full list in [Workflow catalogue](#workflow-catalogue).
- **Post-MVP shipped**: the supervisor (remote on/off, live console, QR pairing), video and voice through out-of-process nodes (`komfy-ltx-mlx`, `komfy-voxcpm`, `komfy-faces`), the two-character video upscale, per-workflow presets, light and dark themes, CI on every pull request to `develop` (2026-12-07).
- **Removed**: runtime workflow import and its manifest editor (2026-12-06), workflows are added as code only; prompt writing (`text2prompt`, `krea2-img2prompt`) and the prompt library (2026-12-09). See [Frozen decisions](#frozen-decisions).
- **Daily install**: native Release build on the iPhone (`npm run native`, free personal team). The Expo Go + EAS Update path is documented but was never configured.
- **`main` lags behind**: last merge 2026-09-14 (PR #12), 120 commits on `develop` since.

---

## 0. Technical context (read before any code)

> **Reference setup, not a requirement.** The specifics in this section
> (MacBook Pro M3 Max / MPS, an iCloud Drive "ComfyUI" volume as the output
> folder) describe the **maintainer's** machine when this was written.
> **Nothing in the code depends on them**: Komfy talks to whatever host,
> folders and compute backend ComfyUI is configured with — macOS, Linux or
> Windows alike. On a standard install where `output` is an ordinary,
> always-present folder, the iCloud "evicted file" / "volume not mounted"
> caveats below simply never fire. See
> `docs/portability.md` (local notes) for the OS-agnostic runguide.

### Target server

- ComfyUI runs on the server machine, by default `http://127.0.0.1:8188`.
- **Prerequisite**: launch ComfyUI with `--listen <tailscale-ip>` (e.g. `--listen 100.x.y.z`) so it is reachable from the phone through the tailnet — **not `0.0.0.0`** (see Security).
- The output folder is whatever ComfyUI is configured to serve (`--base-directory` / `--output-directory`). On the maintainer's machine it is an iCloud Drive "ComfyUI" volume (`~/Library/Mobile Documents/…/ComfyUI/output`); on a standard install it is an ordinary local folder.

### ComfyUI API used (everything already exists server-side, zero backend to write)

| Need                                    | Endpoint                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| Queue a workflow                         | `POST /prompt` (API-format JSON + `client_id`)                                       |
| Queue state (running + pending)          | `GET /queue`                                                                         |
| Real-time progress (job %)               | WebSocket `/ws?clientId=…` (`progress`, `executing`, `executed`, `status` messages)  |
| Interrupt the running job                | `POST /interrupt`                                                                    |
| Delete items / clear the queue           | `POST /queue` with `{"delete":[ids]}` or `{"clear":true}`                            |
| Display an image                         | `GET /view?filename=…&subfolder=…&type=output`                                       |
| List output folders/files                | `GET /internal/files?directory=output` (recent) — otherwise `GET /history` fallback  |

⚠️ **Cloud-synced volume caveat** (maintainer's iCloud setup; never fires on a plain local folder): files can be locally "evicted" (`.icloud` placeholder). The listing may show files that `/view` will not serve immediately. Handle the error cleanly app-side (retry + message).

⚠️ **Output folder unavailable**: if the output folder is missing (e.g. a cloud volume not mounted on the server), the file endpoints fail. The app must detect it (`GET /internal/files/output` failing while `GET /queue` answers) and show an **explicit error**: persistent "output folder unavailable on the server" banner + disabled gallery, instead of an empty screen or a crash. Automatic periodic re-check.

### Style guide

**ComfyUI look, adapted for mobile**: the app must feel like a native extension of ComfyUI, but designed for touch (not a desktop port).

- **Palette**: dark theme by default — deep grey backgrounds (`#1a1a1a` / `#252525`, ComfyUI-canvas style), `#2d2d2d` surfaces, main node-blue accent (`#4a90d9` ≈ the link/node blue), semantic accents: execution green for progress, red for destructive actions (interrupt/clear), yellow/orange for warnings (output folder unavailable).
- **Type**: Inter (via `expo-font`) for the UI, JetBrains Mono for technical values (seeds, filenames, prompt IDs).
- **Components**: generous rounded corners, node-style cards, thick progress bar readable at arm's length, touch targets ≥ 44 pt, haptics on actions.
- Centralize everything in `src/theme/` (color, spacing, type tokens) from Sprint 1 on — no hardcoded styles in screens.

### Workflow format

Export from ComfyUI in **API format** (Settings → Dev mode → "Save (API Format)"). Each workflow embedded in the app = one frozen JSON + a list of patchable fields (text prompt, input image, seed…) patched before `POST /prompt`.

---

## Security (simple model, suited to personal use)

**Principle: the ComfyUI API has NO authentication.** Anyone who reaches port 8188 can queue jobs, read images and upload files. All security relies on network access control — provided here by Tailscale (encrypted WireGuard tunnel, explicitly authorized devices).

Rules to follow (agent and human alike):

1. **Never any internet exposure**: no port forwarding on the router, no public tunnel (ngrok & co) to 8188.
2. **Bind to the Tailscale interface only** (`--listen <tailscale-ip>`), never `0.0.0.0` — a laptop joins public Wi-Fi networks, and `0.0.0.0` would expose the API to the whole network there. Tailscale also works at home: a single URL, no "direct LAN" mode.
3. **Clean tailnet**: only the server machine + the owner's phone(s); optional: a Tailscale ACL restricting port 8188 to the phone.
4. **App side**: no embedded or committed secret; the server URL stays in local storage.
5. **ComfyUI custom nodes**: ComfyUI's main known attack vector (code execution) — only install reputable/audited nodes. Outside the app's perimeter but worth keeping in mind.
6. OS firewall enabled on the server; it costs nothing.

What we do **not** do (useless here): HTTPS/certificates (the tunnel already encrypts), app-level auth, reverse proxy.

---

## Sprint 0 — Setup & checks (½ day)

- [x] Create `~/Developer/komfy`, `git init`, private GitHub repo `komfy`.
- [x] `npx create-expo-app komfy --template` (TypeScript), Expo Router.
- [x] Install/validate Tailscale on the server machine + iPhone/Android; note the server's Tailscale IP.
- [x] Launch ComfyUI with `--listen <tailscale-ip>`; verify from the phone (Tailscale active): `http://100.x.y.z:8188/queue` answers. Also verify the port is **not** reachable through the regular LAN IP. (the off-tailnet check is still open, tracked in Sprint 5.)
- [x] Confirm the output folder path and that `--base-directory` / `--output-directory` points to it (on the maintainer's machine, the iCloud "ComfyUI" volume).
- [x] Manually test the endpoints in the table above (curl/Postman) and record the real responses in `docs/api-notes.md` — **do not code the client on assumptions**.
- [x] Minimal CI: `tsc --noEmit` + ESLint in pre-commit (husky) or a GitHub Action. Amended (2026-12-07): a GitHub Action ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml), PR #61) runs on every pull request to `develop`: types, lint, i18n and `expo-doctor`; Jest with the coverage floors and a no-drop gate against the PR base; ruff and pytest on the server packs. No pre-commit hook.

**Deliverable**: empty Expo app building on the phone (Expo Go), `docs/api-notes.md` filled in.

## Sprint 1 — API layer & connection (1 day)

- [x] `src/api/client.ts`: typed HTTP client (fetch) with a configurable `baseUrl`.
- [x] `src/api/ws.ts`: WebSocket hook (`/ws?clientId`) with auto reconnection + parsing of the `status`, `progress`, `executing`, `executed`, `execution_error` messages.
- [x] TS types for every response (`QueueResponse`, `PromptResponse`, `ProgressMessage`…), derived from `docs/api-notes.md`.
- [x] **Settings** screen: server URL entry/edit, connection test, persistence (AsyncStorage), online/offline indicator in the header.
- [x] State management: Zustand (light) + TanStack Query for cache/refetch.
- [x] `src/theme/`: style guide tokens (colors, Inter + JetBrains Mono type via `expo-font`, spacing) — see the Style guide section. No hardcoded styles afterwards.
- [x] "Volume mounted" health check: periodic probe of `GET /internal/files/output` (real path, cf. api-notes); global `volumeMounted` state in the store, explicit error banner shown everywhere when it is false.

**Deliverable**: the app shows "connected" and logs WS events in real time.

## Sprint 2 — Queue: tracking & control (1–2 days)

Core of the MVP UX.

- [x] **Queue** screen (home screen):
  - [x] "Running job" card: workflow name, progress bar (% from `progress.value/max` — Komfy jobs only, cf. WS routing by sid in api-notes; indeterminate bar for third-party jobs), currently executing node, elapsed time.
  - [x] "Pending" list: position, workflow, per-item swipe-to-delete.
  - [x] Global badge: `N pending` always visible (tab bar).
- [x] **Interrupt** button (running job) → `POST /interrupt` + confirmation.
- [x] **Clear queue** button → `POST /queue {"clear":true}` + confirmation.
- [x] Item deletion → `POST /queue {"delete":[id]}` with optimistic update.
- [x] Source of truth: WS when connected, `GET /queue` polling (5 s) as fallback.
- [x] Polished empty/error states (server unreachable, empty queue).

**Deliverable**: from the couch, watch the progress and kill/purge the queue.

## Sprint 3 — Launching workflows (1–2 days)

- [x] `src/workflows/`: one file per embedded workflow (API JSON + TS manifest: name, icon, description, patchable fields with type/default/validation).
- [x] **Workflows** screen: card grid (Create, Detect & Replace, …).
- [x] Launch screen: form generated from the manifest (text, number, random seed, image picker via `/upload/image` when the workflow requires one).
- [x] JSON patch (replacement of the targeted node values) → `POST /prompt` → toast + redirect to the Queue.
- [x] **(beyond the initial roadmap)** Generic LoRAs field: recursive exploration of the `loras` folder, file-manager style (breadcrumb, global search), multi-select with a strength slider, `LoraLoaderModelOnly` chain inserted dynamically at patch time (`komfy_lora_N`).
- [x] **(beyond the initial roadmap, 2026-08-06)** Hand-drawn mask field (`mask` kind) + the `inpaint-draw` workflow: the user paints the area to regenerate over the source image (brush, eraser, undo, pinch-to-zoom), and picks the model freely (`modelSource`: any checkpoint, or diffusion model + CLIP + VAE) along with steps/cfg/sampler/scheduler/denoise/feather. **Decision: no native canvas** — Skia and view-shot would both have cost the Expo Go distribution (option A below), so the strokes are rasterized and PNG-encoded in pure JS (`utils/maskRaster.ts` + `utils/png.ts`: capsule rasterizer with soft edges, deflate *stored* blocks, no zlib dependency), uploaded via `/upload/image` and read back by `LoadImageMask`. The same rasterizer draws the on-screen overlay, so the preview is the mask itself.
- [x] **(beyond the initial roadmap, 2026-10-13)** `krea2-draw-replace` workflow: the hand-drawn mask of `inpaint-draw` fed into the crop-and-regenerate pass of Detect & Replace (`GrowMask` → `MaskToSEGS` → `DetailerForEach`). **Why:** sampling the whole image dilutes the prompt over a small painted area, and Detect & Replace only covers what an Ultralytics detector can find. Each separate stroke is cropped (crop factor), regenerated at the detail resolution (512–1280, default 1024) and pasted back; Krea 2 Turbo defaults (8 steps, CFG 1, euler/simple).
- [x] **(beyond the initial roadmap, 2026-08-14)** `krea2-edit` workflow: instruction-driven edit (Krea2 Edit nodes — the source is a reference, the prompt describes the change, no mask). Two additions it needed, both generic: **fixed LoRAs** (`LorasField.fixed`) for the identity-edit weights the workflow is built around — inserted at the head of the chain at patch time rather than frozen as a graph node, so the remix absorption does not turn them back into a removable user LoRA — and an **output canvas computed from the source image** (`ImageResizeKJv2` INT outputs wired into the empty latent: source size, a 1/2 MP budget on the source ratio, or manual). Auto and manual share the same wiring, only widget values differ, so every render remixes back.
- [x] **(beyond the initial roadmap, 2026-11-11)** `krea2-outpaint` workflow ("Outpainting with Krea 2"): grows the canvas on any side through a new `outpaint` field (drag handles on a plan, live pixel counts, ratio and zoom presets, anchor grid, working budget 1/1.5/2 MP). Built on the Krea 2 AnyPaint nodes + LoRA (fixed LoRA, Turbo 8 steps, euler/simple, CFG 1). **Why AnyPaint:** the Identity Edit card calls outpainting unreliable, LanPaint degrades on distilled models, the registered-outpaint LoRA grows one axis per pass. Large photos are sampled at the working budget, then the original pixels are pasted back at source resolution, inset past the seam redraw band (a fade inside the band left a ghost in the first render). Server renders validated; the editor's gestures are still to check on device.
- [x] Integrate 2 real workflows. Amended (2026-12-06): far exceeded, 20 embedded workflows on `develop`, each validated against `/object_info` (see [Workflow catalogue](#workflow-catalogue)).

**Deliverable**: queue a job from the phone, watch it progress, retrieve the image.

## Sprint 4 — Output gallery (1–2 days)

- [x] **Gallery** screen: navigation through the `output/` folders. ⚠️ **Verified in the ComfyUI 0.27 source**: `/internal/files/{type}` only lists first-level files (no folders, no recursion) → the planned fallback became the main solution: tree rebuilt from `GET /history` (current session) + root files. Full archive coverage provided by the `server/komfy-listing` extension (automatic history fallback when not installed).
- [x] Thumbnail grid (via `/view`, with the `expo-image` disk cache). Amended (2026-11-18): images per row chosen from 2 to 6 (grid button in the header, or pinch the grid like the Photos app), remembered across launches. The count applies upright; a wider window scales it so thumbnails keep their size in landscape.
- [x] Full-screen view: zoom, swipe between images, metadata when available. Amended post-MVP (2026-07-17): vertical swipe split — down still dismisses, up opens a file details sheet (name, folder, dimensions, size, created/modified dates; `/komfy/files` now emits `size` + `ctime`). Amended (2026-07-28): the details sheet now also covers videos — pixel dimensions (from the `expo-video` track) plus duration, alongside the shared size/date rows. Amended (2026-11-18): hero transition with the grid. The image grows out of its thumbnail on open and flies back into its cell on close (button, back gesture or swipe down); the grid scrolls behind the viewer to follow the displayed image, and a swipe down fades the backdrop so the grid shows through while dragging. Videos and items the grid cannot place fade out instead, and their cell gets a brief ring.
- [x] ~~Read-only~~ Amended post-MVP (2026-07-11): long-press on an image/folder → context menu (variant, Photos, **delete**). Deletion = `output/.komfy-trash/` trash via `POST /komfy/output/delete` (komfy-listing extension), never a definitive rm.
- [x] Handling of evicted/unavailable output files (e.g. an iCloud `.icloud` placeholder): retry + explicit message.
- [x] "ComfyUI volume not mounted" banner (Sprint 1 state): gallery disabled with a clear message, never a silent empty screen.

**Deliverable**: browse all output folders from the phone.

## Sprint 4b — Remix from an image (1–2 days)

ComfyUI embeds the full workflow and parameters in the PNG metadata (`prompt` and `workflow` tEXt chunks). Feature: from a gallery image, **start again from its recipe to create a variant**.

- [x] Metadata extraction from an image:
  1. Attempt via `GET /history` (filename → original prompt mapping) — fast when the history still exists;
  2. Fallback: download the PNG via `/view` and parse the tEXt chunks app-side (light TS PNG parser — no native lib required).
- [x] Matching: compare the extracted graph against the app's embedded workflows (class_type/structure fingerprint). If it matches a known workflow → pre-fill its launch form with the extracted parameters (prompt, seed, etc.).
- [x] UI: **"Create a variant"** button in the full-screen view. Accepted deviation from the initial plan: button always active, verdict on tap (spinner then an explicit "image without metadata" / "unknown workflow" message) — anticipating the check would have required downloading every PNG on swipe, prohibitive on 4G. Amended (2026-07-28): also enabled for videos — the recipe comes from `/history` (native `SaveVideo` lists the `.mp4` under `outputs.images`); a manifest holding several LoRA chains now attributes each to its own field (was merging them), and the matcher tolerates optional branches switched off via `bypassNodes` (e.g. last-frame).
- [x] Editable pre-filled form → new seed by default → `POST /prompt`. Amended (2026-08-05): the source image's seed travels alongside the values (`seeds` route param, never a form value) and is offered under the seed field — one tap to freeze the noise and iterate on the prompt alone. Generic: it lives in the `seed` field renderer and in the Detect & Replace shared seed (`ZonesField`), so every workflow gets it.
- [x] Case not handled in the MVP: workflow unknown to the app (valid metadata but a different graph) → explicit message, no raw re-queue attempt (v2 backlog: re-queue of the graph as-is).

**Deliverable**: long-press/open an image → "Create a variant" → job queued with the same parameters, different seed (or the original one, on request).

Related (2026-08-05): the file details sheet (swipe up in the full-screen viewer) now also reads the recipe — model, prompts, **seed**, sampling, LoRAs — via the same extraction, so consulting the seed no longer requires going through the variant flow.

## Sprint 5 — Polish & distribution (1 day)

- [x] Local "job finished" / "job failed" notification (emitted when the app is not active; covers the recent background — iOS closes the WS ~30 s after backgrounding; remote push out of scope).
- [x] Dark mode (native since Sprint 1), haptics (interrupt, clear, swipe-delete, launch), Komfy icon + splash ("K" as a node graph, generated in assets/images).
- [ ] **(to do on device)** Final verification: full real journey (queue 3 jobs → follow → delete 1 → interrupt → gallery) on iOS **and** Android, at home **and** on 4G/5G via Tailscale.
- [x] Security check: no secret in the repo (scan OK). — [ ] **(to do)** port 8188 unreachable outside the tailnet (test from a non-enrolled device).
- [x] Distribution — **decision: option A (Expo Go + EAS Update)**, zero Xcode, zero paid account: `eas update` publishes the JS bundle, the app launches from Expo Go without a dev server (procedure in the README). Moving to `eas build`/TestFlight (option B, paid Apple Developer account) stays possible without code changes. — [ ] **(to do)** `eas login` + `eas init` + `eas update:configure` + first `eas update`. Amended (2026-12-06): in practice the app is installed as a native Release build (`npm run native`, since 2026-09-14, free personal team, 7-day expiry), and `app.json` has no EAS `projectId` yet. Option A would also need an SDK upgrade first: the App Store Expo Go only runs the latest SDK, and the app is on 54.
- [x] README: server setup (ComfyUI flags, Tailscale, listing extension), app setup, EAS Update publishing, adding a new workflow, security, structure.

**Deliverable**: app installed on the phone, usable daily.

---

## Sprint 6 — Remote power & live console (post-MVP)

- [x] **Supervisor** (`server/supervisor/`) — dependency-free Node service, boot-installed (launchd / systemd / Task Scheduler), Tailscale-bound on port 8189, owning the ComfyUI process lifecycle. `GET /health`, `POST /start`·`/stop` (bearer token), `GET /ws` log stream, anti-double-launch guard (endpoints in api-notes).
- [x] **Live console** — `start-comfy.*` `tee` ComfyUI's output to a per-session `logs/comfyui.log`; the supervisor tails it → in-app terminal (`app/comfy-console.tsx`), so logs stream whether ComfyUI was started from the app **or** by hand (`npm run comfy`).
- [x] **Server power card** (Settings) — three states (unreachable / off / on) + Turn on/off, driven by `useSupervisor` (health poll); the "went unreachable" transition is caught via `errorUpdatedAt`/`dataUpdatedAt`, not `isError` (react-query keeps stale data).
- [x] **Pairing** — `npm run pair` prints a `komfy://setup` QR (server URL + supervisor URL + token); scanned in-app (`PairingScanner`, expo-camera — included in Expo Go), pasted, or opened as an OS deep link. Manual entry still works (a bare IP/host gets `:8188`).
- [x] **(added 2026-11-19 to 2026-11-30)** Attention modes and a `/restart` route, LaunchAgent fixes (interactive job, `/usr/sbin` on the PATH for `lsof`), `npm run supervisor:stop` to stop every running instance, OpenMP pinned to the performance cores in `start-comfy.sh`.
- [ ] **(to do on device)** Full journey on iOS + Android: pair by QR → turn on → watch console → turn off.

**Deliverable**: turn the ComfyUI server on/off from the phone, with a live console.

## Sprint 7: Video & voice (post-MVP)

Same pattern for every heavy model: a custom node shipped in `server/` runs the engine out of process, ComfyUI stays the only backend (queue, history, gallery, remix). Decisions in [Frozen decisions](#frozen-decisions).

- [x] **LTX 2.5 video** through `komfy-ltx-mlx` and the `ltx-2-mlx` CLI: text, image, image + voice (talking video, optional last image and silence), keyframes from a first to a last image with a timeline and media picker. Character references (Ingredients sheets), stacked LoRAs, recipe embedded in the mp4 so videos remix like images.
- [x] **x2 video upscale**, then the **two-character upscale** (`ltx25-cast-upscale`, 2026-11-28): one pass per character LoRA, each face merged back from its own pass by `komfy-faces`; the merge alone is offered as "faces only" (`face-composite`).
- [x] **VoxCPM2 voice** (`komfy-voxcpm`, 2026-11-25): one engine for 30 languages, emotion or tone clip, optional CosyVoice3 voice conversion. Replaced the IndexTTS and XTTS nodes tried the same week.
- [x] Video-aware library: thumbnails, details sheet (duration, track size), save the paused frame to Photos, "Use in" to chain an output into the next workflow.

**Deliverable**: from the phone, write a line, voice it, turn a still into a talking clip, upscale it with up to two characters.

---

## Workflow catalogue

As grouped on the Create screen's engine cards (`src/workflows/catalog.ts`, `ENGINES`). Every manifest lives in `src/workflows/<id>.ts`.

| Card      | Workflows (manifest id), by section                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------- |
| Krea 2    | Image: `krea2-text2img`, `krea2-img2img`, `krea2-edit`, `krea2-depth` · Zones: Repaint family `krea2-anypaint-inpaint`, `krea2-draw-replace`, `inpaint-draw`, Detect `krea2-faceswap` · Frame and resolution: `krea2-outpaint`, `krea2-upscale` |
| FIBO 2.0  | Quick edit family: `fibo2-edit`, `fibo2-zone`                                                             |
| LTX 2.5   | Video family: `ltx25-t2v`, `ltx25-i2v`, `ltx25-a2v`, `ltx25-flf`, `ltx25-layout` (experimental) · Replace a person: `genjutsu` (experimental) · Upscale family: `ltx25-upscale`, `ltx25-cast-upscale`, `face-composite` |
| Audio     | Voice: `voxcpm-voice` · Sound effects: `sound-effect` · Audio processing: `voice-isolate`, `audio-ambience`, `audio-normalize` |

---

## Next steps

Proposed order, as of 2026-12-09.

1. **Release `develop` to `main`.** 120 commits since 2026-09-14. Tagging stays with the maintainer.
2. **Tests for the mask rasterizer.** The CI and the tests on `patch.ts` and `match.ts` shipped on 2026-12-07 (PR #61). `utils/maskRaster.ts` and `utils/png.ts`, which draw and encode every painted mask, still have no tests.
3. **Expo SDK 54 to current (58).** Two config plugins (`withPodsDeploymentTarget`, `withSceneLifecycle`) patch around the iOS 27 SDK; a recent SDK should make them unnecessary, and it is the prerequisite for the Expo Go path. Risk: Reanimated, expo-video and expo-camera majors to re-check on device.
4. **On-device pass**, one session for every open check: Sprint 5 full journey (iOS and Android), port 8188 from a non-enrolled device, Sprint 6 pairing journey, outpaint editor gestures. Android has never been run beyond declaring the package and permissions.
5. **Backlog picks** once the above is green: restore from the trash, relaunch a job from the history, raw graph re-queue.

---

## Out of MVP scope (v2 backlog)

~~Image upload into the gallery~~ (done — upload into `input`, now a browsable gallery root alongside `output`) · ~~emptying the trash from the app~~ (done — Settings → Empty trash, permanent, with a file-count/size confirmation) · restoring files from the trash (batch and/or individual) · ~~workflow editing in the app~~ (shipped 2026-07-17 for imported workflows, removed with the runtime import on 2026-12-06) · remote push notifications · multi-server · enriched history with generation parameters · relaunching a job from the history · remixing images whose workflow is not embedded in the app (raw graph re-queue) · ~~server capability check~~ (done 2026-07-16 — Workflows cards flag missing custom nodes/model files against `/object_info/{NodeName}`, cf. api-notes) · ~~model choice from the server's installed files~~ (done 2026-07-16 — `model` field kind fed by the target's `/object_info` enum, family `filter`, per-workflow `remember`; the KREA2 workflows' UNet is now pickable) · ~~runtime workflow import~~ (shipped 2026-07-17, removed 2026-12-06: see the Workflows decision in [Frozen decisions](#frozen-decisions)).

## Frozen decisions

| Topic     | Decision                                                                                    |
| --------- | ------------------------------------------------------------------------------------------- |
| Stack     | Expo + React Native + TypeScript, Expo Router, Zustand, TanStack Query                      |
| Network   | Tailscale only (bind to the Tailscale IP, never 0.0.0.0, never internet exposure)           |
| Backend   | None — native ComfyUI API only                                                              |
| Workflows | Embedded (API JSON + manifest), added as code. The runtime import (paste an API graph, fields inferred on the phone) was removed on 2026-12-06: its inference knew only core nodes (`CLIPTextEncode`, `SaveImage`, model-only LoRA chains), so it found no prompt on half of Komfy's own graphs and no output node on any video graph, and a value shared by several nodes (a size, a seed) was patched into one of them only |
| Gallery   | Read via `/internal/files` + `/view` (+ komfy-listing extension), the whole Library tab |
| Prompts   | Written by the user, never generated by the app. The Ollama prompt-writing workflows and the phone-side prompt library were removed on 2026-12-09: a side path that crowded the Create screen, which now opens on the four engine cards; the Library tab opens straight on the gallery |
| Video (LTX 2.5) | Run through MLX out of process: the `komfy-ltx-mlx` custom node calls the `ltx-2-mlx` CLI, so ComfyUI stays the single backend (queue, history, gallery, remix). LTX 2.5 on PyTorch MPS is ~16× slower. Distilled mode only: with a character LoRA the CFG modes (two-stage, HQ, one-stage) spoke in voice-over with mannered gestures, so they were removed with the LTX 2.3 GGUF workflow (2026-11-21); final quality comes from the x2 video upscale |
| Voice (VoxCPM2) | Same out-of-process pattern as the video node: the `komfy-voxcpm` node runs VoxCPM2 in its own virtualenv and returns an mp4 (waveform over the speech, recipe embedded), so a generated voice goes through the gallery, remix and "Use in" like a clip, into the talking video or back as the tone of the next line. One engine for every language (30, detected from the text) and two ways to set the tone: an emotion turned into a short instruction, or a tone clip that VoxCPM2 continues. Picked on a 2026-11-25 bench against CosyVoice3 and Zonos, two French voices rated by ear: best as instructed emotions, and every tone-clip take rated good or top. A clip from another speaker keeps its own timbre unless converted first, hence the optional CosyVoice3 voice conversion (CPU, about 30 s). The `engine` combo lists VoxCPM2 only when its virtualenv and weights are found, so the app's /object_info check dims the entry when it is missing |
| Sound effects (2026-12-10) | Stable Audio 3 small-sfx (0.6 B) run natively by ComfyUI, picked on a blind bench (16 prompts drawn from community reports, rated by ear) against the official MLX runtime, the medium model and the non-distilled base: as usable as MLX (15 of 16 against 16), faster (0.5 s against 0.9 s a clip) and nothing to install beyond two model files. On MPS ComfyUI decodes its VAE in bfloat16, which adds a hiss about 25 dB under the sound: the graph ends on `KomfySoundEffect`, which decodes with a float32 copy of the VAE rather than the global `--fp32-vae` flag. 8 steps, cfg 1 (a negative prompt is a no-op there), the description prefixed with `TrackType: SFX` |
| Voice isolation and loudness (2026-12-09) | Isolation: one pass of Kimberley Jensen's Mel-Band Roformer vocals model through python-audio-separator, in its own virtualenv like VoxCPM2 (same `komfy-voxcpm` package, `KomfyVoiceIsolate`). Best vocals SDR in audio-separator's list (12.6 against 11.8 for BS-Roformer, 10.8 for Demucs v4). On a 25 s French line mixed with a synth chord and pink noise it went from -7.8 to 16.3 dB SI-SDR; a second Mel-Roformer denoise pass added nothing (16.27 both ways), so there is none. Limits: a singer stays, every speaker stays. Loudness (`KomfyAudioNormalize`): ffmpeg's two-pass loudnorm, no model; keep (one gain) or even out (dynaudnorm over about 3 s first, which brought two halves 19 LU apart to 0.4 LU) |
| Several characters (video) | One x2 upscale per character LoRA, then each face merged from its own pass (`komfy-faces`, recognition against a reference photo). ltx-2-mlx fuses every LoRA into the weights, so one LoRA per character in a single pass drifts every face toward every character; measured 2026-11-28, each LoRA kept its own face and damaged the other |

## Repo structure

Curated tree, detailed in the README §Structure.

```
komfy/
├── src/app/              # screens (Expo Router): tabs create · activity · library · settings, then engine/[key], workflow/[id], comfy-console
├── src/api/              # client.ts, supervisor.ts, ws.ts, types.ts
├── src/workflows/        # manifests + frozen API graphs, catalog, patch, match (remix)
├── src/store/ · hooks/ · components/ · i18n/ · theme/ · utils/
├── server/               # komfy-listing, komfy-ltx-mlx, komfy-faces, komfy-voxcpm, supervisor
├── scripts/ · plugins/   # launch, pairing, native build · Expo config plugins
├── docs/api-notes.md     # real endpoint responses (local, git-ignored)
└── README.md
```
