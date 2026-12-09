/**
 * FIBO 2.0 quick edit, whole image: an instruction applied to a photo, with
 * up to three reference images, in native ComfyUI nodes.
 *
 * Why next to the Krea 2 edit: Krea's edit renders at the photo's own size,
 * so a 12 MP photo costs about 12 times the tokens of a 1 MP one and makes
 * the Mac swap. TextEncodeFibo2 brings the source to the size Fibo 2.0 was
 * trained at for its aspect ratio (about 1 MP), whatever the photo's size:
 * the result is about 1 MP, center cropped slightly when the ratio does not
 * fall on its 16 px grid.
 *
 * Graph:
 *  1 UNETLoader (Edit Turbo) + 2 CLIPLoader (Qwen3-VL 4B, type fibo2) +
 *    3 VAELoader (Flux 2 VAE);
 *  4 LoadImage (source, <image_1>), 5 to 7 LoadImage (references,
 *    <image_2> to <image_4>, removed at launch when empty);
 *  8 TextEncodeFibo2: the instruction, the images as reference latents of
 *    both conditionings, and an empty latent at the result's size;
 *  9 KSampler (Turbo: 4 steps, CFG 1, euler/simple) → 10 VAEDecode →
 *  11 SaveImage;
 *  12 GetImageSize of the source: wired into 8's width/height by the
 *    "Source" output size, dropped at launch by the default one.
 *
 * Output size (advanced): "Training" leaves width/height at 0, so the node
 * picks Bria's trained size for the ratio (multiples of 16 within 10% of
 * 1 MP, least cropping: a 1024x1536 photo comes back 832x1248). "Source"
 * renders at the photo's own size, no crop: off the trained resolution, so
 * quality may drift, and the attention cost grows with the square of the
 * pixel count (1.57 MP is about 2.3 times 1 MP).
 *
 * No negative prompt field: it has no effect at CFG 1.
 *
 * Validated against /object_info of the server (ComfyUI 0.45.5):
 * TextEncodeFibo2 (clip, prompt, negative_prompt, images: autogrow
 * image_1 to image_16, width/height step 16, batch_size, optional vae;
 * outputs positive, negative, latent), CLIPLoader type `fibo2`.
 * Weights: Comfy-Org/Fibo-2.0 (CC BY-NC 4.0, non-commercial use).
 */

import type { PromptGraph } from '../api/types';
import type { ModelField, WorkflowField, WorkflowManifest } from './types';

export const FIBO2_EDIT_UNET = 'fibo2_edit_turbo_bf16.safetensors';

/** Loaders shared by both FIBO 2.0 graphs (nodes 1, 2 and 3). */
export const fibo2Loaders = (): PromptGraph => ({
  '1': {
    class_type: 'UNETLoader',
    inputs: { unet_name: FIBO2_EDIT_UNET, weight_dtype: 'default' },
    _meta: { title: 'Load Diffusion Model' },
  },
  '2': {
    class_type: 'CLIPLoader',
    inputs: { clip_name: 'qwen3vl_4b_bf16.safetensors', type: 'fibo2' },
    _meta: { title: 'Load CLIP' },
  },
  '3': {
    class_type: 'VAELoader',
    inputs: { vae_name: 'flux2-vae.safetensors' },
    _meta: { title: 'Load VAE' },
  },
});

/** Turbo sampler settings, on the given conditioning node. */
export const fibo2Sampler = (encodeId: string): PromptGraph[string] => ({
  class_type: 'KSampler',
  inputs: {
    model: ['1', 0],
    positive: [encodeId, 0],
    negative: [encodeId, 1],
    latent_image: [encodeId, 2],
    seed: 0,
    steps: 4,
    cfg: 1,
    sampler_name: 'euler',
    scheduler: 'simple',
    denoise: 1,
  },
  _meta: { title: 'KSampler' },
});

/** Model, seed, then the advanced steps and CFG, on a FIBO 2.0 graph. */
export const fibo2SamplingFields = (samplerId: string): WorkflowField[] => {
  const model: ModelField = {
    kind: 'model',
    key: 'model',
    label: 'wf.common.model',
    target: { nodeId: '1', input: 'unet_name' },
    default: FIBO2_EDIT_UNET,
    // Edit checkpoints only: the Dev (generation) weights share the prefix.
    filter: 'fibo2_edit',
    remember: true,
  };
  return [
    model,
    { kind: 'seed', key: 'seed', label: 'Seed', target: { nodeId: samplerId, input: 'seed' } },
    {
      kind: 'number',
      key: 'steps',
      label: 'Steps',
      target: { nodeId: samplerId, input: 'steps' },
      default: 4,
      min: 1,
      max: 60,
      integer: true,
      advanced: true,
    },
    {
      kind: 'number',
      key: 'cfg',
      label: 'CFG',
      target: { nodeId: samplerId, input: 'cfg' },
      default: 1,
      min: 0,
      max: 10,
      hint: 'wf.common.cfgHint',
      advanced: true,
    },
  ];
};

const loadImage = (title: string): PromptGraph[string] => ({
  class_type: 'LoadImage',
  inputs: { image: '' },
  _meta: { title },
});

const graph: PromptGraph = {
  ...fibo2Loaders(),
  '4': loadImage('Source (<image_1>)'),
  '5': loadImage('Reference 1 (<image_2>)'),
  '6': loadImage('Reference 2 (<image_3>)'),
  '7': loadImage('Reference 3 (<image_4>)'),
  '8': {
    class_type: 'TextEncodeFibo2',
    inputs: {
      clip: ['2', 0],
      prompt: '',
      negative_prompt: '',
      vae: ['3', 0],
      'images.image_1': ['4', 0],
      'images.image_2': ['5', 0],
      'images.image_3': ['6', 0],
      'images.image_4': ['7', 0],
      width: 0,
      height: 0,
      batch_size: 1,
    },
    _meta: { title: 'TextEncodeFibo2' },
  },
  '9': fibo2Sampler('8'),
  '10': {
    class_type: 'VAEDecode',
    inputs: { samples: ['9', 0], vae: ['3', 0] },
    _meta: { title: 'VAE Decode' },
  },
  '11': {
    class_type: 'SaveImage',
    inputs: { images: ['10', 0], filename_prefix: 'komfy/fibo2-edit' },
    _meta: { title: 'Save Image' },
  },
  '12': {
    class_type: 'GetImageSize',
    inputs: { image: ['4', 0] },
    _meta: { title: 'Source size (Source output size only)' },
  },
};

export const fibo2Edit: WorkflowManifest = {
  id: 'fibo2-edit',
  name: 'wf.fibo2Edit.name',
  description: 'wf.fibo2Edit.description',
  icon: 'edit',
  notice: 'wf.fibo2Edit.sizeNotice',
  graph,
  saveNodeId: '11',
  fields: [
    {
      kind: 'image',
      key: 'image',
      label: 'wf.common.sourceImage',
      target: { nodeId: '4', input: 'image' },
      required: true,
    },
    {
      kind: 'text',
      key: 'prompt',
      label: 'Prompt',
      target: { nodeId: '8', input: 'prompt' },
      default: '',
      placeholder: 'wf.fibo2Edit.promptPlaceholder',
      hint: 'wf.fibo2Edit.promptHint',
      multiline: true,
      required: true,
    },
    ...(['5', '6', '7'] as const).map(
      (nodeId, i): WorkflowField => ({
        kind: 'image',
        key: `ref${i + 1}`,
        label: `wf.fibo2Edit.ref${i + 1}`,
        hint: i === 0 ? 'wf.fibo2Edit.refHint' : undefined,
        target: { nodeId, input: 'image' },
        omitWhenEmpty: true,
        showWhen: i === 0 ? undefined : { key: `ref${i}`, filled: true },
      }),
    ),
    ...fibo2SamplingFields('9'),
    {
      kind: 'select',
      key: 'outputSize',
      label: 'wf.fibo2Edit.outputSize',
      hint: 'wf.fibo2Edit.outputSizeHint',
      defaultIndex: 0,
      remember: true,
      advanced: true,
      options: [
        {
          label: 'wf.fibo2Edit.outputSizeTrained',
          patches: [],
          bypassNodes: ['12'],
        },
        {
          label: 'wf.fibo2Edit.outputSizeSource',
          patches: [
            { target: { nodeId: '8', input: 'width' }, value: ['12', 0] },
            { target: { nodeId: '8', input: 'height' }, value: ['12', 1] },
          ],
        },
      ],
    },
  ],
};
