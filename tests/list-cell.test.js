'use strict';

/**
 * List column: a list of simple values in a cell (decision 3.8).
 *
 *   @Table[items] #id | $tags[] | #scores[] | +meta(#version)
 *   1 | [a, b] | [7, 8.5] | 3
 *
 * `$tags[]` (and `#`, `?`, `*`) reads the cell with the symbol's inline list
 * rules (Data Model §8). It applies in @Table, in `+list[]` and in the nested
 * header. Before, `$tags[]` in a header became the key "tags[]" and a
 * record with `tags: ["a"]` only went out with `- ` items.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const DION = require('../src');
const { parse: parseReference } = require('../src/parser/parser');
const { DionStreamCore } = require('../src/stream-core');

const parsers = () => [
  ['JS', (t) => parseReference(t)],
  ['parseDocument', DION.parseDocument],
  ...(DION.isNativeAvailable() ? [['Rust', DION.parseDocumentNative]] : []),
];
const plain = (v) => JSON.parse(JSON.stringify(v));

test('reading: list columns in @Table, +list[] and nested header', () => {
  const text = [
    '@Table[t] #id | $tags[] | #scores[] | ?flags[] | *dates[]',
    '1 | [a\\|b, c\\,d, \\[x\\], ~] | [1, ~, 2.5] | [1, 0] | [2026-01-01T00:00:00Z, ~]',
    '2 | [] | ~ |  | []',
    '@Struct[s]',
    '  +l[] #id | $t[]',
    '    1 | [x, y]',
    '@Table[p] #id | +c($name | $nicknames[]) | +items[]($sku | #sizes[])',
    '1 | Ana | [annie]',
    '  A | [1, 2]',
    '',
  ].join('\n');
  const expected = {
    t: [
      { id: 1, tags: ['a|b', 'c,d', '[x]', '~'], scores: [1, null, 2.5], flags: [true, false], dates: ['2026-01-01T00:00:00Z', null] },
      { id: 2, tags: [], scores: null, flags: null, dates: [] },
    ],
    s: { l: [{ id: 1, t: ['x', 'y'] }] },
    p: [{ id: 1, c: { name: 'Ana', nicknames: ['annie'] }, items: [{ sku: 'A', sizes: [1, 2] }] }],
  };
  for (const [name, parse] of parsers()) {
    assert.deepEqual(plain(parse(text).data), expected, name);
  }
});

test('reading: columnar mode and @Stream in streaming', () => {
  const cols = DION.parseTable('@Table[t] #id | $tags[]\n1 | [a, b]\n2 | ~\n');
  assert.deepEqual(plain(cols.t.data), { id: [1, 2], tags: [['a', 'b'], null] });
  assert.deepEqual(cols.t.types, ['#', '$[]']);

  const rows = [];
  const core = new DionStreamCore({}, (event) => rows.push(plain(event.data)));
  core.write(Buffer.from('@Stream[s] #id | #v[]\n1 | [1, 2]\n'));
  core.end();
  assert.deepEqual(rows, [{ id: 1, v: [1, 2] }]);
});

test('errors: a cell that is not a list, an invalid item, a symbol without a list', () => {
  const cases = [
    ['@Table[t] #id | $tags[]\n1 | a, b\n', 'TABLE_WRONG_TYPE', 2],
    ['@Table[t] #id | #n[]\n1 | [1, x]\n', 'INVALID_NUMBER', 2],
    ['@Table[t] #id | #n[]\n1 | [1, , 2]\n', 'INVALID_NUMBER', 2],
    ['@Table[t] #id | %m[]\n', 'INVALID_TABLE_HEADER', 1],
    ['@Table[t] #id | +c(&s[])\n', 'INVALID_TABLE_HEADER', 1],
    ['@Table[t] #id | +c($s[x])\n', 'INVALID_TABLE_HEADER', 1],
    ['@Struct[s]\n  +l[] #id | ?f[]\n    1 | [yes]\n', 'INVALID_BOOLEAN', 3],
  ];
  // Rust refuses list columns; parseDocument redoes it in JS, which gives the canonical error.
  for (const [text, code, line] of cases) {
    for (const [name, parse] of [['JS', parseReference], ['parseDocument', DION.parseDocument]]) {
      assert.throws(() => parse(text), (e) => e.code === code && (e.line === line || e.line === undefined),
        `${name}: ${JSON.stringify(text)}`);
    }
  }
});

test('stringify: a list of simple values goes into the cell', () => {
  const data = { items: [{ id: 1, tags: ['a', 'b'], meta: { v: 1 } }, { id: 2, tags: [], meta: { v: 2 } }] };
  assert.equal(DION.stringify({ metadata: {}, data }), [
    '@Table[items] #id | $tags[] | +meta(#v)',
    '1 | [a, b] | 1',
    '2 | [] | 2',
    '',
  ].join('\n'));
  // No object inside: a simple header with the list column.
  assert.equal(DION.stringify({ metadata: {}, data: { s: { l: [{ id: 1, n: [1, null] }, { id: 2, n: null }] } } }, { profile: 'llm' }), [
    '@Struct[s]',
    '+l[] #id|#n[]',
    ' 1|[1, ~]',
    ' 2|~',
    '',
  ].join('\n'));
});

test('stringify: round trip in both profiles', () => {
  const data = {
    t: [
      { id: 1, tags: ['a|b', 'c,d', '[x]', '~', 'l1\nl2', ':'], n: [1, null, -2.5e-7], f: [true, false], d: ['2026-01-01T00:00:00Z', null] },
      { id: 2, tags: [], n: null, f: [], d: [] },
    ],
    mixed: [{ id: 1, d: ['2026-01-01T00:00:00Z', 'text'] }],
    orders: [{ id: 1, items: [{ sku: 'A', colors: ['blue'] }, { sku: 'B', colors: [] }] }],
    s: { l: [{ id: 1, t: ['x'] }] },
  };
  for (const profile of ['canonical', 'llm']) {
    const text = DION.stringify({ metadata: {}, data }, { profile });
    assert.match(text, /\$tags\[\]/, profile);
    for (const [name, parse] of parsers()) {
      assert.deepEqual(plain(parse(text).data), plain(data), `${name} ${profile}\n${text}`);
    }
  }
});

test('stringify: a key ending in "[]" and lists with no cell form do not use a list column', () => {
  const text = DION.stringify({ metadata: {}, data: { t: [{ 'x[]': 1 }, { 'x[]': 2 }] } });
  assert.doesNotMatch(text, /@Table/); // the key would be read as a list column
  // A space at the ends and [''] do not come back the same in any list (neither in the cell
  // nor in `- `): an error, instead of the silent loss from before.
  for (const data of [{ t: [{ id: 1, l: [' a'] }] }, { t: [{ id: 1, l: [''] }] }]) {
    assert.throws(() => DION.stringify({ metadata: {}, data }), TypeError, JSON.stringify(data));
  }
  const ok = { t: [{ 'x[]': 1 }, { 'x[]': 2 }] };
  assert.deepEqual(plain(parseReference(DION.stringify({ metadata: {}, data: ok })).data), ok);
});
