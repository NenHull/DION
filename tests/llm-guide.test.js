'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const DION = require('../src');

const llm = (v) => DION.stringify(v, { profile: 'llm' });

test('llmGuide: a simple table explains only the table and the types used', () => {
  const g = DION.llmGuide(llm({ users: [{ id: 1, name: 'Ana', active: true }, { id: 2, name: 'Bia', active: false }] }));
  assert.equal(g, 'DION: @Table[t] #a|$b, 1 row per record. $text #number ?1/0');
  const series = DION.llmGuide(llm({ m: [{ ts: new Date('2026-01-01T00:00:00Z'), v: 1.5 }, { ts: new Date('2026-01-02T00:00:00Z'), v: 2 }] }));
  assert.equal(series, 'DION: @Table[t] #a|$b, 1 row per record. #number *date');
});

test('llmGuide: config in the llm profile', () => {
  const g = DION.llmGuide(llm({ app: { name: 'shop', port: 8080, db: { host: 'x', port: 1, user: 'a', ssl: true } } }));
  assert.equal(g, 'DION: @Struct[s]: k=v (true/false), 1 per line; +k: object (indented fields)');
});

test('llmGuide: the canonical profile shows fields with a symbol', () => {
  const g = DION.llmGuide(DION.stringify({ app: { name: 'shop', tags: ['a', 'b'] } }));
  assert.equal(g, 'DION: @Struct[s]: $k = v, 1 per line; [a, b] = list. $text');
});

test('llmGuide: nested header, list column, null and quotes', () => {
  const g = DION.llmGuide(llm({
    orders: [
      { id: 1, customer: { name: 'Ana' }, items: [{ sku: 'A', qty: 1 }], tags: ['x'], note: null },
      { id: 2, customer: { name: 'Bia' }, items: [], tags: [], note: 'a|b' },
    ],
  }));
  for (const part of ['@Table[t]', '+o($x|$y)', '+l[](#c)', '$t[] = list', '~null', '"..." = text']) assert.ok(g.includes(part), `${part} in: ${g}`);
  assert.ok(!g.includes('@Struct'), g);
});

test('llmGuide: "- " items, record list, map and blob', () => {
  const g = DION.llmGuide(llm({
    order: {
      id: 1,
      items: [{ sku: 'A', qty: 1 }],
      deliveries: [{ address: { street: 'x' }, dates: [{ d: 1 }] }],
      events: [{ type: 'a', extra: { x: 1 } }, { type: 'b' }],
    },
    note: 'line 1\nline 2',
  }));
  for (const part of ['@Struct[s]: k=v', '+k[] #a|$b', '+o($x|$y)', '+l[](#c)', '"- " starts', '@Blob[t]']) assert.ok(g.includes(part), `${part} in: ${g}`);
  const map = DION.llmGuide('@Struct[s]\n%m=a:1, b:2\n');
  assert.ok(map.includes('%k=a:1, b:2 = map'), map);
});

test('llmGuide: in Portuguese and an invalid language', () => {
  const t = llm({ t: [{ a: 1, b: 'x' }] });
  assert.equal(DION.llmGuide(t, { lang: 'pt' }), 'DION: @Table[t] #a|$b, 1 linha por registro. $texto #número');
  assert.equal(DION.llmGuide(t, { lang: 'en' }), DION.llmGuide(t));
  assert.throws(() => DION.llmGuide(t, { lang: 'es' }), TypeError);
});

test('llmGuide: & is documented as a set (not base64) and exported from ESM', async () => {
  const doc = '@Struct[s]\n  &tags = [a, b]\n';
  assert.ok(DION.llmGuide(doc).includes('&set [a, b]'));
  assert.ok(!DION.llmGuide(doc).includes('base64'));
  assert.ok(DION.llmGuide(doc, { lang: 'pt' }).includes('&conjunto [a, b]'));
  const esm = await import('../src/index.mjs');
  assert.equal(esm.llmGuide, DION.llmGuide);
});

test('llmGuide: never mentions a block the text does not have (random data)', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const scalar = () => pick([1, 2.5, -3, true, false, null, 'a', 'b c', 'x|y', '', new Date('2026-01-02T03:04:05Z')]);
  for (let i = 0; i < 300; i++) {
    const value = {};
    const n = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < n; k++) {
      const kind = pick(['table', 'struct', 'blob']);
      if (kind === 'table') value[`t${k}`] = [{ a: scalar(), b: 'x' }, { a: scalar(), b: 'y' }].map((r) => ({ a: r.a === null ? 1 : r.a, b: r.b }));
      else if (kind === 'struct') value[`s${k}`] = { a: scalar(), b: { c: scalar() } };
      else value[`b${k}`] = 'one\ntwo';
    }
    let text;
    try {
      text = llm(value);
    } catch {
      continue; // mixed types in a column: stringify refuses
    }
    const g = DION.llmGuide(text);
    for (const block of ['@Table', '@Struct', '@Blob']) {
      assert.equal(g.includes(block), text.includes(`${block}[`), `${block}\n${text}\n${g}`);
    }
    assert.ok(g.length < 200, g);
  }
});
