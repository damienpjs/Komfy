/**
 * Matches an extracted graph (PNG metadata or /history) against the
 * embedded workflows: parallel structural walk from the output node
 * (class_type fingerprint + wiring, node IDs may differ). Two kinds of
 * dynamic chains are absorbed and restored as form values:
 *  - LoraLoaderModelOnly (loras field);
 *  - per-zone SEGS filter + DetailerForEach, or a lone DetailerForEach
 *    on the raw SEGS (zones field, Detect & Replace — see ZonesValue.allZones).
 * On a match → pre-filled form (seed reset to "random", the source image's
 * own seed carried aside as `sourceSeeds` so the form can offer to reuse it).
 */

import type { PromptGraph } from '../api/types';
import { budgetForCanvas, clampSides, initialOutpaintValue } from './outpaint';
import { applySelectOption } from './patch';
import { isNodeLoras, readNodeLoras } from './nodeLoras';
import { parseKeyframes } from './keyframes';
import { GGUF_UNET_LOADER } from './requirements';
import type {
  AudioField,
  FieldValues,
  ImageField,
  LoraSelection,
  ModelField,
  ModelSourceField,
  OutpaintAnchor,
  OutpaintField,
  OutpaintValue,
  SelectField,
  WorkflowManifest,
  ZoneValue,
  ZonesField,
} from './types';

type Conn = [string, number];

function isConn(v: unknown): v is Conn {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    typeof v[0] === 'string' &&
    typeof v[1] === 'number'
  );
}

/**
 * Seed the matched image was drawn with, per seed-carrying field key
 * (kind 'seed' and the zones field's shared seed). Empty when the graph
 * wires its seeds instead of holding literals. Kept OUT of the values so a
 * variant stays a variant by default — the form only offers to reuse it.
 */
export type SourceSeeds = Record<string, number>;

export type MatchOutcome =
  | {
      status: 'match';
      manifestId: string;
      values: FieldValues;
      sourceSeeds: SourceSeeds;
    }
  | { status: 'unknown-workflow' };

interface RawZone extends ZoneValue {
  /** Zone number (take_start), or null when the pass covers every zone. */
  index: number | null;
  denoise: number;
  steps: number;
  /** This pass's seed (numbered mode: base + index — cf. patch.ts). */
  seed?: number;
}

/**
 * Literal seed of an input: a number, or a digits-only string (some custom
 * nodes serialize theirs that way). A connection (seed driven by another
 * node) has no literal to reuse → undefined.
 */
function literalSeed(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/**
 * Remix guard: zone numbers come from the `take_start` of an untrusted PNG,
 * and the numbered mode rebuilds `maxIndex + 1` cards (holes = bypassed
 * zones). Without a bound, an absurd take_start would expand into a huge
 * card list. Only used when the field itself declares no cap.
 */
const MAX_REMIXABLE_ZONES = 64;

interface WalkState {
  /** manifest node id → extracted node id. */
  map: Map<string, string>;
  /**
   * Root-level LoRA chains, keyed by the extracted node the chain resolves up
   * to (its MODEL source). A manifest may hold several loras fields fed by
   * distinct sources — keying by source keeps
   * each chain on its own field instead of merging them into one list.
   */
  loras: Map<string, LoraSelection[]>;
  /** Absorbed zones (zones field, Detect & Replace). */
  zones: RawZone[];
  /** Visited extracted-graph nodes (whole structure = covered). */
  visited: Set<string>;
  /**
   * Manifest nodes a launch may have removed (an optional image left empty,
   * cf. ImageField.omitWhenEmpty): an extracted node with no link where the
   * manifest reads one of them is that removal, not a mismatch.
   */
  omittable: Set<string>;
  /** Zones field config of the tested manifest, if any. */
  zonesField?: ZonesField;
  /** modelSource field config of the tested manifest, if any. */
  modelSourceField?: ModelSourceField;
  /**
   * Manifest UNETLoader nodes a ggufLoader `model` field may have swapped for
   * an UnetLoaderGGUF at launch (cf. patch.applyModelValue): either loader
   * matches there.
   */
  ggufSlots: Set<string>;
  /**
   * Extracted CheckpointLoaderSimple absorbed in checkpoint mode: it stands
   * in for the frozen graph's separate UNET/CLIP/VAE loaders. Set = the
   * remixed image was created with a checkpoint model source.
   */
  checkpoint?: string;
}

/** Maps a shared manifest↔extracted node (fails on conflict). */
function mapShared(
  state: WalkState,
  manifestId: string,
  extractedId: string,
): boolean {
  const known = state.map.get(manifestId);
  if (known != null) return known === extractedId;
  state.map.set(manifestId, extractedId);
  state.visited.add(extractedId);
  return true;
}

/**
 * Absorbs a LoRA chain, returning the upstream connection it resolves to plus
 * the LoRAs collected along the way (application order). The chain is the one
 * the `loras` field builds at patch time: LoraLoaderModelOnly nodes on the
 * MODEL path. Any other class_type stops the walk and is left to the caller as
 * a plain structural node.
 */
function resolveThroughLoras(
  graph: PromptGraph,
  conn: Conn,
  state: WalkState,
): { conn: Conn; loras: LoraSelection[] } {
  let current = conn;
  const collected: LoraSelection[] = [];
  for (;;) {
    const node = graph[current[0]];
    if (node?.class_type !== 'LoraLoaderModelOnly') break;
    state.visited.add(current[0]);
    collected.unshift({
      name: String(node.inputs.lora_name),
      strength: Number(node.inputs.strength_model),
    });
    const next = node.inputs.model;
    if (!isConn(next)) return { conn: current, loras: collected };
    current = next;
  }
  return { conn: current, loras: collected };
}

/**
 * Per-zone modified area rebuilt from its delta: the graph holds the
 * difference against the shared dilation (cf. patch.ts), the form wants the
 * absolute value. No delta node, or an unreadable shared value ⇒ undefined,
 * i.e. the zone simply inherits the shared field.
 */
function absoluteDilation(
  extracted: PromptGraph,
  state: WalkState,
  field: ZonesField,
  delta: number | null,
): number | undefined {
  if (delta == null || !field.dilation) return undefined;
  const nodeId = state.map.get(field.dilation.nodeId);
  if (!nodeId) return undefined;
  const base = Number(extracted[nodeId]?.inputs[field.dilation.input]);
  return Number.isFinite(base) ? Math.round(base) + delta : undefined;
}

/**
 * Absorbs a character pass (DetailerForEach + SEGS filter + prompt +
 * LoRAs) and checks that its shared nodes (model/clip/vae/segs/negative)
 * indeed point at the manifest sources. Returns the upstream image
 * connection, or null when the shape does not match.
 */
function absorbDetailer(
  extracted: PromptGraph,
  manifest: PromptGraph,
  detailerId: string,
  state: WalkState,
): Conn | null {
  const field = state.zonesField!;
  const detailer = extracted[detailerId];
  state.visited.add(detailerId);

  const checkShared = (
    sourceNodeId: string,
    conn: unknown,
  ): boolean => {
    if (!isConn(conn)) return false;
    const eNode = extracted[conn[0]];
    if (!eNode || eNode.class_type !== manifest[sourceNodeId]?.class_type)
      return false;
    return mapShared(state, sourceNodeId, conn[0]);
  };

  // SEGS: either the filter of the targeted zone (numbered mode), or the
  // detection itself (allZones — DetailerForEach iterates the whole batch),
  // possibly behind this zone's own dilation (delta on the shared value).
  const rawSegs = detailer.inputs.segs;
  if (!isConn(rawSegs)) return null;
  let segsConn: Conn = rawSegs;
  let dilationDelta: number | null = null;
  const dilateNode = extracted[segsConn[0]];
  if (dilateNode?.class_type === 'ImpactDilateMaskInSEGS') {
    const delta = Number(dilateNode.inputs.dilation);
    if (!Number.isInteger(delta)) return null;
    state.visited.add(segsConn[0]);
    dilationDelta = delta;
    const upstream = dilateNode.inputs.segs;
    if (!isConn(upstream)) return null;
    segsConn = upstream;
  }
  const segsNode = extracted[segsConn[0]];
  let index: number | null;
  if (segsNode?.class_type === 'ImpactSEGSOrderedFilter') {
    state.visited.add(segsConn[0]);
    index = Number(segsNode.inputs.take_start);
    if (!Number.isInteger(index)) return null;
    if (!checkShared(field.segsSource.nodeId, segsNode.inputs.segs)) return null;
  } else if (
    segsNode?.class_type === manifest[field.segsSource.nodeId]?.class_type
  ) {
    index = null;
    if (!checkShared(field.segsSource.nodeId, segsConn)) return null;
  } else {
    return null;
  }

  // Upstream: the shared BboxDetectorSEGS (+ its detector).
  const manifestBbox = manifest[field.segsSource.nodeId];
  const extractedBboxId = state.map.get(field.segsSource.nodeId)!;
  const detectorConn = manifestBbox.inputs.bbox_detector;
  if (isConn(detectorConn)) {
    if (
      !checkShared(
        detectorConn[0],
        extracted[extractedBboxId].inputs.bbox_detector,
      )
    )
      return null;
  }

  // Zone prompt.
  const posConn = detailer.inputs.positive;
  if (!isConn(posConn)) return null;
  const promptNode = extracted[posConn[0]];
  if (promptNode?.class_type !== 'CLIPTextEncode') return null;
  state.visited.add(posConn[0]);
  if (!checkShared(field.clipSource.nodeId, promptNode.inputs.clip))
    return null;

  // Shared negative (+ its clip).
  if (!checkShared(field.negativeSource.nodeId, detailer.inputs.negative))
    return null;
  const extractedNegId = state.map.get(field.negativeSource.nodeId)!;
  if (
    !checkShared(field.clipSource.nodeId, extracted[extractedNegId].inputs.clip)
  )
    return null;

  // Model: the zone's LoRA chain then the shared source.
  let loras: LoraSelection[] = [];
  let modelConn: Conn | null = null;
  if (isConn(detailer.inputs.model)) {
    const resolved = resolveThroughLoras(extracted, detailer.inputs.model, state);
    modelConn = resolved.conn;
    loras = resolved.loras;
  }
  if (!modelConn || !checkShared(field.modelSource.nodeId, modelConn))
    return null;

  if (!checkShared(field.clipSource.nodeId, detailer.inputs.clip)) return null;
  if (!checkShared(field.vaeSource.nodeId, detailer.inputs.vae)) return null;

  const guideSize = Number(detailer.inputs.guide_size);
  state.zones.push({
    index,
    dilation: absoluteDilation(extracted, state, field, dilationDelta),
    prompt: String(promptNode.inputs.text ?? ''),
    loras,
    denoise: Number(detailer.inputs.denoise),
    steps: Number(detailer.inputs.steps),
    guideSize: Number.isFinite(guideSize) ? guideSize : undefined,
    seed: literalSeed(detailer.inputs.seed),
  });

  const imageConn = detailer.inputs.image;
  return isConn(imageConn) ? imageConn : null;
}

/**
 * Resolves an extracted-graph connection by absorbing the dynamic chains
 * (root LoRAs, zone passes). null = incompatible shape.
 */
function resolveConnection(
  extracted: PromptGraph,
  manifest: PromptGraph,
  conn: Conn,
  state: WalkState,
): Conn | null {
  let current = conn;
  for (;;) {
    const node = extracted[current[0]];
    if (!node) return current;
    if (node.class_type === 'LoraLoaderModelOnly') {
      const resolved = resolveThroughLoras(extracted, current, state);
      current = resolved.conn;
      if (extracted[current[0]]?.class_type === 'LoraLoaderModelOnly')
        return null; // malformed chain
      // Key by the MODEL source the chain resolves to (its terminal), so a
      // manifest with several loras fields keeps each chain apart.
      // Overwrite, not append: a source feeding several targets resolves the
      // same complete chain each time — accumulating would double it.
      if (resolved.loras.length) state.loras.set(current[0], resolved.loras);
    } else if (
      node.class_type === 'DetailerForEach' &&
      state.zonesField != null
    ) {
      const next = absorbDetailer(extracted, manifest, current[0], state);
      if (!next) return null;
      current = next;
    } else {
      return current;
    }
  }
}

/** True when the manifest node is one of the modelSource UNET/CLIP/VAE loaders. */
function isModelLoader(mId: string, field?: ModelSourceField): boolean {
  return (
    field != null &&
    (mId === field.unetNodeId ||
      mId === field.clipNodeId ||
      mId === field.vaeNodeId)
  );
}

/**
 * Checkpoint model source: a single CheckpointLoaderSimple (outputs MODEL 0 /
 * CLIP 1 / VAE 2) stands in for the frozen graph's separate UNET/CLIP/VAE
 * loaders. When the manifest connection targets one of those loaders and the
 * extracted side is that shared checkpoint at the matching output, absorb it
 * (record the node, skip the normal recursion). Returns false in diffusion
 * mode → the walk compares the individual loaders as usual.
 */
function absorbCheckpoint(
  mConn: Conn,
  eConn: Conn,
  extracted: PromptGraph,
  state: WalkState,
): boolean {
  const field = state.modelSourceField;
  if (!field) return false;
  const role =
    mConn[0] === field.unetNodeId
      ? 0
      : mConn[0] === field.clipNodeId
        ? 1
        : mConn[0] === field.vaeNodeId
          ? 2
          : -1;
  if (role < 0) return false;
  if (extracted[eConn[0]]?.class_type !== 'CheckpointLoaderSimple') return false;
  if (eConn[1] !== role) return false;
  if (state.checkpoint && state.checkpoint !== eConn[0]) return false; // one loader
  state.checkpoint = eConn[0];
  state.visited.add(eConn[0]);
  return true;
}

/** Parallel DFS; true when the subgraphs are structurally identical. */
function walk(
  extracted: PromptGraph,
  manifest: PromptGraph,
  eId: string,
  mId: string,
  state: WalkState,
): boolean {
  const known = state.map.get(mId);
  if (known != null) return known === eId;

  const eNode = extracted[eId];
  const mNode = manifest[mId];
  if (!eNode || !mNode) return false;
  if (eNode.class_type !== mNode.class_type) {
    // Checkpoint model source: the frozen 16-ch EmptySD3LatentImage is
    // swapped in place for a 4-ch EmptyLatentImage (same w/h/batch inputs).
    const latentSwap =
      state.checkpoint != null &&
      mId === state.modelSourceField?.latentNodeId &&
      mNode.class_type === 'EmptySD3LatentImage' &&
      eNode.class_type === 'EmptyLatentImage';
    // GGUF model picked in a ggufLoader field: same slot, other loader.
    const ggufSwap =
      state.ggufSlots.has(mId) && eNode.class_type === GGUF_UNET_LOADER;
    if (!latentSwap && !ggufSwap) return false;
  }

  state.map.set(mId, eId);
  state.visited.add(eId);

  for (const [key, mVal] of Object.entries(mNode.inputs)) {
    if (!isConn(mVal)) continue; // literal: patchable, not compared
    const eVal = eNode.inputs[key];
    if (eVal === undefined && state.omittable.has(mVal[0])) continue;
    if (!isConn(eVal)) return false;
    const eResolved = resolveConnection(extracted, manifest, eVal, state);
    if (!eResolved) return false;
    // A checkpoint stands in for the UNET/CLIP/VAE loaders (absorbed, not
    // recursed into); its outputs are ordered MODEL/CLIP/VAE, not [_, 0].
    if (absorbCheckpoint(mVal, eResolved, extracted, state)) continue;
    if (eResolved[1] !== mVal[1]) return false;
    if (!walk(extracted, manifest, eResolved[0], mVal[0], state)) return false;
  }
  return true;
}

/** Anchor implied by which sides grew (a side left at 0 is where the source sits). */
function anchorFromSides(v: OutpaintValue): OutpaintAnchor {
  const col = v.left === 0 && v.right > 0 ? 'l' : v.right === 0 && v.left > 0 ? 'r' : '';
  const row = v.top === 0 && v.bottom > 0 ? 't' : v.bottom === 0 && v.top > 0 ? 'b' : '';
  return ((row + col) || 'c') as OutpaintAnchor;
}

/**
 * Outpaint value rebuilt from the patched nodes (mirror of
 * patch.insertOutpaint). With the restore branch present, everything is in
 * source pixels already: the SolidMask holds the source size, the composite
 * the left/top offsets, the upscale the final size. Without it (render kept
 * at working resolution) only the working paddings exist: they are handed
 * over with the working source size, and the form rescales them once it has
 * measured the picture (cf. outpaint.reconcileSource).
 */
function readOutpaint(
  extracted: PromptGraph,
  state: WalkState,
  field: OutpaintField,
): OutpaintValue {
  const read = (nodeId: string, input: string): number | undefined => {
    const eId = state.map.get(nodeId);
    const n = eId != null ? Number(extracted[eId]?.inputs[input]) : NaN;
    return Number.isFinite(n) ? n : undefined;
  };
  const n = field.nodes;
  const pad = {
    left: read(n.prepare, 'left'),
    top: read(n.prepare, 'top'),
    right: read(n.prepare, 'right'),
    bottom: read(n.prepare, 'bottom'),
  };
  const ws = read(n.scale, 'width');
  const hs = read(n.scale, 'height');
  const padsKnown = Object.values(pad).every((p) => p != null);
  if (!ws || !hs || !padsKnown) return initialOutpaintValue(field.defaultBudget);
  const canvas =
    (ws + pad.left! + pad.right!) * (hs + pad.top! + pad.bottom!);
  const base = initialOutpaintValue(budgetForCanvas(canvas, field.budgets));

  const srcW = read(n.mask, 'width');
  const srcH = read(n.mask, 'height');
  const x = read(n.composite, 'x');
  const y = read(n.composite, 'y');
  const finalW = read(n.upscale, 'width');
  const finalH = read(n.upscale, 'height');
  let value: OutpaintValue;
  if (srcW && srcH && x != null && y != null && finalW && finalH) {
    value = clampSides({
      ...base,
      left: x,
      top: y,
      right: finalW - srcW - x,
      bottom: finalH - srcH - y,
      sourceWidth: srcW,
      sourceHeight: srcH,
    });
  } else {
    value = {
      ...base,
      left: pad.left!,
      top: pad.top!,
      right: pad.right!,
      bottom: pad.bottom!,
      pendingScale: { width: ws, height: hs },
    };
  }
  return { ...value, anchor: anchorFromSides(value) };
}

function matchVariant(
  extracted: PromptGraph,
  manifest: WorkflowManifest,
  graph: PromptGraph,
  forced: Map<string, number>,
): { values: FieldValues; sourceSeeds: SourceSeeds } | null {
  // No save node: no image produced, hence no PNG to remix.
  if (manifest.saveNodeId == null) return null;
  // Entry point: the output node (same class_type as saveNodeId).
  const saveType = graph[manifest.saveNodeId]?.class_type;
  if (saveType == null) return null;
  const sinks = Object.keys(extracted).filter(
    (id) => extracted[id].class_type === saveType,
  );
  if (sinks.length !== 1) return null;

  const zonesField = manifest.fields.find(
    (f): f is ZonesField => f.kind === 'zones',
  );
  const modelSourceField = manifest.fields.find(
    (f): f is ModelSourceField => f.kind === 'modelSource',
  );
  const ggufSlots = new Set(
    manifest.fields
      .filter((f): f is ModelField => f.kind === 'model' && !!f.ggufLoader)
      .map((f) => f.target.nodeId),
  );
  if (modelSourceField?.ggufLoader) ggufSlots.add(modelSourceField.unetNodeId);
  const omittable = new Set(
    manifest.fields
      .filter(
        (f): f is ImageField | AudioField =>
          (f.kind === 'image' || f.kind === 'audio') && !!f.omitWhenEmpty,
      )
      .map((f) => f.target.nodeId),
  );
  const state: WalkState = {
    map: new Map(),
    loras: new Map(),
    zones: [],
    visited: new Set(),
    omittable,
    zonesField,
    modelSourceField,
    ggufSlots,
  };
  if (!walk(extracted, graph, sinks[0], manifest.saveNodeId, state)) {
    return null;
  }

  // Nodes a select option deletes when its branch is switched off (patch.ts
  // `bypassNodes`) — absent from the extracted graph of a job that ran with
  // that option. When such a node sits OFF the sink path (a side output, e.g.
  // the LTX i2v last-frame SaveImage), its absence is expected: skip it below
  // instead of failing the whole match.
  const bypassable = new Set<string>();
  for (const f of manifest.fields) {
    if (f.kind === 'select') {
      for (const opt of f.options) {
        for (const id of opt.bypassNodes ?? []) bypassable.add(id);
      }
    }
  }

  // Manifest side outputs (a text echo, a secondary save): unreachable from
  // the save node, paired afterwards with the only remaining extracted node
  // of the same class_type.
  for (const mId of Object.keys(graph)) {
    if (state.map.has(mId)) continue;
    // An omittable image feeds a node on the sink path: when the walk did not
    // reach it, it was dropped at launch. Never pair it with another loader
    // left over (the i2v source image would pass for a reference).
    if (state.omittable.has(mId)) continue;
    // Checkpoint mode: the UNET/CLIP/VAE loaders are absorbed into the shared
    // CheckpointLoaderSimple, so they have no extracted twin to pair here.
    if (state.checkpoint != null && isModelLoader(mId, modelSourceField)) {
      continue;
    }
    const mType = graph[mId].class_type;
    const candidates = Object.keys(extracted).filter(
      (id) => !state.visited.has(id) && extracted[id].class_type === mType,
    );
    // A bypassed optional side node has no extracted twin — that is the switch
    // being off, not a mismatch.
    if (candidates.length === 0 && bypassable.has(mId)) continue;
    if (candidates.length !== 1) return null;
    if (!walk(extracted, graph, candidates[0], mId, state)) {
      return null;
    }
  }

  // Whole structure covered: no unknown extra nodes.
  if (state.visited.size !== Object.keys(extracted).length) return null;

  // Zones field: either a single all-zones pass, or unique and plausible
  // zone numbers (holes are possible — bypassed zones generate no pass).
  const allZones = state.zones.some((z) => z.index == null);
  if (zonesField) {
    if (state.zones.length === 0) return null;
    if (allZones) {
      // An all-zones pass consumes every zone: it cannot coexist with
      // numbered ones (nothing in Komfy emits such a graph).
      if (state.zones.length !== 1) return null;
    } else {
      state.zones.sort((a, b) => a.index! - b.index!);
      const indexes = new Set(state.zones.map((z) => z.index));
      if (
        indexes.size !== state.zones.length ||
        state.zones.some((z) => z.index! < 0) ||
        state.zones[state.zones.length - 1].index! >=
          (zonesField.maxZones ?? MAX_REMIXABLE_ZONES)
      ) {
        return null;
      }
    }
  }

  const values: FieldValues = {};
  const sourceSeeds: SourceSeeds = {};
  for (const field of manifest.fields) {
    switch (field.kind) {
      case 'text': {
        const eId = state.map.get(field.target.nodeId);
        // Unmapped (e.g. a dangling shared-negative node) or a wired input
        // (not a literal string) → keep the default rather than crash.
        const v = eId != null ? extracted[eId]?.inputs[field.target.input] : undefined;
        values[field.key] = typeof v === 'string' ? v : field.default;
        break;
      }
      case 'number': {
        const eId = state.map.get(field.target.nodeId);
        const v = eId != null ? extracted[eId]?.inputs[field.target.input] : undefined;
        const n = Number(v);
        values[field.key] = Number.isFinite(n) ? n : field.default;
        break;
      }
      case 'seed': {
        // Variant = same parameters, new seed (ROADMAP 4b). The image's own
        // seed is kept aside: the form offers it back in one tap.
        values[field.key] = 'random';
        const eId = state.map.get(field.target.nodeId);
        const seed =
          eId != null
            ? literalSeed(extracted[eId]?.inputs[field.target.input])
            : undefined;
        if (seed != null) sourceSeeds[field.key] = seed;
        break;
      }
      case 'image':
      case 'audio':
      case 'video':
      case 'mask': {
        // All carry a server-side filename; remixing re-uses the mask
        // already sitting in the input folder, editable again in the form.
        const eId = state.map.get(field.target.nodeId);
        const v = extracted[eId!]?.inputs[field.target.input];
        values[field.key] = typeof v === 'string' ? v : '';
        break;
      }
      case 'model': {
        const eId = state.map.get(field.target.nodeId);
        const v = extracted[eId!]?.inputs[field.target.input];
        values[field.key] = typeof v === 'string' ? v : field.default;
        break;
      }
      case 'modelSource': {
        // Mirrors insertModelSource: checkpoint mode = the absorbed
        // CheckpointLoaderSimple; diffusion = the mapped UNET/CLIP/VAE loaders.
        if (state.checkpoint != null) {
          const ck = extracted[state.checkpoint]?.inputs.ckpt_name;
          values[field.key] = {
            mode: 'checkpoint',
            checkpoint: typeof ck === 'string' ? ck : field.defaultCheckpoint,
            unet: field.defaultUnet,
            clip: field.defaultClip,
            clipType: field.defaultClipType,
            vae: field.defaultVae,
          };
        } else {
          const unet = extracted[state.map.get(field.unetNodeId)!]?.inputs;
          const clip = extracted[state.map.get(field.clipNodeId)!]?.inputs;
          const vae = extracted[state.map.get(field.vaeNodeId)!]?.inputs;
          values[field.key] = {
            mode: 'diffusion',
            checkpoint: field.defaultCheckpoint,
            unet:
              typeof unet?.unet_name === 'string' ? unet.unet_name : field.defaultUnet,
            clip:
              typeof clip?.clip_name === 'string' ? clip.clip_name : field.defaultClip,
            clipType:
              typeof clip?.type === 'string' ? clip.type : field.defaultClipType,
            vae: typeof vae?.vae_name === 'string' ? vae.vae_name : field.defaultVae,
          };
        }
        break;
      }
      case 'select': {
        // Only options identified by their LITERAL patches can be read back
        // from the values: an empty patch list matches anything, and a link
        // patch ([nodeId, slot]) describes a shape, not a value. Options that
        // differ only in shape are settled by the variant that matched.
        const index = field.options.findIndex(
          (option) =>
            option.patches.length > 0 &&
            option.patches.every((patch) => {
              if (Array.isArray(patch.value)) return false;
              const eId = state.map.get(patch.target.nodeId);
              if (eId == null) return false;
              // A BOOLEAN input is patched as 1 / 0, but ComfyUI stores the
              // value it cast with bool(): the recipe reads back true / false
              // (verified on history and the mp4 tag of an LTX 2.5 clip).
              const raw = extracted[eId].inputs[patch.target.input];
              const read = typeof raw === 'boolean' ? (raw ? 1 : 0) : raw;
              return read === patch.value;
            }),
        );
        values[field.key] =
          index >= 0 ? index : forced.get(field.key) ?? field.defaultIndex;
        break;
      }
      case 'dimensions': {
        const wId = state.map.get(field.widthTarget.nodeId);
        const hId = state.map.get(field.heightTarget.nodeId);
        const w = Number(extracted[wId!]?.inputs[field.widthTarget.input]);
        const h = Number(extracted[hId!]?.inputs[field.heightTarget.input]);
        // > 0: a workflow whose canvas is sized by the graph itself (KREA2
        // edit — dimensions derived from the source image) leaves a 0 on the
        // sizing node. That is a placeholder, not a format: keep the default.
        if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
          // Matching landscape preset (straight or inverted), else custom.
          const straight = field.options.some(
            (o) => o.width === w && o.height === h,
          );
          const inverted =
            !straight &&
            field.options.some((o) => o.width === h && o.height === w);
          values[field.key] = {
            width: inverted ? h : w,
            height: inverted ? w : h,
            inverted,
            custom: !straight && !inverted,
          };
        } else {
          values[field.key] = {
            ...field.default,
            inverted: false,
            custom: false,
          };
        }
        break;
      }
      case 'loras': {
        // A node running its LoRAs itself carries them on its own inputs (a
        // render made before the list existed holds just the first one).
        if (isNodeLoras(field)) {
          const eId = state.map.get(field.nodeInputs.nodeId);
          values[field.key] = readNodeLoras(
            eId != null ? extracted[eId]?.inputs : undefined,
            field,
          );
          break;
        }
        // Each field takes only the LoRAs on the chain feeding its own MODEL
        // source — the extracted node the manifest source maps to. In
        // checkpoint mode that source (the manifest UNET loader) is absorbed
        // into the shared CheckpointLoaderSimple and therefore never mapped:
        // the chain resolves up to the checkpoint node, which is the key to
        // read. Without this the LoRAs of a checkpoint-rendered image were
        // silently dropped on remix.
        const source =
          state.checkpoint != null &&
          isModelLoader(field.modelSource.nodeId, modelSourceField)
            ? state.checkpoint
            : state.map.get(field.modelSource.nodeId);
        // Two chains on one source (genjutsu, a pass per character) are only
        // told apart from the node each of them feeds.
        const shared = manifest.fields.some(
          (f) =>
            f.kind === 'loras' &&
            f !== field &&
            !isNodeLoras(f) &&
            f.modelSource.nodeId === field.modelSource.nodeId,
        );
        const [target] = field.modelTargets;
        const fed = extracted[state.map.get(target.nodeId) ?? '']?.inputs[target.input];
        const absorbed = shared
          ? isConn(fed)
            ? resolveThroughLoras(extracted, fed, state).loras
            : []
          : (source && state.loras.get(source)) || [];
        // The field's fixed LoRAs open the chain at launch (cf. patch.ts) and
        // are not part of the selection: drop them back off, but only when the
        // chain really starts with them (an image rendered before they existed
        // keeps every LoRA it carries).
        const fixed = field.fixed ?? [];
        const opensWithFixed = fixed.every(
          (f, i) => absorbed[i]?.name === f.name,
        );
        // A render made before the fixed LoRA was upgraded opens with the
        // former file: drop it too, today's fixed LoRA takes its place.
        const opensWithFormer =
          !opensWithFixed &&
          absorbed.length > 0 &&
          (field.formerFixed ?? []).includes(absorbed[0].name);
        values[field.key] = opensWithFixed
          ? absorbed.slice(fixed.length)
          : opensWithFormer
            ? absorbed.slice(1)
            : absorbed;
        break;
      }
      case 'outpaint':
        values[field.key] = readOutpaint(extracted, state, field);
        break;
      case 'keyframes': {
        const eId = state.map.get(field.target.nodeId);
        values[field.key] = parseKeyframes(
          eId != null ? extracted[eId]?.inputs[field.target.input] : undefined,
        );
        break;
      }
      case 'zones': {
        // Shared seed: patch.ts gives pass i the seed `base + index`, so the
        // base is recovered from any pass (allZones = a single pass, base as is).
        const first = state.zones[0];
        if (first?.seed != null) {
          sourceSeeds[field.key] = first.seed - (first.index ?? 0);
        }
        if (allZones) {
          const raw = state.zones[0];
          values[field.key] = {
            zones: [
              {
                prompt: raw.prompt,
                loras: raw.loras,
                denoise: raw.denoise,
                guideSize: raw.guideSize,
              },
            ],
            allZones: true,
            steps: raw.steps,
            seed: 'random', // variant = new seed
          };
          break;
        }
        // Rebuilds the full list: numbers missing from the passes were
        // bypassed zones.
        const count = state.zones[state.zones.length - 1].index! + 1;
        const zones: ZoneValue[] = Array.from({ length: count }, (_, i) => {
          const raw = state.zones.find((z) => z.index === i);
          return raw
            ? {
                prompt: raw.prompt,
                loras: raw.loras,
                denoise: raw.denoise,
                guideSize: raw.guideSize,
                dilation: raw.dilation,
                bypass: false,
              }
            : {
                prompt: '',
                loras: [],
                denoise: field.defaultDenoise,
                bypass: true,
              };
        });
        values[field.key] = {
          zones,
          steps: state.zones[0].steps,
          seed: 'random', // variant = new seed
        };
        break;
      }
    }
  }
  return { values, sourceSeeds };
}

/**
 * Selects whose options reshape the graph instead of only setting values: a
 * link patch (`[nodeId, slot]`), a bypassed sink, or a passthrough node. Their
 * chosen option is NOT recoverable from the literals — comparing patch values
 * would mean comparing arrays by identity, and an option may carry no patch at
 * all (only removals), which would match anything. So the extracted graph is
 * matched against the shape each option actually produces.
 */
function structuralSelects(manifest: WorkflowManifest): SelectField[] {
  return manifest.fields.filter(
    (f): f is SelectField =>
      f.kind === 'select' &&
      f.options.some(
        (o) =>
          (o.bypassNodes?.length ?? 0) > 0 ||
          (o.passthroughNodes?.length ?? 0) > 0 ||
          o.patches.some((p) => Array.isArray(p.value)),
      ),
  );
}

/** The variant space is a cartesian product — keep it bounded. */
const MAX_VARIANTS = 64;

/**
 * Tries the manifest in each of the shapes its structural selects can produce,
 * default option first so an ambiguous graph resolves to the default.
 */
function tryMatch(
  extracted: PromptGraph,
  manifest: WorkflowManifest,
): { values: FieldValues; sourceSeeds: SourceSeeds } | null {
  const selects = structuralSelects(manifest);
  const total = selects.reduce((n, f) => n * f.options.length, 1);
  // Nothing reshapes the graph (or too many combinations): the frozen graph is
  // the only shape worth trying.
  if (selects.length === 0 || total > MAX_VARIANTS) {
    return matchVariant(extracted, manifest, manifest.graph, new Map());
  }
  // Per field, the default option is tried first, then the others in order.
  const orders = selects.map((f) => [
    f.defaultIndex,
    ...f.options.map((_, i) => i).filter((i) => i !== f.defaultIndex),
  ]);
  for (let combo = 0; combo < total; combo++) {
    const graph: PromptGraph = JSON.parse(JSON.stringify(manifest.graph));
    const forced = new Map<string, number>();
    let rest = combo;
    selects.forEach((field, f) => {
      const index = orders[f][rest % field.options.length];
      rest = Math.floor(rest / field.options.length);
      forced.set(field.key, index);
      applySelectOption(graph, field.options[index]);
    });
    const matched = matchVariant(extracted, manifest, graph, forced);
    if (matched) return matched;
  }
  return null;
}

/**
 * Candidates come from the caller (the embedded manifests of
 * workflows/index) — this module stays free of any store import.
 */
export function matchGraph(
  extracted: PromptGraph,
  candidates: WorkflowManifest[],
): MatchOutcome {
  for (const manifest of candidates) {
    const matched = tryMatch(extracted, manifest);
    if (matched) {
      return {
        status: 'match',
        manifestId: manifest.id,
        values: matched.values,
        sourceSeeds: matched.sourceSeeds,
      };
    }
  }
  return { status: 'unknown-workflow' };
}
