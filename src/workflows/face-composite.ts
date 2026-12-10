/**
 * Merge faces: the composite step of the multi-character upscale, on clips
 * already upscaled (KomfyFaceComposite, server/komfy-faces). Each clip is
 * the same take upscaled with one character's LoRA; character 1's clip is
 * the base (background, bodies, hair) and character 2's face is pasted from
 * its own clip, frame by frame, the faces told apart by recognition against
 * a reference photo of each character.
 *
 * What it is for: redoing the masking without the two 40-minute upscales
 * (another mask size or feather, a better reference photo), or merging
 * passes made one by one with "Upscale a video". About a minute for 5 s at
 * 1024×1536.
 */

import type { PromptGraph } from '../api/types';
import type { WorkflowField, WorkflowManifest } from './types';

const VIDEO_1 = '1';
const REF_1 = '2';
const VIDEO_2 = '3';
const REF_2 = '4';
const COMPOSITE = '5';

const graph: PromptGraph = {
  [VIDEO_1]: {
    class_type: 'LoadVideo',
    inputs: { file: '' },
    _meta: { title: 'Character 1 clip' },
  },
  [REF_1]: {
    class_type: 'LoadImage',
    inputs: { image: '' },
    _meta: { title: 'Character 1 reference' },
  },
  [VIDEO_2]: {
    class_type: 'LoadVideo',
    inputs: { file: '' },
    _meta: { title: 'Character 2 clip' },
  },
  [REF_2]: {
    class_type: 'LoadImage',
    inputs: { image: '' },
    _meta: { title: 'Character 2 reference' },
  },
  [COMPOSITE]: {
    class_type: 'KomfyFaceComposite',
    inputs: {
      video_1: [VIDEO_1, 0],
      reference_1: [REF_1, 0],
      video_2: [VIDEO_2, 0],
      reference_2: [REF_2, 0],
      mask_scale: 1,
      feather: 2,
      min_similarity: 0.3,
      assignment: 'threshold',
      margin: 0.08,
      save_masks: 0,
      filename_prefix: 'komfy/face-composite',
    },
    _meta: { title: 'Video face composite · Komfy' },
  },
};

/** Option index of the closest-match assignment (cf. the `assignment` select). */
export const ASSIGN_CLOSEST = 1;

/**
 * Settings of a KomfyFaceComposite node, advanced. Assignment: a face goes
 * to a character above the similarity threshold; in closest mode, also
 * under it when it resembles that character more than the others by the
 * margin (for reference photos that recognize faces only weakly). Mask: the
 * defaults are the ones validated on the selfie duo (no visible seam).
 */
export function compositeFields(nodeId: string): WorkflowField[] {
  const target = (input: string) => ({ nodeId, input });
  return [
    {
      kind: 'select',
      key: 'assignment',
      label: 'wf.faceComposite.assignment',
      hint: 'wf.faceComposite.assignmentHint',
      advanced: true,
      defaultIndex: 0,
      options: [
        { label: 'wf.faceComposite.assignThreshold', patches: [{ target: target('assignment'), value: 'threshold' }] },
        { label: 'wf.faceComposite.assignClosest', patches: [{ target: target('assignment'), value: 'closest' }] },
      ],
    },
    {
      kind: 'number',
      key: 'minSimilarity',
      label: 'wf.faceComposite.minSimilarity',
      hint: 'wf.faceComposite.minSimilarityHint',
      target: target('min_similarity'),
      default: 0.3,
      min: 0,
      max: 1,
      advanced: true,
    },
    {
      kind: 'number',
      key: 'margin',
      label: 'wf.faceComposite.margin',
      hint: 'wf.faceComposite.marginHint',
      target: target('margin'),
      default: 0.08,
      min: 0,
      max: 1,
      advanced: true,
      showWhen: { key: 'assignment', equals: ASSIGN_CLOSEST },
    },
    {
      kind: 'number',
      key: 'maskScale',
      label: 'wf.faceComposite.maskScale',
      hint: 'wf.faceComposite.maskScaleHint',
      target: target('mask_scale'),
      default: 1,
      min: 0.5,
      max: 2,
      advanced: true,
    },
    {
      kind: 'number',
      key: 'feather',
      label: 'wf.faceComposite.feather',
      hint: 'wf.faceComposite.featherHint',
      target: target('feather'),
      default: 2,
      min: 0,
      max: 10,
      advanced: true,
    },
    {
      kind: 'select',
      key: 'masks',
      label: 'wf.faceComposite.masks',
      hint: 'wf.faceComposite.masksHint',
      advanced: true,
      defaultIndex: 1,
      options: [
        { label: 'wf.ltx25.on', patches: [{ target: target('save_masks'), value: 1 }] },
        { label: 'wf.ltx25.off', patches: [{ target: target('save_masks'), value: 0 }] },
      ],
    },
  ];
}

const fields: WorkflowField[] = [
  {
    kind: 'video',
    key: 'video1',
    label: 'wf.faceComposite.video1',
    hint: 'wf.faceComposite.video1Hint',
    target: { nodeId: VIDEO_1, input: 'file' },
    required: true,
  },
  {
    kind: 'image',
    key: 'reference1',
    label: 'wf.ltxCast.reference1',
    hint: 'wf.faceComposite.referenceHint',
    target: { nodeId: REF_1, input: 'image' },
    required: true,
    serverPick: true,
  },
  {
    kind: 'video',
    key: 'video2',
    label: 'wf.faceComposite.video2',
    hint: 'wf.faceComposite.video2Hint',
    target: { nodeId: VIDEO_2, input: 'file' },
    required: true,
  },
  {
    kind: 'image',
    key: 'reference2',
    label: 'wf.ltxCast.reference2',
    hint: 'wf.faceComposite.referenceHint',
    target: { nodeId: REF_2, input: 'image' },
    required: true,
    serverPick: true,
  },
  ...compositeFields(COMPOSITE),
];

export const faceComposite: WorkflowManifest = {
  id: 'face-composite',
  name: 'wf.faceComposite.name',
  description: 'wf.faceComposite.description',
  icon: 'happy-outline',
  output: 'video',
  graph,
  saveNodeId: COMPOSITE,
  fields,
};
