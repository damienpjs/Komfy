/**
 * "Use in…" from the viewer: the next step of the video pipeline for a
 * gallery item, prefilled. A still goes to the LTX image modes (animate,
 * make it talk, first frame), a clip to the x2 video upscale with its
 * prompt, identity LoRA and seed taken from its recipe (to the duo upscale
 * with its prompt and seed only: one LoRA per character), and a generated
 * voice to the talking video as its voice, or back to the voice workflow as
 * the tone clip of the next line (same voice: no conversion needed) or as
 * the clip to convert into another voice. A voice designed from a
 * description goes back as the recording of a voice to save. Any other
 * clip can have its voice isolated from its background or its volume
 * normalized, and an isolated or normalized voice goes on as a voice to
 * save, a clip to convert or the voice of a talking video.
 *
 * The item travels as a loader value, not as a file: an output is passed
 * annotated (`sub/x.mp4 [output]`, cf. utils/annotated), which LoadImage and
 * LoadVideo resolve in the output folder. Nothing is downloaded to the
 * phone or uploaded again.
 */

import type { PromptGraph } from '../api/types';
import type { GalleryImage } from '../hooks/useGallery';
import { inputRef, outputRef } from '../utils/annotated';
import { AMBIENCE_TASK } from './audio-ambience';
import type { SourceSeeds } from './match';
import type { FieldValues } from './types';
import {
  NO_VOICE,
  VOXCPM_CLIP_MODE,
  VOXCPM_CREATE_RECORDING,
  VOXCPM_SAME_VOICE,
  VOXCPM_TASK,
} from './voxcpm-voice';

export interface UseInTarget {
  manifestId: string;
  /** i18n key of the action label. */
  label: string;
  values: FieldValues;
  /** Source seed, offered back by the form (not applied). */
  seeds?: SourceSeeds;
}

/** Loader value of a gallery item (output annotated, input as is). */
export function mediaRef(image: GalleryImage): string {
  return image.root === 'output'
    ? outputRef(image.subfolder, image.filename)
    : inputRef(image.subfolder, image.filename);
}

/** Node classes whose recipe gives the upscale its prompt, LoRA and seed. */
const LTX_NODES = new Set([
  'KomfyLTX25MLX', 'KomfyLTX25LayoutMLX', 'KomfyGenjutsuMLX', 'KomfyLTX25UpscaleMLX',
]);

/** A generated voice (an mp4 of the speech): it becomes a talking video. */
const VOICE_NODES = new Set(['KomfyVoxCPM']);

/** A voice isolated from its background, or normalized (same kind of mp4). */
const ISOLATE_NODE = 'KomfyVoiceIsolate';
const CLEANED_NODES = new Set([ISOLATE_NODE, 'KomfyAudioNormalize']);

export function nextStepTargets(image: GalleryImage, recipe: PromptGraph | null): UseInTarget[] {
  const ref = mediaRef(image);
  if (!image.isVideo) {
    return [
      { manifestId: 'ltx25-i2v', label: 'viewer.useAnimate', values: { image: ref } },
      { manifestId: 'ltx25-a2v', label: 'viewer.useTalk', values: { image: ref } },
      { manifestId: 'ltx25-flf', label: 'viewer.useFirstFrame', values: { image: ref } },
    ];
  }
  // A voice clip: LoadAudio reads the mp4's audio track, as the voice of a
  // talking video, as the tone clip of the next line, or as the clip to
  // convert. The tone clip keeps the take's own saved voice (none when it
  // came from an uploaded sample), and its line as the clip's transcript:
  // the node's `text` is exactly what a text-mode take says (the emotion's
  // instruction is added inside the node), so the server skips the Whisper
  // pass and its misheard numbers. Other modes leave a stale hidden line in
  // `text`: Whisper transcribes those.
  const talk: UseInTarget = { manifestId: 'ltx25-a2v', label: 'viewer.useVoice', values: { voice: ref } };
  const normalize: UseInTarget = { manifestId: 'audio-normalize', label: 'viewer.useNormalize', values: { clip: ref } };
  const extractAmbience: UseInTarget = {
    manifestId: 'audio-ambience', label: 'viewer.useExtractAmbience',
    values: { task: AMBIENCE_TASK.extract, clip: ref },
  };
  const replaceWithAmbience: UseInTarget = {
    manifestId: 'audio-ambience', label: 'viewer.useReplaceWithAmbience',
    values: { task: AMBIENCE_TASK.convert, clip: ref },
  };
  const sayWithAmbience: UseInTarget = {
    manifestId: 'audio-ambience', label: 'viewer.useSayWithAmbience',
    values: { task: AMBIENCE_TASK.say, clip: ref },
  };
  const ambience = recipe && Object.values(recipe).find((n) => n.class_type === 'KomfyAudioAmbience');
  if (ambience) {
    return ambience.inputs.task === 'extract'
      ? [sayWithAmbience, normalize]
      : [talk, extractAmbience, replaceWithAmbience, normalize];
  }
  const cleaned = recipe ? Object.values(recipe).filter((n) => CLEANED_NODES.has(n.class_type)) : [];
  if (cleaned.length > 0) {
    const keep: FieldValues = { task: VOXCPM_TASK.create, createFrom: VOXCPM_CREATE_RECORDING, sample: ref };
    const convert: FieldValues = { task: VOXCPM_TASK.convert, source: ref };
    const targets: UseInTarget[] = [
      { manifestId: 'voxcpm-voice', label: 'viewer.useKeepVoice', values: keep },
      { manifestId: 'voxcpm-voice', label: 'viewer.useChangeVoice', values: convert },
      talk,
    ];
    // An isolated voice comes out at -1 dBFS peak, not at a set loudness.
    if (cleaned.every((n) => n.class_type === ISOLATE_NODE)) targets.push(normalize);
    return targets;
  }
  const voiceNode = recipe
    ? Object.values(recipe).find((n) => VOICE_NODES.has(n.class_type))
    : undefined;
  if (voiceNode) {
    const { voice: savedVoice, text: said, task, create_from: createFrom, voice_audio: sample } =
      voiceNode.inputs;
    if (task === 'create') {
      if (createFrom !== 'description') return [talk];
      const keep: FieldValues = {
        task: VOXCPM_TASK.create,
        createFrom: VOXCPM_CREATE_RECORDING,
        sample: ref,
      };
      return [{ manifestId: 'voxcpm-voice', label: 'viewer.useKeepVoice', values: keep }, talk];
    }
    const tone: FieldValues = {
      task: VOXCPM_TASK.say,
      mode: VOXCPM_CLIP_MODE,
      tone: ref,
      toneFrom: VOXCPM_SAME_VOICE,
    };
    if (typeof savedVoice === 'string' && savedVoice !== NO_VOICE && !Array.isArray(sample)) {
      tone.voice = savedVoice;
    }
    if (task !== 'convert' && typeof said === 'string' && said.trim() !== '') tone.toneText = said.trim();
    const convert: FieldValues = { task: VOXCPM_TASK.convert, source: ref };
    return [
      talk,
      { manifestId: 'voxcpm-voice', label: 'viewer.useTone', values: tone },
      { manifestId: 'voxcpm-voice', label: 'viewer.useChangeVoice', values: convert },
    ];
  }
  const values: FieldValues = { video: ref };
  const seeds: SourceSeeds = {};
  const node = recipe
    ? Object.values(recipe).find((n) => LTX_NODES.has(n.class_type))
    : undefined;
  // A duo render holds one upscale per character: no single LoRA is its own.
  const duo = recipe != null && Object.values(recipe).some((n) => n.class_type === 'KomfyFaceComposite');
  if (node) {
    const { prompt, lora_name: lora, seed } = node.inputs;
    if (typeof prompt === 'string' && prompt.trim() !== '') values.prompt = prompt;
    if (!duo && typeof lora === 'string' && lora !== 'None') values.lora = lora;
    if (typeof seed === 'number') seeds.seed = seed;
  }
  // Several characters: one LoRA per pass, picked in the form (the take's
  // own LoRA, if any, belongs to one of them only).
  const cast: FieldValues = { video: ref };
  if (values.prompt != null) cast.prompt = values.prompt;
  return [
    { manifestId: 'ltx25-upscale', label: 'viewer.useUpscale', values, seeds },
    { manifestId: 'ltx25-cast-upscale', label: 'viewer.useCastUpscale', values: cast, seeds },
    { manifestId: 'genjutsu', label: 'viewer.useGenjutsu', values: { video: ref } },
    extractAmbience,
    replaceWithAmbience,
    sayWithAmbience,
    { manifestId: 'voice-isolate', label: 'viewer.useIsolate', values: { clip: ref } },
    normalize,
  ];
}
