#!/usr/bin/env node
/**
 * Coverage must not drop on the layers without a fixed floor.
 *
 * src/workflows and src/api have their own 90 % threshold (jest.config.js).
 * Everything else Jest measures (hooks, stores, utils) is held to "no
 * lower than the PR base": compares the line coverage of those files in two
 * json-summary reports.
 *
 *   node scripts/coverage-gate.mjs <head coverage-summary.json> [base coverage-summary.json]
 *
 * Without a base report (first PR, or a base without tests) it only prints
 * the head figure.
 */

import { existsSync, readFileSync } from 'node:fs';

const FLOORED = /\/src\/(workflows|api)\//;
// Rounding slack: one line in ~3000 moves the figure by 0.03 point.
const TOLERANCE = 0.05;

function restCoverage(file) {
  const summary = JSON.parse(readFileSync(file, 'utf8'));
  let covered = 0;
  let total = 0;
  for (const [path, metrics] of Object.entries(summary)) {
    if (path === 'total' || FLOORED.test(path)) continue;
    covered += metrics.lines.covered;
    total += metrics.lines.total;
  }
  return { covered, total, pct: total === 0 ? 100 : (100 * covered) / total };
}

const [headFile, baseFile] = process.argv.slice(2);
if (!headFile) {
  console.error('usage: coverage-gate.mjs <head summary> [base summary]');
  process.exit(2);
}

const head = restCoverage(headFile);
const fmt = (c) => `${c.pct.toFixed(2)} % (${c.covered}/${c.total} lines)`;
console.log(`hooks, stores, utils: ${fmt(head)}`);

if (!baseFile || !existsSync(baseFile)) {
  console.log('No base report: nothing to compare against.');
  process.exit(0);
}

const base = restCoverage(baseFile);
console.log(`base:                 ${fmt(base)}`);
if (head.pct + TOLERANCE < base.pct) {
  console.error(
    `Coverage dropped by ${(base.pct - head.pct).toFixed(2)} point(s) outside src/workflows and src/api: ` +
      'test the new code, or the hooks, stores and utils it touches.',
  );
  process.exit(1);
}
console.log('No drop.');
