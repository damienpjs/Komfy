/**
 * Genjutsu: replaces a person in a clip, keeping their movements.
 *
 * One graph, three steps:
 *  1. KomfyGenjutsuSource cuts and sizes the clip (8k + 1 frames, sides
 *     divisible by 64) and follows the person to replace;
 *  2. KREA2 Edit replaces that person on the first frame (the graph of
 *     krea2-edit, sized by step 1), from a description, a character LoRA or a
 *     photo (`image_b`, placed beside the canvas as in its two-image mode). A
 *     second character gets a pass of its own on the result: two character
 *     LoRAs in one pass blend the faces;
 *  3. KomfyGenjutsuMLX films that still with the clip's depth (Depth Anything
 *     V2) as the layout: LTX 2.5 with the Layout to Render IC-LoRA.
 *
 * The set is the same place redrawn, in its own mood or another (the depth
 * holds it), the source's own pixels around the person (the mask's edge can
 * show), or a new place (the depth keeps only the people, the edit instruction
 * describes the place). Whisper adds the words of the source to the prompt.
 *
 * The edited still is saved too: it is ready minutes before the video, soon
 * enough to cancel a take whose character is wrong. Step 2 can also be skipped
 * for a first frame made elsewhere, brought to the clip's size.
 *
 * Measured on a 64 GB M3 Max at 576x1024, 145 frames: about 3 min for the
 * still, 1 min for the depth, 16 min for the video. The lips keep the source's
 * timing because its soundtrack drives the render (cf. layout_voice.py): with
 * the words in the prompt alone, they are said at another pace.
 */

import type { PromptGraph } from '../api/types';
import { krea2Edit } from './krea2-edit';
import { loadImageNode } from './ltx25-shared';
import type { ChainLorasField, SelectOption, ShowCondition, WorkflowManifest } from './types';

const VIDEO = '30';
const SOURCE = '31';
const DEPTH = '32';
const RENDER = '33';
const PHOTO = '15';
const EDIT_PATCH = '9';
/** The second character's pass: encode, patch, instruction, empty, sample, decode. */
const SECOND = { source: '40', patch: '41', prompt: '42', negative: '43', sampler: '44', decode: '45' };
const STILL = '24';
/** A first frame made elsewhere: load, then cover the clip's size. */
const OWN = { image: '50', fitted: '51' };
/** Everything the replacement needs, gone when the first frame is provided. */
const REPLACEMENT = ['1', '3', '4', '5', '7', '8', EDIT_PATCH, '10', '11', '12', '13', PHOTO, STILL];

const edit = krea2Edit.graph;
const editLoras = krea2Edit.fields.find(
  (f): f is ChainLorasField => f.kind === 'loras' && f.nodeInputs == null,
)!;

/** A krea2-edit node with some of its inputs wired elsewhere. */
const rewired = (id: string, inputs: Record<string, [string, number]>) => ({
  ...edit[id],
  inputs: { ...edit[id].inputs, ...inputs },
});
/** The same node with nothing plugged from the photo. */
const withoutPhoto = (node: PromptGraph[string]) => ({
  ...node,
  inputs: Object.fromEntries(
    Object.entries(node.inputs).filter(([, v]) => !(Array.isArray(v) && v[0] === PHOTO)),
  ),
});
const FIRST_FRAME: [string, number] = [SOURCE, 2];
const ONE_CHANGED: [string, number] = ['13', 0];
const BOTH_CHANGED: [string, number] = [SECOND.decode, 0];

const graph: PromptGraph = {
  [VIDEO]: { class_type: 'LoadVideo', inputs: { file: '' }, _meta: { title: 'Source clip' } },
  [SOURCE]: {
    class_type: 'KomfyGenjutsuSource',
    inputs: {
      video: [VIDEO, 0],
      person: 'everyone',
      start: 0,
      duration: 5,
      megapixels: 0.4,
      frame_rate: 24,
      detector: 'person_yolov8m-seg.pt',
      transcribe: 1,
    },
    _meta: { title: 'Genjutsu source · Komfy' },
  },
  '1': edit['1'],
  '3': edit['3'],
  '4': edit['4'],
  '5': edit['5'],
  '7': rewired('7', { pixels: FIRST_FRAME }),
  '8': rewired('8', { width: [SOURCE, 3], height: [SOURCE, 4] }),
  [EDIT_PATCH]: rewired(EDIT_PATCH, { source_image: FIRST_FRAME }),
  '10': rewired('10', { image: FIRST_FRAME }),
  '11': rewired('11', { image: FIRST_FRAME }),
  '12': edit['12'],
  '13': edit['13'],
  [PHOTO]: loadImageNode('New character'),
  [SECOND.source]: rewired('7', { pixels: ONE_CHANGED }),
  [SECOND.patch]: withoutPhoto(
    rewired(EDIT_PATCH, { source_image: ONE_CHANGED, source_latent: [SECOND.source, 0] }),
  ),
  [SECOND.prompt]: withoutPhoto(rewired('10', { image: ONE_CHANGED })),
  [SECOND.negative]: withoutPhoto(rewired('11', { image: ONE_CHANGED })),
  [SECOND.sampler]: rewired('12', {
    model: [SECOND.patch, 0],
    positive: [SECOND.prompt, 0],
    negative: [SECOND.negative, 0],
  }),
  [SECOND.decode]: rewired('13', { samples: [SECOND.sampler, 0] }),
  [STILL]: {
    class_type: 'SaveImage',
    inputs: { images: BOTH_CHANGED, filename_prefix: 'komfy/genjutsu-still' },
    _meta: { title: 'Save the edited first frame' },
  },
  [OWN.image]: loadImageNode('First frame made elsewhere'),
  [OWN.fitted]: {
    class_type: 'ImageScale',
    inputs: {
      image: [OWN.image, 0],
      upscale_method: 'lanczos',
      width: [SOURCE, 3],
      height: [SOURCE, 4],
      crop: 'center',
    },
    _meta: { title: "At the clip's size" },
  },
  [DEPTH]: {
    class_type: 'DepthAnythingV2Preprocessor',
    inputs: { image: [SOURCE, 1], ckpt_name: 'depth_anything_v2_vitl.pth', resolution: 512 },
    _meta: { title: 'Depth of the clip' },
  },
  [RENDER]: {
    class_type: 'KomfyGenjutsuMLX',
    inputs: {
      model_pack: 'ltx-2.5-mlx-q8',
      shot: [SOURCE, 0],
      depth: [DEPTH, 0],
      reference: BOTH_CHANGED,
      prompt: '',
      background: 'restyle',
      source_audio: 1,
      lora_name: 'None',
      lora_strength: 1,
      seed: 0,
      filename_prefix: 'komfy/genjutsu',
    },
    _meta: { title: 'Genjutsu (LTX 2.5, MLX) · Komfy' },
  },
};

const source = (input: string) => ({ nodeId: SOURCE, input });
const render = (input: string) => ({ nodeId: RENDER, input });
const option = (
  label: string,
  target: SelectOption['patches'][number]['target'],
  value: string | number,
): SelectOption => ({ label, patches: [{ target, value }] });

/** The fields of the replacement, moot when the first frame is provided. */
const REPLACED: ShowCondition = { key: 'firstFrame', equals: 0 };

export const genjutsu: WorkflowManifest = {
  id: 'genjutsu',
  name: 'wf.genjutsu.name',
  description: 'wf.genjutsu.description',
  icon: 'genjutsu',
  output: 'video',
  graph,
  saveNodeId: RENDER,
  fields: [
    {
      kind: 'video',
      key: 'video',
      label: 'wf.genjutsu.video',
      hint: 'wf.genjutsu.videoHint',
      target: { nodeId: VIDEO, input: 'file' },
      required: true,
    },
    {
      kind: 'number',
      key: 'start',
      label: 'wf.genjutsu.start',
      target: source('start'),
      default: 0,
      min: 0,
      max: 3600,
    },
    {
      kind: 'number',
      key: 'duration',
      label: 'wf.genjutsu.duration',
      hint: 'wf.genjutsu.durationHint',
      target: source('duration'),
      default: 5,
      min: 0.5,
      max: 10,
    },
    {
      kind: 'select',
      key: 'person',
      label: 'wf.genjutsu.person',
      hint: 'wf.genjutsu.personHint',
      defaultIndex: 0,
      options: [
        option('wf.genjutsu.everyone', source('person'), 'everyone'),
        option('1', source('person'), '1'),
        option('2', source('person'), '2'),
        option('3', source('person'), '3'),
      ],
    },
    // Ahead of every field of the replacement, whose nodes it may drop.
    {
      kind: 'select',
      key: 'firstFrame',
      section: 'wf.genjutsu.sectionCharacter',
      label: 'wf.genjutsu.firstFrame',
      hint: 'wf.genjutsu.firstFrameHint',
      defaultIndex: 0,
      options: [
        { label: 'wf.genjutsu.firstFrameEdit', patches: [], bypassNodes: Object.values(OWN) },
        {
          label: 'wf.genjutsu.firstFrameOwn',
          patches: [{ target: render('reference'), value: [OWN.fitted, 0] }],
          bypassNodes: [...REPLACEMENT, ...Object.values(SECOND)],
        },
      ],
    },
    {
      kind: 'image',
      key: 'ownFrame',
      section: 'wf.genjutsu.sectionCharacter',
      label: 'wf.genjutsu.ownFrame',
      hint: 'wf.genjutsu.ownFrameHint',
      target: { nodeId: OWN.image, input: 'image' },
      showWhen: { key: 'firstFrame', equals: 1 },
      required: true,
      serverPick: true,
      sourceFrame: { video: 'video', start: 'start' },
    },
    // Ahead of the photo: without one it drops node 15, and the photo field
    // then skips its missing target (same as krea2-edit).
    {
      kind: 'select',
      key: 'character',
      section: 'wf.genjutsu.sectionCharacter',
      label: 'wf.genjutsu.character',
      defaultIndex: 0,
      showWhen: REPLACED,
      options: [
        {
          ...option('wf.genjutsu.characterText', { nodeId: EDIT_PATCH, input: 'ref_position' }, 'aligned (trained)'),
          bypassNodes: [PHOTO],
        },
        option('wf.genjutsu.characterPhoto', { nodeId: EDIT_PATCH, input: 'ref_position' }, 'beside (right of target)'),
      ],
    },
    {
      kind: 'image',
      key: 'photo',
      section: 'wf.genjutsu.sectionCharacter',
      label: 'wf.genjutsu.photo',
      hint: 'wf.genjutsu.photoHint',
      target: { nodeId: PHOTO, input: 'image' },
      showWhen: [REPLACED, { key: 'character', equals: 1 }],
      required: true,
      serverPick: true,
    },
    {
      kind: 'text',
      key: 'instruction',
      section: 'wf.genjutsu.sectionCharacter',
      label: 'wf.genjutsu.instruction',
      hint: 'wf.genjutsu.instructionHint',
      placeholder: 'wf.genjutsu.instructionPlaceholder',
      target: { nodeId: '10', input: 'prompt' },
      default: '',
      multiline: true,
      required: true,
      showWhen: REPLACED,
    },
    {
      ...editLoras,
      key: 'imageLoras',
      section: 'wf.genjutsu.sectionCharacter',
      label: 'wf.genjutsu.imageLoras',
      hint: 'wf.genjutsu.imageLorasHint',
      filter: 'krea',
      defaultStrength: 1.4,
      showWhen: REPLACED,
    },
    // Ahead of the second pass's own fields, which skip their missing nodes.
    {
      kind: 'select',
      key: 'second',
      section: 'wf.genjutsu.sectionSecond',
      label: 'wf.genjutsu.second',
      hint: 'wf.genjutsu.secondHint',
      defaultIndex: 0,
      showWhen: REPLACED,
      options: [
        {
          label: 'wf.genjutsu.secondNone',
          patches: [
            { target: render('reference'), value: ONE_CHANGED },
            { target: { nodeId: STILL, input: 'images' }, value: ONE_CHANGED },
          ],
          bypassNodes: Object.values(SECOND),
        },
        {
          label: 'wf.genjutsu.secondAdd',
          patches: [
            { target: render('reference'), value: BOTH_CHANGED },
            { target: { nodeId: STILL, input: 'images' }, value: BOTH_CHANGED },
          ],
        },
      ],
    },
    {
      kind: 'text',
      key: 'instruction2',
      section: 'wf.genjutsu.sectionSecond',
      label: 'wf.genjutsu.instruction2',
      hint: 'wf.genjutsu.instruction2Hint',
      placeholder: 'wf.genjutsu.instruction2Placeholder',
      target: { nodeId: SECOND.prompt, input: 'prompt' },
      default: '',
      multiline: true,
      required: true,
      showWhen: [REPLACED, { key: 'second', equals: 1 }],
    },
    {
      ...editLoras,
      key: 'imageLoras2',
      section: 'wf.genjutsu.sectionSecond',
      label: 'wf.genjutsu.imageLoras',
      hint: 'wf.genjutsu.imageLoras2Hint',
      modelTargets: [{ nodeId: SECOND.patch, input: 'model' }],
      filter: 'krea',
      defaultStrength: 1.4,
      showWhen: [REPLACED, { key: 'second', equals: 1 }],
    },
    {
      kind: 'text',
      key: 'prompt',
      section: 'wf.genjutsu.sectionVideo',
      label: 'wf.genjutsu.prompt',
      hint: 'wf.genjutsu.promptHint',
      placeholder: 'wf.genjutsu.promptPlaceholder',
      target: render('prompt'),
      default: '',
      multiline: true,
      required: true,
    },
    {
      kind: 'select',
      key: 'transcribe',
      section: 'wf.genjutsu.sectionVideo',
      label: 'wf.genjutsu.transcribe',
      hint: 'wf.genjutsu.transcribeHint',
      defaultIndex: 0,
      options: [
        option('wf.ltx25.on', source('transcribe'), 1),
        option('wf.ltx25.off', source('transcribe'), 0),
      ],
    },
    {
      kind: 'select',
      key: 'background',
      section: 'wf.genjutsu.sectionVideo',
      label: 'wf.genjutsu.background',
      hint: 'wf.genjutsu.backgroundHint',
      defaultIndex: 0,
      options: [
        option('wf.genjutsu.backgroundRestyle', render('background'), 'restyle'),
        option('wf.genjutsu.backgroundSource', render('background'), 'source'),
        option('wf.genjutsu.backgroundNew', render('background'), 'new'),
      ],
    },
    {
      kind: 'select',
      key: 'sound',
      section: 'wf.genjutsu.sectionVideo',
      label: 'wf.genjutsu.sound',
      hint: 'wf.genjutsu.soundHint',
      defaultIndex: 0,
      options: [
        option('wf.genjutsu.soundSource', render('source_audio'), 1),
        option('wf.genjutsu.soundNew', render('source_audio'), 0),
      ],
    },
    {
      kind: 'loras',
      key: 'videoLoras',
      section: 'wf.genjutsu.sectionVideo',
      label: 'wf.genjutsu.videoLoras',
      hint: 'wf.genjutsu.videoLorasHint',
      nodeInputs: {
        nodeId: RENDER,
        name: 'lora_name',
        strength: 'lora_strength',
        extra: 'extra_loras',
        none: 'None',
      },
      filter: 'ltx',
      defaultStrength: 1,
      strengthRange: { min: -2, max: 2 },
    },
    {
      kind: 'select',
      key: 'size',
      section: 'wf.genjutsu.sectionVideo',
      label: 'wf.genjutsu.size',
      hint: 'wf.genjutsu.sizeHint',
      defaultIndex: 0,
      remember: true,
      options: [
        option('0.4 MP', source('megapixels'), 0.4),
        option('0.6 MP', source('megapixels'), 0.6),
      ],
    },
    {
      kind: 'model',
      key: 'model',
      label: 'wf.genjutsu.imageModel',
      hint: 'wf.common.modelGgufHint',
      target: { nodeId: '1', input: 'unet_name' },
      default: 'krea2_turbo_bf16.safetensors',
      filter: 'krea-?2',
      remember: true,
      ggufLoader: true,
      variantSwitch: true,
      showWhen: REPLACED,
    },
    {
      kind: 'model',
      key: 'pack',
      label: 'wf.ltx25.pack',
      hint: 'wf.ltx25.packHint',
      target: render('model_pack'),
      default: 'ltx-2.5-mlx-q8',
      filter: 'ltx-2\\.5',
      remember: true,
      advanced: true,
    },
    {
      kind: 'seed',
      key: 'seed',
      label: 'Seed',
      target: render('seed'),
      extraTargets: [
        { nodeId: '12', input: 'seed' },
        { nodeId: SECOND.sampler, input: 'seed' },
      ],
    },
  ],
};
