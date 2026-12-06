/** The execution store replaying real job traffic (test/fixtures/ws.ts). */

import { useExecution } from '../execution';
import { failedJob, KREA_PROMPT, kreaJob, LTX_PROMPT, ltxJob } from '../../../test/fixtures/ws';
import type { ComfyWsMessage } from '../../api/types';

const initial = useExecution.getState();
beforeEach(() => useExecution.setState(initial, true));

const apply = (msgs: ComfyWsMessage[]) => msgs.forEach((m) => useExecution.getState().applyWsMessage(m));
const state = () => useExecution.getState();

it('tracks a KSampler job step by step, then clears on success', () => {
  apply(kreaJob.slice(0, 6));
  expect(state()).toMatchObject({ promptId: KREA_PROMPT, node: '7', value: 4, max: 8, phase: null });
  expect(state().startedAt).not.toBeNull();
  apply(kreaJob.slice(6));
  expect(state()).toMatchObject({ promptId: null, node: null, value: 0, max: 0, startedAt: null });
});

it('drops the previous bar when an LTX phase starts, and keeps the phase through its own progress', () => {
  apply(ltxJob.slice(0, 7));
  expect(state()).toMatchObject({ value: 4, max: 8, phase: { node: '1', name: 'denoising', stage: 1, stages: 2 } });
  apply(ltxJob.slice(7, 9));
  expect(state()).toMatchObject({ value: 0, max: 0, phase: { stage: 2 } });
  apply(ltxJob.slice(9, 11));
  expect(state()).toMatchObject({ value: 0, max: 0, phase: { name: 'decoding' } });
  expect(state().promptId).toBe(LTX_PROMPT);
});

it('forgets a phase once another node runs', () => {
  apply(ltxJob.slice(0, 3));
  state().applyWsMessage({ type: 'executing', data: { node: '2', prompt_id: LTX_PROMPT } });
  expect(state().phase).toBeNull();
  apply(ltxJob.slice(2, 3));
  state().applyWsMessage({ type: 'progress', data: { value: 1, max: 2, node: '3', prompt_id: LTX_PROMPT } });
  expect(state().phase).toBeNull();
});

it('records the error of a failed job', () => {
  apply(failedJob);
  expect(state()).toMatchObject({ promptId: null, lastError: { promptId: KREA_PROMPT, nodeType: 'KSampler', message: 'MPS backend out of memory' } });
  state().clearError();
  expect(state().lastError).toBeNull();
});

it('keeps the last 150 previews of the job, purged when the next one starts', () => {
  for (let i = 0; i < 160; i++) state().setPreview({ dataUri: `data:${i}` });
  expect(state().previewHistory).toHaveLength(150);
  expect(state().previewHistory[0].dataUri).toBe('data:10');
  expect(state().preview?.dataUri).toBe('data:159');
  apply(kreaJob.slice(-2)); // success keeps the timeline for the viewer
  expect(state().previewHistory).toHaveLength(150);
  apply(kreaJob.slice(1, 2));
  expect(state().previewHistory).toHaveLength(0);
  state().setPreview({ dataUri: 'x' });
  state().clearPreviewHistory();
  expect(state().previewHistory).toEqual([]);
});

it('ignores messages that do not change the job', () => {
  const before = state();
  apply([kreaJob[0], kreaJob[2], kreaJob[6]]);
  expect(state()).toEqual(before);
});
