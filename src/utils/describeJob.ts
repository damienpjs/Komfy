/**
 * Best-effort extraction of a job's parameters from its API graph, for the
 * detail view (prompt, seed, LoRAs…). Generic: also works on workflows the
 * app does not know (desktop pipelines), unlike the strict matching of
 * src/workflows/match.ts.
 *
 * Heuristics validated against 18 real graphs from the server (2026-07-14):
 *  - scalars (seed, steps, cfg…) can be connections to a parameter node
 *    ("Input Parameters (Image Saver)", "easy int") — follow the connection
 *    down to a candidate literal;
 *  - some custom nodes serialize numbers as strings ("8", "1.0");
 *  - a prompt's text can live under `string`/`value`/`populated_text`
 *    (String Literal, PrimitiveStringMultiline, Impact wildcards);
 *  - detailer-only workflows (detect & replace) have no KSampler: the
 *    sampling node is the one carrying steps+cfg+seed (DetailerForEach);
 *  - a negative wired to ConditioningZeroOut = no negative (following it
 *    would climb back to the positive prompt).
 *
 * LTX 2.5 graphs have no sampler node: one Komfy node (server/komfy-ltx-mlx)
 * carries the whole recipe, read by describeLtx below.
 */

import type { PromptGraph, PromptNode } from '../api/types';

export interface JobLora {
  name: string;
  strength: number;
}

/** How an LTX 2.5 render samples (no steps/CFG in its graph: fixed plans). */
export type LtxPlan = 'distilled' | 'references' | 'voice' | 'layout' | 'genjutsu' | 'upscale';

/** Clip settings of an LTX 2.5 render. */
export interface JobVideo {
  /** Seconds; 0 = predicted from the prompt. Absent when the voice sets it. */
  duration?: number;
  frameRate?: number;
  /** The length follows the voice (talking video). */
  voice: boolean;
  audio: boolean;
  /** Images pinned between the first and the last frame. */
  keyframes: number;
}

export interface JobSummary {
  model?: string;
  positive?: string;
  negative?: string;
  seed?: number;
  steps?: number;
  cfg?: number;
  sampler?: string;
  scheduler?: string;
  width?: number;
  height?: number;
  /** The width/height are a long side, the image's ratio sets the other. */
  fitToImage?: boolean;
  /** LTX 2.5 renders only. */
  plan?: LtxPlan;
  video?: JobVideo;
  loras: JobLora[];
  nodeCount: number;
}

/** The komfy-ltx-mlx nodes (server/komfy-ltx-mlx/__init__.py). */
const LTX_RENDER = 'KomfyLTX25MLX';
const LTX_LAYOUT = 'KomfyLTX25LayoutMLX';
const LTX_GENJUTSU = 'KomfyGenjutsuMLX';
const LTX_UPSCALE = 'KomfyLTX25UpscaleMLX';
/** The nodes' "no LoRA" value. */
const NO_LORA = 'None';
/** Length of a references render left to 0 (the node's REFS_DEFAULT_SECONDS). */
const REFS_DEFAULT_SECONDS = 5;

type Conn = [string, number];

function isConn(v: unknown): v is Conn {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'string';
}

/** Literal inputs likely to carry a prompt text. */
const TEXT_KEYS = ['text', 'string', 'value', 'populated_text', 'wildcard_text'];

/**
 * Follows connections up to a node carrying a text input (prompt). `prefer`
 * ('positive'|'negative') is the conditioning role sought: a passthrough node
 * that re-emits both conditionings on separate outputs (e.g. WanAnimateToVideo:
 * positive on 0, negative on 1) is entered by node id only — the output slot is
 * lost — so without this the negative would resolve to the first input scanned
 * (positive) and both prompts would read alike. Following the same-named input
 * first keeps them distinct; the blind scan remains the fallback.
 */
function resolveText(
  graph: PromptGraph,
  conn: unknown,
  prefer?: string,
  depth = 0,
): string | undefined {
  if (!isConn(conn) || depth > 6) return undefined;
  const node = graph[conn[0]];
  if (!node) return undefined;
  for (const key of TEXT_KEYS) {
    if (typeof node.inputs[key] === 'string') return node.inputs[key] as string;
  }
  if (prefer != null && isConn(node.inputs[prefer])) {
    const found = resolveText(graph, node.inputs[prefer], prefer, depth + 1);
    if (found != null) return found;
  }
  for (const value of Object.values(node.inputs)) {
    const found = resolveText(graph, value, prefer, depth + 1);
    if (found != null) return found;
  }
  return undefined;
}

/** Literal number, including string-serialized ("8", "1.0"). */
function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return undefined;
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/**
 * Resolves a scalar input: direct literal, otherwise follows the connection
 * to the source node and looks for a literal under one of the candidate keys.
 */
function resolveScalar<T>(
  graph: PromptGraph,
  value: unknown,
  keys: string[],
  cast: (v: unknown) => T | undefined,
  depth = 0,
): T | undefined {
  if (!isConn(value)) return cast(value);
  if (depth > 3) return undefined;
  const node = graph[value[0]];
  if (!node) return undefined;
  for (const key of keys) {
    const got = node.inputs[key];
    if (got != null && !isConn(got)) {
      const casted = cast(got);
      if (casted != null) return casted;
    }
  }
  for (const key of keys) {
    const got = node.inputs[key];
    if (isConn(got)) {
      const found = resolveScalar(graph, got, keys, cast, depth + 1);
      if (found != null) return found;
    }
  }
  return undefined;
}

/** BOOLEAN input as Komfy patches it (1 / 0) or as ComfyUI stores it. */
function asFlag(v: unknown): boolean {
  return v === true || asNumber(v) === 1;
}

function pushLora(summary: JobSummary, name: unknown, strength: unknown) {
  if (typeof name !== 'string' || name.trim() === '' || name === NO_LORA) return;
  summary.loras.push({ name: name.trim(), strength: asNumber(strength) ?? 1 });
}

/** `extra_loras`: JSON [{name, strength}], anything malformed is skipped. */
function extraLoras(summary: JobSummary, text: unknown) {
  if (typeof text !== 'string' || text.trim() === '') return;
  let items: unknown;
  try {
    items = JSON.parse(text);
  } catch {
    return;
  }
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (item != null && typeof item === 'object') {
      const { name, strength } = item as { name?: unknown; strength?: unknown };
      pushLora(summary, name, strength);
    }
  }
}

/** Number of keys in the `keyframes` JSON ({opening, keys: [...]}), 0 if none. */
function keyframeCount(text: unknown): number {
  if (typeof text !== 'string' || text.trim() === '') return 0;
  try {
    const keys = (JSON.parse(text) as { keys?: unknown })?.keys;
    return Array.isArray(keys) ? keys.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Recipe of an LTX 2.5 graph, read from its komfy-ltx-mlx nodes: the first
 * one gives the model, prompt and seed, every one its LoRAs (the cast
 * upscale runs one pass per character LoRA). The inputs and what they mean
 * follow the node's INPUT_TYPES and generate()/upscale().
 */
function describeLtx(graph: PromptGraph, ltx: PromptNode[], summary: JobSummary) {
  const [first] = ltx;
  const inputs = first.inputs;
  summary.model = asString(inputs.model_pack);
  summary.positive =
    typeof inputs.prompt === 'string' ? inputs.prompt : resolveText(graph, inputs.prompt);
  summary.seed = resolveScalar(graph, inputs.seed, ['seed', 'value'], asNumber);

  if (first.class_type === LTX_LAYOUT) {
    summary.plan = 'layout';
  } else if (first.class_type === LTX_GENJUTSU) {
    summary.plan = 'genjutsu';
  } else if (first.class_type === LTX_UPSCALE) {
    summary.plan = 'upscale';
  } else {
    const voice = isConn(inputs.voice);
    const refs = ['ref_1', 'ref_2', 'ref_3'].some((k) => isConn(inputs[k]));
    summary.plan = voice ? 'voice' : refs ? 'references' : 'distilled';
    summary.width = asNumber(inputs.width);
    summary.height = asNumber(inputs.height);
    summary.fitToImage = asFlag(inputs.fit_to_image) && isConn(inputs.first_image);
    summary.video = {
      // ic-lora predicts no duration: with references, 0 renders the default.
      duration: voice
        ? undefined
        : refs && (asNumber(inputs.duration) ?? 0) <= 0
          ? REFS_DEFAULT_SECONDS
          : asNumber(inputs.duration),
      frameRate: asNumber(inputs.frame_rate),
      voice,
      // References and a voice always render audio (the node ignores the flag).
      audio: refs || voice || asFlag(inputs.audio),
      keyframes: keyframeCount(inputs.keyframes),
    };
    if (refs) pushLora(summary, inputs.ingredients_lora, inputs.ingredients_strength);
  }

  for (const node of ltx) {
    pushLora(summary, node.inputs.lora_name, node.inputs.lora_strength);
    extraLoras(summary, node.inputs.extra_loras);
    // Left out by the Komfy upscale graphs: the node finds it by name then.
    pushLora(summary, node.inputs.upscaler_lora, node.inputs.upscaler_strength);
  }
}

export function describeJob(graph: PromptGraph): JobSummary {
  const summary: JobSummary = { loras: [], nodeCount: Object.keys(graph).length };
  const nodes = Object.values(graph) as PromptNode[];

  const ltx = nodes.filter((n) => [LTX_RENDER, LTX_LAYOUT, LTX_GENJUTSU, LTX_UPSCALE].includes(n.class_type));
  if (ltx.length > 0) {
    describeLtx(graph, ltx, summary);
    return summary;
  }

  // Sampling node: KSampler & co, otherwise any node carrying
  // steps + cfg + seed (DetailerForEach in the detect & replace workflows).
  const sampler =
    nodes.find((n) => n.class_type.includes('KSampler')) ??
    nodes.find(
      (n) =>
        'steps' in n.inputs &&
        'cfg' in n.inputs &&
        ('seed' in n.inputs || 'noise_seed' in n.inputs),
    );
  if (sampler) {
    summary.seed = resolveScalar(
      graph,
      sampler.inputs.seed ?? sampler.inputs.noise_seed,
      ['seed', 'noise_seed', 'value'],
      asNumber,
    );
    summary.steps = resolveScalar(graph, sampler.inputs.steps, ['steps', 'value'], asNumber);
    summary.cfg = resolveScalar(graph, sampler.inputs.cfg, ['cfg', 'value'], asNumber);
    summary.sampler = resolveScalar(
      graph,
      sampler.inputs.sampler_name,
      ['sampler_name', 'sampler'],
      asString,
    );
    summary.scheduler = resolveScalar(
      graph,
      sampler.inputs.scheduler,
      ['scheduler'],
      asString,
    );
    summary.positive = resolveText(graph, sampler.inputs.positive, 'positive');
    const neg = sampler.inputs.negative;
    // Cancelled negative (ConditioningZeroOut): do not climb to the positive.
    if (!(isConn(neg) && graph[neg[0]]?.class_type === 'ConditioningZeroOut')) {
      summary.negative = resolveText(graph, neg, 'negative');
    }
    // Dimensions: latent wired to the sampler, otherwise any latent node.
    if (isConn(sampler.inputs.latent_image)) {
      const latent = graph[sampler.inputs.latent_image[0]];
      summary.width = resolveScalar(graph, latent?.inputs.width, ['width'], asNumber);
      summary.height = resolveScalar(graph, latent?.inputs.height, ['height'], asNumber);
    }
  }
  if (summary.width == null) {
    const latent = nodes.find((n) => asNumber(n.inputs.width) != null && asNumber(n.inputs.height) != null && n.class_type.toLowerCase().includes('latent'));
    summary.width = asNumber(latent?.inputs.width);
    summary.height = asNumber(latent?.inputs.height);
  }
  // A canvas the graph sizes itself (KREA2 edit: dimensions derived from the
  // source image) leaves a 0 placeholder on the sizing node — the real format
  // is only known server-side, so show nothing rather than "0 × 0".
  if ((summary.width ?? 0) <= 0 || (summary.height ?? 0) <= 0) {
    summary.width = undefined;
    summary.height = undefined;
  }

  for (const node of nodes) {
    // Model: any node carrying a literal unet_name / ckpt_name (covers
    // custom variants like "UNet loader with Name (Image Saver)").
    summary.model ??= asString(node.inputs.unet_name) ?? asString(node.inputs.ckpt_name);
    // Core LoRA loaders.
    if (
      (node.class_type === 'LoraLoaderModelOnly' || node.class_type === 'LoraLoader') &&
      typeof node.inputs.lora_name === 'string'
    ) {
      summary.loras.push({
        name: node.inputs.lora_name,
        strength: asNumber(node.inputs.strength_model) ?? 1,
      });
    }
    // Power Lora Loader (rgthree): inputs lora_N = {on, lora, strength}.
    if (node.class_type.startsWith('Power Lora Loader')) {
      for (const value of Object.values(node.inputs)) {
        if (
          value != null &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          typeof (value as { lora?: unknown }).lora === 'string' &&
          (value as { on?: unknown }).on !== false
        ) {
          const v = value as { lora: string; strength?: number };
          summary.loras.push({ name: v.lora, strength: asNumber(v.strength) ?? 1 });
        }
      }
    }
  }

  return summary;
}
