/** The small pure modules around the manifests. */

import { getWorkflow, workflows } from '..';
import { CARRIED_KINDS, CATALOG, ENGINES, engineManifestIds, engineOf, entryOf, entryTarget, iconOf, isFamily } from '../catalog';
import { guessClipType, guessCompanionFile } from '../modelCoupling';
import { isGgufFile, pickVariantFile, variantOf } from '../modelVariant';
import { mediaRef, nextStepTargets } from '../nextStep';
import { isNodeLoras, legacyLoras, parseLoraList, patchNodeLoras, readNodeLoras } from '../nodeLoras';
import { memoryWarnings } from '../preflight';
import { withRandomSeeds } from '../requeue';
import {
  NO_VOICE,
  VOXCPM_CLIP_MODE,
  VOXCPM_CREATE_RECORDING,
  VOXCPM_SAME_VOICE,
  VOXCPM_TASK,
} from '../voxcpm-voice';
import type { PromptGraph } from '../../api/types';
import type { GalleryImage } from '../../hooks/useGallery';
import type { LorasField, NodeLorasField } from '../types';

describe('catalog', () => {
  it('lists every embedded workflow exactly once', () => {
    const ids = CATALOG.flatMap((s) => s.entries.flatMap((e) => e.members.map((m) => m.manifestId)));
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(workflows.map((w) => w.id).sort());
  });

  it('resolves entries, families and icons', () => {
    expect(entryOf('ltx25-i2v')?.key).toBe('video');
    expect(isFamily(entryOf('ltx25-i2v')!)).toBe(true);
    expect(isFamily(entryOf('krea2-depth')!)).toBe(false);
    expect(entryOf('nope')).toBeUndefined();
    expect(iconOf('ltx25-flf')).toBe('flf');
    expect(iconOf('nope')).toBe('graph');
    expect(CARRIED_KINDS.has('image')).toBe(true);
    expect(CARRIED_KINDS.has('seed')).toBe(false);
  });

  it('puts every manifest on exactly one engine card, in card order', () => {
    expect(ENGINES.map((e) => e.key)).toEqual(['krea2', 'fibo2', 'ltx', 'audio']);
    const ids = ENGINES.flatMap(engineManifestIds);
    expect([...ids].sort()).toEqual(workflows.map((w) => w.id).sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(engineOf('fibo2-zone')?.key).toBe('fibo2');
    expect(engineOf('voxcpm-voice')?.key).toBe('audio');
    expect(engineOf('sound-effect')?.key).toBe('audio');
    expect(engineOf('voice-isolate')?.key).toBe('audio');
    expect(iconOf('voice-isolate')).toBe('isolate');
    expect(iconOf('audio-normalize')).toBe('normalize');
    expect(engineOf('nope')).toBeUndefined();
  });

  it('keeps the eight Krea 2 entries in their order', () => {
    const krea = ENGINES[0].sections.flatMap((s) => s.entries.map((e) => e.key));
    expect(krea).toEqual(['create', 'transform', 'edit', 'depth', 'repaint', 'detect', 'outpaint', 'upscale']);
  });

  it('opens a family on its last-used mode, else its first member', () => {
    const repaint = entryOf('krea2-draw-replace')!;
    expect(entryTarget(repaint, {})).toBe('krea2-anypaint-inpaint');
    expect(entryTarget(repaint, { repaint: 'inpaint-draw' })).toBe('inpaint-draw');
    expect(entryTarget(repaint, { repaint: 'gone' })).toBe('krea2-anypaint-inpaint');
  });
});

describe('modelCoupling', () => {
  it('picks the most specific CLIP type whose tokens are all in the model name', () => {
    expect(guessClipType('qwen_image_2512_bf16.safetensors', ['qwen_image', 'qwen', 'flux'])).toBe('qwen_image');
    expect(guessClipType('sdxl.safetensors', ['flux', ''])).toBeUndefined();
    expect(guessClipType('x', undefined)).toBeUndefined();
  });

  it('picks the companion file sharing the most family tokens, ignoring precision noise', () => {
    const files = ['qwen_2.5_vl_7b_fp8_scaled.safetensors', 't5xxl_fp16.safetensors'];
    expect(guessCompanionFile('qwen_image_bf16.safetensors', 'qwen_image', files)).toBe(files[0]);
    expect(guessCompanionFile('bf16.safetensors', undefined, files)).toBeUndefined();
    expect(guessCompanionFile('zzz_model', 'zzz', files)).toBeUndefined();
    expect(guessCompanionFile('qwen', 'qwen', [])).toBeUndefined();
  });
});

describe('modelVariant', () => {
  const files = ['krea2_bf16.safetensors', 'krea2-Q4_K.gguf', 'krea2-Q8_0.gguf'];
  it('tells the sides apart', () => {
    expect(isGgufFile('a.GGUF')).toBe(true);
    expect(variantOf('a.safetensors')).toBe('standard');
  });
  it('keeps the current file, then the default, then Q8, then the first', () => {
    expect(pickVariantFile('gguf', files, 'krea2-Q4_K.gguf', 'krea2_bf16.safetensors')).toBe('krea2-Q4_K.gguf');
    expect(pickVariantFile('standard', files, 'krea2-Q4_K.gguf', 'krea2_bf16.safetensors')).toBe('krea2_bf16.safetensors');
    expect(pickVariantFile('gguf', files, 'krea2_bf16.safetensors', 'x')).toBe('krea2-Q8_0.gguf');
    expect(pickVariantFile('gguf', ['a.gguf', 'b.gguf'], 'x', 'y')).toBe('a.gguf');
    expect(pickVariantFile('standard', ['a.safetensors'], 'x', 'y')).toBe('a.safetensors');
    expect(pickVariantFile('gguf', ['a.safetensors'], 'x', 'y')).toBeUndefined();
  });
  it('only knows the default without a server list', () => {
    expect(pickVariantFile('standard', undefined, 'x', 'd.safetensors')).toBe('d.safetensors');
    expect(pickVariantFile('gguf', undefined, 'x', 'd.safetensors')).toBeUndefined();
  });
});

describe('preflight', () => {
  it('warns on the KREA2 edit settings known to run out of memory', () => {
    expect(memoryWarnings('krea2-edit', { refs: 1, refBoost: 1.5 })).toEqual([
      { message: 'preflight.twoRefs' },
      { message: 'preflight.refBoost' },
    ]);
    expect(memoryWarnings('krea2-edit', { refs: 0, refBoost: 1 })).toEqual([]);
    expect(memoryWarnings('krea2-text2img', { refs: 1 })).toEqual([]);
  });
});

describe('requeue', () => {
  it('redraws literal seeds only, keeping their type', () => {
    const graph: PromptGraph = {
      '1': { class_type: 'KSampler', inputs: { seed: 1, steps: 8 } },
      '2': { class_type: 'RandomNoise', inputs: { noise_seed: '42' } },
      '3': { class_type: 'KSampler', inputs: { seed: ['9', 0] } },
      '4': { class_type: 'Note', inputs: { seed: 'abc' } },
    };
    const { graph: out, seedsRandomized } = withRandomSeeds(graph);
    expect(seedsRandomized).toBe(2);
    expect(typeof out['1'].inputs.seed).toBe('number');
    expect(out['2'].inputs.noise_seed).toMatch(/^\d+$/);
    expect(out['3'].inputs.seed).toEqual(['9', 0]);
    expect(out['4'].inputs.seed).toBe('abc');
    expect(graph['1'].inputs.seed).toBe(1);
  });
});

describe('nodeLoras', () => {
  const field = getWorkflow('ltx25-t2v')!.fields.find(
    (f): f is NodeLorasField => f.kind === 'loras' && isNodeLoras(f as LorasField),
  )!;
  const { nodeId, name, strength, extra, none } = field.nodeInputs;

  it('parses untrusted lists', () => {
    expect(parseLoraList('')).toEqual([]);
    expect(parseLoraList('{bad')).toEqual([]);
    expect(parseLoraList('{"a":1}')).toEqual([]);
    expect(parseLoraList([null, 1, { name: '', strength: 1 }, { name: 'a', strength: 'x' }, { name: 'b', strength: '0.5' }])).toEqual([
      { name: 'b', strength: 0.5 },
    ]);
  });

  it('writes the first LoRA on the node inputs and the rest as JSON, then reads them back', () => {
    const graph: PromptGraph = { [nodeId]: { class_type: 'X', inputs: { [name]: none, [strength]: 1, [extra]: 'stale' } } };
    const loras = [
      { name: 'a', strength: 0.5 },
      { name: 'b', strength: 1.2 },
    ];
    patchNodeLoras(graph, field, loras);
    expect(JSON.parse(graph[nodeId].inputs[extra] as string)).toEqual([{ name: 'b', strength: 1.2 }]);
    expect(readNodeLoras(graph[nodeId].inputs, field)).toEqual(loras);
    patchNodeLoras(graph, field, []);
    expect(graph[nodeId].inputs[extra]).toBeUndefined();
    patchNodeLoras({}, field, loras);
    expect(readNodeLoras(undefined, field)).toEqual([]);
    expect(readNodeLoras({ [name]: 'a', [strength]: 'x' }, { ...field, defaultStrength: 0.7 })).toEqual([{ name: 'a', strength: 0.7 }]);
  });

  it('reads the values saved before the list existed', () => {
    const keys = field.legacyKeys!;
    expect(legacyLoras(field, undefined)).toBeUndefined();
    expect(legacyLoras(field, { [keys.name]: 3 })).toBeUndefined();
    expect(legacyLoras(field, { [keys.name]: none })).toEqual([]);
    expect(legacyLoras(field, { [keys.name]: 'a', [keys.strength]: 0.4 })).toEqual([{ name: 'a', strength: 0.4 }]);
    expect(legacyLoras(field, { [keys.name]: 'a' })).toEqual([{ name: 'a', strength: 1 }]);
  });
});

describe('nextStepTargets', () => {
  const image = (over: Partial<GalleryImage>): GalleryImage => ({
    filename: 'a.png',
    root: 'output',
    subfolder: 'komfy',
    path: 'output/komfy/a.png',
    isVideo: false,
    ...over,
  });

  it('passes an output annotated and an input as is', () => {
    expect(mediaRef(image({}))).toBe('komfy/a.png [output]');
    expect(mediaRef(image({ root: 'input', subfolder: '' }))).toBe('a.png');
  });

  it('sends a still to the three LTX image modes', () => {
    expect(nextStepTargets(image({}), null).map((t) => t.manifestId)).toEqual(['ltx25-i2v', 'ltx25-a2v', 'ltx25-flf']);
  });

  it('uses an extracted ambience as the background for a new spoken line', () => {
    const recipe: PromptGraph = { '1': { class_type: 'KomfyAudioAmbience', inputs: { task: 'extract' } } };
    const targets = nextStepTargets(image({ isVideo: true, filename: 'ambience.mp4' }), recipe);
    expect(targets[0]).toEqual({
      manifestId: 'audio-ambience', label: 'viewer.useSayWithAmbience',
      values: { task: 2, clip: 'komfy/ambience.mp4 [output]' },
    });
  });

  it('sends a generated voice to the talking video, back as a tone clip, and to a conversion', () => {
    const recipe: PromptGraph = { '1': { class_type: 'KomfyVoxCPM', inputs: { voice: 'Ana', text: ' Hello ' } } };
    const targets = nextStepTargets(image({ isVideo: true, filename: 'v.mp4' }), recipe);
    expect(targets.map((t) => t.label)).toEqual(['viewer.useVoice', 'viewer.useTone', 'viewer.useChangeVoice']);
    const [talk, tone, change] = targets;
    expect(talk.values).toEqual({ voice: 'komfy/v.mp4 [output]' });
    expect(tone.values).toEqual({
      task: VOXCPM_TASK.say,
      mode: VOXCPM_CLIP_MODE,
      tone: 'komfy/v.mp4 [output]',
      toneFrom: VOXCPM_SAME_VOICE,
      voice: 'Ana',
      toneText: 'Hello',
    });
    expect(change.values).toEqual({ task: VOXCPM_TASK.convert, source: 'komfy/v.mp4 [output]' });
    const noVoice = nextStepTargets(image({ isVideo: true }), {
      '1': { class_type: 'KomfyVoxCPM', inputs: { voice: NO_VOICE, text: '' } },
    });
    expect(noVoice[1].values.voice).toBeUndefined();
  });

  it('keeps neither a hidden line nor a voice the take did not use as its tone clip', () => {
    const converted = nextStepTargets(image({ isVideo: true }), {
      '1': { class_type: 'KomfyVoxCPM', inputs: { task: 'convert', voice: 'Ana', text: 'stale line' } },
    });
    expect(converted[1].values).toMatchObject({ voice: 'Ana' });
    expect(converted[1].values.toneText).toBeUndefined();
    const fromSample = nextStepTargets(image({ isVideo: true }), {
      '1': { class_type: 'KomfyVoxCPM', inputs: { voice: 'Ana', text: 'Hi', voice_audio: ['2', 0] } },
    });
    expect(fromSample[1].values.voice).toBeUndefined();
  });

  it('sends a designed voice back as a recording to keep', () => {
    const designed = nextStepTargets(image({ isVideo: true, filename: 'd.mp4' }), {
      '1': { class_type: 'KomfyVoxCPM', inputs: { task: 'create', create_from: 'description' } },
    });
    expect(designed.map((t) => t.label)).toEqual(['viewer.useKeepVoice', 'viewer.useVoice']);
    expect(designed[0].values).toEqual({
      task: VOXCPM_TASK.create,
      createFrom: VOXCPM_CREATE_RECORDING,
      sample: 'komfy/d.mp4 [output]',
    });
    const recorded = nextStepTargets(image({ isVideo: true }), {
      '1': { class_type: 'KomfyVoxCPM', inputs: { task: 'create', create_from: 'recording' } },
    });
    expect(recorded.map((t) => t.label)).toEqual(['viewer.useVoice']);
  });

  it('sends an isolated voice on to be kept, converted or spoken by a face', () => {
    const targets = nextStepTargets(image({ isVideo: true, filename: 'i.mp4' }), {
      '1': { class_type: 'KomfyVoiceIsolate', inputs: { engine: 'Mel-Band Roformer' } },
    });
    expect(targets.map((t) => t.label)).toEqual([
      'viewer.useKeepVoice',
      'viewer.useChangeVoice',
      'viewer.useVoice',
      'viewer.useNormalize',
    ]);
    const ref = 'komfy/i.mp4 [output]';
    expect(targets[0].values).toEqual({ task: VOXCPM_TASK.create, createFrom: VOXCPM_CREATE_RECORDING, sample: ref });
    expect(targets[1].values).toEqual({ task: VOXCPM_TASK.convert, source: ref });
    expect(targets[2].values).toEqual({ voice: ref });
    expect(targets[3]).toMatchObject({ manifestId: 'audio-normalize', values: { clip: ref } });
    const normalized = nextStepTargets(image({ isVideo: true }), {
      '1': { class_type: 'KomfyAudioNormalize', inputs: { target: 'voice' } },
    });
    expect(normalized.map((t) => t.label)).toEqual(['viewer.useKeepVoice', 'viewer.useChangeVoice', 'viewer.useVoice']);
  });

  it('offers to isolate the voice of any other clip, or to normalize its volume', () => {
    const [isolate, normalize] = nextStepTargets(
      image({ isVideo: true, root: 'input', subfolder: 'komfy-video', filename: 'c.mov' }),
      null,
    ).slice(-2);
    expect(isolate).toEqual({ manifestId: 'voice-isolate', label: 'viewer.useIsolate', values: { clip: 'komfy-video/c.mov' } });
    expect(normalize).toEqual({ manifestId: 'audio-normalize', label: 'viewer.useNormalize', values: { clip: 'komfy-video/c.mov' } });
  });

  it('carries prompt, LoRA and seed of an LTX clip to the upscales', () => {
    const recipe: PromptGraph = {
      '1': { class_type: 'KomfyLTX25MLX', inputs: { prompt: 'a cat', lora_name: 'me.safetensors', seed: 7 } },
    };
    const [solo, cast] = nextStepTargets(image({ isVideo: true }), recipe);
    expect(solo.values).toMatchObject({ prompt: 'a cat', lora: 'me.safetensors' });
    expect(solo.seeds).toEqual({ seed: 7 });
    expect(cast.values).toEqual({ video: mediaRef(image({ isVideo: true })), prompt: 'a cat' });
    const duo = nextStepTargets(image({ isVideo: true }), {
      ...recipe,
      '2': { class_type: 'KomfyFaceComposite', inputs: {} },
    });
    expect(duo[0].values.lora).toBeUndefined();
    expect(nextStepTargets(image({ isVideo: true }), null)[0].values).toEqual({ video: mediaRef(image({ isVideo: true })) });
  });
});
