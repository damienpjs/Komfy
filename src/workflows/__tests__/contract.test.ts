/**
 * The app side of the app–server contract with the komfy-ltx-mlx node
 * (test/fixtures/ltx-contract.json). server/tests/test_ltx_mlx.py checks the
 * same file from the node's side: a change on one side only breaks one of
 * the two suites.
 */

import contract from '../../../test/fixtures/ltx-contract.json';
import { getWorkflow } from '..';
import { clipFrames, serializeKeyframes } from '../keyframes';
import { patchNodeLoras } from '../nodeLoras';
import type { PromptGraph } from '../../api/types';
import type { KeyframesValue, NodeLorasField } from '../types';

it('snaps durations to the frame grid the node renders', () => {
  for (const { duration, fps, frames } of contract.frameGrid) {
    expect([duration, fps, clipFrames(duration, fps)]).toEqual([duration, fps, frames]);
  }
});

it('serializes keyframes the way the node parses them', () => {
  expect(serializeKeyframes(contract.keyframes.value as KeyframesValue)).toBe(contract.keyframes.serialized);
});

it('writes a LoRA list on the inputs the node reads', () => {
  const field = getWorkflow('ltx25-t2v')!.fields.find((f) => f.kind === 'loras') as NodeLorasField;
  const { nodeId, name, strength, extra } = field.nodeInputs;
  const graph: PromptGraph = { [nodeId]: { class_type: 'KomfyLTX25MLX', inputs: {} } };
  patchNodeLoras(graph, field, contract.extraLoras.loras);
  const { lora_name, lora_strength, extra_loras } = contract.extraLoras;
  expect(graph[nodeId].inputs).toEqual({ [name]: lora_name, [strength]: lora_strength, [extra]: extra_loras });
  expect([name, strength, extra]).toEqual(['lora_name', 'lora_strength', 'extra_loras']);
});
