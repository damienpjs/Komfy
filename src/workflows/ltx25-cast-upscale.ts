/**
 * LTX 2.5: x2 video upscale of a take with two characters, each face kept
 * by its own LoRA. One LoRA per character cannot share a pass: ltx-2-mlx
 * fuses every LoRA into the weights, so each one drifts every face toward
 * its character. The take is upscaled once per character instead
 * (KomfyLTX25UpscaleMLX, its LoRA at 1.5), then KomfyFaceComposite
 * (server/komfy-faces) keeps character 1's pass as the base and pastes
 * character 2's face from its own pass, each face found by recognition
 * against a reference photo.
 *
 * Validated on 2026-11-28 on a 113-frame selfie of two characters (ArcFace
 * against the start image): character 1's pass gave 0.863 / 0.472, character
 * 2's 0.749 / 0.727 (her LoRA gave him her blue eyes), the composite 0.862 /
 * 0.719, with no visible seam. Twice the single upscale's time (about 80 min
 * for 4.7 s from 512×768), plus a minute for the composite. Both passes stay
 * in the gallery, so Faces only (face-composite) can redo the composite
 * without redoing them.
 */

import type { PromptGraph } from '../api/types';
import { compositeFields } from './face-composite';
import type { WorkflowField, WorkflowManifest } from './types';

const SOURCE = '1';
const PASS_1 = '2';
const PASS_2 = '3';
const REF_1 = '4';
const REF_2 = '5';
const COMPOSITE = '6';

const pass = (prefix: string, title: string) => ({
  class_type: 'KomfyLTX25UpscaleMLX',
  inputs: {
    model_pack: 'ltx-2.5-mlx-q8',
    video: [SOURCE, 0] as [string, number],
    prompt: '',
    lora_name: 'None',
    lora_strength: 1.5,
    seed: 0,
    low_ram: 0,
    filename_prefix: prefix,
  },
  _meta: { title },
});

const graph: PromptGraph = {
  [SOURCE]: {
    class_type: 'LoadVideo',
    inputs: { file: '' },
    _meta: { title: 'Source video' },
  },
  [PASS_1]: pass('komfy/ltx25-cast-upscale-1', 'Upscale x2 · character 1'),
  [PASS_2]: pass('komfy/ltx25-cast-upscale-2', 'Upscale x2 · character 2'),
  [REF_1]: {
    class_type: 'LoadImage',
    inputs: { image: '' },
    _meta: { title: 'Character 1 reference' },
  },
  [REF_2]: {
    class_type: 'LoadImage',
    inputs: { image: '' },
    _meta: { title: 'Character 2 reference' },
  },
  [COMPOSITE]: {
    class_type: 'KomfyFaceComposite',
    inputs: {
      video_1: [PASS_1, 0],
      reference_1: [REF_1, 0],
      video_2: [PASS_2, 0],
      reference_2: [REF_2, 0],
      mask_scale: 1,
      feather: 2,
      min_similarity: 0.3,
      assignment: 'threshold',
      margin: 0.08,
      save_masks: 0,
      filename_prefix: 'komfy/ltx25-cast-upscale',
    },
    _meta: { title: 'Video face composite · Komfy' },
  },
};

const both = (input: string) => ({
  target: { nodeId: PASS_1, input },
  extraTargets: [{ nodeId: PASS_2, input }],
});

/** The LoRA, its strength and the face photo of one character. */
function character(n: 1 | 2, nodeId: string, refId: string): WorkflowField[] {
  return [
    {
      kind: 'model',
      key: `lora${n}`,
      label: `wf.ltxCast.lora${n}`,
      hint: `wf.ltxCast.lora${n}Hint`,
      target: { nodeId, input: 'lora_name' },
      default: 'None',
      filter: 'ltx|^None$',
      remember: true,
    },
    {
      kind: 'number',
      key: `lora${n}Strength`,
      label: 'wf.ltx25.loraStrength',
      hint: 'wf.ltxUpscale.loraStrengthHint',
      target: { nodeId, input: 'lora_strength' },
      default: 1.5,
      min: -2,
      max: 2,
    },
    {
      kind: 'image',
      key: `reference${n}`,
      label: `wf.ltxCast.reference${n}`,
      hint: 'wf.faceComposite.referenceHint',
      target: { nodeId: refId, input: 'image' },
      required: true,
      serverPick: true,
    },
  ];
}

const fields: WorkflowField[] = [
  {
    kind: 'video',
    key: 'video',
    label: 'wf.ltxUpscale.video',
    hint: 'wf.ltxCast.videoHint',
    target: { nodeId: SOURCE, input: 'file' },
    required: true,
    upscaleEstimate: true,
    upscalePasses: 2,
  },
  {
    kind: 'text',
    key: 'prompt',
    label: 'Prompt',
    ...both('prompt'),
    default: '',
    placeholder: 'wf.ltxUpscale.promptPlaceholder',
    hint: 'wf.ltxUpscale.promptHint',
    multiline: true,
    required: true,
  },
  ...character(1, PASS_1, REF_1),
  ...character(2, PASS_2, REF_2),
  {
    kind: 'model',
    key: 'pack',
    label: 'wf.ltx25.pack',
    hint: 'wf.ltx25.packHint',
    ...both('model_pack'),
    default: 'ltx-2.5-mlx-q8',
    filter: 'ltx-2\\.5',
    remember: true,
    advanced: true,
  },
  {
    kind: 'select',
    key: 'lowRam',
    label: 'wf.ltx25.lowRam',
    hint: 'wf.ltx25.lowRamHint',
    remember: true,
    advanced: true,
    defaultIndex: 1,
    options: [1, 0].map((value) => ({
      label: value ? 'wf.ltx25.on' : 'wf.ltx25.off',
      patches: [PASS_1, PASS_2].map((nodeId) => ({
        target: { nodeId, input: 'low_ram' },
        value,
      })),
    })),
  },
  ...compositeFields(COMPOSITE),
  {
    kind: 'seed',
    key: 'seed',
    label: 'Seed',
    ...both('seed'),
  },
];

export const ltx25CastUpscale: WorkflowManifest = {
  id: 'ltx25-cast-upscale',
  name: 'wf.ltxCast.name',
  description: 'wf.ltxCast.description',
  icon: 'people-outline',
  output: 'video',
  graph,
  saveNodeId: COMPOSITE,
  // Each character's pass is kept beside the composite, in the same folder.
  auxSaveNodeIds: [PASS_1, PASS_2],
  fields,
};
