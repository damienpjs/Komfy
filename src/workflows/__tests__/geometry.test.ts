/** Outpaint planning and the keyframes timeline: pure geometry. */

import * as K from '../keyframes';
import * as O from '../outpaint';
import { getWorkflow } from '..';
import type { KeyframeValue, KeyframesField, OutpaintValue } from '../types';

const src = (over: Partial<OutpaintValue> = {}): OutpaintValue => ({
  ...O.initialOutpaintValue(1),
  sourceWidth: 1000,
  sourceHeight: 500,
  ...over,
});

describe('outpaint templates', () => {
  it('grows one axis to reach a ratio, split by the anchor', () => {
    expect(O.templateSides(1000, 500, 'ratio:1:1', 'c')).toEqual({ left: 0, top: 250, right: 0, bottom: 250 });
    expect(O.templateSides(1000, 500, 'ratio:1:1', 'b')).toEqual({ left: 0, top: 500, right: 0, bottom: 0 });
    expect(O.templateSides(500, 1000, 'ratio:1:1', 'l')).toEqual({ left: 0, top: 0, right: 500, bottom: 0 });
    expect(O.templateSides(500, 1000, 'ratio:1:1', 'tr')).toEqual({ left: 500, top: 0, right: 0, bottom: 0 });
    expect(O.templateSides(1000, 1000, 'ratio:1:1', 'c')).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it('zooms out on both axes', () => {
    expect(O.templateSides(1000, 500, O.zoomTemplateId(2), 'c')).toEqual({ left: 500, top: 250, right: 500, bottom: 250 });
    expect(O.templateSides(1000, 500, 'zoom:1', 'c')).toBeNull();
    expect(O.templateSides(1000, 500, 'ratio:7:3', 'c')).toBeNull();
    expect(O.templateSides(1000, 500, 'other', 'c')).toBeNull();
    expect(O.templateSides(0, 500, 'zoom:2', 'c')).toBeNull();
  });

  it('applies a template only once the source is measured, clamped', () => {
    const unmeasured = O.initialOutpaintValue(1);
    expect(O.applyTemplate(unmeasured, 'zoom:2')).toBe(unmeasured);
    const v = O.applyTemplate(src(), O.ratioTemplateId('9:16'));
    expect(v.template).toBe('ratio:9:16');
    expect(v.top + v.bottom).toBeLessThanOrEqual(O.maxSide(v, 'top') * 2);
    expect(O.clampSides(src({ left: -5, right: 99999, top: NaN })).right).toBe(4000);
  });
});

describe('outpaint reconcileSource', () => {
  it('returns the same object when nothing changes', () => {
    const v = src();
    expect(O.reconcileSource(v, 1000, 500)).toBe(v);
  });
  it('re-applies a template on a new photo', () => {
    const v = O.reconcileSource({ ...src(), template: 'ratio:1:1', anchor: 'c' }, 500, 1000);
    expect(v).toMatchObject({ left: 250, right: 250, top: 0, bottom: 0, sourceWidth: 500 });
  });
  it('rescales a remix read in working pixels, or manual paddings', () => {
    const pending = O.reconcileSource({ ...src({ left: 100 }), pendingScale: { width: 500, height: 250 } }, 1000, 500);
    expect(pending.left).toBe(200);
    expect(pending.pendingScale).toBeNull();
    expect(O.reconcileSource(src({ right: 100 }), 2000, 1000).right).toBe(200);
    expect(O.reconcileSource(src({ right: 100, sourceWidth: 0, sourceHeight: 0 }), 2000, 1000).right).toBe(100);
  });
});

describe('outpaint plan', () => {
  it('measures what is generated', () => {
    expect(O.finalSize(src({ left: 500 }))).toEqual({ width: 1500, height: 500 });
    expect(O.generatedFraction(src({ left: 1000 }))).toBeCloseTo(0.5);
    expect(O.generatedFraction(O.initialOutpaintValue(1))).toBe(0);
    expect(O.hasExpansion(src())).toBe(false);
  });

  it('fits the budget on an aligned canvas and never upscales', () => {
    expect(O.planOutpaint(O.initialOutpaintValue(1))).toBeNull();
    const plan = O.planOutpaint(src({ left: 600, right: 400, top: 100, budget: 1 }))!;
    expect(plan.canvas.width % O.OUTPAINT_ALIGN).toBe(0);
    expect(plan.canvas.width * plan.canvas.height).toBeLessThanOrEqual(1.05 * 1024 * 1024);
    expect(plan.working.width + plan.pad.left + plan.pad.right).toBe(plan.canvas.width);
    const small = O.planOutpaint(src({ sourceWidth: 256, sourceHeight: 256, right: 64, budget: 4 }))!;
    expect(small.factor.x).toBeCloseTo(1, 1);
  });

  it('insets the paste from the grown sides only', () => {
    const v = src({ left: 500, budget: 0.5 });
    const plan = O.planOutpaint(v)!;
    const r = O.restoreGeometry(v, plan, 32);
    expect(r.inset.left).toBeGreaterThan(0);
    expect(r.inset.right).toBe(0);
    expect(r.ramp.right).toBe(0);
    expect(r.paste.width).toBe(1000 - r.inset.left);
  });

  it('picks the smallest budget that holds the canvas', () => {
    expect(O.budgetForCanvas(1024 * 1024, [2, 1, 4])).toBe(1);
    expect(O.budgetForCanvas(100 * 1024 * 1024, [1, 2])).toBe(2);
  });

  it('names ratios both ways', () => {
    expect(O.ratioLabel(1920, 1080)).toBe('16:9');
    expect(O.ratioLabel(1080, 1920)).toBe('9:16');
    expect(O.ratioLabel(1000, 333)).toBe('≈3.00');
    expect(O.ratioLabel(0, 1)).toBe('');
  });
});

describe('keyframes', () => {
  const key = (frame: number, over: Partial<KeyframeValue> = {}): KeyframeValue => ({
    id: K.newKeyId(),
    image: `k${frame}.png`,
    frame,
    strength: 1,
    prompt: '',
    ...over,
  });

  it('snaps the clip to the 8n+1 grid with Python rounding', () => {
    expect(K.clipFrames(5, 24)).toBe(121);
    expect(K.clipFrames(0.5, 24)).toBe(17); // 1.5 → 2
    expect(K.clipFrames(0, 24)).toBeNull();
    expect(K.durationFor(121, 24)).toBe(5);
    expect(K.frameSeconds(48, 24)).toBe('2.00 s');
    expect(K.clipFrames(20 / 24, 24)).toBe(17); // 2.5 → 2, where Math.round gives 3
    expect(K.clipFrames(2 / 24, 24)).toBe(9); // 0.25 → at least one latent frame
  });

  it('bounds a move between neighbours, even when wedged', () => {
    const keys = [key(40), key(80)];
    expect(K.moveRange(keys, 0, 121)).toEqual({ min: 8, max: 72 });
    expect(K.moveRange(keys, 1, 121)).toEqual({ min: 48, max: 112 });
    expect(K.moveRange([key(10), key(14), key(18)], 1, 121)).toEqual({ min: 11, max: 17 });
  });

  it('finds room in the widest stretch, or none', () => {
    expect(K.freeFrame([], 121)).toBe(64);
    expect(K.freeFrame([key(8), key(16)], 25)).toBeNull();
  });

  it('spreads inserted pictures over one stretch, as many as it holds', () => {
    expect(K.spreadFrames(0, 120, 1)).toEqual([64]); // 60 snaps to the latent grid
    expect(K.spreadFrames(40, 120, 3)).toEqual([64, 80, 104]);
    expect(K.spreadFrames(0, 16, 1)).toEqual([8]);
    expect(K.spreadFrames(0, 15, 1)).toEqual([]);
    expect(K.spreadFrames(0, 24, 5)).toEqual([8, 16]);
    expect(K.spreadFrames(3, 21, 1)).toEqual([12]); // off the grid: 16 would crowd the next image
    expect(K.spreadFrames(80, 40, 1)).toEqual([]); // a key past the end
    expect(K.spreadFrames(0, 120, 0)).toEqual([]);
  });

  it('reports each keyframe problem', () => {
    expect(K.keyProblems([key(200), key(4), key(60, { image: '' })], 121)).toEqual(['tooClose', 'noImage', 'pastEnd']);
  });

  it('serializes sorted keys and parses them back tolerantly', () => {
    expect(K.serializeKeyframes(undefined)).toBeNull();
    expect(K.serializeKeyframes(K.emptyKeyframes())).toBeNull();
    const value = { opening: ' open ', keys: [key(80, { prompt: ' b ' }), key(40)], source: 'clip.mp4' };
    expect(K.hasStretchPrompts(value)).toBe(true);
    expect(K.hasStretchPrompts({ ...value, opening: '', keys: [key(40)] })).toBe(false);
    const json = K.serializeKeyframes(value)!;
    const back = K.parseKeyframes(json);
    expect(back.opening).toBe('open');
    expect(back.source).toBe('clip.mp4');
    expect(back.keys.map((k) => [k.frame, k.prompt])).toEqual([
      [40, ''],
      [80, 'b'],
    ]);
    expect(K.parseKeyframes(42)).toEqual(K.emptyKeyframes());
    expect(K.parseKeyframes('{bad')).toEqual(K.emptyKeyframes());
    expect(K.parseKeyframes('3')).toEqual(K.emptyKeyframes());
    const messy = K.parseKeyframes(JSON.stringify({ keys: [null, { image: 1, frame: 2 }, { image: 'a', frame: 8, strength: 7 }, { image: 'b', frame: 16, strength: 'x' }] }));
    expect(messy.keys.map((k) => k.strength)).toEqual([1, K.DEFAULT_KEY_STRENGTH]);
  });

  it('adopts the remixed clip as the timeline source when none is named', () => {
    const flf = getWorkflow('ltx25-flf')!;
    const field = flf.fields.find((f): f is KeyframesField => f.kind === 'keyframes')!;
    expect(K.adoptSourceClip(flf, {}, 'c.mp4')[field.key]).toMatchObject({ source: 'c.mp4' });
    const named = { [field.key]: { ...K.emptyKeyframes(), source: 'own.mp4' } };
    expect(K.adoptSourceClip(flf, named, 'c.mp4')[field.key]).toMatchObject({ source: 'own.mp4' });
    expect(K.adoptSourceClip(undefined, named, 'c.mp4')).toBe(named);
    expect(K.ownedKeys(field)).toEqual(['image', 'lastImage', 'firstStrength', 'lastStrength']);
  });
});
