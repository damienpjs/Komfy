import { createSupervisor, deriveSupervisorUrl, SupervisorError } from '../supervisor';
import { hangingFetch, mockFetch } from '../../../test/fetch';

const BASE = 'http://100.64.0.1:8189';

afterEach(() => jest.useRealTimers());

describe('deriveSupervisorUrl', () => {
  it('takes the ComfyUI host, port + 1', () => {
    expect(deriveSupervisorUrl('http://100.64.0.1:8188')).toBe('http://100.64.0.1:8189');
    expect(deriveSupervisorUrl(' http://my-mac/ ')).toBe('http://my-mac:8189');
    expect(deriveSupervisorUrl('https://host:9000/path')).toBe('https://host:9001');
    expect(deriveSupervisorUrl('not a url')).toBe('');
  });
});

describe('createSupervisor', () => {
  it('sends the bearer token and the attention mode', async () => {
    const fetch = mockFetch(
      { body: { supervisor: '1', comfy: 'up', pid: 42, since: 1 } },
      { body: { starting: true } },
      { body: { starting: true } },
      { body: { starting: true } },
      { body: { stopped: true } },
    );
    const s = createSupervisor(`${BASE}/`, 'secret');
    expect((await s.health()).comfy).toBe('up');
    await s.start('split');
    await s.start();
    await s.restart('sdpa');
    await s.stop();
    const calls = fetch.mock.calls.map(([url, init]) => [url.slice(BASE.length), init?.body, (init?.headers as Record<string, string>).Authorization]);
    expect(calls).toEqual([
      ['/health', undefined, 'Bearer secret'],
      ['/start', JSON.stringify({ mode: 'split' }), 'Bearer secret'],
      ['/start', undefined, 'Bearer secret'],
      ['/restart', JSON.stringify({ mode: 'sdpa' }), 'Bearer secret'],
      ['/stop', undefined, 'Bearer secret'],
    ]);
    expect(s.wsUrl()).toBe('ws://100.64.0.1:8189/ws?token=secret');
  });

  it('omits the header without a token and reads empty bodies', async () => {
    const fetch = mockFetch({ text: '' });
    expect(await createSupervisor(BASE, '').stop()).toBeUndefined();
    expect(fetch.mock.calls[0][1]?.headers).toEqual({});
  });

  it('surfaces the server error message, or the status', async () => {
    mockFetch({ status: 409, body: { error: 'ComfyUI is already running' } });
    const busy = await createSupervisor(BASE, 't').start().catch((e) => e);
    expect(busy).toBeInstanceOf(SupervisorError);
    expect(busy).toMatchObject({ status: 409, kind: 'http', message: 'ComfyUI is already running' });
    mockFetch({ status: 401, text: '' });
    expect(await createSupervisor(BASE, 't').stop().catch((e) => e.message)).toBe('HTTP 401');
  });

  it('reads why the supervisor refused to start', async () => {
    mockFetch({
      status: 503,
      body: { error: 'data folders point to nothing', reason: 'data-missing', missing: ['/Volumes/ComfyUI/input', 7] },
    });
    expect(await createSupervisor(BASE, 't').restart().catch((e) => e)).toMatchObject({
      status: 503,
      reason: 'data-missing',
      missing: ['/Volumes/ComfyUI/input'],
      message: 'data folders point to nothing',
    });
    mockFetch({ status: 500, body: { error: 'boom', reason: 'other', missing: ['/x'] } });
    expect(await createSupervisor(BASE, 't').start().catch((e) => e)).toMatchObject({ reason: undefined, missing: [] });
  });

  it('tells an unreachable supervisor from a timeout', async () => {
    mockFetch({ error: new TypeError('Network request failed') });
    expect(await createSupervisor(BASE, 't').health().catch((e) => e)).toMatchObject({ kind: 'network', message: 'Network request failed' });
    global.fetch = jest.fn(() => Promise.reject('down')) as unknown as typeof fetch;
    expect(await createSupervisor(BASE, 't').health().catch((e) => e.message)).toBe('down');

    jest.useFakeTimers();
    hangingFetch();
    const pending = createSupervisor(BASE, 't').health().catch((e) => e);
    jest.advanceTimersByTime(6000);
    expect(await pending).toMatchObject({ kind: 'timeout', message: 'No answer within 6 s' });
  });
});
