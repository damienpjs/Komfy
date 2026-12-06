/**
 * Execution state of the running job, fed by the WS messages.
 * ⚠️ ComfyUI routes `executing`/`progress`/`executed` to the sid that
 * submitted the job (cf. docs/api-notes.md): this store is only populated
 * for jobs queued by Komfy. For third-party jobs (desktop front-end), the
 * "running job" card relies on GET /queue polling, without a fine %.
 */

import { create } from 'zustand';
import type { ComfyWsMessage, KomfyPhase } from '../api/types';
import type { WsPreview } from '../utils/wsPreview';

export interface ExecutionError {
  promptId: string;
  nodeType: string;
  message: string;
  at: number;
}

/** Phase of a Komfy node that reports one (komfy.phase, LTX renders only). */
export interface JobPhase {
  /** The node it belongs to: a phase never outlives its node. */
  node: string;
  name: KomfyPhase;
  /** Denoising pass, 1-based, out of `stages`. */
  stage?: number;
  stages?: number;
}

/**
 * Cap of the in-memory preview timeline (live scrub in the viewer).
 * ~512px JPEG data URIs ≈ 50–150 KB each → worst case ~10–20 MB, RAM only.
 * Beyond the cap the oldest frames are dropped (ring buffer).
 */
const PREVIEW_HISTORY_MAX = 150;

interface ExecutionState {
  /** prompt_id of the job whose WS events we receive. */
  promptId: string | null;
  /** Currently executing node (id). */
  node: string | null;
  /** Progression du sampler (messages `progress`). */
  value: number;
  max: number;
  startedAt: number | null;
  /**
   * What the running node is doing, when it says (komfy.phase). Null for
   * every stock node: a KSampler's steps already are the whole story.
   */
  phase: JobPhase | null;
  lastError: ExecutionError | null;
  /** Preview of the running sampler (binary WS frames — Komfy jobs only). */
  preview: WsPreview | null;
  /**
   * Frames received for the current job, oldest first (capped — see
   * PREVIEW_HISTORY_MAX). Purged when the NEXT job starts (not on success:
   * the viewer lets the finished job's timeline be replayed) and by the
   * viewer on close once the job is done. Never persisted.
   */
  previewHistory: WsPreview[];

  applyWsMessage: (msg: ComfyWsMessage) => void;
  setPreview: (preview: WsPreview) => void;
  clearPreviewHistory: () => void;
  clearError: () => void;
}

export const useExecution = create<ExecutionState>((set) => ({
  promptId: null,
  node: null,
  value: 0,
  max: 0,
  startedAt: null,
  phase: null,
  lastError: null,
  preview: null,
  previewHistory: [],

  applyWsMessage: (msg) => {
    switch (msg.type) {
      case 'execution_start':
        set({
          promptId: msg.data.prompt_id,
          node: null,
          value: 0,
          max: 0,
          startedAt: Date.now(),
          phase: null,
          preview: null,
          previewHistory: [],
        });
        break;
      case 'executing':
        if (msg.data.node == null) {
          set({
            promptId: null,
            node: null,
            value: 0,
            max: 0,
            startedAt: null,
            phase: null,
            preview: null,
          });
        } else {
          const node = msg.data.node;
          set((s) => ({ node, phase: s.phase?.node === node ? s.phase : null }));
        }
        break;
      case 'progress': {
        const node = msg.data.node;
        set((s) => ({
          promptId: msg.data.prompt_id,
          node,
          value: msg.data.value,
          max: msg.data.max,
          phase: s.phase?.node === node ? s.phase : null,
        }));
        break;
      }
      case 'komfy.phase': {
        const { prompt_id, node, phase, stage, stages } = msg.data;
        set({
          promptId: prompt_id,
          node,
          phase: { node, name: phase, stage, stages },
          // The previous bar belongs to the previous phase (a finished stage
          // would read 100 % through minutes of VAE decode): drop it. A
          // denoising stage's own `progress` follows right after.
          value: 0,
          max: 0,
        });
        break;
      }
      case 'execution_success':
        set({
          promptId: null,
          node: null,
          value: 0,
          max: 0,
          startedAt: null,
          phase: null,
          preview: null,
        });
        break;
      case 'execution_error':
        set({
          promptId: null,
          node: null,
          value: 0,
          max: 0,
          startedAt: null,
          phase: null,
          preview: null,
          lastError: {
            promptId: msg.data.prompt_id,
            nodeType: msg.data.node_type,
            message: msg.data.exception_message,
            at: Date.now(),
          },
        });
        break;
    }
  },

  setPreview: (preview) =>
    set((s) => ({
      preview,
      previewHistory:
        s.previewHistory.length >= PREVIEW_HISTORY_MAX
          ? [...s.previewHistory.slice(1), preview]
          : [...s.previewHistory, preview],
    })),

  clearPreviewHistory: () => set({ previewHistory: [] }),

  clearError: () => set({ lastError: null }),
}));
