/** clipFrame.ts: the frame a form hands over, and the fields it reads. */

import { getWorkflow, workflows } from '..';
import type { HistoryResponse } from '../../api/types';
import { clipFrameGraph, waitForClipFrame } from '../clipFrame';
import { danglingLinks } from '../../../test/graph';

it('saves the frame of the clip at the start, in the chosen folder', () => {
  const graph = clipFrameGraph('takes/a.mp4 [output]', 1.5, 'komfy/tests');
  expect(danglingLinks(graph)).toEqual([]);
  expect(graph['1'].inputs.file).toBe('takes/a.mp4 [output]');
  expect(graph['2'].inputs.start).toBe(1.5);
  expect(graph['3'].inputs.filename_prefix).toBe('komfy/tests/clip-frame');
  expect(clipFrameGraph('a.mp4', 0, '')['3'].inputs.filename_prefix).toBe('clip-frame');
});

it('reads the frame rate the genjutsu render uses', () => {
  const source = Object.values(getWorkflow('genjutsu')!.graph).find((n) => n.class_type === 'KomfyGenjutsuSource')!;
  expect(clipFrameGraph('a.mp4', 0, '')['2'].inputs.frame_rate).toBe(source.inputs.frame_rate);
});

it('points at fields of the form', () => {
  for (const m of workflows) {
    for (const f of m.fields) {
      if (f.kind !== 'image' || !f.sourceFrame) continue;
      const kind = (key: string) => m.fields.find((x) => x.key === key)?.kind;
      expect([kind(f.sourceFrame.video), kind(f.sourceFrame.start)]).toEqual(['video', 'number']);
    }
  }
});

describe('waitForClipFrame', () => {
  const image = { filename: 'clip-frame_00001_.png', subfolder: 'komfy', type: 'output' };
  const entry = (outputs: object, messages: unknown[] = []) =>
    ({ p: { status: { status_str: 'error', completed: false, messages }, outputs } }) as unknown as HistoryResponse;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('waits for the job, then returns the saved image, not the source clip', async () => {
    const getHistoryItem = jest
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(entry({ '1': { images: [{ filename: 'a.mov' }] }, '3': { images: [image] } }));
    const found = waitForClipFrame({ getHistoryItem }, 'p');
    await jest.advanceTimersByTimeAsync(1000);
    expect(await found).toEqual(image);
    expect(getHistoryItem).toHaveBeenCalledTimes(2);
  });

  it('reports why the server failed', async () => {
    const failed = entry({}, [['execution_error', { exception_message: 'The clip has no image at 9 s\n' }]]);
    await expect(waitForClipFrame({ getHistoryItem: async () => failed }, 'p')).rejects.toThrow(
      /^The clip has no image at 9 s$/,
    );
  });

  it('gives up when the job stays queued', async () => {
    const found = waitForClipFrame({ getHistoryItem: async () => ({}) }, 'p');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(await found).toBeNull();
  });
});
