'use strict';

/**
 * Parity of the shape-cache (parsers specialized per shape) against the
 * reference JS parser. Each generated skeleton is filled several times with
 * different values — invalid ones included —, exercising the learning, the
 * cache hits and the fallback to the reference parser.
 *
 * Runs in the current mode (native, if the addon is built) and, in a child
 * process with DION_DISABLE_NATIVE=1, in JavaScript-only mode.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const DION = require('../src');
const { parse: parseReference } = require('../src/parser/parser');
const shape = require('../src/shape-cache');

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VALUES = {
  '#': ['0', '-0', '7', '007', '-42', '3.14', '-0.5', '200.84', '1e3', ' 12 ', '0x1F', '.5', '1.',
    '+1', 'NaN', 'Infinity', '12345678901234567890', '~', '', 'abc', '1234567890.12345'],
  '?': ['1', '0', '~', '', ' 1', 'true', '2'],
  '$': ['Maria', 'João', 'São Paulo', '~', '', ' with space ', '"quoted"', '"', 'esc\\nape',
    'invalid\\q', '😀', 'a = b', '[a, b]', '\ttab', 'x'.repeat(30)],
  '*': ['2026-07-30T14:00:00Z', '2026-07-30T14:00:00-03:00', '2026-07-30', '~', 'ontem'],
  '%': ['a:1, b:2', '~', 'x'],
  '&': ['[a, b, a]', '~', 'a, b'],
  // field without a symbol (`k=v`, llm profile): type inferred from the text
  '=': ['1', '-0', '007', '+1', '1e999', '3.5', 'true', 'false', 'True', '~', '', ' x ', 'text', 'a=b',
    'a | b', '- x', '//x', '@x', '$x', '[a, b]', '[a, b', 'invalid\\q', '2026-07-30T14:00:00Z'],
};
const SYMBOLS = ['#', '#', '?', '$', '$', '$', '*', '%', '&', '=', '='];

/** First differing path (Object.is tells -0 from 0), or null. */
function firstDiff(a, b, path = '$') {
  if (Object.is(a, b)) return null;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return `${path}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: array vs object`;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const d = firstDiff(a[k], b[k], `${path}.${k}`);
    if (d) return d;
  }
  return null;
}

function outcome(fn) {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    return { ok: false, error: { name: err.name, code: err.code, line: err.line, column: err.column } };
  }
}

/**
 * Checks prototypes position by position: identical to the reference's (plain
 * objects since 2026-12-03, in both modes).
 * Returns the path of the first difference, or null.
 */
function protoDiff(actual, expected, structural, path = 'data') {
  if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) return null;
  const want = Object.getPrototypeOf(expected);
  if (Object.getPrototypeOf(actual) !== want) return path;
  for (const k of Object.keys(expected)) {
    // children of a structure object that are also objects in the
    // reference are blocks/+sub (structure); the rest are values
    const child = expected[k];
    const childStructural = structural && child !== null && typeof child === 'object'
      && !Array.isArray(child) && !isValueObject(path, k);
    const d = protoDiff(actual[k], child, childStructural, `${path}.${k}`);
    if (d) return d;
  }
  return null;
}
// Object values only come from `%` (Map); the generator uses k<n> keys for values
// and sub<n>/block<n> for structure.
const isValueObject = (path, key) => /^k\d+$/.test(key);

/** Skeleton: a list of lines with a {sym} marker where a value goes. */
function genSkeleton(rand) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const nl = rand() < 0.25 ? '\r\n' : '\n';
  const lines = [];
  if (rand() < 0.3) lines.push('// top-level comment');
  if (rand() < 0.2) {
    lines.push('@Route[api]');
    lines.push({ ind: '  ', sym: '$', key: 'method' });
  }
  if (rand() < 0.1) lines.push('@Encrypt[AES-256-GCM]');
  const blocks = 1 + Math.floor(rand() * 3);
  for (let b = 0; b < blocks; b++) {
    lines.push(`@Struct[block${b}]`);
    const fields = 1 + Math.floor(rand() * 8);
    let depth = 1;
    for (let f = 0; f < fields; f++) {
      const ind = '  '.repeat(depth);
      const r = rand();
      if (r < 0.15 && depth < 3) { lines.push(`${ind}+sub${f}:`); depth++; continue; }
      if (r < 0.2 && depth > 1) { lines.push(`${'  '.repeat(depth - 1)}--`); depth--; continue; }
      if (r < 0.25) lines.push('');
      // a repeated key sometimes (the previous value is dropped, but validated)
      const key = rand() < 0.1 && f > 0 ? `k${f - 1}` : `k${f}`;
      lines.push({ ind, sym: pick(SYMBOLS), key, tight: rand() < 0.1 });
    }
  }
  return { lines, nl, trailing: rand() < 0.8 ? nl : '' };
}

function fill(skel, rand, validOnly) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const safe = { '#': ['0', '7', '-42', '3.14', '200.84', '~'], '?': ['1', '0'], '$': ['Maria', 'João', '', '~', 'x y'],
    '*': ['2026-07-30T14:00:00Z'], '%': ['a:1'], '&': ['[a, b]'], '=': ['1', 'true', '~', 'text', '[a, b]'] };
  const out = skel.lines.map((l) => {
    if (typeof l === 'string') return l;
    const v = validOnly ? pick(safe[l.sym]) : pick(VALUES[l.sym]);
    if (l.sym === '=') return l.tight ? `${l.ind}${l.key}=${v}` : `${l.ind}${l.key} = ${v}`;
    return `${l.ind}${l.sym}${l.key} =${l.tight ? '' : ' '}${v}`;
  });
  return out.join(skel.nl) + skel.trailing;
}

function runScenario(seed) {
  shape.resetShapeCache();
  const rand = rng(seed);
  let hits = 0;
  for (let s = 0; s < 150; s++) {
    const skel = genSkeleton(rand);
    for (let i = 0; i < 6; i++) {
      // the first two valid occurrences guarantee the shape is learned
      const text = fill(skel, rand, i < 2 || rand() < 0.5);
      const expected = outcome(() => parseReference(text));
      const before = shape.tryCompiled(text) !== shape.MISS;
      const actual = outcome(() => DION.parseDocument(text));
      if (before && expected.ok) hits++;
      if (expected.ok !== actual.ok) {
        assert.fail(`different result/error (seed ${seed}, skeleton ${s}, doc ${i}):\n${text}\n` +
          `expected ${JSON.stringify(expected.error || 'ok')}, got ${JSON.stringify(actual.error || 'ok')}`);
      }
      if (!expected.ok) {
        assert.deepEqual(actual.error, expected.error, `different error:\n${text}`);
        continue;
      }
      const diff = firstDiff(JSON.parse(JSON.stringify(actual.value)), JSON.parse(JSON.stringify(expected.value)))
        || firstDiff(actual.value.metadata, expected.value.metadata);
      assert.equal(diff, null, `divergence at ${diff} (seed ${seed}, skeleton ${s}, doc ${i}):\n${text}`);
      // -0 vs 0 and exact numeric values (the JSON above would erase the -0 difference)
      const d2 = firstDiff(actual.value.data, expected.value.data);
      assert.equal(d2, null, `divergence at ${d2}:\n${text}`);
      const pd = protoDiff(actual.value.data, expected.value.data, true);
      assert.equal(pd, null, `different prototype at ${pd}:\n${text}`);
    }
  }
  return hits;
}

test(`shape-cache (${shape.NATIVE ? 'native' : 'JS only'}): parity with the reference parser`, () => {
  const hits = runScenario(20261119);
  // In native mode the cache does not learn llm-profile configs (`k=v`): Rust
  // only checks skeletons with symbols. That is why it hits fewer times.
  const min = shape.NATIVE ? 100 : 200;
  assert.ok(hits > min, `cache hit only ${hits} times — the test did not exercise the fast path`);
});

test('shape-cache: JavaScript-only mode (child process without the addon)', { skip: process.env.DION_DISABLE_NATIVE === '1' }, () => {
  const child = spawnSync(process.execPath, ['--test', __filename], {
    env: { ...process.env, DION_DISABLE_NATIVE: '1' },
    encoding: 'utf8',
  });
  assert.equal(child.status, 0, child.stdout + child.stderr);
});

test('shape-cache: a shape that changes falls back to the reference parser', () => {
  shape.resetShapeCache();
  const a = '@Struct[c]\n  $host = localhost\n  #port = 5432\n';
  DION.parseDocument(a); DION.parseDocument(a);
  assert.notEqual(shape.tryCompiled(a), shape.MISS);
  const b = '@Struct[c]\n  $host = localhost\n  #ports = 5432\n'; // another key
  assert.equal(shape.tryCompiled(b), shape.MISS);
  assert.deepEqual(JSON.parse(JSON.stringify(DION.parseDocument(b))), JSON.parse(JSON.stringify(parseReference(b))));
});

test('shape-cache: a config in the llm profile (`k=v`) is learned', () => {
  shape.resetShapeCache();
  const text = DION.stringify({ metadata: {}, data: { app: { name: 'x', port: 8080, debug: false, tags: ['a'], db: { host: 'h', ssl: true } } } }, { profile: 'llm' });
  assert.match(text, /port=8080/);
  DION.parseDocument(text); DION.parseDocument(text);
  assert.equal(shape.tryCompiled(text) !== shape.MISS, !shape.NATIVE); // not in native mode
  const other = text.replace('port=8080', 'port=007').replace('debug=false', 'debug=~');
  assert.deepEqual(DION.parseDocument(other), parseReference(other));
});

test('shape-cache: the brake counts only observed documents', () => {
  // `- ` items (the skeleton does not describe them) do not turn the brake on: a new
  // shape right after them is learned on the 2nd occurrence.
  shape.resetShapeCache();
  const itens = '@Struct[l]\n- $id = 1\n  +c:\n    $n = a\n- $id = 2\n';
  for (let i = 0; i < 200; i++) DION.parseDocument(itens);
  const cfg = '@Struct[c]\n  $host = localhost\n  #port = 5432\n';
  DION.parseDocument(cfg); DION.parseDocument(cfg);
  assert.notEqual(shape.tryCompiled(cfg), shape.MISS);

  // Learnable shapes that never repeat turn the brake on: for a while the
  // cache does not learn (and does not pay for the observation).
  shape.resetShapeCache();
  for (let i = 0; i < 40; i++) DION.parseDocument(`@Struct[c]\n  #k${i} = 1\n`);
  DION.parseDocument(cfg); DION.parseDocument(cfg);
  assert.equal(shape.tryCompiled(cfg), shape.MISS);
  shape.resetShapeCache();
});

test('shape cache: a key with the text of a code placeholder keeps its name', () => {
  const DION = require('../src');
  const text = '@Struct[s]\n  $$args = hello\n  $$v(0) = x\n  +o:\n    $$args = y\n';
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(DION.parse(text).data, { s: { $args: 'hello', '$v(0)': 'x', o: { $args: 'y' } } }, `read ${i + 1}`);
  }
});
