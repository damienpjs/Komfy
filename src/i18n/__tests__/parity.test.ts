/**
 * en.ts is the source, fr.ts mirrors it key for key, with the same
 * {{placeholders}}; every i18n key a manifest or the catalogue names exists.
 */

import en from '../en';
import fr from '../fr';
import i18n from '..';
import { workflows } from '../../workflows';
import { CATALOG } from '../../workflows/catalog';

type Dict = { [key: string]: string | Dict };

function leaves(dict: Dict, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(dict)) {
    if (typeof value === 'string') out.set(prefix + key, value);
    else for (const [k, v] of leaves(value, `${prefix}${key}.`)) out.set(k, v);
  }
  return out;
}

const EN = leaves(en as Dict);
const FR = leaves(fr as Dict);
const placeholders = (s: string) => [...s.matchAll(/{{\s*([\w.]+)\s*}}/g)].map((m) => m[1]).sort();

it('fr has exactly the keys of en', () => {
  expect([...EN.keys()].filter((k) => !FR.has(k))).toEqual([]);
  expect([...FR.keys()].filter((k) => !EN.has(k))).toEqual([]);
});

it('fr keeps the placeholders of en', () => {
  const mismatched = [...EN].filter(([k, v]) => FR.has(k) && placeholders(v).join() !== placeholders(FR.get(k)!).join());
  expect(mismatched.map(([k]) => k)).toEqual([]);
});

it('no string is left empty', () => {
  expect([...EN, ...FR].filter(([, v]) => v.trim() === '').map(([k]) => k)).toEqual([]);
});

/** Strings shaped like a key (`wf.upscale.factor`); "Steps" or "euler" pass through t() as they are. */
const KEY = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9_]+)+$/;

function keysIn(value: unknown, out: Set<string>): Set<string> {
  if (typeof value === 'string') {
    if (KEY.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    value.forEach((v) => keysIn(v, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (['name', 'description', 'label', 'hint', 'placeholder', 'title', 'mode'].includes(k) || typeof v === 'object') keysIn(v, out);
    }
  }
  return out;
}

it('every key a manifest or the catalogue names exists', () => {
  const keys = new Set<string>();
  for (const w of workflows) {
    keysIn({ name: w.name, description: w.description }, keys);
    keysIn(w.fields, keys);
  }
  keysIn(CATALOG, keys);
  expect(keys.size).toBeGreaterThan(50);
  expect([...keys].filter((k) => !i18n.exists(k))).toEqual([]);
});
