/**
 * A filled-in form for any manifest: the screen's defaults, plus what a user
 * must provide (prompt, pictures) and distinctive values wherever a default
 * would leave the frozen graph unchanged, so that every field shows up in the
 * patch diff.
 */

import { DEFAULT_GUIDE_SIZE } from '../src/workflows/types';
import { applyTemplate, initialOutpaintValue } from '../src/workflows/outpaint';
import { emptyKeyframes } from '../src/workflows/keyframes';
import type { FieldValues, WorkflowManifest } from '../src/workflows/types';

export const SEED = 123456789;

export function filledValues(manifest: WorkflowManifest): FieldValues {
  const values: FieldValues = {};
  for (const field of manifest.fields) {
    switch (field.kind) {
      case 'text':
        values[field.key] = `${field.key} from the test`;
        break;
      case 'number': {
        // A value inside the range that differs from the default.
        const { min, max } = field;
        let n = field.default;
        if (max != null && n < max) n = field.integer ? Math.min(max, n + 1) : (n + max) / 2;
        else if (min != null && n > min) n = field.integer ? n - 1 : (n + min) / 2;
        values[field.key] = n;
        break;
      }
      case 'seed':
        values[field.key] = SEED;
        break;
      case 'select':
        values[field.key] = field.defaultIndex;
        break;
      case 'model':
        values[field.key] = field.default;
        break;
      case 'modelSource':
        values[field.key] = {
          mode: 'diffusion',
          checkpoint: field.defaultCheckpoint,
          unet: field.defaultUnet,
          clip: field.defaultClip,
          clipType: field.defaultClipType,
          vae: field.defaultVae,
        };
        break;
      case 'loras':
        values[field.key] = [{ name: 'test/detail.safetensors', strength: 0.75 }];
        break;
      case 'image':
        values[field.key] = `${field.key}.png`;
        break;
      case 'mask':
        values[field.key] = `clipspace/${field.key}.png [input]`;
        break;
      case 'audio':
        values[field.key] = `${field.key}.wav`;
        break;
      case 'video':
        values[field.key] = `${field.key}.mp4`;
        break;
      case 'dimensions':
        values[field.key] = { ...field.default, inverted: true, custom: false };
        break;
      case 'outpaint':
        values[field.key] = applyTemplate(
          { ...initialOutpaintValue(field.defaultBudget), sourceWidth: 1024, sourceHeight: 768 },
          'ratio:16:9',
        );
        break;
      case 'keyframes':
        values[field.key] = emptyKeyframes();
        break;
      case 'zones':
        values[field.key] = {
          zones: [
            { prompt: 'zone one', loras: [], denoise: field.defaultDenoise, guideSize: DEFAULT_GUIDE_SIZE },
            { prompt: 'zone two', loras: [{ name: 'test/face.safetensors', strength: 0.9 }], denoise: 0.5, guideSize: 768 },
          ],
          steps: field.defaultSteps,
          seed: SEED,
        };
        break;
    }
  }
  return values;
}
