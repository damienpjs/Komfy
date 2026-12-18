/** Extract ambience, replace speech over it, or add a new spoken line. */

import type { PromptGraph } from '../api/types';
import type { WorkflowManifest } from './types';
import { NO_VOICE } from './voxcpm-voice';

const MIX = '1';
const CLIP = '2';
const target = (input: string) => ({ nodeId: MIX, input });

export const AMBIENCE_TASK = { extract: 0, convert: 1, say: 2 } as const;
const TASKS = ['extract', 'convert', 'say'] as const;
const MIXING = { key: 'task', oneOf: [AMBIENCE_TASK.convert, AMBIENCE_TASK.say] };
const SAY = { key: 'task', equals: AMBIENCE_TASK.say };

const graph: PromptGraph = {
  [MIX]: {
    class_type: 'KomfyAudioAmbience',
    inputs: {
      task: 'extract',
      audio: [CLIP, 0],
      voice: NO_VOICE,
      text: '',
      ambience_db: 0,
      seed: 0,
      filename_prefix: 'komfy/audio-ambience',
    },
    _meta: { title: 'Ambience and voice · Komfy' },
  },
  [CLIP]: {
    class_type: 'LoadAudio',
    inputs: { audio: '' },
    _meta: { title: 'Clip or ambience' },
  },
};

export const audioAmbience: WorkflowManifest = {
  id: 'audio-ambience',
  name: 'wf.ambience.name',
  description: 'wf.ambience.description',
  icon: 'audio',
  output: 'voice',
  graph,
  saveNodeId: MIX,
  fields: [
    {
      kind: 'select',
      key: 'task',
      label: 'wf.ambience.task',
      defaultIndex: AMBIENCE_TASK.extract,
      options: TASKS.map((task) => ({
        label: `wf.ambience.tasks.${task}`,
        patches: [{ target: target('task'), value: task }],
      })),
    },
    {
      kind: 'audio',
      key: 'clip',
      label: 'wf.ambience.clip',
      hint: 'wf.ambience.clipHint',
      target: { nodeId: CLIP, input: 'audio' },
      required: true,
      maxSeconds: 600,
    },
    {
      kind: 'text',
      key: 'prompt',
      label: 'wf.voice.line',
      placeholder: 'wf.voice.linePlaceholder',
      target: target('text'),
      default: '',
      multiline: true,
      required: true,
      showWhen: SAY,
    },
    {
      kind: 'model',
      key: 'voice',
      label: 'wf.voice.voice',
      hint: 'wf.voice.voiceHint',
      target: target('voice'),
      default: NO_VOICE,
      defaultLabel: 'wf.ambience.chooseVoice',
      required: true,
      remember: true,
      resetWhenHidden: true,
      showWhen: MIXING,
    },
    {
      kind: 'number',
      key: 'ambienceDb',
      label: 'wf.ambience.level',
      hint: 'wf.ambience.levelHint',
      target: target('ambience_db'),
      default: 0,
      min: -60,
      max: 12,
      resetWhenHidden: true,
      showWhen: MIXING,
    },
    {
      kind: 'seed',
      key: 'seed',
      label: 'Seed',
      target: target('seed'),
      advanced: true,
      showWhen: MIXING,
    },
  ],
};
