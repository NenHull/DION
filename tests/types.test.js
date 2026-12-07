'use strict';

/**
 * TypeScript types (types/*.d.ts): valid syntax (through Node's own
 * TypeScript reader, when present) and the same functions the API exports, in
 * Node and in the browser. The real type check (`tsc`) runs in CI,
 * over types/check.ts.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const nodeModule = require('node:module');

const DIR = path.join(__dirname, '..', 'types');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const FILES = ['common.d.ts', 'api.d.ts', 'index.d.ts', 'browser.d.ts', 'core.d.ts', 'check.ts'];

/** Names declared with `export declare function|const|class` in each file, following `export *`. */
function declared(file, seen = new Set()) {
  if (seen.has(file)) return new Set();
  seen.add(file);
  const text = read(file);
  const names = new Set();
  for (const m of text.matchAll(/^export declare (?:function|const|class) ([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^export \{([^}]+)\} from '\.\/[\w-]+';/gm)) {
    for (const n of m[1].split(',')) names.add(n.trim());
  }
  for (const m of text.matchAll(/^export \* from '\.\/([\w-]+)';/gm)) {
    for (const n of declared(`${m[1]}.d.ts`, seen)) names.add(n);
  }
  return names;
}

test('types: valid TypeScript syntax', { skip: typeof nodeModule.stripTypeScriptTypes !== 'function' }, () => {
  const emit = process.emitWarning;
  process.emitWarning = () => {}; // stripTypeScriptTypes is experimental and warns
  try {
    for (const f of FILES) assert.doesNotThrow(() => nodeModule.stripTypeScriptTypes(read(f)), f);
  } finally {
    process.emitWarning = emit;
  }
});

test('tipos: index.d.ts declara exatamente a API do Node', () => {
  const DION = require('../src');
  const names = declared('index.d.ts');
  assert.deepEqual([...names].sort(), Object.keys(DION).sort());
  assert.equal(DION.default, DION, 'require(...).default, as the export default says');
});

test('types: browser.d.ts declares exactly the browser API', () => {
  const DION = require('../src/browser');
  const names = declared('browser.d.ts');
  assert.deepEqual([...names].sort(), Object.keys(DION).sort());
  assert.equal(DION.default, DION);
});

test('types: core.d.ts declares exactly the core API', () => {
  const DION = require('../src/core');
  const names = declared('core.d.ts');
  assert.deepEqual([...names].sort(), Object.keys(DION).sort());
  assert.equal(DION.default, DION);
});

test('types: ERROR_CODES and DionErrorCode have the same codes', () => {
  const { ERROR_CODES } = require('../src');
  const union = read('common.d.ts').match(/export type DionErrorCode =([\s\S]*?);/)[1];
  const codes = [...union.matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(codes.sort(), Object.keys(ERROR_CODES).sort());
});

test('types: package.json points to the type files', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.types, './types/index.d.ts');
  assert.equal(pkg.exports['.'].types, './types/index.d.ts');
  assert.equal(pkg.exports['.'].browser.types, './types/browser.d.ts');
  assert.equal(pkg.exports['./browser'].types, './types/browser.d.ts');
  assert.equal(pkg.exports['./core'].types, './types/core.d.ts');
  assert.ok(pkg.files.includes('types/*.d.ts'));
  for (const f of ['index.d.ts', 'browser.d.ts', 'core.d.ts', 'common.d.ts', 'api.d.ts']) assert.ok(fs.existsSync(path.join(DIR, f)), f);
});
