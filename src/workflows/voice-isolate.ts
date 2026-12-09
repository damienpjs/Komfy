/**
 * Isolate a voice (KomfyVoiceIsolate, server/komfy-voxcpm/isolate.py): the
 * speech of a clip, an audio file or the sound of a video, without the
 * music or the background noise behind it. One pass of a Mel-Band Roformer
 * vocals model, about 0.7x real time on an M3 Max.
 *
 * What stays: every voice. A sung track is a voice to the model, and
 * several people speaking all come out.
 *
 * The result is the same waveform mp4 as a generated voice, so "Use in"
 * offers what a clean voice is for: keep it as a saved voice, say it again
 * in another voice, or give it to the talking video (cf. nextStep.ts).
 */

import type { PromptGraph } from '../api/types';
import type { WorkflowManifest } from './types';

const ISOLATE = '1';
const CLIP = '2';

/**
 * Value the server lists for `engine` once the model is installed: checked
 * against /object_info, so a missing install shows on the form (and dims
 * the catalogue row) before a launch.
 */
const ENGINE = 'Mel-Band Roformer';

/** The node's cap (ISOLATE_MAX_SECONDS): longer clips are cut first. */
const MAX_SECONDS = 600;

const graph: PromptGraph = {
  [ISOLATE]: {
    class_type: 'KomfyVoiceIsolate',
    inputs: {
      engine: ENGINE,
      audio: [CLIP, 0],
      filename_prefix: 'komfy/voice-isolate',
    },
    _meta: { title: 'Isolate a voice · Komfy' },
  },
  [CLIP]: {
    class_type: 'LoadAudio',
    inputs: { audio: '' },
    _meta: { title: 'Clip' },
  },
};

export const voiceIsolate: WorkflowManifest = {
  id: 'voice-isolate',
  name: 'wf.isolate.name',
  description: 'wf.isolate.description',
  icon: 'isolate',
  output: 'voice',
  graph,
  saveNodeId: ISOLATE,
  fields: [
    {
      kind: 'audio',
      key: 'clip',
      label: 'wf.isolate.clip',
      hint: 'wf.isolate.clipHint',
      target: { nodeId: CLIP, input: 'audio' },
      required: true,
      maxSeconds: MAX_SECONDS,
    },
  ],
};
