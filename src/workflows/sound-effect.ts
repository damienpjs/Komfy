/**
 * Create a sound effect: Stable Audio 3 small-sfx, run natively by ComfyUI
 * (0.6 B, 44.1 kHz stereo), about half a second a clip once loaded on an
 * M3 Max. Chosen on the SFX bench (2026-12-10) over the official MLX
 * runtime: as fast, nothing to install beyond the two model files.
 *
 * The last node, KomfySoundEffect (server/komfy-voxcpm/sfx.py), decodes in
 * float32 (the bfloat16 decode ComfyUI picks on MPS adds a hiss) and writes
 * the same waveform mp4 as the voice workflows.
 *
 * Prompting: the model was trained on English captions starting with a
 * track type, so the graph puts "TrackType: SFX, " before the description
 * (StringConcatenate). Settings from the distilled model card: 8 steps,
 * cfg 1, lcm. At cfg 1 a negative prompt changes nothing (measured: same
 * bytes), so there is none.
 */

import type { PromptGraph } from '../api/types';
import type { WorkflowManifest } from './types';

const CHECKPOINT = '1';
const TEXT_ENCODER = '2';
const PROMPT = '3';
const POSITIVE = '4';
const NEGATIVE = '5';
const LATENT = '6';
const SAMPLER = '7';
const SAVE = '8';

/** Longer asks are mostly left silent (bench: 30 % sounding at 15 s). */
const MAX_SECONDS = 30;

const graph: PromptGraph = {
  [CHECKPOINT]: {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'stable_audio_3_small_sfx.safetensors' },
    _meta: { title: 'Stable Audio 3 small-sfx' },
  },
  [TEXT_ENCODER]: {
    class_type: 'CLIPLoader',
    inputs: { clip_name: 't5gemma_b_b_ul2.safetensors', type: 'stable_audio', device: 'default' },
    _meta: { title: 'T5Gemma' },
  },
  [PROMPT]: {
    class_type: 'StringConcatenate',
    inputs: { string_a: 'TrackType: SFX, ', string_b: '', delimiter: '' },
    _meta: { title: 'Track type + description' },
  },
  [POSITIVE]: {
    class_type: 'CLIPTextEncode',
    inputs: { text: [PROMPT, 0], clip: [TEXT_ENCODER, 0] },
    _meta: { title: 'Positive' },
  },
  [NEGATIVE]: {
    class_type: 'CLIPTextEncode',
    inputs: { text: '', clip: [TEXT_ENCODER, 0] },
    _meta: { title: 'Negative (unused at cfg 1)' },
  },
  [LATENT]: {
    class_type: 'EmptyLatentAudio',
    inputs: { seconds: 5, batch_size: 1 },
    _meta: { title: 'Length' },
  },
  [SAMPLER]: {
    class_type: 'KSampler',
    inputs: {
      model: [CHECKPOINT, 0],
      seed: 42,
      steps: 8,
      cfg: 1,
      sampler_name: 'lcm',
      scheduler: 'simple',
      positive: [POSITIVE, 0],
      negative: [NEGATIVE, 0],
      latent_image: [LATENT, 0],
      denoise: 1,
    },
    _meta: { title: 'KSampler' },
  },
  [SAVE]: {
    class_type: 'KomfySoundEffect',
    inputs: {
      samples: [SAMPLER, 0],
      vae: [CHECKPOINT, 2],
      filename_prefix: 'komfy/sound-effect',
    },
    _meta: { title: 'Sound effect · Komfy' },
  },
};

export const soundEffect: WorkflowManifest = {
  id: 'sound-effect',
  name: 'wf.sfx.name',
  description: 'wf.sfx.description',
  icon: 'sfx',
  output: 'voice',
  graph,
  saveNodeId: SAVE,
  fields: [
    {
      kind: 'text',
      key: 'prompt',
      label: 'wf.sfx.prompt',
      hint: 'wf.sfx.promptHint',
      placeholder: 'wf.sfx.promptPlaceholder',
      target: { nodeId: PROMPT, input: 'string_b' },
      default: '',
      multiline: true,
      required: true,
    },
    {
      kind: 'number',
      key: 'seconds',
      label: 'wf.sfx.seconds',
      hint: 'wf.sfx.secondsHint',
      target: { nodeId: LATENT, input: 'seconds' },
      default: 5,
      min: 1,
      max: MAX_SECONDS,
    },
    {
      kind: 'seed',
      key: 'seed',
      label: 'Seed',
      target: { nodeId: SAMPLER, input: 'seed' },
    },
    {
      kind: 'number',
      key: 'steps',
      label: 'Steps',
      target: { nodeId: SAMPLER, input: 'steps' },
      default: 8,
      min: 4,
      max: 16,
      integer: true,
      advanced: true,
    },
  ],
};
