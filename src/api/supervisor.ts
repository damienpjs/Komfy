/**
 * Client for the Komfy supervisor (server/supervisor) — the standalone service
 * that turns ComfyUI on/off and streams its console. Separate from the ComfyUI
 * client (api/client.ts) because it answers on its own port even when ComfyUI
 * is down. See server/supervisor/README.md for the endpoints.
 */

import type { FailureKind } from './client';

const DEFAULT_TIMEOUT_MS = 6000;

/**
 * 'frozen': ComfyUI holds its port but has not answered for 20 s (a deadlocked
 * process). Only /restart or /stop clear it; /start answers 409.
 */
export type ComfyState = 'up' | 'down' | 'starting' | 'frozen';

export interface SupervisorHealth {
  supervisor: string;
  comfy: ComfyState;
  pid: number | null;
  since: number | null;
}

/** WS frames pushed by the supervisor (see index.js). */
export type SupervisorWsMessage =
  | { type: 'log'; line: string; at: number }
  | { type: 'state'; comfy: ComfyState; code?: number; at?: number };

/**
 * Why the supervisor refused, when it says so. 'data-missing': BASE_DIR or one
 * of its data folders is a symlink to nothing (a disk not mounted), so
 * /start and /restart answer 503 instead of booting a ComfyUI without the
 * nodes that need those folders (LoadAudio...).
 */
export type SupervisorRefusal = 'data-missing';

export class SupervisorError extends Error {
  public readonly kind: FailureKind;

  constructor(
    message: string,
    public readonly status?: number,
    kind?: FailureKind,
    public readonly reason?: SupervisorRefusal,
    /** With 'data-missing': the absent link targets. */
    public readonly missing: string[] = [],
  ) {
    super(message);
    this.name = 'SupervisorError';
    this.kind = kind ?? (status != null ? 'http' : 'network');
  }
}

/** Attention backend ComfyUI starts with (server/supervisor whitelist). */
export type AttentionMode = 'sdpa' | 'split';

/**
 * Default supervisor URL derived from the ComfyUI server URL: same host, port
 * + 1 (8188 → 8189, the supervisor's default). Used when the user leaves the
 * supervisor URL blank. Regex-based (RN's URL API is incomplete).
 */
export function deriveSupervisorUrl(serverUrl: string): string {
  const m = serverUrl.trim().match(/^(https?:\/\/[^/:\s]+)(?::(\d+))?/i);
  if (!m) return '';
  const host = m[1];
  const port = m[2] ? Number(m[2]) : 8188;
  return `${host}:${port + 1}`;
}

async function request<T>(
  baseUrl: string,
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      let reason: SupervisorRefusal | undefined;
      let missing: string[] = [];
      try {
        const body = (await res.json()) as { error?: string; reason?: string; missing?: unknown };
        if (body?.error) message = body.error;
        if (body?.reason === 'data-missing') {
          reason = body.reason;
          if (Array.isArray(body.missing)) missing = body.missing.filter((m): m is string => typeof m === 'string');
        }
      } catch {
        /* empty body */
      }
      throw new SupervisorError(message, res.status, undefined, reason, missing);
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  } catch (e) {
    if (e instanceof SupervisorError) throw e;
    // Network failure / timeout → the supervisor is unreachable.
    throw new SupervisorError(
      timedOut
        ? `No answer within ${Math.round(DEFAULT_TIMEOUT_MS / 1000)} s`
        : e instanceof Error
          ? e.message
          : String(e),
      undefined,
      timedOut ? 'timeout' : 'network',
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface SupervisorClient {
  baseUrl: string;
  /** GET /health — no token required (up/down is harmless). */
  health(): Promise<SupervisorHealth>;
  /**
   * POST /start: 409 (SupervisorError.status) when ComfyUI already runs.
   * `mode` picks the attention backend; omitted = the server's default.
   */
  start(mode?: AttentionMode): Promise<{ starting: boolean }>;
  /**
   * POST /restart: stop, wait for the port to free, start. Drops ComfyUI's
   * in-memory queue. A supervisor older than this route answers 404.
   */
  restart(mode?: AttentionMode): Promise<{ starting: boolean }>;
  /** POST /stop. */
  stop(): Promise<{ stopped: boolean }>;
  /** WebSocket URL for the live console (token in the query string). */
  wsUrl(): string;
}

function modeInit(mode?: AttentionMode): RequestInit {
  return mode
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      }
    : { method: 'POST' };
}

export function createSupervisor(baseUrl: string, token: string): SupervisorClient {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    baseUrl: base,
    health: () => request<SupervisorHealth>(base, '/health', token),
    start: (mode) =>
      request<{ starting: boolean }>(base, '/start', token, modeInit(mode)),
    restart: (mode) =>
      request<{ starting: boolean }>(base, '/restart', token, modeInit(mode)),
    stop: () =>
      request<{ stopped: boolean }>(base, '/stop', token, { method: 'POST' }),
    wsUrl: () =>
      `${base.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`,
  };
}
