/**
 * Graph patching: clones the frozen JSON and replaces the targeted node
 * values with the form fields, before POST /prompt.
 */

import i18n from '../i18n';
import type { NodeInfo, PromptGraph } from '../api/types';
import { getLoraMaxCount } from '../store/settings';
import {
  hasExpansion,
  maxSide,
  OUTPAINT_MIN_SIDE,
  OUTPAINT_SIDES,
  planOutpaint,
  restoreGeometry,
} from './outpaint';
import { isHeif } from '../utils/media';
import { isNodeLoras, patchNodeLoras } from './nodeLoras';
import {
  clipFrames,
  hasStretchPrompts,
  keyProblems,
  serializeKeyframes,
  sortKeys,
} from './keyframes';
import { GGUF_UNET_LOADER } from './requirements';
import { DEFAULT_GUIDE_SIZE, isFieldShown } from './types';
import type {
  DimensionsValue,
  FieldValues,
  ChainLorasField,
  KeyframesValue,
  LoraSelection,
  ModelField,
  ModelSourceField,
  ModelSourceValue,
  OutpaintField,
  OutpaintValue,
  PatchTarget,
  SelectOption,
  WorkflowManifest,
  ZoneValue,
  ZonesField,
  ZonesValue,
} from './types';

/**
 * Latent node constraint. The VAE downsamples by 8, so pixel dimensions must
 * be multiples of 8. EmptySD3LatentImage advertises step 16 in /object_info,
 * but that is only the widget-increment hint — ComfyUI validates min/max, never
 * step, and Flux/SD3 pad the latent internally then crop back to the requested
 * size, so step-8 values (e.g. 1920×1080) generate at the exact size asked.
 */
export const DIMENSION_STEP = 8;
export const DIMENSION_MIN = 256;
export const DIMENSION_MAX = 4096;

/** Effective dimensions (inversion applied) of a dimensions field value. */
export function effectiveDimensions(v: DimensionsValue): {
  width: number;
  height: number;
} {
  return v.inverted
    ? { width: v.height, height: v.width }
    : { width: v.width, height: v.height };
}

/**
 * 31-bit seed, well within the KSampler range.
 */
export function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}

/**
 * Parses a number tolerating the decimal comma: the iOS keyboard in the FR
 * locale only offers "," as a separator, while `Number()` requires ".".
 */
export function parseNumber(value: unknown): number {
  if (typeof value === 'string') return Number(value.replace(',', '.'));
  return Number(value);
}

function applyPatch(
  graph: PromptGraph,
  target: PatchTarget,
  value: string | number | [string, number],
): void {
  const node = graph[target.nodeId];
  if (!node) throw new Error(`Node ${target.nodeId} missing from the graph`);
  node.inputs[target.input] = value;
}

/**
 * Applies a `model` field value. On a ggufLoader field, a `.gguf` file swaps
 * the target UNETLoader for ComfyUI-GGUF's UnetLoaderGGUF in place: same node
 * id, same MODEL output slot, so every consumer stays wired; the GGUF loader
 * takes no weight_dtype. Any other file keeps the frozen loader.
 */
function applyModelValue(
  graph: PromptGraph,
  field: ModelField,
  value: string,
): void {
  const node = graph[field.target.nodeId];
  if (field.ggufLoader && /\.gguf$/i.test(value)) {
    node.class_type = GGUF_UNET_LOADER;
    delete node.inputs.weight_dtype;
  }
  applyPatch(graph, field.target, value);
}

/**
 * Validation errors by field.key; empty object = valid form. `nodeInfo` (the
 * server's schemas, when known) only adds checks that need the server; an
 * unknown or unfetched schema never blocks.
 */
export function validate(
  manifest: WorkflowManifest,
  values: FieldValues,
  nodeInfo?: Record<string, NodeInfo | null>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of manifest.fields) {
    // Hidden fields (showWhen unmet) are neither shown nor validated — their
    // value is moot (the controlling toggle removes the target node).
    if (!isFieldShown(field, values)) continue;
    const value = values[field.key];
    if (field.kind === 'text' && field.required) {
      if (typeof value !== 'string' || value.trim() === '') {
        errors[field.key] = i18n.t('validation.required');
      }
    }
    if (field.kind === 'model' && field.required &&
        (typeof value !== 'string' || value === '' || value === 'None')) {
      errors[field.key] = i18n.t('validation.modelRequired');
    }
    if (manifest.id === 'ltx25-t2v' && field.kind === 'model' && field.key === 'voicePreset' &&
        typeof value === 'string' && value !== field.default &&
        !nodeAcceptsInput(manifest, nodeInfo, field.target.nodeId, field.target.input)) {
      errors[field.key] = i18n.t('wf.ltx25.voicePresetOutdated');
    }
    if (field.kind === 'image' && field.required) {
      if (typeof value !== 'string' || value === '') {
        errors[field.key] = i18n.t('validation.imageRequired');
      }
    }
    // A HEIC already on the server (uploaded before the JPEG conversion, or
    // prefilled by a remix) would be read as its first tile only: refuse it
    // rather than render one corner of the photo (cf. utils/imageUpload).
    if (field.kind === 'image' && typeof value === 'string' && isHeif(value)) {
      errors[field.key] = i18n.t('validation.imageHeic');
    }
    if ((field.kind === 'audio' || field.kind === 'video') && field.required) {
      if (typeof value !== 'string' || value === '') {
        errors[field.key] = i18n.t(
          field.kind === 'audio' ? 'validation.audioRequired' : 'validation.videoRequired',
        );
      }
    }
    if (field.kind === 'mask' && field.required) {
      if (typeof value !== 'string' || value === '') {
        errors[field.key] = i18n.t('validation.maskRequired');
      }
    }
    if (field.kind === 'dimensions') {
      const v = value as DimensionsValue | undefined;
      const dims = [v?.width, v?.height];
      if (dims.some((d) => d == null || !Number.isInteger(d))) {
        errors[field.key] = i18n.t('validation.integerDims');
      } else if (dims.some((d) => (d as number) < DIMENSION_MIN || (d as number) > DIMENSION_MAX)) {
        errors[field.key] = i18n.t('validation.dimRange', { min: DIMENSION_MIN, max: DIMENSION_MAX });
      } else if (dims.some((d) => (d as number) % DIMENSION_STEP !== 0)) {
        errors[field.key] = i18n.t('validation.dimStep', { step: DIMENSION_STEP });
      }
    }
    if (field.kind === 'zones') {
      const v = value as ZonesValue | undefined;
      // allZones: only zones[0] is patched — the others are dormant, so
      // neither bypass nor the count constrain anything.
      const active: ZoneValue[] = v?.allZones
        ? v.zones.slice(0, 1)
        : v?.zones.filter((z) => !z.bypass) ?? [];
      // Per-zone LoRA cap: the global setting (null = no limit).
      const loraCap = getLoraMaxCount();
      if (!v || v.zones.length === 0) {
        errors[field.key] = i18n.t('validation.atLeastOneZone');
      } else if (active.length === 0) {
        errors[field.key] = i18n.t('validation.allBypassed');
      } else if (
        !v.allZones &&
        field.maxZones != null &&
        v.zones.length > field.maxZones
      ) {
        errors[field.key] = i18n.t('zones.maxZones', { count: field.maxZones });
      } else if (active.some((z) => z.prompt.trim() === '')) {
        errors[field.key] = i18n.t('validation.promptRequired');
      } else if (loraCap != null && active.some((z) => z.loras.length > loraCap)) {
        errors[field.key] = i18n.t('validation.maxLorasPerZone', { count: loraCap });
      } else if (
        active.some(
          (z) =>
            !Number.isFinite(z.denoise) || z.denoise < 0.05 || z.denoise > 1,
        )
      ) {
        errors[field.key] = i18n.t('validation.denoiseRange');
      } else if (
        field.dilation != null &&
        active.some(
          (z) =>
            z.dilation != null &&
            (!Number.isInteger(z.dilation) ||
              z.dilation < field.dilation!.min ||
              z.dilation > field.dilation!.max),
        )
      ) {
        errors[field.key] = i18n.t('validation.dilationRange', {
          min: field.dilation.min,
          max: field.dilation.max,
        });
      } else if (!Number.isInteger(v.steps) || v.steps < 1 || v.steps > 30) {
        errors[field.key] = i18n.t('validation.stepsRange');
      }
    }
    if (field.kind === 'modelSource') {
      const v = resolveModelSource(field, value);
      if (v.mode === 'checkpoint') {
        if (v.checkpoint.trim() === '')
          errors[field.key] = i18n.t('validation.modelRequired');
      } else if (
        v.unet.trim() === '' ||
        v.clip.trim() === '' ||
        v.clipType.trim() === '' ||
        v.vae.trim() === ''
      ) {
        errors[field.key] = i18n.t('validation.modelRequired');
      }
    }
    if (field.kind === 'outpaint') {
      const v = value as OutpaintValue | undefined;
      if (!v || !v.sourceWidth || !v.sourceHeight || v.pendingScale) {
        // The image field reports a missing picture itself; a picture whose
        // size is still being read cannot be planned yet.
        if (values[field.sourceKey]) {
          errors[field.key] = i18n.t('validation.outpaintMeasuring');
        }
      } else if (!hasExpansion(v)) {
        errors[field.key] = i18n.t('validation.outpaintEmpty');
      } else if (
        OUTPAINT_SIDES.some((s) => v[s] > 0 && v[s] < OUTPAINT_MIN_SIDE)
      ) {
        errors[field.key] = i18n.t('validation.outpaintMinSide', {
          min: OUTPAINT_MIN_SIDE,
        });
      } else if (
        OUTPAINT_SIDES.some(
          (s) => !Number.isInteger(v[s]) || v[s] < 0 || v[s] > maxSide(v, s),
        )
      ) {
        errors[field.key] = i18n.t('validation.invalidNumber');
      }
    }
    if (field.kind === 'loras' && Array.isArray(value)) {
      const cap = getLoraMaxCount();
      const loras = value as LoraSelection[];
      const range = field.strengthRange;
      if (cap != null && loras.length > cap) {
        errors[field.key] = i18n.t('lora.max', { count: cap });
      } else if (loras.some((l) => !Number.isFinite(l.strength))) {
        errors[field.key] = i18n.t('validation.invalidStrength');
      } else if (
        range &&
        loras.some((l) => l.strength < range.min || l.strength > range.max)
      ) {
        errors[field.key] = i18n.t('validation.strengthRange', range);
      } else if (
        isNodeLoras(field) &&
        loras.length > 1 &&
        !nodeAcceptsInput(manifest, nodeInfo, field.nodeInputs.nodeId, field.nodeInputs.extra)
      ) {
        // A server whose node predates the list ignores the input it does not
        // declare: every LoRA after the first would be dropped without a word.
        errors[field.key] = i18n.t('lora.serverOutdated');
      }
    }
    if (field.kind === 'keyframes') {
      const v = value as KeyframesValue | undefined;
      const keys = sortKeys(v?.keys ?? []);
      if (v && keys.length > 0) {
        const frames = clipFrames(
          parseNumber(values[field.durationKey]),
          parseNumber(values[field.fpsKey]),
        );
        const problems = frames == null ? [] : keyProblems(keys, frames);
        const bad = problems.findIndex((p) => p != null);
        if (frames == null) {
          errors[field.key] = i18n.t('keyframes.needsDuration');
        } else if (keys.length > field.maxKeys) {
          errors[field.key] = i18n.t('keyframes.tooMany', { count: field.maxKeys });
        } else if (bad >= 0) {
          errors[field.key] = i18n.t(`keyframes.problem.${problems[bad]}`, {
            n: bad + 1,
            frame: keys[bad].frame,
            last: frames - 1,
          });
        } else if (
          field.tileFramesKey &&
          hasStretchPrompts(v) &&
          parseNumber(values[field.tileFramesKey]) > 1
        ) {
          errors[field.key] = i18n.t('keyframes.promptsNeedOneTile');
        } else if (
          !nodeAcceptsInput(manifest, nodeInfo, field.target.nodeId, field.target.input)
        ) {
          // A node older than the timeline would drop the input silently and
          // render a plain first/last clip.
          errors[field.key] = i18n.t('keyframes.serverOutdated');
        }
      }
    }
    if (field.kind === 'number') {
      const n = parseNumber(value ?? field.default);
      if (!Number.isFinite(n)) errors[field.key] = i18n.t('validation.invalidNumber');
      else if (field.integer && !Number.isInteger(n))
        errors[field.key] = i18n.t('validation.integerExpected');
      else if (field.min != null && n < field.min)
        errors[field.key] = i18n.t('validation.min', { min: field.min });
      else if (field.max != null && n > field.max)
        errors[field.key] = i18n.t('validation.max', { max: field.max });
    }
  }
  return errors;
}

/**
 * False only when the server's schema of the node is known and lacks the
 * input (a custom node older than the app). Unknown = assume it does.
 */
function nodeAcceptsInput(
  manifest: WorkflowManifest,
  nodeInfo: Record<string, NodeInfo | null> | undefined,
  nodeId: string,
  input: string,
): boolean {
  const classType = manifest.graph[nodeId]?.class_type;
  const info = classType ? nodeInfo?.[classType] : undefined;
  if (!info?.input) return true;
  return input in (info.input.required ?? {}) || input in (info.input.optional ?? {});
}

/** Live connection at an input, else a fallback [nodeId, output]. */
function connFrom(
  value: unknown,
  fallback: [string, number],
): [string, number] {
  return Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    typeof value[1] === 'number'
    ? [value[0], value[1]]
    : fallback;
}

/**
 * Inserts the LoRA chain into the graph:
 * MODEL source → lora 1 → … → lora N → every MODEL target.
 * The field's `fixed` LoRAs open the chain, ahead of the user's selection.
 * With nothing to insert at all, the graph stays intact (targets already
 * wired to the source in the frozen JSON).
 */
function insertLoraChain(
  graph: PromptGraph,
  field: ChainLorasField,
  loras: LoraSelection[],
): void {
  // Every consumer gone (an earlier select dropped the branch that used the
  // MODEL — e.g. the upscale "sans diffusion" mode): building the chain would
  // only litter the prompt with loaders feeding nothing.
  if (!field.modelTargets.some((t) => graph[t.nodeId])) return;
  // Upstream = whatever currently feeds the first target. A modelSource field
  // patched earlier may have rewired it (checkpoint vs diffusion loader), so
  // the live connection wins; the field source is the fallback. For every
  // existing workflow the two are equal (source == frozen target value), so
  // this changes nothing there.
  const firstModel = field.modelTargets[0];
  let prevModel = connFrom(
    firstModel ? graph[firstModel.nodeId]?.inputs?.[firstModel.input] : undefined,
    [field.modelSource.nodeId, field.modelSource.output],
  );
  // Namespaced by field.key: a manifest may hold several loras fields, each
  // inserting its own chain — a shared
  // `komfy_lora_N` id would collide across them.
  const chain = field.fixed != null ? [...field.fixed, ...loras] : loras;
  chain.forEach((lora, i) => {
    const id = `komfy_lora_${field.key}_${i + 1}`;
    if (graph[id]) throw new Error(`Node id collision: ${id}`);
    graph[id] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: prevModel,
        lora_name: lora.name,
        strength_model: lora.strength,
      },
      _meta: { title: `LoRA ${i + 1}: ${lora.name}` },
    };
    prevModel = [id, 0];
  });
  // Consumers an earlier select removed (e.g. UltimateSDUpscale in the upscale
  // "sans diffusion" mode, where LoRAs are meaningless anyway) are skipped: the
  // chain is simply left dangling and pruned with the rest of the dead branch.
  for (const target of field.modelTargets) {
    if (graph[target.nodeId]) applyPatch(graph, target, prevModel);
  }
}

/**
 * Applies one select option to a graph: its patches, then the two kinds of node
 * removal. Exported because match.ts replays the options onto the manifest
 * graph to recognise which variant produced an extracted graph — a select that
 * reshapes the graph cannot be recovered from literal values alone.
 */
export function applySelectOption(
  graph: PromptGraph,
  option: SelectOption,
): void {
  for (const patch of option.patches) {
    // A select may drive a node an earlier select toggled off (e.g. the upscale
    // tile size, whose UltimateSDUpscale is gone in the "sans diffusion"
    // mode): the value is then moot — skip rather than throw.
    if (!graph[patch.target.nodeId]) continue;
    // Same for a link to a node an earlier select dropped (genjutsu's second
    // character, when the first frame is provided).
    if (Array.isArray(patch.value) && !graph[patch.value[0]]) continue;
    applyPatch(graph, patch.target, patch.value);
  }
  // Mid-chain nodes toggled off: delete and short-circuit (CTRL+B).
  passthroughBypass(graph, option.passthroughNodes ?? []);
  // Optional branch toggled off: drop the nodes this option bypasses, then
  // unplug every input still reading one of them (an optional socket left
  // empty, e.g. the second reference image of the KREA2 edit).
  dropNodes(graph, option.bypassNodes ?? []);
}

/**
 * Deletes the nodes, then unplugs every input still reading one of them. Only
 * safe for sinks nothing reads from, or for nodes feeding optional sockets: a
 * required input left unplugged is rejected by the server.
 */
export function dropNodes(graph: PromptGraph, nodeIds: string[]): void {
  const dropped = new Set(nodeIds);
  if (dropped.size === 0) return;
  for (const nodeId of dropped) delete graph[nodeId];
  for (const node of Object.values(graph)) {
    for (const [input, value] of Object.entries(node.inputs)) {
      if (
        Array.isArray(value) &&
        typeof value[0] === 'string' &&
        dropped.has(value[0])
      ) {
        delete node.inputs[input];
      }
    }
  }
}

/**
 * Bypass = passthrough: for each entry, delete `nodeId` and rewire every input
 * reading `[nodeId, output]` to whatever `graph[nodeId].inputs[input]` holds
 * right now — mirroring ComfyUI's CTRL+B (the node vanishes, its signal flows
 * straight through). The upstream is read live, so it may be a node created
 * earlier at patch time (e.g. a loras-chain tail whose id is only known then);
 * the select field must therefore be ordered after whatever builds it.
 */
function passthroughBypass(
  graph: PromptGraph,
  entries: { nodeId: string; output: number; input: string }[],
): void {
  for (const { nodeId, output, input } of entries) {
    const node = graph[nodeId];
    if (!node) continue;
    const upstream = node.inputs[input];
    for (const consumer of Object.values(graph)) {
      for (const [key, value] of Object.entries(consumer.inputs)) {
        if (Array.isArray(value) && value[0] === nodeId && value[1] === output) {
          consumer.inputs[key] = upstream;
        }
      }
    }
    delete graph[nodeId];
  }
}

/** Default destination folder under output/. */
export const DEFAULT_OUTPUT_DIR = 'komfy';

/**
 * Cleans a user-chosen output subfolder: normalized separators, no
 * leading/trailing slash, `.`/`..` segments and control characters
 * rejected. ComfyUI refuses to write outside output/ anyway (verified,
 * cf. api-notes §execution_error) — this just avoids the launch error.
 */
export function sanitizeOutputDir(dir: string): string {
  return dir
    .replace(/\\/g, '/')
    .replace(/[\u0000-\u001f:]/g, '')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s !== '' && s !== '.' && s !== '..')
    .join('/');
}

/**
 * Inserts one zone's pass: prompt + LoRA chain →
 * DetailerForEach over `segs`, applied on top of `image`. Returns the
 * detailer's IMAGE output. DetailerForEach parameters taken from a proven
 * FaceDetailer workflow (cfg 1, euler/simple, feather 5…).
 */
function insertZonePass(
  graph: PromptGraph,
  field: ZonesField,
  zone: ZoneValue,
  opts: {
    prefix: string;
    segs: [string, number];
    image: [string, number];
    seed: number;
    steps: number;
    title: string;
  },
): [string, number] {
  const { prefix } = opts;
  if (graph[`${prefix}_detailer`]) {
    throw new Error(`Node id collision: ${prefix}_detailer`);
  }

  graph[`${prefix}_prompt`] = {
    class_type: 'CLIPTextEncode',
    inputs: {
      clip: [field.clipSource.nodeId, field.clipSource.output],
      text: zone.prompt,
    },
    _meta: { title: `${opts.title} prompt` },
  };

  // Zone-specific LoRA chain.
  let model: [string, number] = [
    field.modelSource.nodeId,
    field.modelSource.output,
  ];
  zone.loras.forEach((lora, j) => {
    const id = `${prefix}_lora_${j + 1}`;
    graph[id] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model,
        lora_name: lora.name,
        strength_model: lora.strength,
      },
      _meta: { title: `LoRA ${prefix}.${j + 1}: ${lora.name}` },
    };
    model = [id, 0];
  });

  // Detail level: the crop is regenerated at guide_size; max_size
  // (anti-overflow ceiling) follows at 2× to leave room for elongated crops.
  const guideSize = zone.guideSize ?? DEFAULT_GUIDE_SIZE;

  graph[`${prefix}_detailer`] = {
    class_type: 'DetailerForEach',
    inputs: {
      image: opts.image,
      segs: opts.segs,
      model,
      clip: [field.clipSource.nodeId, field.clipSource.output],
      vae: [field.vaeSource.nodeId, field.vaeSource.output],
      guide_size: guideSize,
      guide_size_for: true,
      max_size: guideSize * 2,
      seed: opts.seed,
      steps: opts.steps,
      cfg: 1.0,
      sampler_name: 'euler',
      scheduler: 'simple',
      positive: [`${prefix}_prompt`, 0],
      negative: [field.negativeSource.nodeId, field.negativeSource.output],
      denoise: zone.denoise,
      feather: 5,
      noise_mask: true,
      force_inpaint: true,
      wildcard: '',
      cycle: 1,
      inpaint_model: false,
      noise_mask_feather: 20,
    },
    _meta: { title: `${opts.title} — detect & replace` },
  };
  return [`${prefix}_detailer`, 0];
}

/**
 * Shared dilation actually patched into the graph — the base a per-zone
 * value is expressed as a delta of. Read back from the node rather than from
 * the form, so the two can never disagree (the number field driving it is
 * patched first, cf. ZonesField.dilation). Absent or unreadable ⇒ null: no
 * base, so no per-zone override is inserted.
 */
function sharedDilation(graph: PromptGraph, field: ZonesField): number | null {
  if (!field.dilation) return null;
  const node = graph[field.dilation.nodeId];
  if (!node) return null;
  const n = Number(node.inputs[field.dilation.input]);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * Per-zone modified area. ImpactDilateMaskInSEGS dilates (or erodes, on a
 * negative value) the mask of each SEG without touching its bbox or its crop
 * region — exactly what BboxDetectorSEGS.dilation does at detection time
 * (verified in Impact Pack: `dilate_masks` rewrites the mask only, the bbox
 * the crop is derived from is passed through). So applying the difference
 * here is equivalent to having detected that zone with its own dilation,
 * minus the re-detection: one detection still feeds every zone, and the
 * left → right numbering stays shared. The regenerated area is still bounded
 * by the crop region (crop_factor), as it already was.
 */
const SEGS_DILATION_LIMIT = 512;

function insertZoneDilation(
  graph: PromptGraph,
  prefix: string,
  segs: [string, number],
  zone: ZoneValue,
  base: number | null,
  title: string,
): [string, number] {
  if (zone.dilation == null || base == null) return segs;
  const delta = Math.round(zone.dilation) - base;
  if (delta === 0) return segs;
  const id = `${prefix}_dilate`;
  graph[id] = {
    class_type: 'ImpactDilateMaskInSEGS',
    inputs: {
      segs,
      dilation: Math.max(
        -SEGS_DILATION_LIMIT,
        Math.min(SEGS_DILATION_LIMIT, delta),
      ),
    },
    _meta: { title: `${title} — modified area ${zone.dilation}px` },
  };
  return [id, 0];
}

/**
 * Inserts the Detect & Replace passes and rewires the imageTargets to the
 * last one.
 *  - allZones: a single pass fed the raw SEGS. DetailerForEach loops over
 *    every seg of the batch (seed + i per zone), so any number of zones is
 *    covered by one pass — no filter node, nothing to enumerate. The shared
 *    dilation applies as-is: a per-zone override would have nothing to
 *    single out, so it is ignored here (the form hides it in this mode).
 *  - otherwise: one pass per zone, each behind an ordered SEGS filter
 *    (take_start = zone number, ascending x1 = left → right), optionally
 *    followed by its own dilation, chained in series on the image.
 */
function insertZonesChain(
  graph: PromptGraph,
  field: ZonesField,
  value: ZonesValue,
): void {
  const seedBase =
    value.seed === 'random' || value.seed == null
      ? randomSeed()
      : Number(value.seed);

  let previousImage: [string, number] = [
    field.imageSource.nodeId,
    field.imageSource.output,
  ];

  if (value.allZones) {
    previousImage = insertZonePass(graph, field, value.zones[0], {
      prefix: 'komfy_all_zones',
      segs: [field.segsSource.nodeId, field.segsSource.output],
      image: previousImage,
      seed: seedBase,
      steps: value.steps,
      title: 'Every zone',
    });
  } else {
    value.zones.forEach((zone, i) => {
      // Bypass: zone i keeps its number but no pass is inserted.
      if (zone.bypass) return;
      const prefix = `komfy_zone_${i + 1}`;

      graph[`${prefix}_filter`] = {
        class_type: 'ImpactSEGSOrderedFilter',
        inputs: {
          segs: [field.segsSource.nodeId, field.segsSource.output],
          target: 'x1',
          order: false, // ascending → zones numbered left to right
          take_start: i,
          take_count: 1,
        },
        _meta: { title: `Zone #${i + 1} (left → right)` },
      };

      previousImage = insertZonePass(graph, field, zone, {
        prefix,
        segs: insertZoneDilation(
          graph,
          prefix,
          [`${prefix}_filter`, 0],
          zone,
          sharedDilation(graph, field),
          `Zone ${i + 1}`,
        ),
        image: previousImage,
        seed: seedBase + i,
        steps: value.steps,
        title: `Zone ${i + 1}`,
      });
    });
  }

  for (const target of field.imageTargets) {
    applyPatch(graph, target, previousImage);
  }
}

/** Coerces a raw form value into a ModelSourceValue, filling field fallbacks. */
export function resolveModelSource(
  field: ModelSourceField,
  value: unknown,
): ModelSourceValue {
  const v = (value ?? {}) as Partial<ModelSourceValue>;
  return {
    mode: v.mode === 'checkpoint' ? 'checkpoint' : 'diffusion',
    checkpoint: v.checkpoint ?? field.defaultCheckpoint,
    unet: v.unet ?? field.defaultUnet,
    clip: v.clip ?? field.defaultClip,
    clipType: v.clipType ?? field.defaultClipType,
    vae: v.vae ?? field.defaultVae,
  };
}

/**
 * Wires the graph to the chosen model source and drops the unused loaders:
 *  - checkpoint mode: CheckpointLoaderSimple feeds MODEL (0) / CLIP (1) /
 *    VAE (2); the separate UNET/CLIP/VAE loaders are removed;
 *  - diffusion mode: the UNET/CLIP/VAE loaders are set and re-wired (a
 *    `.gguf` on a ggufLoader field swaps the UNETLoader for UnetLoaderGGUF);
 *    the checkpoint loader is removed.
 * Runs before insertLoraChain (manifest field order), which then follows the
 * MODEL output this leaves on the KSampler input.
 */
function insertModelSource(
  graph: PromptGraph,
  field: ModelSourceField,
  value: ModelSourceValue,
): void {
  const rewire = (targets: PatchTarget[], to: [string, number]) => {
    for (const target of targets) applyPatch(graph, target, to);
  };

  if (value.mode === 'checkpoint') {
    // Splice in the checkpoint loader (kept out of the frozen graph so a
    // dangling node never breaks remix matching, cf. match.tryMatch).
    graph[field.checkpointNodeId] = {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: value.checkpoint },
      _meta: { title: `Checkpoint: ${value.checkpoint}` },
    };
    rewire(field.modelTargets, [field.checkpointNodeId, 0]);
    rewire(field.clipTargets, [field.checkpointNodeId, 1]);
    rewire(field.vaeTargets, [field.checkpointNodeId, 2]);
    // SD1.5/SDXL checkpoints use a 4-channel latent; swap the 16-channel
    // node in place (same width/height/batch_size signature).
    // Image-to-image workflows have no empty latent to swap (cf. the field's
    // latentNodeId doc) — the VAE settles the channel count there.
    const latent =
      field.latentNodeId != null ? graph[field.latentNodeId] : undefined;
    if (latent) latent.class_type = 'EmptyLatentImage';
    delete graph[field.unetNodeId];
    delete graph[field.clipNodeId];
    delete graph[field.vaeNodeId];
  } else {
    const unet = graph[field.unetNodeId];
    if (unet) {
      // Same in-place swap as applyModelValue: same node id and MODEL slot,
      // the GGUF loader takes no weight_dtype.
      if (field.ggufLoader && /\.gguf$/i.test(value.unet)) {
        unet.class_type = GGUF_UNET_LOADER;
        delete unet.inputs.weight_dtype;
      }
      unet.inputs.unet_name = value.unet;
    }
    const clip = graph[field.clipNodeId];
    if (clip) {
      clip.inputs.clip_name = value.clip;
      clip.inputs.type = value.clipType;
    }
    const vae = graph[field.vaeNodeId];
    if (vae) vae.inputs.vae_name = value.vae;
    // Frozen graph already points here; explicit re-wire is a safe no-op.
    rewire(field.modelTargets, [field.unetNodeId, 0]);
    rewire(field.clipTargets, [field.clipNodeId, 0]);
    rewire(field.vaeTargets, [field.vaeNodeId, 0]);
  }
}

/**
 * Writes the outpaint geometry into its nodes (cf. OutpaintField): working
 * source size, working paddings, then the restore branch (generated canvas
 * back to the requested size, original pasted at its place, inset from the
 * grown sides by the redraw band, cf. outpaint.restoreGeometry). Restore
 * nodes a select dropped are skipped. The band width is read back from the
 * Prepare node, patched earlier by its own number field.
 */
function insertOutpaint(
  graph: PromptGraph,
  field: OutpaintField,
  value: OutpaintValue,
): void {
  const plan = planOutpaint(value);
  if (!plan) throw new Error('Outpaint: the source image size is unknown');
  const set = (nodeId: string, inputs: Record<string, number>) => {
    const node = graph[nodeId];
    if (!node) return;
    Object.assign(node.inputs, inputs);
  };
  const { nodes } = field;
  set(nodes.scale, { width: plan.working.width, height: plan.working.height });
  set(nodes.prepare, { ...plan.pad });
  set(nodes.upscale, { width: plan.final.width, height: plan.final.height });
  set(nodes.mask, { width: value.sourceWidth, height: value.sourceHeight });
  const band = Number(graph[nodes.prepare]?.inputs.boundary_redraw_px);
  const restore = restoreGeometry(value, plan, Number.isFinite(band) ? band : 0);
  set(nodes.pasteMask, { ...restore.paste });
  set(nodes.feather, { ...restore.ramp });
  set(nodes.placeMask, { x: restore.inset.left, y: restore.inset.top });
  set(nodes.composite, { x: value.left, y: value.top });
}

export function patchGraph(
  manifest: WorkflowManifest,
  values: FieldValues,
  options?: { outputDir?: string },
): PromptGraph {
  const graph: PromptGraph = JSON.parse(JSON.stringify(manifest.graph));

  for (const field of manifest.fields) {
    const value = values[field.key];
    switch (field.kind) {
      case 'text':
        // Same guard as `number`: a text field may drive a node an earlier
        // select toggled off (e.g. the upscale sigmas, removed with their
        // ManualSigmas when the step-based scheduler is picked).
        if (!graph[field.target.nodeId]) break;
        for (const target of [field.target, ...(field.extraTargets ?? [])]) {
          applyPatch(graph, target, String(value ?? field.default));
        }
        break;
      case 'number': {
        const n = parseNumber(
          field.resetWhenHidden && !isFieldShown(field, values) ? field.default : value ?? field.default,
        );
        // A number may drive a node an earlier select toggled off (e.g. the
        // distilled-LoRA strengths, removed with their loaders): the value is
        // then moot — skip rather than throw on the missing node.
        if (!graph[field.target.nodeId]) break;
        applyPatch(graph, field.target, n);
        for (const target of field.extraTargets ?? []) {
          applyPatch(graph, target, n);
        }
        break;
      }
      case 'seed': {
        // Same guard as `text`/`number`: the sampler this seed drives may have
        // been removed by an earlier select (e.g. the upscale "sans diffusion"
        // mode, which drops UltimateSDUpscale) — the seed is then moot.
        if (!graph[field.target.nodeId]) break;
        // Drawn once: every pass of a multi-character run shares it.
        const seed = value === 'random' || value == null ? randomSeed() : Number(value);
        for (const target of [field.target, ...(field.extraTargets ?? [])]) {
          if (graph[target.nodeId]) applyPatch(graph, target, seed);
        }
        break;
      }
      case 'image':
      case 'audio':
      case 'video':
      case 'mask':
        // Same guard as `text`/`number`: an optional image whose LoadImage an
        // earlier select dropped (the KREA2 edit in one-image mode).
        if (!graph[field.target.nodeId]) break;
        if ((field.kind === 'image' || field.kind === 'audio') && field.omitWhenEmpty && !value) {
          dropNodes(graph, [field.target.nodeId]);
          break;
        }
        applyPatch(graph, field.target, String(value ?? ''));
        break;
      case 'model': {
        // Same guard as `text`/`number`/`seed`: the loader may belong to a
        // branch an earlier select dropped (the upscale "sans diffusion" mode
        // removes the KREA2 loaders outright).
        if (!graph[field.target.nodeId]) break;
        const model = String(
          field.resetWhenHidden && !isFieldShown(field, values) ? field.default : value ?? field.default,
        );
        applyModelValue(graph, field, model);
        for (const target of field.extraTargets ?? []) {
          applyPatch(graph, target, model);
        }
        break;
      }
      case 'modelSource':
        insertModelSource(graph, field, resolveModelSource(field, value));
        break;
      case 'dimensions': {
        const v = (value as DimensionsValue | undefined) ?? {
          ...field.default,
          inverted: false,
          custom: false,
        };
        const dims = effectiveDimensions(v);
        applyPatch(graph, field.widthTarget, dims.width);
        applyPatch(graph, field.heightTarget, dims.height);
        break;
      }
      case 'loras': {
        const loras = Array.isArray(value) ? (value as LoraSelection[]) : [];
        if (isNodeLoras(field)) patchNodeLoras(graph, field, loras);
        else insertLoraChain(graph, field, loras);
        break;
      }
      case 'zones':
        insertZonesChain(graph, field, value as ZonesValue);
        break;
      case 'outpaint':
        insertOutpaint(graph, field, value as OutpaintValue);
        break;
      case 'keyframes': {
        const node = graph[field.target.nodeId];
        if (!node) break;
        const json = serializeKeyframes(value as KeyframesValue | undefined);
        if (json) node.inputs[field.target.input] = json;
        else delete node.inputs[field.target.input];
        break;
      }
      case 'select': {
        const index =
          typeof value === 'number' ? value : field.defaultIndex;
        applySelectOption(
          graph,
          field.options[index] ?? field.options[field.defaultIndex],
        );
        break;
      }
    }
  }

  // No SaveImage, nothing to prefix.
  if (manifest.saveNodeId != null) {
    const outputDir = sanitizeOutputDir(
      options?.outputDir ?? DEFAULT_OUTPUT_DIR,
    );
    const withDir = (base: string) =>
      outputDir === '' ? base : `${outputDir}/${base}`;
    applyPatch(
      graph,
      { nodeId: manifest.saveNodeId, input: 'filename_prefix' },
      withDir(manifest.id),
    );
    // Secondary sinks follow the same chosen folder, keeping their own basename
    // (the part after the frozen `komfy/` dir). Skip nodes a select bypassed.
    for (const auxId of manifest.auxSaveNodeIds ?? []) {
      const node = graph[auxId];
      if (!node) continue;
      const frozen = String(node.inputs.filename_prefix ?? manifest.id);
      const slash = frozen.indexOf('/');
      node.inputs.filename_prefix = withDir(
        slash >= 0 ? frozen.slice(slash + 1) : frozen,
      );
    }
  }

  return graph;
}
