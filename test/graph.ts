/** Graph helpers shared by the workflow tests. */

import type { PromptGraph } from '../src/api/types';

type Conn = [string, number];

export function isConn(v: unknown): v is Conn {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    typeof v[0] === 'string' &&
    typeof v[1] === 'number'
  );
}

/** Every `node.input -> missing id` link: a graph ComfyUI would reject. */
export function danglingLinks(graph: PromptGraph): string[] {
  const out: string[] = [];
  for (const [id, node] of Object.entries(graph)) {
    for (const [input, value] of Object.entries(node.inputs)) {
      if (isConn(value) && !graph[value[0]]) out.push(`${id}.${input} -> ${value[0]}`);
    }
  }
  return out;
}

/**
 * What a patch did to the frozen graph, one line per change: inputs set,
 * class_type swaps, nodes added and removed. Snapshotting this (rather than
 * the whole graph) keeps each manifest's snapshot short enough to review.
 */
export function graphDiff(before: PromptGraph, after: PromptGraph): Record<string, unknown> {
  const diff: Record<string, unknown> = {};
  for (const id of Object.keys(before)) {
    if (!after[id]) diff[`- ${id}`] = before[id].class_type;
  }
  for (const [id, node] of Object.entries(after)) {
    const old = before[id];
    if (!old) {
      diff[`+ ${id}`] = { class_type: node.class_type, inputs: node.inputs };
      continue;
    }
    if (old.class_type !== node.class_type) {
      diff[`${id}.class_type`] = `${old.class_type} -> ${node.class_type}`;
    }
    const keys = new Set([...Object.keys(old.inputs), ...Object.keys(node.inputs)]);
    for (const key of keys) {
      const a = JSON.stringify(old.inputs[key]);
      const b = JSON.stringify(node.inputs[key]);
      if (a !== b) diff[`${id}.${key}`] = key in node.inputs ? node.inputs[key] : '<removed>';
    }
  }
  return diff;
}

/**
 * Same graph under fresh node ids, links rewired: what a graph saved from
 * another session looks like. The matcher must not depend on ids.
 */
export function renumber(graph: PromptGraph, offset = 1000): PromptGraph {
  const ids = Object.keys(graph);
  const rename = new Map(ids.map((id, i) => [id, String(offset + ids.length - i)]));
  const out: PromptGraph = {};
  for (const [id, node] of Object.entries(graph)) {
    const inputs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node.inputs)) {
      inputs[key] = isConn(value) ? [rename.get(value[0]) ?? value[0], value[1]] : value;
    }
    out[rename.get(id)!] = { ...node, inputs } as PromptGraph[string];
  }
  return out;
}
