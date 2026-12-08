/** patch.ts beyond the happy path: validation errors and the graph surgery. */

import i18n from '../../i18n';
import { getWorkflow } from '..';
import { emptyKeyframes } from '../keyframes';
import {
  dropNodes,
  effectiveDimensions,
  parseNumber,
  patchGraph,
  randomSeed,
  resolveModelSource,
  sanitizeOutputDir,
  validate,
} from '../patch';
import { useSettings } from '../../store/settings';
import { danglingLinks } from '../../../test/graph';
import { filledValues } from '../../../test/values';
import type { NodeInfo, PromptGraph } from '../../api/types';
import type {
  FieldValues,
  KeyframesValue,
  ModelSourceField,
  ModelSourceValue,
  OutpaintValue,
  WorkflowField,
  WorkflowManifest,
  ZonesValue,
} from '../types';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts);

function manifest(fields: WorkflowField[], graph: PromptGraph = {}): WorkflowManifest {
  return {
    id: 'test',
    name: 'test',
    description: '',
    icon: 'graph',
    graph: { '1': { class_type: 'Node', inputs: { a: 1, b: 'x' } }, ...graph },
    fields,
  };
}

const target = { nodeId: '1', input: 'a' };

afterEach(() => useSettings.setState({ loraMaxCount: null }));

describe('small helpers', () => {
  it('reads the decimal comma of the FR keyboard', () => {
    expect(parseNumber('0,5')).toBe(0.5);
    expect(parseNumber(3)).toBe(3);
  });
  it('draws 31-bit seeds', () => {
    const s = randomSeed();
    expect(Number.isInteger(s)).toBe(true);
    expect(s).toBeLessThan(2 ** 31);
  });
  it('inverts dimensions', () => {
    expect(effectiveDimensions({ width: 1, height: 2, inverted: true, custom: false })).toEqual({ width: 2, height: 1 });
  });
  it('cleans output folders', () => {
    expect(sanitizeOutputDir('\\\\a/./b/../ c :/\u0001d/')).toBe('a/b/c/d');
    expect(sanitizeOutputDir('../..')).toBe('');
  });
});

describe('validate', () => {
  it('requires text, image, audio, video and mask values', () => {
    const m = manifest([
      { kind: 'text', key: 'p', label: '', target, default: '', required: true },
      { kind: 'image', key: 'i', label: '', target, required: true },
      { kind: 'audio', key: 'au', label: '', target, required: true },
      { kind: 'video', key: 'v', label: '', target, required: true },
      { kind: 'mask', key: 'm', label: '', target, sourceKey: 'i', required: true },
    ]);
    expect(validate(m, { p: '  ' })).toEqual({
      p: t('validation.required'),
      i: t('validation.imageRequired'),
      au: t('validation.audioRequired'),
      v: t('validation.videoRequired'),
      m: t('validation.maskRequired'),
    });
    expect(validate(m, { p: 'x', i: 'photo.HEIC', au: 'a', v: 'v', m: 'm' })).toEqual({ i: t('validation.imageHeic') });
  });

  it('skips hidden fields', () => {
    const m = manifest([
      { kind: 'text', key: 'p', label: '', target, default: '', required: true, showWhen: { key: 'mode', equals: 1 } },
      { kind: 'text', key: 'q', label: '', target, default: '', required: true, showWhen: { key: 'other', filled: true } },
    ]);
    expect(validate(m, { mode: 0, other: '' })).toEqual({});
    expect(Object.keys(validate(m, { mode: 1, other: 'x' }))).toEqual(['p', 'q']);
  });

  it('validates a field only when every condition of its list holds', () => {
    const m = manifest([
      {
        kind: 'text',
        key: 'p',
        label: '',
        target,
        default: '',
        required: true,
        showWhen: [{ key: 'task', oneOf: [0, 2] }, { key: 'mode', equals: 1 }],
      },
    ]);
    expect(validate(m, { task: 0, mode: 0 })).toEqual({});
    expect(validate(m, { task: 1, mode: 1 })).toEqual({});
    expect(Object.keys(validate(m, { task: 0, mode: 1 }))).toEqual(['p']);
    expect(Object.keys(validate(m, { task: 2, mode: 1 }))).toEqual(['p']);
  });

  it('checks dimensions', () => {
    const m = manifest([
      { kind: 'dimensions', key: 'd', label: '', widthTarget: target, heightTarget: target, options: [], default: { width: 1024, height: 1024 } },
    ]);
    const dims = (width: number, height: number): FieldValues => ({ d: { width, height, inverted: false, custom: true } });
    expect(validate(m, dims(1.5, 1024)).d).toBe(t('validation.integerDims'));
    expect(validate(m, dims(128, 1024)).d).toBe(t('validation.dimRange', { min: 256, max: 4096 }));
    expect(validate(m, dims(1020, 1024)).d).toBe(t('validation.dimStep', { step: 8 }));
    expect(validate(m, dims(1920, 1080))).toEqual({});
  });

  it('checks numbers', () => {
    const m = manifest([{ kind: 'number', key: 'n', label: '', target, default: 1, min: 0, max: 10, integer: true }]);
    expect(validate(m, { n: 'abc' }).n).toBe(t('validation.invalidNumber'));
    expect(validate(m, { n: '1,5' }).n).toBe(t('validation.integerExpected'));
    expect(validate(m, { n: -1 }).n).toBe(t('validation.min', { min: 0 }));
    expect(validate(m, { n: 11 }).n).toBe(t('validation.max', { max: 10 }));
    expect(validate(m, {})).toEqual({});
  });

  it('checks LoRA lists against the global cap, the strength range and the server', () => {
    const t2v = getWorkflow('ltx25-t2v')!;
    const values = filledValues(t2v);
    const two = [
      { name: 'a', strength: 1 },
      { name: 'b', strength: 1 },
    ];
    useSettings.setState({ loraMaxCount: 1 });
    expect(validate(t2v, { ...values, loras: two }).loras).toBe(t('lora.max', { count: 1 }));
    useSettings.setState({ loraMaxCount: null });
    expect(validate(t2v, { ...values, loras: [{ name: 'a', strength: NaN }] }).loras).toBe(t('validation.invalidStrength'));
    expect(validate(t2v, { ...values, loras: [{ name: 'a', strength: 3 }] }).loras).toBe(t('validation.strengthRange', { min: -2, max: 2 }));
    const node = Object.values(t2v.graph).find((n) => 'extra_loras' in n.inputs || 'lora_name' in n.inputs)!;
    const outdated = { [node.class_type]: { input: { required: { lora_name: [[]] } } } } as unknown as Record<string, NodeInfo>;
    expect(validate(t2v, { ...values, loras: two }, outdated).loras).toBe(t('lora.serverOutdated'));
    expect(validate(t2v, { ...values, loras: two })).toEqual({});
  });

  it('checks the model source', () => {
    const inpaint = getWorkflow('inpaint-draw')!;
    const values = filledValues(inpaint);
    const src = values.model as ModelSourceValue;
    expect(validate(inpaint, { ...values, model: { ...src, mode: 'checkpoint', checkpoint: ' ' } }).model).toBe(t('validation.modelRequired'));
    expect(validate(inpaint, { ...values, model: { ...src, vae: '' } }).model).toBe(t('validation.modelRequired'));
  });

  it('checks the zones', () => {
    const faceswap = getWorkflow('krea2-faceswap')!;
    const values = filledValues(faceswap);
    const zones = values.zones as ZonesValue;
    const err = (z: Partial<ZonesValue>, extra: FieldValues = {}) =>
      validate(faceswap, { ...values, ...extra, zones: { ...zones, ...z } }).zones;
    const zone = zones.zones[0];
    expect(err({ zones: [] })).toBe(t('validation.atLeastOneZone'));
    expect(err({ zones: [{ ...zone, bypass: true }] })).toBe(t('validation.allBypassed'));
    expect(err({ zones: [{ ...zone, prompt: ' ' }] })).toBe(t('validation.promptRequired'));
    useSettings.setState({ loraMaxCount: 0 });
    expect(err({ zones: [{ ...zone, loras: [{ name: 'a', strength: 1 }] }] })).toBe(t('validation.maxLorasPerZone', { count: 0 }));
    useSettings.setState({ loraMaxCount: null });
    expect(err({ zones: [{ ...zone, denoise: 2 }] })).toBe(t('validation.denoiseRange'));
    expect(err({ zones: [{ ...zone, dilation: 9999 }] })).toBe(t('validation.dilationRange', { min: 0, max: 400 }));
    expect(err({ steps: 0 })).toBe(t('validation.stepsRange'));
    expect(err({ allZones: true, zones: [zone, { ...zone, prompt: '' }] })).toBeUndefined();
    const capped = { ...faceswap, fields: faceswap.fields.map((f) => (f.kind === 'zones' ? { ...f, maxZones: 1 } : f)) };
    expect(validate(capped, values).zones).toBe(t('zones.maxZones', { count: 1 }));
  });

  it('checks the outpaint geometry', () => {
    const outpaint = getWorkflow('krea2-outpaint')!;
    const values = filledValues(outpaint);
    const field = outpaint.fields.find((f) => f.kind === 'outpaint')!;
    const v = values[field.key] as OutpaintValue;
    const err = (over: Partial<OutpaintValue>, extra: FieldValues = {}) =>
      validate(outpaint, { ...values, ...extra, [field.key]: { ...v, ...over } })[field.key];
    expect(err({ sourceWidth: 0 })).toBe(t('validation.outpaintMeasuring'));
    expect(err({ sourceWidth: 0 }, { image: '' })).toBeUndefined();
    expect(err({ left: 0, right: 0, top: 0, bottom: 0 })).toBe(t('validation.outpaintEmpty'));
    expect(err({ left: 4 })).toBe(t('validation.outpaintMinSide', { min: 16 }));
    expect(err({ left: 99999 })).toBe(t('validation.invalidNumber'));
  });

  it('checks the keyframes timeline', () => {
    const flf = getWorkflow('ltx25-flf')!;
    const values = filledValues(flf);
    const key = (frame: number, over = {}) => ({ id: `k${frame}`, image: 'k.png', frame, strength: 1, prompt: '', ...over });
    const kf = (keys: ReturnType<typeof key>[], opening = ''): KeyframesValue => ({ ...emptyKeyframes(), keys, opening });
    const err = (v: KeyframesValue, extra: FieldValues = {}) => validate(flf, { ...values, ...extra, keyframes: v }).keyframes;
    expect(err(kf([key(40)]), { duration: 0 })).toBe(t('keyframes.needsDuration'));
    expect(err(kf(Array.from({ length: 13 }, (_, i) => key(8 + i * 8))))).toBe(t('keyframes.tooMany', { count: 12 }));
    expect(err(kf([key(2)]))).toBe(t('keyframes.problem.tooClose', { n: 1, frame: 2, last: 120 }));
    expect(err(kf([key(40)], 'open'), { tileFrames: 2 })).toBe(t('keyframes.promptsNeedOneTile'));
    const node = flf.graph[flf.saveNodeId!];
    const old = { [node.class_type]: { input: { required: { prompt: ['STRING'] } } } } as unknown as Record<string, NodeInfo>;
    expect(validate(flf, { ...values, tileFrames: 1, keyframes: kf([key(40)]) }, old).keyframes).toBe(t('keyframes.serverOutdated'));
    expect(err(kf([key(40)]), { tileFrames: 1 })).toBeUndefined();
  });
});

describe('patchGraph', () => {
  it('swaps the UNET loader for the GGUF one in place', () => {
    const m = getWorkflow('krea2-text2img')!;
    const field = m.fields.find((f) => f.kind === 'model' && f.ggufLoader)!;
    if (field.kind !== 'model') throw new Error('model field expected');
    const out = patchGraph(m, { ...filledValues(m), [field.key]: 'krea2-Q8_0.gguf' });
    expect(out[field.target.nodeId].class_type).toBe('UnetLoaderGGUF');
    expect(out[field.target.nodeId].inputs.weight_dtype).toBeUndefined();
  });

  it('wires a checkpoint model source and drops the separate loaders', () => {
    const m = getWorkflow('inpaint-draw')!;
    const field = m.fields.find((f): f is ModelSourceField => f.kind === 'modelSource')!;
    const values = filledValues(m);
    const out = patchGraph(m, { ...values, model: { ...(values.model as ModelSourceValue), mode: 'checkpoint', checkpoint: 'sdxl.safetensors' } });
    expect(out[field.checkpointNodeId]).toMatchObject({ class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl.safetensors' } });
    expect(out[field.unetNodeId]).toBeUndefined();
    expect(danglingLinks(out)).toEqual([]);
    const gguf = patchGraph(m, { ...values, model: { ...(values.model as ModelSourceValue), unet: 'x.gguf' } });
    // Without ggufLoader the frozen loader stays, whatever the file.
    expect(gguf[field.unetNodeId].class_type).toBe(m.graph[field.unetNodeId].class_type);
    const withGguf = { ...m, fields: m.fields.map((f) => (f.kind === 'modelSource' ? { ...f, ggufLoader: true } : f)) };
    expect(patchGraph(withGguf, { ...values, model: { ...(values.model as ModelSourceValue), unet: 'x.gguf' } })[field.unetNodeId].class_type).toBe('UnetLoaderGGUF');
  });

  it('swaps the 16-channel latent in checkpoint mode when the field names one', () => {
    const field: ModelSourceField = {
      kind: 'modelSource', key: 'src', label: '', checkpointNodeId: 'ck', unetNodeId: 'u', clipNodeId: 'c', vaeNodeId: 'v', latentNodeId: 'l',
      modelTargets: [{ nodeId: 's', input: 'model' }], clipTargets: [], vaeTargets: [],
      defaultUnet: 'u', defaultClip: 'c', defaultClipType: 't', defaultVae: 'v', defaultCheckpoint: 'ck.safetensors',
    };
    const m = manifest([field], {
      u: { class_type: 'UNETLoader', inputs: {} },
      l: { class_type: 'EmptySD3LatentImage', inputs: {} },
      s: { class_type: 'KSampler', inputs: { model: ['u', 0], latent_image: ['l', 0] } },
    });
    const out = patchGraph(m, { src: { mode: 'checkpoint' } as ModelSourceValue });
    expect(out.l.class_type).toBe('EmptyLatentImage');
    expect(out.s.inputs.model).toEqual(['ck', 0]);
    expect(resolveModelSource(field, undefined).mode).toBe('diffusion');
  });

  it('runs every zone in one pass, or one pass per zone with its own dilation', () => {
    const m = getWorkflow('krea2-faceswap')!;
    const values = filledValues(m);
    const zones = values.zones as ZonesValue;
    const all = patchGraph(m, { ...values, zones: { ...zones, allZones: true, seed: 'random' } });
    expect(all.komfy_all_zones_detailer).toBeDefined();
    expect(all.komfy_zone_1_filter).toBeUndefined();
    const dilated = patchGraph(m, {
      ...values,
      zones: { ...zones, zones: [{ ...zones.zones[0], dilation: 9999 }, { ...zones.zones[1], bypass: true }] },
    });
    expect(dilated.komfy_zone_1_dilate.inputs.dilation).toBe(512);
    expect(dilated.komfy_zone_2_detailer).toBeUndefined();
    expect(danglingLinks(dilated)).toEqual([]);
  });

  it('short-circuits passthrough nodes and unplugs dropped ones', () => {
    const m = manifest(
      [
        {
          kind: 'select', key: 's', label: '', defaultIndex: 0,
          options: [{ label: 'off', patches: [{ target: { nodeId: 'gone', input: 'x' }, value: 1 }], passthroughNodes: [{ nodeId: 'mid', output: 0, input: 'in' }, { nodeId: 'absent', output: 0, input: 'in' }] }],
        },
      ],
      {
        mid: { class_type: 'Mid', inputs: { in: ['1', 0] } },
        out: { class_type: 'Out', inputs: { a: ['mid', 0], b: ['mid', 1] } },
      },
    );
    const out = patchGraph(m, {});
    expect(out.mid).toBeUndefined();
    expect(out.out.inputs.a).toEqual(['1', 0]);
    const g: PromptGraph = { a: { class_type: 'A', inputs: {} }, b: { class_type: 'B', inputs: { x: ['a', 0], y: 1 } } };
    dropNodes(g, []);
    dropNodes(g, ['a']);
    expect(g.b.inputs).toEqual({ y: 1 });
  });

  it('drops an optional image left empty and serializes keyframes', () => {
    const a2v = getWorkflow('ltx25-a2v')!;
    const field = a2v.fields.find((f) => f.kind === 'image' && f.omitWhenEmpty)!;
    if (field.kind !== 'image') throw new Error('image field expected');
    const out = patchGraph(a2v, { ...filledValues(a2v), [field.key]: '' });
    expect(out[field.target.nodeId]).toBeUndefined();
    const flf = getWorkflow('ltx25-flf')!;
    const kf = { ...emptyKeyframes(), keys: [{ id: 'k', image: 'k.png', frame: 40, strength: 1, prompt: '' }] };
    const withKeys = patchGraph(flf, { ...filledValues(flf), keyframes: kf });
    expect(JSON.parse(withKeys[flf.saveNodeId!].inputs.keyframes as string).keys[0].frame).toBe(40);
  });

  it('refuses a node id collision and a missing target', () => {
    const m = manifest(
      [{ kind: 'loras', key: 'l', label: '', modelSource: { nodeId: '1', output: 0 }, modelTargets: [{ nodeId: 'k', input: 'model' }] }],
      { komfy_lora_l_1: { class_type: 'X', inputs: {} }, k: { class_type: 'K', inputs: { model: ['1', 0] } } },
    );
    expect(() => patchGraph(m, { l: [{ name: 'a', strength: 1 }] })).toThrow('Node id collision');
    const missing = manifest([{ kind: 'dimensions', key: 'd', label: '', widthTarget: { nodeId: 'nope', input: 'w' }, heightTarget: target, options: [], default: { width: 8, height: 8 } }]);
    expect(() => patchGraph(missing, {})).toThrow('Node nope missing from the graph');
  });

  it('keeps the frozen folder of a text-result workflow and of auxiliary sinks', () => {
    const cast = getWorkflow('ltx25-cast-upscale')!;
    const out = patchGraph(cast, filledValues(cast), { outputDir: '' });
    expect(out[cast.saveNodeId!].inputs.filename_prefix).toBe(cast.id);
    const prompt = getWorkflow('text2prompt')!;
    expect(prompt.saveNodeId).toBeUndefined();
    expect(() => patchGraph(prompt, filledValues(prompt))).not.toThrow();
  });
});
