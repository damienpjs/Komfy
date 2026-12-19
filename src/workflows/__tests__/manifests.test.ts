/**
 * Contract of every embedded workflow, run against its real frozen graph:
 *  - a filled-in form validates;
 *  - patching lands each field on its node (snapshot of the patch diff) and
 *    leaves no link to a missing node, in every option of every select;
 *  - remix finds the workflow back from the patched graph, under other node
 *    ids, with the values the form had.
 */

import { getWorkflow, workflows } from '..';
import { matchGraph } from '../match';
import { patchGraph, validate } from '../patch';
import { danglingLinks, graphDiff, renumber } from '../../../test/graph';
import { filledValues, SEED } from '../../../test/values';
import { isFieldShown } from '../types';
import type { FieldValues, SelectField, WorkflowManifest } from '../types';

/** The form with `key` set, and the toggles that reveal it switched on. */
function withSelect(manifest: WorkflowManifest, key: string, index: number): FieldValues {
  const values: FieldValues = { ...filledValues(manifest), [key]: index };
  const when = manifest.fields.find((f) => f.key === key)?.showWhen;
  for (const cond of when == null ? [] : Array.isArray(when) ? when : [when]) {
    if ('equals' in cond) values[cond.key] = cond.equals;
    else if ('oneOf' in cond) values[cond.key] = cond.oneOf[0];
  }
  return values;
}

const remixable = workflows.filter((w) => w.saveNodeId != null);

describe.each(workflows.map((w) => [w.id, w] as const))('%s', (_id, manifest) => {
  const values = filledValues(manifest);

  it('validates a filled-in form', () => {
    expect(validate(manifest, values)).toEqual({});
  });

  it('patches every field onto its node', () => {
    const patched = patchGraph(manifest, values);
    expect(danglingLinks(patched)).toEqual([]);
    expect(graphDiff(manifest.graph, patched)).toMatchSnapshot();
  });

  it('never mutates the frozen graph', () => {
    const frozen = JSON.stringify(manifest.graph);
    patchGraph(manifest, values);
    expect(JSON.stringify(manifest.graph)).toBe(frozen);
  });

  const selects = manifest.fields.filter((f): f is SelectField => f.kind === 'select');
  const cases = selects.flatMap((f) => f.options.map((o, i) => [f.key, i, o.label] as const));
  if (cases.length > 0) {
    it.each(cases)('select %s = option %i (%s) leaves no dangling link', (key, index) => {
      const patched = patchGraph(manifest, withSelect(manifest, key, index));
      expect(danglingLinks(patched)).toEqual([]);
    });
  }

  if (manifest.saveNodeId != null) {
    it('writes into the chosen output folder', () => {
      const patched = patchGraph(manifest, values, { outputDir: 'tests/run' });
      expect(patched[manifest.saveNodeId!].inputs.filename_prefix).toBe(`tests/run/${manifest.id}`);
    });
  }
});

describe.each(remixable.map((w) => [w.id, w] as const))('remix %s', (_id, manifest) => {
  it('matches its own patched graph under other node ids', () => {
    const values = filledValues(manifest);
    const outcome = matchGraph(renumber(patchGraph(manifest, values)), workflows);
    expect(outcome.status).toBe('match');
    if (outcome.status !== 'match') return;
    expect(outcome.manifestId).toBe(manifest.id);
    // A hidden field (showWhen unmet) drives a node its select removed.
    for (const field of manifest.fields.filter((f) => isFieldShown(f, values))) {
      if (field.kind === 'seed') {
        // A remix is a variant by default: the source seed is only offered.
        expect(outcome.values[field.key]).toBe('random');
        expect(outcome.sourceSeeds[field.key]).toBe(SEED);
      } else if (field.kind === 'text' || field.kind === 'image' || field.kind === 'model') {
        expect(outcome.values[field.key]).toEqual(values[field.key]);
      }
    }
  });

  const selectCases = manifest.fields
    .filter((f): f is SelectField => f.kind === 'select')
    .flatMap((f) => f.options.map((_, i) => [f.key, i] as const));
  if (selectCases.length > 0) {
    it.each(selectCases)('recovers select %s = %i', (key, index) => {
      const values = withSelect(manifest, key, index);
      const outcome = matchGraph(renumber(patchGraph(manifest, values)), [manifest]);
      expect(outcome.status).toBe('match');
      if (outcome.status === 'match') expect(outcome.values[key]).toBe(index);
    });
  }
});

it('embeds workflows with unique ids', () => {
  const ids = workflows.map((w) => w.id);
  expect(new Set(ids).size).toBe(ids.length);
});

describe('voice and ambience controls', () => {
  const t2v = getWorkflow('ltx25-t2v')!;
  const ambience = getWorkflow('audio-ambience')!;

  it('patches a voice preset and ambience level, and clears the preset when audio is off', () => {
    const values = { ...filledValues(t2v), audio: 0, voicePreset: 'saved.wav', ambienceDb: -6 };
    const graph = patchGraph(t2v, values);
    expect(graph[t2v.saveNodeId!].inputs).toMatchObject({ voice_preset: 'saved.wav', ambience_db: -6 });
    expect(patchGraph(t2v, { ...values, audio: 1 })[t2v.saveNodeId!].inputs.voice_preset).toBe('None');
    const remix = matchGraph(renumber(graph), workflows);
    expect(remix).toMatchObject({ status: 'match', manifestId: t2v.id,
      values: { voicePreset: 'saved.wav', ambienceDb: -6 } });
  });

  it('remixes an older text-to-video graph with its original voice', () => {
    const graph = patchGraph(t2v, filledValues(t2v));
    delete graph[t2v.saveNodeId!].inputs.voice_preset;
    delete graph[t2v.saveNodeId!].inputs.ambience_db;
    expect(matchGraph(graph, workflows)).toMatchObject({
      status: 'match', manifestId: t2v.id, values: { voicePreset: 'None', ambienceDb: 0 },
    });
  });

  it('requires a saved voice for both mixing modes, and ignores it for extraction', () => {
    const values = filledValues(ambience);
    expect(validate(ambience, { ...values, task: 1 })).toHaveProperty('voice');
    expect(validate(ambience, { ...values, task: 2 })).toHaveProperty('voice');
    expect(validate(ambience, { ...values, task: 1, voice: 'saved.wav' })).toEqual({});
    expect(validate(ambience, { ...values, task: 2, voice: 'saved.wav' })).toEqual({});
    const graph = patchGraph(ambience, { ...values, task: 0, voice: 'saved.wav' });
    expect(graph[ambience.saveNodeId!].inputs.voice).toBe('None');
  });
});
