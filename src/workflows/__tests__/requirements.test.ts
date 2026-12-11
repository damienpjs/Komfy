import { workflows, getWorkflow } from '..';
import {
  allFetchedClassTypes,
  allRequiredClassTypes,
  checkAvailability,
  engineAvailability,
  GGUF_UNET_LOADER,
  modelFieldOptions,
  modelSourceOptions,
  optionalClassTypes,
  requiredClassTypes,
} from '../requirements';
import type { NodeInfo } from '../../api/types';
import type { WorkflowAvailability } from '../requirements';
import type { ModelField, ModelSourceField, WorkflowManifest } from '../types';

/**
 * /object_info of a server that has everything the manifests ask for: every
 * class_type, each string input an enum holding the frozen values.
 */
function completeServer(manifests: WorkflowManifest[]): Record<string, NodeInfo> {
  const enums = new Map<string, Map<string, Set<string>>>();
  const add = (classType: string, input: string, value: unknown) => {
    if (!enums.has(classType)) enums.set(classType, new Map());
    const inputs = enums.get(classType)!;
    if (!inputs.has(input)) inputs.set(input, new Set());
    if (typeof value === 'string') inputs.get(input)!.add(value);
  };
  for (const m of manifests) {
    for (const t of requiredClassTypes(m)) add(t, '_', null);
    for (const node of Object.values(m.graph)) {
      for (const [input, value] of Object.entries(node.inputs)) add(node.class_type, input, value);
    }
    for (const f of m.fields) {
      if (f.kind === 'select') {
        for (const o of f.options) {
          for (const p of o.patches) {
            const node = m.graph[p.target.nodeId];
            if (node) add(node.class_type, p.target.input, p.value);
          }
        }
      }
      if (f.kind === 'loras' && !f.nodeInputs) {
        for (const l of f.fixed ?? []) add('LoraLoaderModelOnly', 'lora_name', l.name);
      }
    }
  }
  const info: Record<string, NodeInfo> = {};
  for (const [classType, inputs] of enums) {
    const required: Record<string, unknown> = {};
    for (const [input, values] of inputs) {
      if (values.size > 0) required[input] = [[...values]];
    }
    info[classType] = { input: { required }, output: ['ANY'] } as unknown as NodeInfo;
  }
  return info;
}

const server = completeServer(workflows);

describe('checkAvailability', () => {
  it.each(workflows.map((w) => [w.id, w] as const))('%s runs on a complete server', (_id, m) => {
    expect(checkAvailability(m, server)).toEqual({ ok: true, missingNodes: [], missingValues: [] });
  });

  it('flags a custom node the server lacks', () => {
    const m = getWorkflow('krea2-faceswap')!;
    const result = checkAvailability(m, { ...server, DetailerForEach: null });
    expect(result.ok).toBe(false);
    expect(result.missingNodes).toContain('DetailerForEach');
  });

  it('flags a node known without the output the graph reads', () => {
    const m = getWorkflow('krea2-text2img')!;
    const source = Object.values(m.graph)
      .flatMap((n) => Object.values(n.inputs))
      .find((v): v is [string, number] => Array.isArray(v))!;
    const classType = m.graph[source[0]].class_type;
    const result = checkAvailability(m, {
      ...server,
      [classType]: { ...server[classType], output: [] } as NodeInfo,
    });
    expect(result.missingNodes).toContain(classType);
  });

  it('flags frozen, select and fixed-LoRA values the server does not have', () => {
    const m: WorkflowManifest = {
      id: 'tiny',
      name: 'tiny',
      description: '',
      icon: 'graph',
      graph: {
        '1': { class_type: 'CLIPLoader', inputs: { clip_name: 'gone.safetensors', type: 'krea2' } },
        '2': { class_type: 'KSampler', inputs: { sampler_name: 'euler', clip: ['1', 0] } },
      },
      fields: [
        {
          kind: 'select',
          key: 'sampler',
          label: 's',
          defaultIndex: 0,
          options: [{ label: 'a', patches: [{ target: { nodeId: '2', input: 'sampler_name' }, value: 'exotic' }] }],
        },
        {
          kind: 'loras',
          key: 'loras',
          label: 'l',
          modelSource: { nodeId: '1', output: 0 },
          modelTargets: [],
          fixed: [{ name: 'fixed.safetensors', strength: 1 }],
        },
      ],
    };
    const enumOf = (input: string, values: string[]) => ({ input: { required: { [input]: [values] } }, output: ['X'] });
    const result = checkAvailability(m, {
      CLIPLoader: enumOf('clip_name', ['other.safetensors']),
      KSampler: enumOf('sampler_name', ['euler']),
      LoraLoaderModelOnly: enumOf('lora_name', []),
    } as unknown as Record<string, NodeInfo>);
    expect(result.missingValues).toEqual([
      { nodeId: '1', input: 'clip_name', value: 'gone.safetensors' },
      { nodeId: '2', input: 'sampler_name', value: 'exotic' },
    ]);
    const withLoras = checkAvailability(m, {
      CLIPLoader: enumOf('clip_name', ['gone.safetensors']),
      LoraLoaderModelOnly: enumOf('lora_name', ['other.safetensors']),
    } as unknown as Record<string, NodeInfo>);
    expect(withLoras.missingValues).toEqual([{ nodeId: '1', input: 'lora_name', value: 'fixed.safetensors' }]);
  });

  it('stays permissive when schemas are not fetched or enums are empty', () => {
    const m = getWorkflow('krea2-text2img')!;
    expect(checkAvailability(m, {}).ok).toBe(true);
    const empty = Object.fromEntries(
      Object.keys(server).map((t) => [t, { input: { required: { x: [[]] } }, output: ['A'] }]),
    ) as unknown as Record<string, NodeInfo>;
    expect(checkAvailability(m, empty).ok).toBe(true);
  });
});

describe('engineAvailability', () => {
  const ok: WorkflowAvailability = { ok: true, missingNodes: [], missingValues: [] };
  const ids = ['a', 'b', 'c'];

  it('flags nothing while availability is unknown', () => {
    expect(engineAvailability(ids, undefined)).toBeUndefined();
  });

  it('counts nothing missing on a complete server', () => {
    expect(engineAvailability(ids, { a: ok, b: ok, c: ok })).toEqual({ total: 3, unavailable: 0, firstMissing: undefined });
  });

  it('counts one incomplete workflow of three', () => {
    const b = { ok: false, missingNodes: [], missingValues: [{ nodeId: '1', input: 'unet_name', value: 'm.safetensors' }] };
    expect(engineAvailability(ids, { a: ok, b, c: ok })).toEqual({ total: 3, unavailable: 1, firstMissing: 'm.safetensors' });
  });

  it('reports the first missing item when every workflow misses something', () => {
    const node = { ok: false, missingNodes: ['TextEncodeFibo2'], missingValues: [] };
    const file = { ok: false, missingNodes: [], missingValues: [{ nodeId: '1', input: 'unet_name', value: 'x' }] };
    expect(engineAvailability(ids, { a: node, b: file, c: node })).toEqual({ total: 3, unavailable: 3, firstMissing: 'TextEncodeFibo2' });
  });
});

describe('class types', () => {
  it('adds the nodes the dynamic fields insert', () => {
    expect(requiredClassTypes(getWorkflow('krea2-faceswap')!)).toEqual(
      expect.arrayContaining(['ImpactSEGSOrderedFilter', 'DetailerForEach', 'LoraLoaderModelOnly']),
    );
    expect(requiredClassTypes(getWorkflow('inpaint-draw')!)).toEqual(
      expect.arrayContaining(['CheckpointLoaderSimple', 'EmptyLatentImage']),
    );
  });

  it('fetches the GGUF loader without requiring it', () => {
    const m = getWorkflow('krea2-text2img')!;
    expect(optionalClassTypes(m)).toEqual([GGUF_UNET_LOADER]);
    expect(optionalClassTypes(getWorkflow('voxcpm-voice')!)).toEqual([]);
    expect(allRequiredClassTypes(workflows)).not.toContain(GGUF_UNET_LOADER);
    expect(allFetchedClassTypes(workflows)).toContain(GGUF_UNET_LOADER);
  });
});

describe('model lists', () => {
  const m = getWorkflow('krea2-text2img')!;
  const field = m.fields.find((f): f is ModelField => f.kind === 'model' && !!f.ggufLoader)!;
  const loader = m.graph[field.target.nodeId].class_type;
  const info = (files: unknown[]) =>
    ({
      [loader]: { input: { required: { [field.target.input]: [files] } } },
      [GGUF_UNET_LOADER]: { input: { required: { unet_name: [['krea2-Q8_0.gguf']] } } },
    }) as unknown as Record<string, NodeInfo>;

  it('offers the server enum plus the GGUF files', () => {
    const list = modelFieldOptions(m, field, info(['krea2_turbo_bf16.safetensors', 'flux.safetensors']))!;
    expect(list).toContain('krea2-Q8_0.gguf');
    expect(list).toContain('krea2_turbo_bf16.safetensors');
  });

  it('narrows to the filter, or keeps everything when nothing matches', () => {
    const narrowed = modelFieldOptions(m, { ...field, filter: 'flux' }, info(['krea2.safetensors', 'flux.safetensors']));
    expect(narrowed).toEqual(['flux.safetensors']);
    const all = modelFieldOptions(m, { ...field, filter: 'nothing', ggufLoader: false }, info(['a.safetensors']));
    expect(all).toEqual(['a.safetensors']);
    const badRegex = modelFieldOptions(m, { ...field, filter: '(', ggufLoader: false }, info(['a.safetensors']));
    expect(badRegex).toEqual(['a.safetensors']);
  });

  it('reads COMBO specs and degrades without a schema', () => {
    const combo = {
      [loader]: { input: { optional: { [field.target.input]: ['COMBO', { options: ['x.safetensors'] }] } } },
    } as unknown as Record<string, NodeInfo>;
    expect(modelFieldOptions(m, { ...field, ggufLoader: false }, combo)).toEqual(['x.safetensors']);
    expect(modelFieldOptions(m, field, undefined)).toBeUndefined();
  });

  it('lists every loader of a model source', () => {
    const inpaint = getWorkflow('inpaint-draw')!;
    const src = inpaint.fields.find((f): f is ModelSourceField => f.kind === 'modelSource')!;
    const opts = modelSourceOptions(inpaint, { ...src, ggufLoader: true }, server);
    expect(opts.diffusionModels).toContain(src.defaultUnet);
    expect(opts.clips).toContain(src.defaultClip);
    expect(opts.vaes).toContain(src.defaultVae);
    // The sound effect graph is the one that loads a checkpoint.
    expect(opts.checkpoints).toEqual(['stable_audio_3_small_sfx.safetensors']);
    expect(modelSourceOptions(inpaint, src, { ...server, CheckpointLoaderSimple: null }).checkpoints).toBeUndefined();
    expect(modelSourceOptions(inpaint, src, undefined).diffusionModels).toBeUndefined();
  });
});
