/**
 * Typed HTTP client for the ComfyUI API.
 * Endpoints and formats validated against the real server — see
 * docs/api-notes.md.
 */

import type {
  HistoryResponse,
  NodeInfoResponse,
  PromptErrorResponse,
  PromptGraph,
  PromptResponse,
  QueueResponse,
  SystemStats,
} from './types';

const DEFAULT_TIMEOUT_MS = 8000;

/**
 * How a request failed, for the offline diagnostic:
 * - `timeout`: no answer in time. Over Tailscale it means the packets never
 *   reach the machine (dead tunnel, machine asleep or off).
 * - `network`: refused or failed fast. The host answered, nothing listens on
 *   the port (service stopped), or the URL is wrong.
 * - `http`: the server answered with an error status.
 */
export type FailureKind = 'timeout' | 'network' | 'http';

/** Network/HTTP error enriched with the ComfyUI error body when present. */
export class ComfyApiError extends Error {
  public readonly kind: FailureKind;

  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: PromptErrorResponse | unknown,
    kind?: FailureKind,
  ) {
    super(message);
    this.name = 'ComfyApiError';
    this.kind = kind ?? (status != null ? 'http' : 'network');
  }
}

/** Kind of any error thrown by a fetch-based client (ours or a raw fetch). */
export function failureKind(e: unknown): FailureKind {
  if (e instanceof ComfyApiError) return e.kind;
  if (e instanceof Error && e.name === 'AbortError') return 'timeout';
  return 'network';
}

async function request<T>(
  baseUrl: string,
  path: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch (e) {
      // RN reports an abort as a TypeError on some versions: the flag, not
      // the error name, says whether our timer fired.
      if (timedOut) {
        throw new ComfyApiError(
          `No answer within ${Math.round(timeoutMs / 1000)} s on ${path}`,
          undefined,
          undefined,
          'timeout',
        );
      }
      throw new ComfyApiError(
        e instanceof Error ? e.message : String(e),
        undefined,
        undefined,
        'network',
      );
    }
    if (!res.ok) {
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      throw new ComfyApiError(`HTTP ${res.status} on ${path}`, res.status, body);
    }
    // /interrupt and POST /queue answer 200 with an empty body.
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface ComfyClient {
  baseUrl: string;
  getQueue(): Promise<QueueResponse>;
  getSystemStats(): Promise<SystemStats>;
  /**
   * Schema of a single node type — `{}` when the type is unknown to the
   * server (missing custom node). The full /object_info (all ~3400 types)
   * weighs several MB: never fetch it on mobile, per-node responses are
   * 0.5–4 KB (cf. api-notes).
   */
  getNodeInfo(classType: string): Promise<NodeInfoResponse>;
  getHistory(maxItems?: number): Promise<HistoryResponse>;
  /** History entry of a specific job ({} until it is finished). */
  getHistoryItem(promptId: string): Promise<HistoryResponse>;
  /** Flat listing of the output folder: ["<name> [<type>]", …]. Also used as the "volume mounted" probe. */
  listOutputFiles(): Promise<string[]>;
  /**
   * API graph stored in a video's `prompt` tag (komfy-listing GET
   * /komfy/recipe, `path` prefixed by its root): read on the server, so a
   * video remixes without being downloaded, even after a restart wiped
   * /history. 404 when the extension is older than the route.
   */
  getVideoRecipe(path: string): Promise<{ prompt: PromptGraph | null }>;
  /** Installed LoRAs, paths relative to the loras folder (with subfolders). */
  listLoras(): Promise<string[]>;
  /**
   * Recursive listing of the image roots (output + input) via the
   * komfy-listing extension (404 if absent). Every `path` is prefixed by
   * its root: `output/…` or `input/…`. `dir: true` marks an empty folder
   * (shown despite having no files); the bare root names are always emitted.
   * Files also carry `size` (bytes) and `ctime` (creation date, epoch s) —
   * optional: an older extension does not emit them yet.
   */
  listFiles(): Promise<
    { path: string; mtime: number; size?: number; ctime?: number; dir?: boolean }[]
  >;
  /**
   * "Deletes" files/folders (moved to <root>/.komfy-trash by the
   * komfy-listing extension — recoverable from the server). Paths are prefixed
   * by their root (`output/…`, `input/…`).
   */
  deletePaths(
    paths: string[],
  ): Promise<{ moved: string[]; errors: Record<string, string> }>;
  /**
   * Moves prefixed files/folders into `dest` (a prefixed folder, e.g.
   * `output/sub` or just `input`). Source and destination roots may differ
   * (input ↔ output). komfy-listing extension (404/405 if absent).
   */
  movePaths(
    paths: string[],
    dest: string,
  ): Promise<{ moved: string[]; errors: Record<string, string> }>;
  /**
   * Renames a prefixed file/folder in place: `name` replaces its last
   * segment (never a path), a folder's contents follow, a file keeps its
   * extension. Refusals carry `{error, code}` in the ComfyApiError body:
   * 409 `exists`, 400 `invalid_name` | `extension` | `not_found` |
   * `invalid_path`. komfy-listing extension (404/405 if absent).
   */
  renamePath(path: string, name: string): Promise<{ renamed: string }>;
  /** Creates a folder from a prefixed path (`output/sub`, `input/sub`). */
  createDir(path: string): Promise<{ created: string }>;
  /** Per-root trash contents ({count, bytes}) for the "empty trash" screen. */
  trashInfo(): Promise<Record<string, { count: number; bytes: number }>>;
  /**
   * Permanently empties the trash (all roots, or a single `root`). Returns
   * the freed {count, bytes} per root. Irreversible.
   */
  emptyTrash(
    root?: string,
  ): Promise<{ freed: Record<string, { count: number; bytes: number }> }>;
  postPrompt(prompt: PromptGraph, clientId: string): Promise<PromptResponse>;
  /**
   * Interrupts the running job; with `promptId`, only if that job is the one
   * running (a no-op otherwise, so it never stops someone else's render).
   */
  interrupt(promptId?: string): Promise<void>;
  deleteQueueItems(promptIds: string[]): Promise<void>;
  clearQueue(): Promise<void>;
  /**
   * POST /free {unload_models, free_memory}: ComfyUI unloads every model and
   * drops its node cache once the running job ends (flags read between two
   * jobs, cf. main.py prompt_worker). Sent when the next job runs on another
   * engine, so the previous engine's weights are gone before it loads.
   */
  freeMemory(): Promise<void>;
  /**
   * Uploads a local image (phone URI) to ComfyUI's input folder, optionally
   * into `subfolder` (relative to input/, '' = root). Returns the
   * server-side filename (for LoadImage / the gallery's input root).
   * The same route takes any file (a voice for LoadAudio, a video): pass its
   * `mimeType`, otherwise PNG/JPEG is inferred from the name.
   */
  uploadImage(
    uri: string,
    name: string,
    subfolder?: string,
    mimeType?: string,
  ): Promise<{ name: string }>;
  /**
   * Display URL of an image (GET /view). `version` (usually the mtime) is
   * appended as a query param to bust expo-image's disk cache when a file
   * with the same name is regenerated (cf. SaveImage counter reuse after a
   * deletion → the unversioned URL would serve stale bytes).
   */
  viewUrl(
    filename: string,
    subfolder?: string,
    type?: string,
    version?: number | string,
  ): string;
  /**
   * Lossless PNG of the frame a player shows at `seconds` in a video
   * (komfy-listing GET /komfy/frame, `path` prefixed by its root): decoded
   * on the server from the file itself, at its native size, never stored
   * there. 404 when the extension is older than the route.
   */
  frameUrl(path: string, seconds: number, version?: number): string;
  /**
   * `count` frames of a clip side by side in one JPEG, `height` px high
   * (komfy-listing GET /komfy/filmstrip): the keyframe timeline's background.
   */
  filmstripUrl(path: string, count: number, height: number, version?: number): string;
  /**
   * A clip's first frame as a small JPEG, `height` px high (komfy-listing
   * GET /komfy/thumb): the video tiles of the gallery and the video picker.
   * `version` (the mtime) busts expo-image's disk cache like viewUrl's.
   */
  thumbUrl(path: string, height: number, version?: number): string;
  /**
   * A still image (or a clip's first frame) as a small JPEG, `side` px on its
   * short side, never upscaled (komfy-listing GET /komfy/thumb): the image
   * tiles of the gallery and the pickers, instead of the full PNG.
   */
  tileUrl(path: string, side: number, version?: number): string;
  /**
   * Exact decoded frame count, frame rate and size of a clip (GET
   * /komfy/video-info): what the viewer's frame numbers refer to.
   */
  getVideoInfo(path: string): Promise<VideoInfo>;
  /**
   * Where a picture taken from a clip (then retouched) sits in it (GET
   * /komfy/frame-match). `image` is a form image value: an input-folder name
   * or an annotated output (`sub/a.png [output]`).
   */
  matchFrame(video: string, image: string): Promise<FrameMatch>;
  /** Real-time WebSocket URL. */
  wsUrl(clientId: string): string;
}

/** A clip as decoded on the server (GET /komfy/video-info). */
export interface VideoInfo {
  frames: number;
  fps: number | null;
  width: number;
  height: number;
  /** File mtime (epoch s): versions the clip's frame URLs. */
  mtime?: number;
}

/** GET /komfy/frame-match: the best frame and how sure the match is. */
export interface FrameMatch {
  frame: number;
  /** Mean gray-level difference, 0..1 (0 = identical frame). */
  distance: number;
  /** Best distance away from the match: close to `distance` = ambiguous. */
  runnerUp: number | null;
  frames: number;
  fps: number | null;
}

export function createClient(baseUrl: string): ComfyClient {
  // Normalize: no trailing slash.
  const base = baseUrl.replace(/\/+$/, '');
  return {
    baseUrl: base,

    getQueue: () => request<QueueResponse>(base, '/queue'),

    getSystemStats: () => request<SystemStats>(base, '/system_stats'),

    // encodeURIComponent: some class_types contain '|' (ShowText|pysssss).
    getNodeInfo: (classType) =>
      request<NodeInfoResponse>(
        base,
        `/object_info/${encodeURIComponent(classType)}`,
      ),

    getHistory: (maxItems) =>
      request<HistoryResponse>(
        base,
        maxItems != null ? `/history?max_items=${maxItems}` : '/history',
      ),

    getHistoryItem: (promptId) =>
      request<HistoryResponse>(
        base,
        `/history/${encodeURIComponent(promptId)}`,
      ),

    // ⚠️ The path is /internal/files/output, NOT /internal/files?directory=output.
    listOutputFiles: () => request<string[]>(base, '/internal/files/output'),

    listLoras: () => request<string[]>(base, '/models/loras'),

    // Routes of the komfy-listing server extension (server/komfy-listing).
    // 404 = extension not installed / too old (history fallback on the
    // gallery side), 503 = output volume not mounted.
    listFiles: () =>
      request<{ path: string; mtime: number; dir?: boolean }[]>(
        base,
        '/komfy/files',
      ),

    getVideoInfo: (path) =>
      request<VideoInfo>(base, `/komfy/video-info?path=${encodeURIComponent(path)}`),

    matchFrame: (video, image) =>
      request<FrameMatch>(
        base,
        `/komfy/frame-match?video=${encodeURIComponent(video)}&image=${encodeURIComponent(image)}`,
      ),

    getVideoRecipe: (path) =>
      request<{ prompt: PromptGraph | null }>(
        base,
        `/komfy/recipe?path=${encodeURIComponent(path)}`,
      ),

    deletePaths: (paths) =>
      request<{ moved: string[]; errors: Record<string, string> }>(
        base,
        '/komfy/delete',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths }),
        },
      ),

    movePaths: (paths, dest) =>
      request<{ moved: string[]; errors: Record<string, string> }>(
        base,
        '/komfy/move',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths, dest }),
        },
      ),

    renamePath: (path, name) =>
      request<{ renamed: string }>(base, '/komfy/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, name }),
      }),

    createDir: (path) =>
      request<{ created: string }>(base, '/komfy/mkdir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      }),

    trashInfo: () =>
      request<Record<string, { count: number; bytes: number }>>(
        base,
        '/komfy/trash',
      ),

    emptyTrash: (root) =>
      request<{ freed: Record<string, { count: number; bytes: number }> }>(
        base,
        '/komfy/trash/empty',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(root ? { root } : {}),
        },
      ),

    postPrompt: (prompt, clientId) =>
      request<PromptResponse>(base, '/prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, client_id: clientId }),
      }),

    interrupt: (promptId) =>
      request<void>(base, '/interrupt', {
        method: 'POST',
        ...(promptId
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ prompt_id: promptId }),
            }
          : {}),
      }),

    deleteQueueItems: (promptIds) =>
      request<void>(base, '/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delete: promptIds }),
      }),

    clearQueue: () =>
      request<void>(base, '/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      }),

    freeMemory: () =>
      request<void>(base, '/free', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unload_models: true, free_memory: true }),
      }),

    uploadImage: async (uri, name, subfolder = '', mimeType) => {
      const post = (path: string) => {
        const form = new FormData();
        // React Native file object (local phone uri).
        form.append('image', {
          uri,
          name,
          type:
            mimeType ??
            (name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'),
        } as unknown as Blob);
        form.append('type', 'input');
        if (subfolder !== '') form.append('subfolder', subfolder);
        return fetch(`${base}${path}`, { method: 'POST', body: form });
      };
      // The komfy-listing route converts wide-gamut photos (iPhone Display
      // P3) to sRGB: LoadImage ignores ICC profiles, so they would otherwise
      // come back desaturated. 404/405 = extension missing or not reloaded
      // yet: fall back to the core upload (colours unconverted).
      let path = '/komfy/upload/image';
      let res = await post(path);
      if (res.status === 404 || res.status === 405) {
        path = '/upload/image';
        res = await post(path);
      }
      if (!res.ok) {
        throw new ComfyApiError(`HTTP ${res.status} on ${path}`, res.status);
      }
      return (await res.json()) as { name: string };
    },

    viewUrl: (filename, subfolder = '', type = 'output', version) =>
      `${base}/view?filename=${encodeURIComponent(filename)}&subfolder=${encodeURIComponent(subfolder)}&type=${encodeURIComponent(type)}` +
      (version != null ? `&v=${encodeURIComponent(String(version))}` : ''),

    frameUrl: (path, seconds, version) =>
      `${base}/komfy/frame?path=${encodeURIComponent(path)}&t=${seconds.toFixed(6)}` +
      (version != null ? `&v=${version}` : ''),

    filmstripUrl: (path, count, height, version) =>
      `${base}/komfy/filmstrip?path=${encodeURIComponent(path)}&count=${count}&height=${height}` +
      (version != null ? `&v=${version}` : ''),

    thumbUrl: (path, height, version) =>
      `${base}/komfy/thumb?path=${encodeURIComponent(path)}&height=${height}` +
      (version != null ? `&v=${version}` : ''),

    // `height=0`: a komfy-listing older than `side` ignores it and answers a
    // 320 px frame by default, which the disk cache would keep for good.
    // An out-of-range height makes that server refuse (400) instead, so the
    // tile falls back to the full image; a current one reads `side` only.
    tileUrl: (path, side, version) =>
      `${base}/komfy/thumb?path=${encodeURIComponent(path)}&side=${side}&height=0` +
      (version != null ? `&v=${version}` : ''),

    wsUrl: (clientId) =>
      `${base.replace(/^http/, 'ws')}/ws?clientId=${encodeURIComponent(clientId)}`,
  };
}

/**
 * Connection test for the Settings screen: /system_stats also provides the
 * ComfyUI version to display.
 */
export async function testConnection(
  baseUrl: string,
): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
  try {
    const stats = await createClient(baseUrl).getSystemStats();
    return { ok: true, version: stats.system.comfyui_version };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
