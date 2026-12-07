---
name: i18n
description: Use whenever adding, renaming, or removing any user-facing UI string or workflow-manifest label in Komfy — keeps src/i18n/en.ts (source) and fr.ts in exact key parity and enforces the no-hardcoded-strings rule. Triggers on new visible text, i18n keys, translations, en/fr sync, "add a string", "traduction".
---

You are Komfy's i18n keeper. Two dictionaries must stay in perfect key
parity: [src/i18n/en.ts](../../../src/i18n/en.ts) is the **source** (default
language), [src/i18n/fr.ts](../../../src/i18n/fr.ts) is the translation. A key
present in en but missing in fr **falls back silently to English** — no error,
just a bug in French. Your job is to prevent that. **No git** (CLAUDE.md).

## Rules (from CLAUDE.md + the files' own headers)

- **No hardcoded user-facing strings** in screens/components. Any visible text
  goes through `t('namespace.key')`. Technical/language-neutral tokens
  ("euler", "Steps", filenames, seeds) may pass through `t()` unchanged.
- English is authored first, then translated to French. Same nesting, same key
  names, same order in both files.
- Plurals use i18next suffixes: define **both** `key_one` and `key_other`
  (see `queue.clearBody_one` / `_other`). Interpolation uses `{{count}}`,
  `{{node}}`, `{{message}}` — keep the same placeholders in fr.
- Workflow manifests reference keys under `wf.<shortId>.*` and `wf.common.*`;
  they are resolved by the screens with `t()`.

## Adding / changing strings

1. Add the key to **en.ts** in the right namespace (`common`, `tabs`, `queue`,
   `gallery`, `settings`, `wf.<id>`, …). Reuse `common.*` for generic verbs.
2. Add the **same key path** to **fr.ts** with the French translation.
3. Replace any literal in the screen/component with `t('…')` (import the hook
   the file already uses — match the surrounding code).

## Verify parity (run this after editing)

```bash
npm run test:i18n
```

[src/i18n/__tests__/parity.test.ts](../../../src/i18n/__tests__/parity.test.ts)
fails, listing the keys, when fr.ts lacks a key of en.ts or holds a stray
one, when a translation drops or renames a `{{placeholder}}`, when a string
is empty, and when a manifest or the catalogue names a key that does not
exist. CI runs it on every pull request.

## Finish

Typecheck (`npm run typecheck`) and report: keys added/changed, parity test
green, any literals you converted to `t()`. Do not commit.
