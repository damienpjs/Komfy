/** useComfyWs fed with the WS traffic of real jobs (test/fixtures/ws.ts). */

import { act, renderHook } from '@testing-library/react-native';
import { useComfyWs } from '../ws';
import { queryClient } from '../queryClient';
import { notifyJobDone, notifyJobFailed } from '../../notifications';
import { useConnection } from '../../store/connection';
import { useExecution } from '../../store/execution';
import { useGeneratedPrompts } from '../../store/generatedPrompts';
import { useSettings } from '../../store/settings';
import { FakeWebSocket, installFakeWebSocket } from '../../../test/websocket';
import { failedJob, KREA_PROMPT, kreaJob, LTX_PROMPT, ltxJob, previewFrame } from '../../../test/fixtures/ws';

jest.mock('../../notifications', () => ({
  notifyJobDone: jest.fn(() => Promise.resolve()),
  notifyJobFailed: jest.fn(() => Promise.resolve()),
}));

const initialExecution = useExecution.getState();

beforeEach(() => {
  jest.useFakeTimers();
  installFakeWebSocket();
  jest.clearAllMocks();
  useExecution.setState(initialExecution, true);
  useConnection.setState({ wsConnected: false, queueRemaining: null, wsLog: [] });
  useSettings.setState({ serverUrl: 'http://100.64.0.1:8188', clientId: 'komfy-test', previewsEnabled: true, hydrated: true });
});

afterEach(() => jest.useRealTimers());

function connect(onMessage?: jest.Mock) {
  const hook = renderHook(() => useComfyWs(onMessage));
  const ws = FakeWebSocket.last;
  act(() => ws.open());
  return { ...hook, ws };
}

it('waits for the settings and a server URL', () => {
  useSettings.setState({ hydrated: false });
  renderHook(() => useComfyWs());
  expect(FakeWebSocket.instances).toHaveLength(0);
});

it('connects to the server and declares preview metadata first', () => {
  const { ws } = connect();
  expect(ws.url).toBe('ws://100.64.0.1:8188/ws?clientId=komfy-test');
  expect(ws.binaryType).toBe('arraybuffer');
  expect(JSON.parse(ws.sent[0])).toEqual({ type: 'feature_flags', data: { supports_preview_metadata: true } });
  expect(useConnection.getState().wsConnected).toBe(true);
});

it('follows a KREA job, refreshes the queue and the gallery, notifies its files', () => {
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  const onMessage = jest.fn();
  const { ws } = connect(onMessage);
  const seen: (string | null)[] = [];
  for (const msg of kreaJob) {
    act(() => ws.receive(msg));
    seen.push(useExecution.getState().promptId);
  }
  expect(seen.slice(1, 4)).toEqual([KREA_PROMPT, KREA_PROMPT, KREA_PROMPT]);
  expect(useExecution.getState().promptId).toBeNull();
  expect(useConnection.getState().queueRemaining).toBe(0);
  expect(notifyJobDone).toHaveBeenCalledWith(['krea2-text2img_00001_.png']);
  const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: string[] }).queryKey[0]);
  expect(new Set(keys)).toEqual(new Set(['queue', 'files', 'history', 'outputFiles']));
  expect(onMessage).toHaveBeenCalledTimes(kreaJob.length);
  expect(useConnection.getState().wsLog[0]).toMatchObject({ type: 'status', summary: 'queue_remaining=0' });
  expect(useConnection.getState().wsLog.map((l) => l.summary)).toContain('4/8 (node 7)');
});

it('follows the phases of an LTX render and leaves its input out of the notification', () => {
  const { ws } = connect();
  const phases: (string | undefined)[] = [];
  for (const msg of ltxJob) {
    act(() => ws.receive(msg));
    phases.push(useExecution.getState().phase?.name);
  }
  expect(phases).toEqual([
    undefined, undefined, 'prepare', 'loading', 'encoding', 'denoising', 'denoising', 'denoising',
    'denoising', 'denoising', 'decoding', 'saving', 'saving', undefined,
  ]);
  expect(notifyJobDone).toHaveBeenCalledWith(['ltx25-i2v_00001.mp4']);
  expect(useConnection.getState().wsLog.map((l) => l.summary)).toContain('denoising 2/2 (node 1)');
});

it('reports a failed job', () => {
  const { ws } = connect();
  failedJob.forEach((msg) => act(() => ws.receive(msg)));
  expect(notifyJobFailed).toHaveBeenCalledWith('KSampler', 'MPS backend out of memory');
  expect(useExecution.getState().lastError).toMatchObject({ promptId: KREA_PROMPT, nodeType: 'KSampler' });
});

it('banks the text of a prompt workflow as soon as it is produced', () => {
  const resolve = jest.fn();
  useGeneratedPrompts.setState({ resolve });
  const { ws } = connect();
  act(() => ws.receive({ type: 'executed', data: { node: '5', output: { text: ['a cat', ' on a mat '] }, prompt_id: LTX_PROMPT } }));
  act(() => ws.receive({ type: 'executed', data: { node: '6', output: null, prompt_id: LTX_PROMPT } }));
  act(() => ws.receive({ type: 'executed', data: { node: '7', output: { text: [' '] }, prompt_id: LTX_PROMPT } }));
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledWith(LTX_PROMPT, 'a cat\n on a mat');
});

it('ignores unknown types and malformed frames, and shows previews', () => {
  const { ws } = connect();
  act(() => ws.receive({ type: 'crystools.monitor', data: {} }));
  act(() => ws.receive('{not json'));
  expect(useConnection.getState().wsLog).toHaveLength(0);
  act(() => ws.receive(previewFrame()));
  expect(useExecution.getState().preview?.dataUri).toMatch(/^data:image\/jpeg;base64,/);
  act(() => ws.receive(new Uint8Array([0, 0, 0, 9, 0, 0, 0, 0]).buffer));
  expect(useExecution.getState().previewHistory).toHaveLength(1);
});

it('neither asks for nor shows previews when they are off', () => {
  useSettings.setState({ previewsEnabled: false });
  const { ws } = connect();
  expect(ws.sent).toEqual([]);
  act(() => ws.receive(previewFrame()));
  expect(useExecution.getState().preview).toBeNull();
});

it('reconnects with a growing delay, and stops once unmounted', () => {
  const { ws, unmount } = connect();
  act(() => ws.drop());
  expect(useConnection.getState().wsConnected).toBe(false);
  act(() => jest.advanceTimersByTime(999));
  expect(FakeWebSocket.instances).toHaveLength(1);
  act(() => jest.advanceTimersByTime(1));
  expect(FakeWebSocket.instances).toHaveLength(2);
  act(() => FakeWebSocket.last.drop());
  act(() => jest.advanceTimersByTime(1999));
  expect(FakeWebSocket.instances).toHaveLength(2);
  act(() => jest.advanceTimersByTime(1));
  expect(FakeWebSocket.instances).toHaveLength(3);
  act(() => FakeWebSocket.last.open());
  act(() => FakeWebSocket.last.drop());
  unmount();
  act(() => jest.advanceTimersByTime(60_000));
  expect(FakeWebSocket.instances).toHaveLength(3);
  expect(FakeWebSocket.last.closed).toBe(true);
});

it('summarizes every message type for the console', () => {
  const { ws } = connect();
  act(() => ws.receive({ type: 'progress_state', data: { prompt_id: 'p', nodes: { '3': { value: 1, max: 2, state: 'finished', node_id: '3' } } } }));
  act(() => ws.receive({ type: 'executed', data: { node: '4', output: {}, prompt_id: 'p' } }));
  act(() => ws.receive({ type: 'komfy.phase', data: { prompt_id: 'p', node: '1', phase: 'loading' } }));
  act(() => ws.receive({ type: 'executing', data: { node: null, prompt_id: 'abcdefghij' } }));
  expect(useConnection.getState().wsLog.map((l) => l.summary)).toEqual([
    'prompt=abcdefgh finished',
    'loading (node 1)',
    'node=4',
    '1 node(s)',
  ]);
});
