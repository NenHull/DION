'use strict';

// The fuzzer (scripts/fuzz.js) runs in full in CI; here, a short run with a
// fixed seed so it does not stop working.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('fuzz: short run with no divergence, on every target', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'fuzz.js'), '--n', '400', '--seed', '1'], { encoding: 'utf8' });
  for (const target of ['mirror', 'llm', 'round-trip', 'robustness']) assert.match(out, new RegExp(`${target}: .*no divergence`));
});
