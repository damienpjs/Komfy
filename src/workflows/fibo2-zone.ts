/**
 * FIBO 2.0 quick edit, painted zone: retouch an area of a photo of any size
 * at constant memory; only the crop around the zone is pasted back.
 *
 * TextEncodeFibo2 has no mask input. Bria's pipeline (and mflux) handle a
 * mask by binarizing it at 128 and filling the zone with mid grey before
 * passing the image as the only source; the model was trained that way. On
 * a large photo that alone would still sample the whole frame, so this
 * graph works on a crop around the zone:
 *
 *  4 LoadImage + 5 LoadImageMask (PNG of the `mask` field, red channel);
 *  6 ImageCropByMaskAndResize (KJNodes): crop around the zone at full
 *    resolution, `padding` px of context on each side, then stretch to a
 *    1024 px long side (sides on a 16 px grid, about 1 MP at most);
 *  7 GetImageSize of the crop; 8 ThresholdMask binarizes the crop's mask;
 *  9 SolidMask (0.5) → 10 MaskToImage: a mid grey plate of the crop's size,
 *    composited into the zone by 11 ImageCompositeMasked;
 * 12 TextEncodeFibo2 on that single image, width/height wired to the crop's
 *    exact size so the node neither scales nor crops it;
 * 13 KSampler (Turbo) → 14 VAEDecode;
 * 15 SolidMask over the whole crop → 16 FeatherMask (24 px ramp on each
 *    side): the paste mask;
 * 19 ImageUncropByMask (KJNodes): the render stretched back to the crop's
 *    box and blended into the ORIGINAL photo through that mask → 20 Save.
 *
 * Why the whole crop and not just the zone: the live preview shows the
 * render of the whole crop, and an edit that moves things (a head turning)
 * spills past the painted zone. Pasting only the zone kept the old face
 * outside it and left fragments of the new one inside (Dec. 2026). Pasting
 * the crop gives what the preview showed. Cost: inside the rectangle the
 * pixels are FIBO's (about 1 MP, stretched back), so on a large photo with
 * fine detail around the zone the rectangle is slightly softer; for a sky
 * or a plain background nothing shows.
 *
 * What the zone is for: the grey is all a mask does in Bria's pipeline
 * (no latent blending, no paste-back there), so the model no longer sees
 * what was under it. The zone suits adding or replacing something; a
 * change to something already there (a color, a pose, a gaze) belongs to
 * the whole-image edit. The prompt stays an edit instruction, as in Bria's
 * masked example ("Add a red balloon floating in the sky"), hence the
 * form's hint.
 *
 * Settings not to "fix":
 *  - max_crop_resolution must stay at least the long side of the photos,
 *    or the node caps the crop and cuts the zone (8192 covers a 48 MP
 *    iPhone photo).
 *  - The crop is stretched to its target size and the uncrop stretches it
 *    back by the same box: the alignment holds to the pixel.
 *
 * The result is at the source's resolution; outside the crop and its 24 px
 * fade, the pixels are the original ones.
 *
 * Validated against /object_info of the server (ComfyUI 0.45.5, KJNodes):
 * ImageCropByMaskAndResize (outputs images, masks, bbox), ImageUncropByMask
 * (destination, source, mask, bbox), GetImageSize (width, height,
 * batch_size), ThresholdMask, SolidMask, MaskToImage, ImageCompositeMasked
 * (mask optional), FeatherMask (left, top, right, bottom), LoadImageMask;
 * INT inputs fed by links.
 */

import type { PromptGraph } from '../api/types';
import { fibo2Loaders, fibo2Sampler, fibo2SamplingFields } from './fibo2-edit';
import type { WorkflowManifest } from './types';

const graph: PromptGraph = {
  ...fibo2Loaders(),
  '4': {
    class_type: 'LoadImage',
    inputs: { image: '' },
    _meta: { title: 'Source' },
  },
  '5': {
    class_type: 'LoadImageMask',
    inputs: { image: '', channel: 'red' },
    _meta: { title: 'Zone (painted mask)' },
  },
  '6': {
    class_type: 'ImageCropByMaskAndResize',
    inputs: {
      image: ['4', 0],
      mask: ['5', 0],
      base_resolution: 1024,
      padding: 96,
      min_crop_resolution: 512,
      max_crop_resolution: 8192,
    },
    _meta: { title: 'Crop around the zone, to about 1 MP' },
  },
  '7': {
    class_type: 'GetImageSize',
    inputs: { image: ['6', 0] },
    _meta: { title: 'Crop size' },
  },
  '8': {
    class_type: 'ThresholdMask',
    inputs: { mask: ['6', 1], value: 0.5 },
    _meta: { title: 'Binarize the zone' },
  },
  '9': {
    class_type: 'SolidMask',
    inputs: { value: 0.5, width: ['7', 0], height: ['7', 1] },
    _meta: { title: 'Mid grey' },
  },
  '10': {
    class_type: 'MaskToImage',
    inputs: { mask: ['9', 0] },
    _meta: { title: 'Mid grey plate' },
  },
  '11': {
    class_type: 'ImageCompositeMasked',
    inputs: {
      destination: ['6', 0],
      source: ['10', 0],
      x: 0,
      y: 0,
      resize_source: false,
      mask: ['8', 0],
    },
    _meta: { title: 'Zone filled with grey' },
  },
  '12': {
    class_type: 'TextEncodeFibo2',
    inputs: {
      clip: ['2', 0],
      prompt: '',
      negative_prompt: '',
      vae: ['3', 0],
      'images.image_1': ['11', 0],
      width: ['7', 0],
      height: ['7', 1],
      batch_size: 1,
    },
    _meta: { title: 'TextEncodeFibo2' },
  },
  '13': fibo2Sampler('12'),
  '14': {
    class_type: 'VAEDecode',
    inputs: { samples: ['13', 0], vae: ['3', 0] },
    _meta: { title: 'VAE Decode' },
  },
  '15': {
    class_type: 'SolidMask',
    inputs: { value: 1, width: ['7', 0], height: ['7', 1] },
    _meta: { title: 'Paste mask: the whole crop' },
  },
  '16': {
    class_type: 'FeatherMask',
    inputs: { mask: ['15', 0], left: 24, top: 24, right: 24, bottom: 24 },
    _meta: { title: 'Paste mask: soft rectangle edge' },
  },
  '19': {
    class_type: 'ImageUncropByMask',
    inputs: {
      destination: ['4', 0],
      source: ['14', 0],
      mask: ['16', 0],
      bbox: ['6', 2],
    },
    _meta: { title: 'Paste the zone back into the original' },
  },
  '20': {
    class_type: 'SaveImage',
    inputs: { images: ['19', 0], filename_prefix: 'komfy/fibo2-zone' },
    _meta: { title: 'Save Image' },
  },
};

export const fibo2Zone: WorkflowManifest = {
  id: 'fibo2-zone',
  name: 'wf.fibo2Zone.name',
  description: 'wf.fibo2Zone.description',
  icon: 'repaint',
  graph,
  saveNodeId: '20',
  fields: [
    {
      kind: 'image',
      key: 'image',
      label: 'wf.common.sourceImage',
      target: { nodeId: '4', input: 'image' },
      required: true,
    },
    {
      kind: 'mask',
      key: 'mask',
      label: 'wf.fibo2Zone.mask',
      hint: 'wf.fibo2Zone.maskHint',
      target: { nodeId: '5', input: 'image' },
      sourceKey: 'image',
      required: true,
    },
    {
      kind: 'text',
      key: 'prompt',
      label: 'Prompt',
      target: { nodeId: '12', input: 'prompt' },
      default: '',
      placeholder: 'wf.fibo2Zone.promptPlaceholder',
      hint: 'wf.fibo2Zone.promptHint',
      multiline: true,
      required: true,
    },
    ...fibo2SamplingFields('13').slice(0, 2),
    {
      kind: 'number',
      key: 'padding',
      label: 'wf.fibo2Zone.padding',
      hint: 'wf.fibo2Zone.paddingHint',
      target: { nodeId: '6', input: 'padding' },
      default: 96,
      min: 0,
      max: 512,
      integer: true,
      advanced: true,
    },
    ...fibo2SamplingFields('13').slice(2),
  ],
};
