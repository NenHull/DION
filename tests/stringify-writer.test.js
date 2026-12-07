'use strict';

// Row writer generated per shape (canonical-stringifier.js): the output
// must be the same as the generic writer's, including where generating code is
// forbidden (CSP), and a column name never becomes code.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const DION = require('../src');

const SRC = path.join(__dirname, '..', 'src');
// Compares only the data (JSON), without depending on the objects' shape.
const plain = (v) => JSON.parse(JSON.stringify(v));

function trickyRows(n) {
  const texts = ['Ana', '', 'a|b', '"q"', 'x\\y', 'new\nline', '$x', '--', '//c', ' pad', '~', '0', 'k:v, w', 'ç'];
  return Array.from({ length: n }, (_, i) => ({
    name: texts[i % texts.length],
    n: [0, -0, 1.5, -3, 1e21, null][i % 6],
    ok: i % 4 === 3 ? null : i % 2 === 0,
    when: i % 5 === 4 ? null : '2026-11-24T10:00:00Z',
    obs: i % 3 ? texts[(i * 7) % texts.length] : undefined,
  }));
}

/** The same document written in a process where `new Function` is forbidden. */
function stringifyWithoutCodegen(doc, opts) {
  const script = `
    const DION = require(${JSON.stringify(SRC)});
    let blocked = false;
    try { new Function('return 1'); } catch { blocked = true; }
    if (!blocked) throw new Error('code generation should be forbidden');
    const doc = JSON.parse(process.argv[1]);
    process.stdout.write(DION.stringify(doc, JSON.parse(process.argv[2])));`;
  return execFileSync(process.execPath, ['--disallow-code-generation-from-strings', '-e', script,
    JSON.stringify(doc), JSON.stringify(opts || {})], { encoding: 'utf8' });
}

test('generated writer: same output as the generic one (no code generation), in both profiles', () => {
  // undefined does not survive the child process's JSON: it becomes null (same output: "~").
  const rows = trickyRows(64).map((r) => ({ ...r, obs: r.obs === undefined ? null : r.obs }));
  const doc = { metadata: {}, data: { t: rows, cfg: { list: rows.slice(0, 20) } } };
  for (const opts of [undefined, { profile: 'llm' }]) {
    const here = DION.stringify(doc, opts);
    assert.equal(here, stringifyWithoutCodegen(doc, opts), `profile ${opts ? opts.profile : 'canonical'}`);
    assert.deepEqual(DION.parseDocument(here).data.t.map((r) => r.name), rows.map((r) => r.name));
  }
});

test('generated struct: same output as the generic loop (no code generation)', () => {
  const cfg = {
    app: { name: 'API', version: '2.0', debug: false, port: 0, neg: -0, big: 1e21, start: '2026-11-24T10:00:00Z', empty: '', none: null },
    text: { a: 'x|y', b: '"q"', c: 'new\nline', d: ' pad', e: '~', f: '1', g: 'k:v', h: 'ç' },
    mapa: { k1: 'v1', 'k 2': 'v:2', k3: 'a,b' },
    list: [1, 2.5, null],
    texts: ['one', 'two'],
    flags: [true, false],
    regs: [{ a: 1, b: 'x' }, { a: 2, b: 'y' }],
    empty: {},
    fundo: { n1: { n2: { n3: { x: 1 } } } },
  };
  const doc = { metadata: {}, data: { cfg } };
  // The 3rd call already uses the generated writers (generated on the 2nd).
  DION.stringify(doc); DION.stringify(doc);
  const here = DION.stringify(doc);
  assert.equal(here, stringifyWithoutCodegen(doc));
  assert.deepEqual(DION.parseDocument(here).data.cfg.app.name, 'API');
});

test('generated struct: a malicious key becomes a literal; an invalid key still gives an error', () => {
  // No "=" and no spaces at the ends: valid keys in @Struct.
  const evil = { 'a"];globalThis.__pwned2++;//': 1, "b'+(globalThis.__pwned2++)+'": 'x', 'c\\': true, '${x}': 2 };
  for (let i = 0; i < 3; i++) {
    const text = DION.stringify({ metadata: {}, data: { s: evil } });
    assert.deepEqual(plain(DION.parseDocument(text).data.s), evil);
  }
  assert.equal(globalThis.__pwned2, undefined);
  for (let i = 0; i < 3; i++) {
    assert.throws(() => DION.stringify({ metadata: {}, data: { s: { ok: 1, 'a=b': 2 } } }), /cannot be represented/);
  }
});

test('generated writer: a column name becomes a literal, never code', () => {
  const evil = ['a"];globalThis.__pwned=1;//', "b'+(globalThis.__pwned=2)+'", 'c\\', 'd e', '${x}'];
  const rows = Array.from({ length: 40 }, (_, i) => Object.fromEntries(evil.map((k, c) => [k, `v${i}-${c}`])));
  const text = DION.stringify({ metadata: {}, data: { t: rows } });
  assert.equal(globalThis.__pwned, undefined);
  assert.deepEqual(plain(DION.parseDocument(text).data.t), rows);
});

test('generated writer: different shapes do not mix in the cache', () => {
  const a = Array.from({ length: 20 }, (_, i) => ({ x: i, y: 'a' }));
  const b = Array.from({ length: 20 }, (_, i) => ({ x: `t${i}`, y: 'a' })); // same keys, another type
  const c = Array.from({ length: 20 }, (_, i) => ({ y: 'a', x: i }));      // same keys, another order
  for (const rows of [a, b, c, a]) {
    assert.deepEqual(plain(DION.parseDocument(DION.stringify({ metadata: {}, data: { t: rows } })).data.t), rows);
  }
});

test('stringify: a Date becomes a * field (like JSON.stringify\'s toISOString), everywhere', () => {
  const d = new Date('2026-01-01T00:00:00Z');
  const value = {
    m: [{ ts: d, v: 1 }, { ts: d, v: 2 }],
    s: { ts: d, l: [d, d], o: [{ a: { d } }, { a: { d } }] },
    n: [{ x: { y: d }, z: [1] }, { x: { y: d } }],
  };
  for (const profile of [undefined, 'llm']) {
    const text = DION.stringify(value, { profile });
    assert.match(text, /\*ts/);
    assert.equal(JSON.stringify(DION.parse(text).data), JSON.stringify(value), profile);
  }
  assert.equal(value.m[0].ts, d, 'the input data does not change');
  assert.throws(() => DION.stringify({ a: { d: new Date('x') } }), /invalid date/);
});

test('stringify: a list item that does not come back the same (spaces at the ends, [""]) is an error, not a loss', () => {
  for (const a of [[' x'], ['x '], [''], ['a', '\u00a0'], new Set([' x'])]) {
    assert.throws(() => DION.stringify({ s: { a } }), /spaces at the ends/, JSON.stringify([...a]));
  }
  assert.deepEqual(DION.parse(DION.stringify({ s: { a: ['', ''] } })).data.s.a, ['', '']);
  assert.deepEqual(DION.parse(DION.stringify({ s: { a: ['a b', 'c'] } })).data.s.a, ['a b', 'c']);
});

test('stringify: a very deep Date also becomes text (the internal signal never escapes)', () => {
  let o = { d: new Date(0) };
  for (let i = 0; i < 250; i++) o = { x: o };
  const value = { a: o };
  assert.equal(JSON.stringify(DION.parse(DION.stringify(value)).data), JSON.stringify(value));
});
