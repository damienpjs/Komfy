/**
 * Folder a job writes into, read from its own graph: the save node's
 * `filename_prefix` ("komfy/ltx/krea2-text2img" → "output/komfy/ltx"). The
 * graph is the truth at launch time, so a destination changed after the
 * launch does not mislead, and jobs queued outside Komfy work too.
 *
 * Returns a gallery path (root-prefixed, "output" for the root itself), or
 * null when the job saves nothing to output/ (preview-only graph, prefix
 * wired to another node).
 */

import type { PromptGraph, PromptNode } from '../api/types';

/** Output-relative folder of one sink node, or null if it is not a sink. */
function sinkDir(node: PromptNode | undefined): string | null {
  const prefix = node?.inputs.filename_prefix;
  if (typeof prefix !== 'string') return null;
  // VHS_VideoCombine with save_output off writes to temp/, not output/.
  if (node?.inputs.save_output === false) return null;
  const segments = prefix
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s !== '' && s !== '.');
  segments.pop(); // the basename
  // ComfyUI expands %date:…% / %Node.input% tokens at save time: stop at the
  // first templated segment, its parent is the deepest folder we can name.
  const templated = segments.findIndex((s) => s.includes('%'));
  const dirs = templated === -1 ? segments : segments.slice(0, templated);
  if (dirs.includes('..')) return ''; // ComfyUI refuses it; the root is safe
  return dirs.join('/');
}

export function jobOutputDir(graph: PromptGraph, saveNodeId?: string): string | null {
  let dir = saveNodeId != null ? sinkDir(graph[saveNodeId]) : null;
  if (dir == null) {
    for (const node of Object.values(graph)) {
      dir = sinkDir(node);
      if (dir != null) break;
    }
  }
  if (dir == null) return null;
  return dir === '' ? 'output' : `output/${dir}`;
}
