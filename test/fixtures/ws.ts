/**
 * WebSocket traffic of two jobs, in the order ComfyUI sends it.
 *
 * Shapes follow src/api/types.ts (itself written from captures of a real
 * server, docs/api-notes.md) and, for `komfy.phase`, the emitter in
 * server/komfy-ltx-mlx/__init__.py (`_send_phase`). Ids and filenames are
 * neutral placeholders.
 */

import type { ComfyWsMessage } from '../../src/api/types';

export const KREA_PROMPT = 'a1b2c3d4-0000-4000-8000-000000000001';
export const LTX_PROMPT = 'a1b2c3d4-0000-4000-8000-000000000002';

/** A KREA 2 text-to-image job: one KSampler (node 7), then the save (node 9). */
export const kreaJob: ComfyWsMessage[] = [
  { type: 'status', data: { status: { exec_info: { queue_remaining: 1 } }, sid: 'komfy-test' } },
  { type: 'execution_start', data: { prompt_id: KREA_PROMPT, timestamp: 1_765_000_000_000 } },
  { type: 'execution_cached', data: { nodes: ['1', '2', '3'], prompt_id: KREA_PROMPT, timestamp: 1_765_000_000_010 } },
  { type: 'executing', data: { node: '7', display_node: '7', prompt_id: KREA_PROMPT } },
  { type: 'progress', data: { value: 1, max: 8, prompt_id: KREA_PROMPT, node: '7' } },
  { type: 'progress', data: { value: 4, max: 8, prompt_id: KREA_PROMPT, node: '7' } },
  {
    type: 'progress_state',
    data: { prompt_id: KREA_PROMPT, nodes: { '7': { value: 4, max: 8, state: 'running', node_id: '7' } } },
  },
  { type: 'progress', data: { value: 8, max: 8, prompt_id: KREA_PROMPT, node: '7' } },
  { type: 'executing', data: { node: '9', display_node: '9', prompt_id: KREA_PROMPT } },
  {
    type: 'executed',
    data: {
      node: '9',
      display_node: '9',
      output: { images: [{ filename: 'krea2-text2img_00001_.png', subfolder: 'komfy', type: 'output' }] },
      prompt_id: KREA_PROMPT,
    },
  },
  { type: 'execution_success', data: { prompt_id: KREA_PROMPT, timestamp: 1_765_000_030_000 } },
  { type: 'executing', data: { node: null, prompt_id: KREA_PROMPT } },
  { type: 'status', data: { status: { exec_info: { queue_remaining: 0 } }, sid: 'komfy-test' } },
];

/** An LTX 2.5 render: one Komfy node (node 1) that reports its phases. */
export const ltxJob: ComfyWsMessage[] = [
  { type: 'execution_start', data: { prompt_id: LTX_PROMPT, timestamp: 1_765_000_100_000 } },
  { type: 'executing', data: { node: '1', display_node: '1', prompt_id: LTX_PROMPT } },
  { type: 'komfy.phase', data: { prompt_id: LTX_PROMPT, node: '1', phase: 'prepare' } },
  { type: 'komfy.phase', data: { prompt_id: LTX_PROMPT, node: '1', phase: 'loading' } },
  { type: 'komfy.phase', data: { prompt_id: LTX_PROMPT, node: '1', phase: 'encoding' } },
  { type: 'komfy.phase', data: { prompt_id: LTX_PROMPT, node: '1', phase: 'denoising', stage: 1, stages: 2 } },
  { type: 'progress', data: { value: 4, max: 8, prompt_id: LTX_PROMPT, node: '1' } },
  { type: 'progress', data: { value: 8, max: 8, prompt_id: LTX_PROMPT, node: '1' } },
  { type: 'komfy.phase', data: { prompt_id: LTX_PROMPT, node: '1', phase: 'denoising', stage: 2, stages: 2 } },
  { type: 'progress', data: { value: 3, max: 3, prompt_id: LTX_PROMPT, node: '1' } },
  { type: 'komfy.phase', data: { prompt_id: LTX_PROMPT, node: '1', phase: 'decoding' } },
  { type: 'komfy.phase', data: { prompt_id: LTX_PROMPT, node: '1', phase: 'saving' } },
  {
    type: 'executed',
    data: {
      node: '1',
      output: {
        images: [
          { filename: 'source.png', subfolder: '', type: 'input' },
          { filename: 'ltx25-i2v_00001.mp4', subfolder: 'komfy', type: 'output' },
        ],
      },
      prompt_id: LTX_PROMPT,
    },
  },
  { type: 'execution_success', data: { prompt_id: LTX_PROMPT, timestamp: 1_765_000_400_000 } },
];

export const failedJob: ComfyWsMessage[] = [
  { type: 'execution_start', data: { prompt_id: KREA_PROMPT, timestamp: 1 } },
  {
    type: 'execution_error',
    data: {
      prompt_id: KREA_PROMPT,
      node_id: '7',
      node_type: 'KSampler',
      executed: ['1'],
      exception_message: 'MPS backend out of memory',
      exception_type: 'RuntimeError',
      traceback: [],
    },
  },
];

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** A few bytes standing for an image: the parser never decodes it. */
export const IMAGE_BYTES = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];

/** Event 1 (PREVIEW_IMAGE): [event][format 1=JPEG 2=PNG][image]. */
export function previewFrame(format: 1 | 2 = 1, image = IMAGE_BYTES): ArrayBuffer {
  return new Uint8Array([...u32(1), ...u32(format), ...image]).buffer;
}

/** Event 4 (PREVIEW_IMAGE_WITH_METADATA): [event][meta length][JSON][image]. */
export function previewFrameWithMeta(meta: Record<string, unknown>, image = IMAGE_BYTES): ArrayBuffer {
  const json = Array.from(Buffer.from(JSON.stringify(meta), 'utf8'));
  return new Uint8Array([...u32(4), ...u32(json.length), ...json, ...image]).buffer;
}
