/** Layout to Render uses the clip's geometry and timing. The reference
 * precedes frame zero, leaving both ends of the shot free to move. */
import type { PromptGraph } from '../api/types';
import { loadImageNode } from './ltx25-shared';
import type { WorkflowField, WorkflowManifest } from './types';

const NODE = '1';
const VIDEO = '2';
const REFERENCE = '3';
const GUIDE_1 = '4';
const GUIDE_2 = '5';

const graph: PromptGraph = {
  [NODE]: {
    class_type: 'KomfyLTX25LayoutMLX',
    inputs: {
      model_pack: 'ltx-2.5-mlx-q8',
      video: [VIDEO, 0],
      reference: [REFERENCE, 0],
      prompt: '',
      seed: 0,
      filename_prefix: 'komfy/ltx25-layout',
      guide_1: [GUIDE_1, 0],
      frame_1: 32,
      strength_1: 1,
      guide_2: [GUIDE_2, 0],
      frame_2: 72,
      strength_2: 0.7,
    },
    _meta: { title: 'LTX 2.5 Layout to Render (MLX) · Komfy' },
  },
  [VIDEO]: { class_type: 'LoadVideo', inputs: { file: '' }, _meta: { title: 'Layout' } },
  [REFERENCE]: loadImageNode('Appearance'),
  [GUIDE_1]: loadImageNode('Guide 1'),
  [GUIDE_2]: loadImageNode('Guide 2'),
};

const target = (input: string) => ({ nodeId: NODE, input });

function guideFields(n: 1 | 2, nodeId: string): WorkflowField[] {
  const key = `guide${n}`;
  const showWhen = { key, filled: true } as const;
  return [
    {
      kind: 'image',
      key,
      label: `wf.ltxLayout.guide${n}`,
      hint: n === 1 ? 'wf.ltxLayout.guideHint' : undefined,
      target: { nodeId, input: 'image' },
      serverPick: true,
      omitWhenEmpty: true,
    },
    {
      kind: 'number',
      key: `frame${n}`,
      label: 'wf.ltxLayout.frame',
      hint: 'wf.ltxLayout.frameHint',
      target: target(`frame_${n}`),
      default: n === 1 ? 32 : 72,
      integer: true,
      min: 1,
      showWhen,
    },
    {
      kind: 'number',
      key: `strength${n}`,
      label: 'wf.ltxLayout.strength',
      target: target(`strength_${n}`),
      default: n === 1 ? 1 : 0.7,
      min: 0,
      max: 1,
      showWhen,
    },
  ];
}

export const ltx25Layout: WorkflowManifest = {
  id: 'ltx25-layout',
  name: 'wf.ltxLayout.name',
  description: 'wf.ltxLayout.description',
  icon: 'layout',
  output: 'video',
  graph,
  saveNodeId: NODE,
  fields: [
    {
      kind: 'video',
      key: 'video',
      label: 'wf.ltxLayout.video',
      hint: 'wf.ltxLayout.videoHint',
      target: { nodeId: VIDEO, input: 'file' },
      required: true,
    },
    {
      kind: 'image',
      key: 'image',
      label: 'wf.ltxLayout.reference',
      hint: 'wf.ltxLayout.referenceHint',
      target: { nodeId: REFERENCE, input: 'image' },
      required: true,
      serverPick: true,
    },
    {
      kind: 'text',
      key: 'prompt',
      label: 'Prompt',
      hint: 'wf.ltxLayout.promptHint',
      target: target('prompt'),
      default: '',
      multiline: true,
      required: true,
    },
    ...guideFields(1, GUIDE_1),
    ...guideFields(2, GUIDE_2),
    {
      kind: 'model',
      key: 'pack',
      label: 'wf.ltx25.pack',
      hint: 'wf.ltx25.packHint',
      target: target('model_pack'),
      default: 'ltx-2.5-mlx-q8',
      filter: 'ltx-2\\.5',
      remember: true,
      advanced: true,
    },
    { kind: 'seed', key: 'seed', label: 'Seed', target: target('seed') },
  ],
};
