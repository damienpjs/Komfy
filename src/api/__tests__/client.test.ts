import { ComfyApiError, createClient, failureKind, testConnection } from '../client';
import { hangingFetch, mockFetch } from '../../../test/fetch';

const BASE = 'http://100.64.0.1:8188';

afterEach(() => jest.useRealTimers());

describe('requests', () => {
  it('builds every GET route on a normalized base', async () => {
    const fetch = mockFetch(...Array.from({ length: 13 }, () => ({ body: {} })));
    const c = createClient(`${BASE}//`);
    expect(c.baseUrl).toBe(BASE);
    await c.getQueue();
    await c.getSystemStats();
    await c.getNodeInfo('ShowText|pysssss');
    await c.getHistory();
    await c.getHistory(20);
    await c.getHistoryItem('id 1');
    await c.listOutputFiles();
    await c.listLoras();
    await c.listFiles();
    await c.getVideoInfo('output/a b.mp4');
    await c.matchFrame('output/v.mp4', 'a.png [output]');
    await c.getVideoRecipe('output/v.mp4');
    await c.trashInfo();
    expect(fetch.mock.calls.map(([url]) => url.slice(BASE.length))).toEqual([
      '/queue',
      '/system_stats',
      '/object_info/ShowText%7Cpysssss',
      '/history',
      '/history?max_items=20',
      '/history/id%201',
      '/internal/files/output',
      '/models/loras',
      '/komfy/files',
      '/komfy/video-info?path=output%2Fa%20b.mp4',
      '/komfy/frame-match?video=output%2Fv.mp4&image=a.png%20%5Boutput%5D',
      '/komfy/recipe?path=output%2Fv.mp4',
      '/komfy/trash',
    ]);
  });

  it('posts JSON bodies', async () => {
    const fetch = mockFetch(...Array.from({ length: 12 }, () => ({ text: '' })));
    const c = createClient(BASE);
    await c.postPrompt({ '1': { class_type: 'X', inputs: {} } }, 'komfy-1');
    await c.interrupt();
    await c.interrupt('p1');
    await c.deleteQueueItems(['p1']);
    await c.clearQueue();
    await c.freeMemory();
    await c.deletePaths(['output/a.png']);
    await c.movePaths(['output/a.png'], 'input');
    await c.renamePath('output/a.png', 'b');
    await c.createDir('output/new');
    await c.emptyTrash();
    const bodies = fetch.mock.calls.map(([, init]) => [init?.method, init?.body]);
    expect(bodies).toEqual([
      ['POST', JSON.stringify({ prompt: { '1': { class_type: 'X', inputs: {} } }, client_id: 'komfy-1' })],
      ['POST', undefined],
      ['POST', JSON.stringify({ prompt_id: 'p1' })],
      ['POST', JSON.stringify({ delete: ['p1'] })],
      ['POST', JSON.stringify({ clear: true })],
      ['POST', JSON.stringify({ unload_models: true, free_memory: true })],
      ['POST', JSON.stringify({ paths: ['output/a.png'] })],
      ['POST', JSON.stringify({ paths: ['output/a.png'], dest: 'input' })],
      ['POST', JSON.stringify({ path: 'output/a.png', name: 'b' })],
      ['POST', JSON.stringify({ path: 'output/new' })],
      ['POST', JSON.stringify({})],
    ]);
    await createClient(BASE).emptyTrash('output');
    expect(fetch.mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify({ root: 'output' }));
    expect(String(fetch.mock.calls[5][0])).toBe(`${BASE}/free`);
  });

  it('returns parsed JSON, or undefined for an empty body', async () => {
    mockFetch({ body: { queue_running: [], queue_pending: [] } }, { text: '' });
    const c = createClient(BASE);
    expect(await c.getQueue()).toEqual({ queue_running: [], queue_pending: [] });
    expect(await c.interrupt()).toBeUndefined();
  });
});

describe('failures', () => {
  it('carries the ComfyUI error body of an HTTP error', async () => {
    const body = { error: { type: 'prompt_outputs_failed_validation', message: 'x' }, node_errors: {} };
    mockFetch({ status: 400, body });
    const err = (await createClient(BASE).postPrompt({}, 'c').catch((e) => e)) as ComfyApiError;
    expect(err).toBeInstanceOf(ComfyApiError);
    expect(err).toMatchObject({ status: 400, body, kind: 'http', message: 'HTTP 400 on /prompt' });
  });

  it('tolerates an error without a JSON body', async () => {
    mockFetch({ status: 503, text: 'Service Unavailable' });
    const err = await createClient(BASE).listFiles().catch((e) => e);
    expect(err).toMatchObject({ status: 503, body: undefined });
  });

  it('tells a refused connection from a timeout', async () => {
    mockFetch({ error: new TypeError('Network request failed') });
    const refused = await createClient(BASE).getQueue().catch((e) => e);
    expect(failureKind(refused)).toBe('network');

    jest.useFakeTimers();
    hangingFetch();
    const pending = createClient(BASE).getQueue().catch((e) => e);
    jest.advanceTimersByTime(8000);
    const timeout = await pending;
    expect(timeout).toMatchObject({ kind: 'timeout', message: 'No answer within 8 s on /queue' });
  });

  it('classifies foreign errors', () => {
    const abort = new Error('x');
    abort.name = 'AbortError';
    expect(failureKind(abort)).toBe('timeout');
    expect(failureKind('boom')).toBe('network');
    expect(new ComfyApiError('m', 500).kind).toBe('http');
  });

  it('wraps a non-Error rejection', async () => {
    global.fetch = jest.fn(() => Promise.reject('down')) as unknown as typeof fetch;
    expect(await createClient(BASE).getQueue().catch((e) => e.message)).toBe('down');
  });
});

describe('uploads', () => {
  it('uses the colour-converting route, falling back to the core one', async () => {
    const fetch = mockFetch({ status: 404 }, { body: { name: 'photo.jpg' } });
    const c = createClient(BASE);
    expect(await c.uploadImage('file:///photo.jpg', 'photo.jpg', 'sub')).toEqual({ name: 'photo.jpg' });
    expect(fetch.mock.calls.map(([url]) => url.slice(BASE.length))).toEqual(['/komfy/upload/image', '/upload/image']);
    const form = fetch.mock.calls[0][1]?.body as FormData;
    expect(form.get('subfolder')).toBe('sub');
  });

  it('reports a refused upload', async () => {
    mockFetch({ status: 413 });
    const err = await createClient(BASE).uploadImage('file:///a.png', 'a.png', '', 'image/png').catch((e) => e);
    expect(err).toMatchObject({ status: 413, message: 'HTTP 413 on /komfy/upload/image' });
  });

  it('infers the type from the name', async () => {
    const fetch = mockFetch({ body: { name: 'a.png' } });
    await createClient(BASE).uploadImage('file:///a.png', 'a.png');
    const form = fetch.mock.calls[0][1]?.body as FormData;
    expect(form.get('subfolder')).toBeNull();
  });
});

describe('URLs', () => {
  const c = createClient(BASE);
  it('builds the media and WebSocket URLs', () => {
    expect(c.viewUrl('a b.png')).toBe(`${BASE}/view?filename=a%20b.png&subfolder=&type=output`);
    expect(c.viewUrl('a.png', 'komfy', 'input', 12)).toBe(`${BASE}/view?filename=a.png&subfolder=komfy&type=input&v=12`);
    expect(c.frameUrl('output/v.mp4', 1.5)).toBe(`${BASE}/komfy/frame?path=output%2Fv.mp4&t=1.500000`);
    expect(c.frameUrl('output/v.mp4', 0, 3)).toMatch(/&v=3$/);
    expect(c.filmstripUrl('output/v.mp4', 8, 64)).toBe(`${BASE}/komfy/filmstrip?path=output%2Fv.mp4&count=8&height=64`);
    expect(c.filmstripUrl('output/v.mp4', 8, 64, 9)).toMatch(/&v=9$/);
    expect(c.thumbUrl('output/v.mp4', 128)).toBe(`${BASE}/komfy/thumb?path=output%2Fv.mp4&height=128`);
    expect(c.thumbUrl('output/v.mp4', 128, 5)).toMatch(/&v=5$/);
    expect(c.tileUrl('output/a b.png', 640)).toBe(`${BASE}/komfy/thumb?path=output%2Fa%20b.png&side=640&height=0`);
    expect(c.tileUrl('output/a.png', 640, 7)).toMatch(/&v=7$/);
    expect(c.wsUrl('komfy 1')).toBe('ws://100.64.0.1:8188/ws?clientId=komfy%201');
    expect(createClient('https://comfy.example.ts.net').wsUrl('c')).toBe('wss://comfy.example.ts.net/ws?clientId=c');
  });
});

describe('testConnection', () => {
  it('returns the ComfyUI version, or the error', async () => {
    mockFetch({ body: { system: { comfyui_version: '0.27.0' } } });
    expect(await testConnection(BASE)).toEqual({ ok: true, version: '0.27.0' });
    mockFetch({ status: 500 });
    expect(await testConnection(BASE)).toEqual({ ok: false, error: 'HTTP 500 on /system_stats' });
    global.fetch = jest.fn(() => {
      throw 'odd';
    }) as unknown as typeof fetch;
    expect(await testConnection(BASE)).toEqual({ ok: false, error: 'odd' });
  });
});
