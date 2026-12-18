/**
 * LTX 2.5: text → video + audio, through MLX (KomfyLTX25MLX, cf.
 * ltx25-shared.ts). A single node: no image input wired.
 */

import type { PromptGraph } from '../api/types';
import {
  LTX25_NODE,
  ltx25CommonFields,
  ltx25Node,
  ltx25PromptFields,
  ltx25RefFields,
  ltx25RefNodes,
} from './ltx25-shared';
import type { WorkflowField, WorkflowManifest } from './types';

const node = ltx25Node('komfy/ltx25-t2v', {}, true);

const graph: PromptGraph = {
  ...ltx25RefNodes(),
  [LTX25_NODE]: { ...node, inputs: { ...node.inputs, voice_preset: 'None', ambience_db: 0 } },
};

const audioFields: WorkflowField[] = [
  {
    kind: 'model',
    key: 'voicePreset',
    label: 'wf.ltx25.voicePreset',
    hint: 'wf.ltx25.voicePresetHint',
    target: { nodeId: LTX25_NODE, input: 'voice_preset' },
    default: 'None',
    defaultLabel: 'wf.ltx25.originalVoice',
    remember: true,
    resetWhenHidden: true,
    showWhen: { key: 'audio', equals: 0 },
  },
  {
    kind: 'number',
    key: 'ambienceDb',
    label: 'wf.ambience.level',
    hint: 'wf.ambience.levelHint',
    target: { nodeId: LTX25_NODE, input: 'ambience_db' },
    default: 0,
    min: -60,
    max: 12,
    resetWhenHidden: true,
    showWhen: [{ key: 'audio', equals: 0 }, { key: 'voicePreset', notEquals: 'None' }],
  },
];

export const ltx25T2v: WorkflowManifest = {
  id: 'ltx25-t2v',
  name: 'wf.ltx25.t2vName',
  description: 'wf.ltx25.t2vDescription',
  icon: 'film-outline',
  output: 'video',
  graph,
  saveNodeId: LTX25_NODE,
  fields: [
    ...ltx25PromptFields('wf.ltx25.t2vPlaceholder'),
    ...ltx25RefFields(),
    ...ltx25CommonFields(false).flatMap((field) => field.key === 'audio' ? [field, ...audioFields] : [field]),
  ],
};
