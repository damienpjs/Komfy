/**
 * VoxCPM 2 voices (KomfyVoxCPM, server/komfy-voxcpm), in three modes (the
 * `task` select at the top of the form):
 *
 *   - say a text: a line said in a saved voice, in French, English and 28
 *     other languages, detected from the text;
 *   - convert a clip: the speech of an audio or video clip said again in a
 *     saved voice, same words, rhythm and intonation (CosyVoice3);
 *   - create a voice: a new sample for models/voices, either recorded
 *     (uploaded and saved under a name) or designed by VoxCPM2 from a
 *     written description. A designed take is a candidate, not saved: "Use
 *     in → keep this voice" sends it back here as a recording to name.
 *
 * Every mode writes an mp4 (the waveform over the speech), so the clip lands
 * in the gallery like any video, and its audio track feeds the talking-video
 * workflow (ltx25-a2v) or comes back here, through "Use in" (cf. nextStep.ts).
 *
 * In text mode the tone comes from one of two places (the `mode` select):
 *   - an emotion, which the node turns into a short instruction VoxCPM2
 *     reads before the text, plus optional free words;
 *   - a tone clip (its own LoadAudio, removed in emotion mode): VoxCPM2
 *     continues it with the new text. A clip from another speaker is first
 *     converted into the chosen voice (CosyVoice3), or its timbre wins.
 *
 * Measured on the maintainer's voice (2026-11-25 benches, 25 s sample):
 * sarcastic and happy rated best as emotions, sad and whispered weak; with
 * a tone clip every take was rated good or top, sadness included. About 15 s
 * per line on an M3 Max GPU, plus about 35 s when a clip is converted.
 */

import type { PromptGraph } from '../api/types';
import type { WorkflowManifest } from './types';

const TTS = '1';
const SAMPLE = '2';
const TONE = '3';
const SOURCE = '4';

/**
 * Value the server lists for `engine` once VoxCPM2 is installed: checked
 * against /object_info, so a missing engine shows on the form (and dims the
 * catalogue row) before a launch.
 */
const ENGINE = 'VoxCPM2';

/** First entry of the node's voice list: nothing picked yet. */
export const NO_VOICE = 'None';

const graph: PromptGraph = {
  [TTS]: {
    class_type: 'KomfyVoxCPM',
    inputs: {
      engine: ENGINE,
      voice: NO_VOICE,
      text: '',
      task: 'say',
      create_from: 'description',
      design: '',
      sample_text: '',
      tone_mode: 'emotion',
      emotion: 'neutral',
      style: '',
      tone_from: 'other_voice',
      tone_text: '',
      cfg: 2,
      steps: 10,
      seed: 0,
      filename_prefix: 'komfy/voxcpm-voice',
      voice_audio: [SAMPLE, 0],
      save_voice_as: '',
      tone_audio: [TONE, 0],
      source_audio: [SOURCE, 0],
    },
    _meta: { title: 'VoxCPM2 voice · Komfy' },
  },
  [SAMPLE]: {
    class_type: 'LoadAudio',
    inputs: { audio: '' },
    _meta: { title: 'New voice sample' },
  },
  [TONE]: {
    class_type: 'LoadAudio',
    inputs: { audio: '' },
    _meta: { title: 'Tone clip' },
  },
  [SOURCE]: {
    class_type: 'LoadAudio',
    inputs: { audio: '' },
    _meta: { title: 'Clip to convert' },
  },
};

const target = (input: string) => ({ nodeId: TTS, input });

/** The node's emotions (server/komfy-voxcpm EMOTIONS), in chip order. */
const EMOTIONS = [
  'neutral',
  'happy',
  'angry',
  'sad',
  'sarcastic',
  'surprised',
  'calm',
  'whispered',
] as const;

/** Indexes of the `task` select (fields below show on them). */
const TASK_SAY = 0;
const TASK_CONVERT = 1;
const TASK_CREATE = 2;

/** Indexes of the `createFrom` select (create mode). */
const CREATE_DESCRIPTION = 0;
const CREATE_RECORDING = 1;

/** Index of the emotion mode in the `mode` select (fields below show on it). */
const MODE_EMOTION = 0;
const MODE_CLIP = 1;

/** CosyVoice3 reads at most 30 s of speech to convert (frontend assert). */
const CONVERT_MAX_SECONDS = 30;

const SAY = { key: 'task', equals: TASK_SAY };
const CREATE = { key: 'task', equals: TASK_CREATE };

export const voxcpmVoice: WorkflowManifest = {
  id: 'voxcpm-voice',
  name: 'wf.voice.name',
  description: 'wf.voice.description',
  icon: 'voice',
  output: 'voice',
  graph,
  saveNodeId: TTS,
  fields: [
    // First: each mode removes the loaders it does not read, and the fields
    // below then skip their missing node.
    {
      kind: 'select',
      key: 'task',
      label: 'wf.voice.task',
      hint: 'wf.voice.taskHint',
      defaultIndex: TASK_SAY,
      options: [
        {
          label: 'wf.voice.taskSay',
          patches: [{ target: target('task'), value: 'say' }],
          bypassNodes: [SOURCE, SAMPLE],
        },
        {
          label: 'wf.voice.taskConvert',
          patches: [{ target: target('task'), value: 'convert' }],
          bypassNodes: [TONE, SAMPLE],
        },
        {
          label: 'wf.voice.taskCreate',
          patches: [{ target: target('task'), value: 'create' }],
          bypassNodes: [TONE, SOURCE],
        },
      ],
    },
    {
      kind: 'text',
      key: 'prompt',
      label: 'wf.voice.line',
      hint: 'wf.voice.lineHint',
      placeholder: 'wf.voice.linePlaceholder',
      target: target('text'),
      default: '',
      multiline: true,
      required: true,
      showWhen: SAY,
    },
    {
      kind: 'audio',
      key: 'source',
      label: 'wf.voice.source',
      hint: 'wf.voice.sourceHint',
      target: { nodeId: SOURCE, input: 'audio' },
      required: true,
      omitWhenEmpty: true,
      maxSeconds: CONVERT_MAX_SECONDS,
      showWhen: { key: 'task', equals: TASK_CONVERT },
    },
    {
      kind: 'model',
      key: 'voice',
      label: 'wf.voice.voice',
      hint: 'wf.voice.voiceHint',
      target: target('voice'),
      default: NO_VOICE,
      remember: true,
      section: 'wf.voice.sectionVoice',
      showWhen: { key: 'task', oneOf: [TASK_SAY, TASK_CONVERT] },
    },
    {
      kind: 'select',
      key: 'createFrom',
      label: 'wf.voice.createFrom',
      hint: 'wf.voice.createFromHint',
      defaultIndex: CREATE_DESCRIPTION,
      showWhen: CREATE,
      options: [
        {
          label: 'wf.voice.createFromDescription',
          patches: [{ target: target('create_from'), value: 'description' }],
          bypassNodes: [SAMPLE],
        },
        {
          label: 'wf.voice.createFromRecording',
          patches: [{ target: target('create_from'), value: 'recording' }],
        },
      ],
    },
    {
      kind: 'text',
      key: 'design',
      label: 'wf.voice.design',
      hint: 'wf.voice.designHint',
      placeholder: 'wf.voice.designPlaceholder',
      target: target('design'),
      default: '',
      multiline: true,
      required: true,
      showWhen: [CREATE, { key: 'createFrom', equals: CREATE_DESCRIPTION }],
    },
    {
      kind: 'text',
      key: 'sampleText',
      label: 'wf.voice.sampleText',
      hint: 'wf.voice.sampleTextHint',
      placeholder: 'wf.voice.sampleTextPlaceholder',
      target: target('sample_text'),
      default: '',
      multiline: true,
      required: true,
      showWhen: [CREATE, { key: 'createFrom', equals: CREATE_DESCRIPTION }],
    },
    {
      kind: 'audio',
      key: 'sample',
      label: 'wf.voice.sample',
      hint: 'wf.voice.sampleHint',
      target: { nodeId: SAMPLE, input: 'audio' },
      required: true,
      omitWhenEmpty: true,
      showWhen: [CREATE, { key: 'createFrom', equals: CREATE_RECORDING }],
    },
    {
      kind: 'text',
      key: 'saveAs',
      label: 'wf.voice.saveAs',
      hint: 'wf.voice.saveAsHint',
      placeholder: 'wf.voice.saveAsPlaceholder',
      target: target('save_voice_as'),
      default: '',
      required: true,
      showWhen: [CREATE, { key: 'createFrom', equals: CREATE_RECORDING }],
    },
    // Before the tone fields: in emotion mode it removes the tone clip's
    // LoadAudio, and the clip field below then skips its missing node.
    {
      kind: 'select',
      key: 'mode',
      label: 'wf.voice.tone',
      hint: 'wf.voice.toneHint',
      defaultIndex: MODE_EMOTION,
      section: 'wf.voice.sectionTone',
      showWhen: SAY,
      options: [
        {
          label: 'wf.voice.toneEmotion',
          patches: [{ target: target('tone_mode'), value: 'emotion' }],
          bypassNodes: [TONE],
        },
        {
          label: 'wf.voice.toneClip',
          patches: [{ target: target('tone_mode'), value: 'clip' }],
        },
      ],
    },
    {
      kind: 'select',
      key: 'emotion',
      label: 'wf.voice.emotion',
      hint: 'wf.voice.emotionHint',
      defaultIndex: 0,
      remember: true,
      section: 'wf.voice.sectionTone',
      showWhen: [SAY, { key: 'mode', equals: MODE_EMOTION }],
      options: EMOTIONS.map((emotion) => ({
        label: `wf.voice.emotions.${emotion}`,
        patches: [{ target: target('emotion'), value: emotion }],
      })),
    },
    {
      kind: 'text',
      key: 'style',
      label: 'wf.voice.style',
      hint: 'wf.voice.styleHint',
      placeholder: 'wf.voice.stylePlaceholder',
      target: target('style'),
      default: '',
      section: 'wf.voice.sectionTone',
      showWhen: [SAY, { key: 'mode', equals: MODE_EMOTION }],
    },
    {
      kind: 'audio',
      key: 'tone',
      label: 'wf.voice.clip',
      hint: 'wf.voice.clipHint',
      target: { nodeId: TONE, input: 'audio' },
      required: true,
      omitWhenEmpty: true,
      section: 'wf.voice.sectionTone',
      showWhen: [SAY, { key: 'mode', equals: MODE_CLIP }],
    },
    {
      kind: 'text',
      key: 'toneText',
      label: 'wf.voice.clipText',
      hint: 'wf.voice.clipTextHint',
      placeholder: 'wf.voice.clipTextPlaceholder',
      target: target('tone_text'),
      default: '',
      section: 'wf.voice.sectionTone',
      showWhen: [SAY, { key: 'mode', equals: MODE_CLIP }],
    },
    {
      kind: 'select',
      key: 'toneFrom',
      label: 'wf.voice.clipFrom',
      hint: 'wf.voice.clipFromHint',
      defaultIndex: 0,
      section: 'wf.voice.sectionTone',
      showWhen: [SAY, { key: 'mode', equals: MODE_CLIP }],
      options: [
        {
          label: 'wf.voice.clipFromOther',
          patches: [{ target: target('tone_from'), value: 'other_voice' }],
        },
        {
          label: 'wf.voice.clipFromSame',
          patches: [{ target: target('tone_from'), value: 'same_voice' }],
        },
      ],
    },
    // VoxCPM2 settings: a conversion runs CosyVoice3 only.
    {
      kind: 'number',
      key: 'cfg',
      label: 'wf.voice.cfg',
      hint: 'wf.voice.cfgHint',
      target: target('cfg'),
      default: 2,
      min: 1,
      max: 4,
      advanced: true,
      showWhen: { key: 'task', oneOf: [TASK_SAY, TASK_CREATE] },
    },
    {
      kind: 'number',
      key: 'steps',
      label: 'wf.voice.steps',
      hint: 'wf.voice.stepsHint',
      target: target('steps'),
      default: 10,
      min: 4,
      max: 30,
      integer: true,
      advanced: true,
      showWhen: { key: 'task', oneOf: [TASK_SAY, TASK_CREATE] },
    },
    {
      kind: 'seed',
      key: 'seed',
      label: 'Seed',
      hint: 'wf.voice.seedHint',
      target: target('seed'),
      advanced: true,
    },
  ],
};

/** Values "Use in" opens the form with (cf. nextStep.ts). */
export const VOXCPM_TASK = { say: TASK_SAY, convert: TASK_CONVERT, create: TASK_CREATE } as const;
export const VOXCPM_CREATE_RECORDING = CREATE_RECORDING;
export const VOXCPM_CLIP_MODE = MODE_CLIP;
export const VOXCPM_SAME_VOICE = 1;
