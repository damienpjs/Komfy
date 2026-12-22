/**
 * The image a clip starts from, saved on the server to be edited by hand and
 * handed back as the first frame (cf. ImageField.sourceFrame). KomfyClipFrame
 * reads it the way KomfyGenjutsuSource does, so it is the very same frame.
 */

import type { ComfyClient } from '../api/client';
import type { ImageRef, PromptGraph } from '../api/types';

const SAVE_NODE = '3';
const POLL_MS = 1000;
/** Extraction takes a few seconds: past this, another job is ahead of it. */
const MAX_POLLS = 60;

export function clipFrameGraph(video: string, start: number, outputDir: string): PromptGraph {
  return {
    '1': { class_type: 'LoadVideo', inputs: { file: video }, _meta: { title: 'Source clip' } },
    '2': {
      class_type: 'KomfyClipFrame',
      inputs: { video: ['1', 0], start, frame_rate: 24 },
      _meta: { title: 'Frame of a clip · Komfy' },
    },
    [SAVE_NODE]: {
      class_type: 'SaveImage',
      inputs: {
        images: ['2', 0],
        filename_prefix: outputDir === '' ? 'clip-frame' : `${outputDir}/clip-frame`,
      },
      _meta: { title: 'Save the frame' },
    },
  };
}

/** The saved image once the job is done, null when it is still queued behind others. */
export async function waitForClipFrame(
  client: Pick<ComfyClient, 'getHistoryItem'>,
  promptId: string,
): Promise<ImageRef | null> {
  for (let i = 0; i < MAX_POLLS; i++) {
    const entry = (await client.getHistoryItem(promptId))[promptId];
    if (entry) {
      const image = entry.outputs[SAVE_NODE]?.images?.[0];
      if (image) return image;
      const error = (entry.status.messages as [string, { exception_message?: string }][]).find(
        ([type]) => type === 'execution_error',
      );
      throw new Error(error?.[1].exception_message?.trim() || entry.status.status_str);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return null;
}
