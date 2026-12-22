import { getWorkflow } from '../../workflows';
import { patchGraph } from '../../workflows/patch';
import { describeJob } from '../describeJob';
import { filledValues, SEED } from '../../../test/values';
import type { PromptGraph } from '../../api/types';

const patched = (id: string, over = {}) => {
  const m = getWorkflow(id)!;
  return patchGraph(m, { ...filledValues(m), ...over });
};

describe('Komfy graphs', () => {
  it('reads a KREA 2 text-to-image job', () => {
    const s = describeJob(patched('krea2-text2img'));
    expect(s).toMatchObject({ positive: 'prompt from the test', seed: SEED, loras: [{ name: 'test/detail.safetensors', strength: 0.75 }] });
    expect(s.model).toBeTruthy();
    expect(s.steps).toBeGreaterThan(0);
    expect(s.width).toBeGreaterThan(0);
  });

  it('reads a detect & replace job from its detailer', () => {
    const s = describeJob(patched('krea2-faceswap'));
    expect(s.seed).toBe(SEED);
    expect(s.steps).toBeGreaterThan(0);
  });

  it('shows no format for a canvas the graph sizes itself', () => {
    const s = describeJob(patched('krea2-edit'));
    if (s.width != null) expect(s.width).toBeGreaterThan(0);
  });

  it('reads an LTX 2.5 render: plan, clip, LoRAs', () => {
    const loras = [
      { name: 'me.safetensors', strength: 0.8 },
      { name: 'style.safetensors', strength: 0.5 },
    ];
    // The optional reference pictures left empty: the plain distilled plan.
    const refs = Object.fromEntries(
      getWorkflow('ltx25-t2v')!.fields.filter((f) => f.kind === 'image' && f.omitWhenEmpty).map((f) => [f.key, '']),
    );
    expect(Object.keys(refs).length).toBeGreaterThan(0);
    expect(describeJob(patched('ltx25-t2v')).plan).toBe('references');
    const s = describeJob(patched('ltx25-t2v', { ...refs, loras }));
    expect(s).toMatchObject({ plan: 'distilled', positive: 'prompt from the test', seed: SEED });
    expect(s.loras.slice(0, 2)).toEqual(loras);
    expect(s.video).toMatchObject({ voice: false, keyframes: 0 });
    expect(describeJob(patched('ltx25-a2v')).plan).toBe('voice');
    expect(describeJob(patched('ltx25-layout'))).toMatchObject({ plan: 'layout', positive: 'prompt from the test', seed: SEED });
    expect(describeJob(patched('genjutsu'))).toMatchObject({ plan: 'genjutsu', positive: 'prompt from the test', seed: SEED });
    expect(describeJob(patched('ltx25-upscale')).plan).toBe('upscale');
  });
});

describe('foreign graphs', () => {
  it('follows wired scalars, string numbers and text nodes', () => {
    const graph: PromptGraph = {
      p: { class_type: 'Input Parameters (Image Saver)', inputs: { seed: '42', steps: '8', cfg: '1.0', sampler_name: 'euler' } },
      s: { class_type: 'easy int', inputs: { value: ['p', 0] } },
      t: { class_type: 'PrimitiveStringMultiline', inputs: { value: 'a dog' } },
      pos: { class_type: 'CLIPTextEncode', inputs: { text: ['t', 0] } },
      zero: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['pos', 0] } },
      lat: { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216 } },
      ks: {
        class_type: 'KSamplerAdvanced',
        inputs: { noise_seed: ['p', 0], steps: ['p', 0], cfg: ['p', 0], sampler_name: ['p', 0], scheduler: 'simple', positive: ['pos', 0], negative: ['zero', 0], latent_image: ['lat', 0] },
      },
      ck: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl.safetensors' } },
      pl: { class_type: 'Power Lora Loader (rgthree)', inputs: { lora_1: { on: true, lora: 'a.safetensors', strength: 0.6 }, lora_2: { on: false, lora: 'b.safetensors' }, model: ['ck', 0] } },
      ll: { class_type: 'LoraLoader', inputs: { lora_name: 'c.safetensors', strength_model: 'x' } },
    };
    expect(describeJob(graph)).toEqual({
      model: 'sdxl.safetensors',
      positive: 'a dog',
      negative: undefined,
      seed: 42,
      steps: 8,
      cfg: 1,
      sampler: 'euler',
      scheduler: 'simple',
      width: 832,
      height: 1216,
      loras: [
        { name: 'a.safetensors', strength: 0.6 },
        { name: 'c.safetensors', strength: 1 },
      ],
      nodeCount: 10,
    });
  });

  it('keeps positive and negative apart through a node that re-emits both', () => {
    const graph: PromptGraph = {
      pos: { class_type: 'CLIPTextEncode', inputs: { text: 'yes' } },
      neg: { class_type: 'CLIPTextEncode', inputs: { text: 'no' } },
      wan: { class_type: 'WanAnimateToVideo', inputs: { positive: ['pos', 0], negative: ['neg', 0] } },
      ks: { class_type: 'KSampler', inputs: { seed: 1, steps: 4, cfg: 1, positive: ['wan', 0], negative: ['wan', 1] } },
    };
    expect(describeJob(graph)).toMatchObject({ positive: 'yes', negative: 'no' });
  });

  it('finds a latent anywhere and refuses a 0 placeholder', () => {
    expect(describeJob({ l: { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 768 } } })).toMatchObject({ width: 1024, height: 768 });
    expect(describeJob({ l: { class_type: 'EmptyLatentImage', inputs: { width: 0, height: 0 } } }).width).toBeUndefined();
    expect(describeJob({})).toEqual({ loras: [], nodeCount: 0, width: undefined, height: undefined });
  });

  it('reads the LTX inputs as the node defines them', () => {
    const graph: PromptGraph = {
      img: { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      seed: { class_type: 'easy seed', inputs: { seed: 7 } },
      txt: { class_type: 'String Literal', inputs: { string: 'a wave' } },
      ltx: {
        class_type: 'KomfyLTX25MLX',
        inputs: {
          model_pack: 'ltx-2.5', prompt: ['txt', 0], seed: ['seed', 0], width: 1280, height: 704, fit_to_image: true, first_image: ['img', 0],
          duration: 5, frame_rate: 24, audio: 1, ref_1: ['img', 0], ingredients_lora: 'ing.safetensors', ingredients_strength: 1,
          lora_name: 'None', extra_loras: '[{"name":"x","strength":0.3}, 5, {"name":""}]', keyframes: '{"keys":[{},{}]}',
        },
      },
      up: { class_type: 'KomfyLTX25UpscaleMLX', inputs: { upscaler_lora: 'up.safetensors', extra_loras: '{bad' } },
    };
    expect(describeJob(graph)).toMatchObject({
      model: 'ltx-2.5', positive: 'a wave', seed: 7, plan: 'references', width: 1280, fitToImage: true,
      video: { duration: 5, frameRate: 24, voice: false, audio: true, keyframes: 2 },
      loras: [
        { name: 'ing.safetensors', strength: 1 },
        { name: 'x', strength: 0.3 },
        { name: 'up.safetensors', strength: 1 },
      ],
    });
    const bare = describeJob({ ltx: { class_type: 'KomfyLTX25MLX', inputs: { keyframes: '{bad', extra_loras: '{"a":1}' } } });
    expect(bare.video).toMatchObject({ keyframes: 0, audio: false });
  });
});
