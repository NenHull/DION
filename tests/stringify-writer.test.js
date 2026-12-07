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
  // 250 levels: above the default maxDepth (64), so the reading asks for more.
  assert.equal(JSON.stringify(DION.parse(DION.stringify(value), { limits: { maxDepth: 300 } }).data), JSON.stringify(value));
});

test('stringify: a string that looks like a date cannot carry lines or directives', () => {
  const text = DION.stringify({ s: { x: '0000-00-00T00:00:00\n?admin = 1\n@Struct[pwn]\n$a = Z' } });
  assert.deepEqual(Object.keys(DION.parse(text).data), ['s']);
  assert.equal(DION.parse(text).data.s.x, '0000-00-00T00:00:00\n?admin = 1\n@Struct[pwn]\n$a = Z');
  assert.ok(DION.stringify({ s: { d: '2026-01-01T10:00:00.5+03:00' } }).includes('*d = '));
});

test('stringify: column, block and metadata names cannot inject lines', () => {
  const rows = [{ 'a|$b': 1 }, { 'a|$b': 2 }];
  assert.deepEqual(DION.parse(DION.stringify({ rows })).data.rows, rows);
  assert.throws(() => DION.stringify({ 'x]\n@Struct[pwn]': { a: 1 } }), TypeError);
  assert.throws(() => DION.stringify({ t: [{ o: { 'a\nb': 1 } }] }), TypeError);
  assert.throws(() => DION.stringify({ metadata: { sign: { algo: 'x]\n@Struct[p]', hash: 'ab' } }, data: { s: { a: 1 } } }), TypeError);
  assert.throws(() => DION.stringify({ metadata: { nonce: { time: '2026-01-01T00:00:00Z', id: undefined } }, data: { s: { a: 1 } } }), TypeError);
});

test('stringify: every top-level value that is not an object goes into one @Struct[data]', () => {
  assert.deepEqual(DION.parse(DION.stringify({ b0: 'a', b1: { x: 1 }, b2: 'c' })).data, { data: { b0: 'a', b2: 'c' }, b1: { x: 1 } });
  assert.throws(() => DION.stringify({ data: { x: 1 }, b: 's' }), TypeError);
});

test('stringify: a Map is written as an object', () => {
  const m = new Map([['b', '1'], ['a', '2']]);
  assert.deepEqual(DION.parse(DION.stringify({ s: { m } })).data, { s: { m: { b: '1', a: '2' } } });
  assert.deepEqual(DION.parse(DION.stringify({ t: [new Map([['a', 1]]), new Map([['a', 2]])] })).data, { t: [{ a: 1 }, { a: 2 }] });
  assert.throws(() => DION.stringify({ s: { m: new Map([[1, 'a']]) } }), TypeError);
});

test('stringify: refuses non-finite numbers, keeps top-level Set, sorts % maps and keeps trailing spaces in @Blob', () => {
  // Non-finite numbers in struct, repeated struct (JIT), typed list and large table (JIT)
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => DION.stringify({ s: { x: bad } }), TypeError);
    assert.throws(() => DION.stringify({ s: { xs: [1, bad] } }), TypeError);
  }
  const goodStruct = { s: { x: 1, y: 2 } };
  DION.stringify(goodStruct);
  DION.stringify(goodStruct); // compiles struct writer
  assert.throws(() => DION.stringify({ s: { x: NaN, y: 2 } }), TypeError);
  const bigTable = Array.from({ length: 20 }, (_, i) => ({ a: i }));
  DION.stringify({ t: bigTable }); // compiles row writer
  bigTable[19] = { a: Infinity };
  assert.throws(() => DION.stringify({ t: bigTable }), TypeError);

  // Top-level Set goes into @Struct[data] instead of an empty @Struct
  const setText = DION.stringify({ tags: new Set(['a', 'b']) });
  assert.ok(setText.includes('&tags = [a, b]'));
  assert.deepEqual(DION.parse(setText).data, { data: { tags: ['a', 'b'] } });

  // propertyOrder: 'sorted' sorts keys inside compact % maps too
  const m1 = DION.stringify({ s: { m: { z: '1', a: '2' } } }, { propertyOrder: 'sorted' });
  const m2 = DION.stringify({ s: { m: { a: '2', z: '1' } } }, { propertyOrder: 'sorted' });
  assert.equal(m1, m2);
  assert.ok(m1.includes('%m = a:2, z:1'));

  // Trailing spaces on the last line of a @Blob are not stripped
  const blobDoc = { b: 'line1\nline2   ' };
  assert.deepEqual(DION.parse(DION.stringify(blobDoc)).data, blobDoc);
});
