/** match.ts: the remix shapes beyond a plain round trip, and the refusals. */

import { getWorkflow, workflows } from '..';
import { matchGraph } from '../match';
import { patchGraph, validate } from '../patch';
import { renumber } from '../../../test/graph';
import { filledValues, SEED } from '../../../test/values';
import type { PromptGraph } from '../../api/types';
import type { FieldValues, ModelSourceValue, OutpaintValue, WorkflowManifest, ZonesValue } from '../types';

function remix(manifest: WorkflowManifest, values: FieldValues, candidates = [manifest]) {
  return matchGraph(renumber(patchGraph(manifest, values)), candidates);
}

function matched(outcome: ReturnType<typeof matchGraph>) {
  if (outcome.status !== 'match') throw new Error('expected a match');
  return outcome;
}

describe('refusals', () => {
  it('does not know a foreign graph', () => {
    const foreign: PromptGraph = {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x' } },
      '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
    };
    expect(matchGraph(foreign, workflows)).toEqual({ status: 'unknown-workflow' });
  });

  it('refuses extra nodes, a second sink and a malformed LoRA chain', () => {
    const m = getWorkflow('krea2-text2img')!;
    const patched = patchGraph(m, filledValues(m));
    expect(matchGraph({ ...patched, extra: { class_type: 'Note', inputs: {} } }, [m]).status).toBe('unknown-workflow');
    const sink = patched[m.saveNodeId!];
    expect(matchGraph({ ...patched, sink2: sink }, [m]).status).toBe('unknown-workflow');
    const lora = Object.keys(patched).find((id) => patched[id].class_type === 'LoraLoaderModelOnly')!;
    const broken = JSON.parse(JSON.stringify(patched)) as PromptGraph;
    broken[lora].inputs.model = 'not a link';
    expect(matchGraph(broken, [m]).status).toBe('unknown-workflow');
  });
});

describe('model shapes', () => {
  it('reads a GGUF model and a seed serialized as digits', () => {
    const m = getWorkflow('krea2-text2img')!;
    const field = m.fields.find((f) => f.kind === 'model' && f.ggufLoader)!;
    const seed = m.fields.find((f) => f.kind === 'seed')!;
    if (field.kind !== 'model' || seed.kind !== 'seed') throw new Error('fields expected');
    const patched = patchGraph(m, { ...filledValues(m), [field.key]: 'krea2-Q8_0.gguf' });
    patched[seed.target.nodeId].inputs[seed.target.input] = String(SEED);
    const out = matched(matchGraph(renumber(patched), [m]));
    expect(out.values[field.key]).toBe('krea2-Q8_0.gguf');
    expect(out.sourceSeeds[seed.key]).toBe(SEED);
  });

  it('reads a checkpoint model source with its LoRAs', () => {
    const m = getWorkflow('inpaint-draw')!;
    const values = filledValues(m);
    const out = matched(remix(m, { ...values, model: { ...(values.model as ModelSourceValue), mode: 'checkpoint', checkpoint: 'sdxl.safetensors' } }));
    expect(out.values.model).toMatchObject({ mode: 'checkpoint', checkpoint: 'sdxl.safetensors' });
    expect(out.values.loras).toEqual(values.loras);
  });

  it('reads the LoRAs a node runs itself', () => {
    const m = getWorkflow('ltx25-t2v')!;
    const loras = [
      { name: 'a.safetensors', strength: 0.5 },
      { name: 'b.safetensors', strength: 1 },
    ];
    expect(matched(remix(m, { ...filledValues(m), loras })).values.loras).toEqual(loras);
  });
});

describe('layout guides', () => {
  const m = getWorkflow('ltx25-layout')!;

  it.each([['', ''], ['a.png', ''], ['', 'b.png']])('restores a layout with guides "%s" and "%s"', (guide1, guide2) => {
    const values: FieldValues = { ...filledValues(m), guide1, guide2 };
    const graph = patchGraph(m, values);
    expect(Object.values(graph).filter((n) => n.class_type === 'LoadImage')).toHaveLength(
      1 + [guide1, guide2].filter(Boolean).length,
    );
    const out = matched(remix(m, values, workflows));
    expect(out.values.image).toBe(values.image);
    expect(out.values.video).toBe(values.video);
    expect(out.values.guide1 ?? '').toBe(guide1);
    expect(out.values.guide2 ?? '').toBe(guide2);
  });
});

describe('zones', () => {
  const m = getWorkflow('krea2-faceswap')!;
  const values = filledValues(m);
  const zones = values.zones as ZonesValue;

  it('rebuilds numbered zones, bypassed holes and per-zone dilation', () => {
    const out = matched(
      remix(m, {
        ...values,
        zones: { ...zones, zones: [{ ...zones.zones[0], bypass: true }, { ...zones.zones[1], dilation: 40 }] },
      }),
    );
    const got = out.values.zones as ZonesValue;
    expect(got.zones[0].bypass).toBe(true);
    expect(got.zones[1]).toMatchObject({ prompt: 'zone two', dilation: 40, loras: zones.zones[1].loras });
    expect(out.sourceSeeds.zones).toBe(SEED);
  });

  it('reads an all-zones pass', () => {
    const out = matched(remix(m, { ...values, zones: { ...zones, allZones: true } }));
    expect(out.values.zones).toMatchObject({ allZones: true, zones: [{ prompt: 'zone one' }] });
  });

  it('refuses duplicate or absurd zone numbers', () => {
    const patched = patchGraph(m, values);
    const dup = JSON.parse(JSON.stringify(patched)) as PromptGraph;
    dup.komfy_zone_2_filter.inputs.take_start = 0;
    expect(matchGraph(dup, [m]).status).toBe('unknown-workflow');
    const far = JSON.parse(JSON.stringify(patched)) as PromptGraph;
    far.komfy_zone_2_filter.inputs.take_start = 10_000;
    expect(matchGraph(far, [m]).status).toBe('unknown-workflow');
    const bad = JSON.parse(JSON.stringify(patched)) as PromptGraph;
    bad.komfy_zone_2_filter.inputs.take_start = 'x';
    expect(matchGraph(bad, [m]).status).toBe('unknown-workflow');
  });
});

describe('outpaint', () => {
  const m = getWorkflow('krea2-outpaint')!;
  const values = filledValues(m);
  const field = m.fields.find((f) => f.kind === 'outpaint')!;

  it('reads the geometry back in source pixels', () => {
    const v = values[field.key] as OutpaintValue;
    const got = matched(remix(m, values)).values[field.key] as OutpaintValue;
    expect(got).toMatchObject({ left: v.left, right: v.right, top: v.top, bottom: v.bottom, sourceWidth: 1024 });
  });

  it('hands working paddings over when the render stayed at working size', () => {
    const got = matched(remix(m, { ...values, output: 1 })).values[field.key] as OutpaintValue;
    expect(got.pendingScale).toBeTruthy();
  });
});

describe('two characters', () => {
  const m = getWorkflow('genjutsu')!;
  const lora = (name: string) => [{ name: `krea2/${name}.safetensors`, strength: 1.4 }];
  const values: FieldValues = {
    ...filledValues(m),
    imageLoras: lora('left'),
    second: 1,
    instruction2: 'the right one',
    imageLoras2: lora('right'),
  };

  it('gives each character their own pass, the second on the result of the first', () => {
    const graph = patchGraph(m, values);
    const chain = (id: string): string[] => {
      const node = graph[id];
      const next = node.inputs.model;
      return [
        ...(Array.isArray(next) ? chain(String(next[0])) : []),
        ...(node.class_type === 'LoraLoaderModelOnly' ? [String(node.inputs.lora_name)] : []),
      ];
    };
    expect(chain('12').slice(1)).toEqual(['krea2/left.safetensors']);
    expect(chain('44').slice(1)).toEqual(['krea2/right.safetensors']);
    expect(chain('12')[0]).toBe(chain('44')[0]);
    expect(graph['41'].inputs.source_image).toEqual(['13', 0]);
    expect(graph['33'].inputs.reference).toEqual(['45', 0]);
    expect(graph['24'].inputs.images).toEqual(['45', 0]);
    expect(graph['44'].inputs.seed).toBe(graph['12'].inputs.seed);
    expect(graph['41'].inputs).not.toHaveProperty('image_b');
  });

  it('remixes each character with their own LoRAs', () => {
    for (const character of [0, 1]) {
      const out = matched(remix(m, { ...values, character }));
      expect(out.values).toMatchObject({
        character,
        second: 1,
        instruction: values.instruction,
        instruction2: 'the right one',
        imageLoras: values.imageLoras,
        imageLoras2: values.imageLoras2,
      });
    }
  });

  it('asks for the second instruction only when there is a second character', () => {
    expect(validate(m, { ...values, instruction2: '' })).toHaveProperty('instruction2');
    expect(validate(m, { ...values, second: 0, instruction2: '' })).toEqual({});
  });
});

describe('genjutsu from a first frame made elsewhere', () => {
  const m = getWorkflow('genjutsu')!;
  const values: FieldValues = { ...filledValues(m), firstFrame: 1, ownFrame: 'mine.png' };

  it('films that image at the size of the clip, and loads no image model', () => {
    // The other settings of the form stay set behind the switch.
    for (const second of [0, 1]) {
      const graph = patchGraph(m, { ...values, character: 1, second });
      expect(Object.values(graph).map((n) => n.class_type).sort()).toEqual([
        'DepthAnythingV2Preprocessor', 'ImageScale', 'KomfyGenjutsuMLX',
        'KomfyGenjutsuSource', 'LoadImage', 'LoadVideo',
      ]);
      expect(graph['33'].inputs.reference).toEqual(['51', 0]);
      expect(graph['51'].inputs).toMatchObject({ image: ['50', 0], width: ['31', 3], height: ['31', 4] });
      expect(graph['50'].inputs.image).toBe('mine.png');
      expect(graph['33'].inputs.seed).toBe(SEED);
    }
  });

  it('remixes with that image', () => {
    const out = matched(remix(m, values, workflows));
    expect(out.manifestId).toBe('genjutsu');
    expect(out.values).toMatchObject({ firstFrame: 1, ownFrame: 'mine.png', prompt: values.prompt });
  });

  it('asks for the image, not for a replacement instruction', () => {
    const bare = { ...values, instruction: '', instruction2: '', second: 1 };
    expect(validate(m, bare)).toEqual({});
    expect(validate(m, { ...bare, ownFrame: '' })).toHaveProperty('ownFrame');
    expect(validate(m, { ...bare, firstFrame: 0, second: 0 })).toHaveProperty('instruction');
  });
});
