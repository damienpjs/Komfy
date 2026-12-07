/** A scripted `fetch`: each call answers the next queued response. */

export interface Reply {
  status?: number;
  body?: unknown;
  /** Raw text, for empty or malformed bodies. */
  text?: string;
  /** Reject instead of answering (network failure). */
  error?: Error;
}

export function mockFetch(...replies: Reply[]) {
  const fn = jest.fn(async (_url: string, init?: RequestInit) => {
    const reply = replies.shift() ?? { status: 200, text: '' };
    if (reply.error) throw reply.error;
    if (init?.signal?.aborted) throw new Error('aborted');
    const status = reply.status ?? 200;
    const text = reply.text ?? (reply.body === undefined ? '' : JSON.stringify(reply.body));
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      json: async () => JSON.parse(text),
    } as Response;
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

/** A fetch that never answers until its signal aborts. */
export function hangingFetch() {
  global.fetch = jest.fn(
    (_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new TypeError('Network request failed')));
      }),
  ) as unknown as typeof fetch;
}
