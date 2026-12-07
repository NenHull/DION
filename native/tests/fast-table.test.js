'use strict';

const { requireJs, JS_DIR } = require('./helpers/dion-js');

/**
 * Parity of the @Table fast path (typed Rust + JS materialization) against
 * the reference JS parser, on generated tables with hard cases.
 * Needs the compiled addon.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const DION = requireJs('src');
const { parse: parseReference } = requireJs('src/parser/parser');
const { parseTableTypedNative } = requireJs('src/native');

const skip = !DION.isNativeAvailable() || !parseTableTypedNative('@Table[t] #a\n1\n');

// Deterministic PRNG (mulberry32): failures are reproducible.
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CELLS = {
  '#': ['0', '-0', '7', '007', '-42', '3.14', '-0.5', '200.84', '1e3', '-1.5E-3', '.5', '1.', '+1',
    'NaN', 'Infinity', '12345678901234567890', '0.1', '9007199254740993', 'abc', '~', ''],
  '?': ['1', '0', '~', '', 'true', '2'],
  '$': ['Maria', 'João', 'São Paulo', '~', '', 'a b c', '"quoted"', '"with | pipe"', 'esc\\nape',
    'double\\\\slash', 'invalid\\q', '😀 emoji', 'ação', '"', 'x'.repeat(40), '-- no', '#hash'],
  '*': ['2026-07-30T14:00:00Z', '2026-07-30T14:00:00-03:00', '2026-07-30', '~', 'yesterday'],
};
const SYMBOLS = Object.keys(CELLS);

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v)]));
  }
  return value;
}

function outcome(fn) {
  try {
    return { ok: true, value: normalize(fn()) };
  } catch (err) {
    return { ok: false, name: err.name, code: err.code, line: err.line, column: err.column };
  }
}

/** Path of the first difference (Object.is tells -0 from 0), or null. */
function firstDiff(a, b, path = '$') {
  if (Object.is(a, b)) return null;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return `${path}: got ${fmt(a)}, expected ${fmt(b)}`;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const d = firstDiff(a[k], b[k], `${path}.${k}`);
    if (d) return d;
  }
  return null;
}
const fmt = (v) => (Object.is(v, -0) ? '-0' : JSON.stringify(v));

function genTable(rand, { rows, distinct }) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const ncols = 1 + Math.floor(rand() * 5);
  const cols = Array.from({ length: ncols }, (_, i) => ({ sym: pick(SYMBOLS), name: `c${i}` }));
  const nl = rand() < 0.2 ? '\r\n' : '\n';
  let text = rand() < 0.2 ? `// comment${nl}${nl}` : '';
  text += `@Table[t] ${cols.map((c) => c.sym + c.name).join(' | ')}${nl}`;
  for (let r = 0; r < rows; r++) {
    const roll = rand();
    if (roll < 0.03) { text += nl; continue; }
    if (roll < 0.05) { text += `// note ${r}${nl}`; continue; }
    let cells = cols.map((c) => {
      // `distinct` sets the cardinality (exercises dictionary vs text).
      if (c.sym === '$' && rand() < 0.5) return `v${Math.floor(rand() * distinct)}`;
      return pick(CELLS[c.sym]);
    });
    if (rand() < 0.02) cells = cells.slice(0, -1);       // missing cell
    if (rand() < 0.02) cells.push('extra');               // extra cell
    const indent = rand() < 0.1 ? '  ' : '';
    text += indent + cells.join(rand() < 0.5 ? ' | ' : '|') + nl;
  }
  return text;
}

test('@Table fast path: parity with the reference parser', { skip }, () => {
  const rand = rng(20261119);
  let fastHits = 0;
  for (let i = 0; i < 3000; i++) {
    const shape = i % 3 === 0
      ? { rows: 1 + Math.floor(rand() * 10), distinct: 3 }
      : { rows: 50 + Math.floor(rand() * 400), distinct: i % 2 ? 4 : 100000 };
    const text = genTable(rand, shape);
    // Force the happy case in some iterations: valid cells only.
    const expected = outcome(() => parseReference(text));
    const actual = outcome(() => DION.parseDocument(text));
    const diff = firstDiff(actual, expected);
    assert.equal(diff, null, `mismatch at iteration ${i} in ${diff}:\n${text.slice(0, 600)}`);
    try {
      if (expected.ok && parseTableTypedNative(text)) fastHits++;
    } catch {
      // Rust refused and JS accepted (e.g. an integer beyond i64): the public API
      // has already fallen back to the reference parser, checked by the deepEqual above.
    }
  }
  // Make sure the test exercised the fast path, not just the fallback.
  assert.ok(fastHits > 50, `fast path used only ${fastHits} times`);
});

test('@Table fast path: large valid tables (dictionary and text)', { skip }, () => {
  const rand = rng(7);
  for (const distinct of [5, 50000]) {
    let text = '@Table[t] #id | $name | ?active | #price | *when\n';
    for (let i = 0; i < 5000; i++) {
      const name = `Name ${Math.floor(rand() * distinct)} ação`;
      text += `${i} | ${name} | ${i % 3 ? 1 : 0} | ${(rand() * 1000).toFixed(2)} | 2026-07-30T14:00:00Z\n`;
    }
    assert.ok(parseTableTypedNative(text), 'should use the fast path');
    assert.deepEqual(normalize(DION.parseDocument(text)), normalize(parseReference(text)));
  }
});

test('@Table fast path: Buffer and string give the same result', { skip }, () => {
  const text = '@Table[t] $name | #n\nJoão | 1\n~ | ~\nação | -2.5\n';
  assert.deepEqual(normalize(DION.parseDocument(Buffer.from(text))), normalize(parseReference(text)));
});

test('fast path with user limits: same result or the JS parser error', { skip }, () => {
  const next = rng(2026);
  const outcome = (fn) => {
    try { return { ok: JSON.parse(JSON.stringify(fn().data)) }; } catch (e) { return { err: [e.name, e.code] }; }
  };
  let viaRust = 0;
  const native = requireJs('src/native');
  for (let i = 0; i < 300; i++) {
    const rows = 1 + Math.floor(next() * 20);
    let text = '@Table[t] #id | $name | ?ok\n';
    for (let r = 0; r < rows; r++) {
      text += `${r} | ${'São'.repeat(1 + Math.floor(next() * 6))} | ${next() < 0.5 ? 1 : 0}\n`;
    }
    const limits = {
      maxTableRows: 1 + Math.floor(next() * 25),
      maxLineLength: 10 + Math.floor(next() * 40),
      maxDocumentBytes: 50 + Math.floor(next() * 600),
    };
    if (next() < 0.2) limits.maxStringBytes = 5; // forces the JS parser
    const options = { limits };
    const expected = outcome(() => parseReference(text, options));
    const got = outcome(() => DION.parseDocument(text, options));
    assert.deepEqual(got, expected, `${JSON.stringify(limits)}\n${text}`);
    if (expected.ok && native.parseTableTypedNative(text, { ...{ maxStringBytes: Infinity }, ...limits })) viaRust++;
  }
  assert.ok(viaRust > 20, `the Rust path should accept some of the cases (it accepted ${viaRust})`);
});
