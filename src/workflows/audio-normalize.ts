/**
 * Normalize an audio (KomfyAudioNormalize, server/komfy-voxcpm/normalize.py):
 * a clip, an audio file or the sound of a video, brought to a standard
 * loudness with ffmpeg's loudnorm (EBU R128, two passes), its true peaks
 * kept under -1.5 dBTP. No model: a few seconds on the CPU.
 *
 * Two ways there: one gain for the whole clip (the dynamics kept), or the
 * quiet and loud passages brought closer first (dynaudnorm), which also
 * lifts the background in the pauses.
 *
 * The result is the same waveform mp4 as the other voice workflows, and
 * "Use in" treats it like an isolated voice (cf. nextStep.ts).
 */

import type { PromptGraph } from '../api/types';
import type { WorkflowManifest } from './types';

const NORMALIZE = '1';
const CLIP = '2';

/** The node's cap (NORMALIZE_MAX_SECONDS). */
const MAX_SECONDS = 1200;

/** The node's targets (TARGETS), in option order. */
const TARGETS = ['voice', 'loud', 'broadcast'] as const;

const graph: PromptGraph = {
  [NORMALIZE]: {
    class_type: 'KomfyAudioNormalize',
    inputs: {
      audio: [CLIP, 0],
      target: 'voice',
      evenness: 'keep',
      filename_prefix: 'komfy/audio-normalize',
    },
    _meta: { title: 'Normalize an audio · Komfy' },
  },
  [CLIP]: {
    class_type: 'LoadAudio',
    inputs: { audio: '' },
    _meta: { title: 'Clip' },
  },
};

const target = (input: string) => ({ nodeId: NORMALIZE, input });

export const audioNormalize: WorkflowManifest = {
  id: 'audio-normalize',
  name: 'wf.normalize.name',
  description: 'wf.normalize.description',
  icon: 'normalize',
  output: 'voice',
  graph,
  saveNodeId: NORMALIZE,
  fields: [
    {
      kind: 'audio',
      key: 'clip',
      label: 'wf.normalize.clip',
      hint: 'wf.normalize.clipHint',
      target: { nodeId: CLIP, input: 'audio' },
      required: true,
      maxSeconds: MAX_SECONDS,
    },
    {
      kind: 'select',
      key: 'target',
      label: 'wf.normalize.target',
      hint: 'wf.normalize.targetHint',
      defaultIndex: 0,
      remember: true,
      options: TARGETS.map((value) => ({
        label: `wf.normalize.targets.${value}`,
        patches: [{ target: target('target'), value }],
      })),
    },
    {
      kind: 'select',
      key: 'evenness',
      label: 'wf.normalize.evenness',
      hint: 'wf.normalize.evennessHint',
      defaultIndex: 0,
      remember: true,
      options: [
        { label: 'wf.normalize.evennessKeep', patches: [{ target: target('evenness'), value: 'keep' }] },
        { label: 'wf.normalize.evennessEven', patches: [{ target: target('evenness'), value: 'even' }] },
      ],
    },
  ],
};
