'use strict';

/**
 * Header with a nested schema (decision 3.7, "form B"):
 *
 *   @Table[orders] #id | +customer($name | $city) | +items[]($sku | #qty) | $status
 *   1000 | Ana | Recife | paid
 *     SKU-1 | 2
 *
 * The header describes the inner object and list; each record is a positional
 * line and the list items come right below it, indented further. No
 * key repeats. Reading, errors and round trip in both profiles.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const DION = require('../src');
const { parse: parseReference } = require('../src/parser/parser');

const parsers = () => [
  ['JS', (t) => parseReference(t)],
  ['parseDocument', DION.parseDocument],
  ...(DION.isNativeAvailable() ? [['Rust', DION.parseDocumentNative]] : []),
];
const plain = (v) => JSON.parse(JSON.stringify(v));

const ORDERS = [
  {
    id: 1000,
    data: '2026-10-10T00:00:00Z',
    customer: { name: 'Ana', end: { city: 'Recife', uf: 'PE' } },
    items: [{ sku: 'SKU-1', qty: 2, price: 9.9 }, { sku: 'SKU-2', qty: 1, price: 19.9 }],
    total: 39.7,
    paid: true,
  },
  {
    id: 1001,
    data: '2026-10-11T00:00:00Z',
    customer: { name: 'Bia', end: { city: null, uf: 'SP' } },
    items: [],
    total: 0,
    paid: false,
  },
];

test('reading: @Table with an object and a list in the header', () => {
  const text = [
    '@Table[orders] #id | +customer($name | +end($city | $uf)) | +items[]($sku | #qty) | ?paid',
    '1000 | Ana | Recife | PE | 1',
    '  SKU-1 | 2',
    '  // comment between items',
    '  SKU-2 | 1',
    '1001 | Bia | ~ | SP | 0',
    '@Struct[after]',
    '  $z = 1',
    '',
  ].join('\n');
  const expected = {
    orders: [
      { id: 1000, customer: { name: 'Ana', end: { city: 'Recife', uf: 'PE' } }, items: [{ sku: 'SKU-1', qty: 2 }, { sku: 'SKU-2', qty: 1 }], paid: true },
      { id: 1001, customer: { name: 'Bia', end: { city: null, uf: 'SP' } }, items: [], paid: false },
    ],
    after: { z: '1' },
  };
  for (const [name, parse] of parsers()) {
    const data = parse(text).data;
    assert.deepEqual(plain(data), expected, name);
    // The list stays at its header position, not at the end of the object.
    assert.deepEqual(Object.keys(data.orders[0]), ['id', 'customer', 'items', 'paid'], name);
  }
});

test('reading: +list[] nested inside @Struct, with a list inside an item', () => {
  const text = [
    '@Struct[r]',
    'id=1',
    '+orders[] #id|+items[]($sku|+parts[](#n))',
    ' 7',
    '  A',
    '   5',
    '   6',
    '  B',
    ' 8',
    'end=true',
    '',
  ].join('\r\n');
  const expected = {
    r: { id: 1, orders: [{ id: 7, items: [{ sku: 'A', parts: [{ n: 5 }, { n: 6 }] }, { sku: 'B', parts: [] }] }, { id: 8, items: [] }], end: true },
  };
  for (const [name, parse] of parsers()) {
    assert.deepEqual(plain(parse(text).data), expected, name);
  }
});

test('reading: a table without a "+" column stays the same (indented lines are records)', () => {
  const text = '@Table[t] #a | $b\n1 | x\n  2 | y\n';
  for (const [name, parse] of parsers()) {
    assert.deepEqual(plain(parse(text).data), { t: [{ a: 1, b: 'x' }, { a: 2, b: 'y' }] }, name);
  }
});

test('errors: header and lines', () => {
  const cases = [
    ['@Table[p] +c($n|+l[](#a))|#id\n', 'INVALID_TABLE_HEADER', 1],   // list inside an object
    ['@Table[p] +l[](#a)|+m[](#b)|#id\n', 'INVALID_TABLE_HEADER', 1], // two lists at the same level
    ['@Table[p] +l[](#a)\n', 'INVALID_TABLE_HEADER', 1],              // record with no cell
    ['@Table[p] +c($n|#id\n', 'INVALID_TABLE_HEADER', 1],             // open parenthesis
    ['@Table[p] +c()|#id\n', 'INVALID_TABLE_HEADER', 1],
    ['@Table[p] +c|#id\n', 'INVALID_TABLE_HEADER', 1],                // no parentheses
    ['@Table[p] +c[](#x)x|#id\n', 'INVALID_TABLE_HEADER', 1],
    ['@Table[p] #id|+c(^x)\n', 'INVALID_TABLE_HEADER', 1],
    ['@Table[p] #id|+c($a)\n1\n', 'TABLE_MISSING_COLUMN', 2],
    ['@Table[p] #id|+l[](#a)\n1\n  2\n 3\n', 'INVALID_LIST_ROW', 4],   // indent with no level
    ['@Table[p] #id|+c($a)\n1|x\n  2|y\n', 'INVALID_LIST_ROW', 3],     // indented with no list
    ['@Table[p] #id|+l[](#a)\n1\n  $x = 2\n', 'INVALID_LIST_ROW', 3],
    ['@Table[p] #id|+l[](#a)\n1\n  x\n', 'INVALID_NUMBER', 3],
    ['@Table[p] #id|+c($__proto__)\n', 'PROTOTYPE_POLLUTION', 1],
    ['@Stream[s] #id|+c($a)\n', 'INVALID_TABLE_HEADER', 1],
    ['@Struct[s]\n  +l[] #id|+c($a\n', 'INVALID_TABLE_HEADER', 2],
  ];
  // Rust refuses the nested header and parseDocument redoes it in JS, which gives the canonical error.
  for (const [text, code, line] of cases) {
    for (const [name, parse] of [['JS', parseReference], ['parseDocument', DION.parseDocument]]) {
      assert.throws(() => parse(text), (e) => e.code === code && (e.line === line || e.line === undefined),
        `${name}: ${JSON.stringify(text)}`);
    }
  }
});

test('errors: a nested header in columnar mode is refused', () => {
  assert.throws(() => DION.parseTable('@Table[p] #id|+c($a)\n1|x\n'), (e) => e.code === 'INVALID_TABLE_HEADER');
});

test('stringify: the same shape in every record goes out with a nested header', () => {
  const data = { orders: ORDERS };
  assert.equal(DION.stringify({ metadata: {}, data }), [
    '@Table[orders] #id | *data | +customer($name | +end($city | $uf)) | +items[]($sku | #qty | #price) | #total | ?paid',
    '1000 | 2026-10-10T00:00:00Z | Ana | Recife | PE | 39.7 | 1',
    '  SKU-1 | 2 | 9.9',
    '  SKU-2 | 1 | 19.9',
    '1001 | 2026-10-11T00:00:00Z | Bia | ~ | SP | 0 | 0',
    '',
  ].join('\n'));
  assert.equal(DION.stringify({ metadata: {}, data: { s: { orders: ORDERS } } }, { profile: 'llm' }), [
    '@Struct[s]',
    '+orders[] #id|*data|+customer($name|+end($city|$uf))|+items[]($sku|#qty|#price)|#total|?paid',
    ' 1000|2026-10-10T00:00:00Z|Ana|Recife|PE|39.7|1',
    '  SKU-1|2|9.9',
    '  SKU-2|1|19.9',
    ' 1001|2026-10-11T00:00:00Z|Bia|~|SP|0|0',
    '',
  ].join('\n'));
});

test('stringify: round trip, including special cells and lists at several levels', () => {
  const data = {
    orders: ORDERS,
    especiais: [
      { a: '$5', o: { b: '--x' }, l: [{ c: '@y', d: '' }, { c: '- z', d: 'a|b' }] },
      { a: '', o: { b: null }, l: [{ c: '#n', d: '"q"' }] },
    ],
    fundo: [{ id: 1, l: [{ id: 2, l: [{ id: 3, o: { k: true } }] }] }],
    cfg: { orders: ORDERS, n: 1 },
  };
  for (const profile of ['canonical', 'llm']) {
    const text = DION.stringify({ metadata: {}, data }, { profile });
    assert.match(text, /@Table\[especiais\]/, profile);
    assert.match(text, /@Table\[fundo\]/, profile);
    for (const [name, parse] of parsers()) {
      assert.deepEqual(plain(parse(text).data), plain(data), `${name} ${profile}\n${text}`);
    }
  }
});

test('stringify: shapes that do not fit the nested header keep "- " items', () => {
  const cases = {
    nullObject: [{ a: 1, o: { x: 1 } }, { a: 2, o: null }],
    objectKeys: [{ a: 1, o: { x: 1 } }, { a: 2, o: { y: 1 } }],
    twoLists: [{ a: 1, l: [{ x: 1 }], m: [{ y: 1 }] }],
    listInObject: [{ a: 1, o: { l: [{ x: 1 }] } }],
    nameWithParenthesis: [{ 'a(b)': 1, o: { x: 1 } }],
    onlyEmptyObject: [{ o: {} }],
  };
  for (const [name, l] of Object.entries(cases)) {
    for (const profile of ['canonical', 'llm']) {
      const text = DION.stringify({ metadata: {}, data: { l } }, { profile });
      assert.match(text, /^@Struct\[l\]\n *- /, `${name} ${profile}\n${text}`);
      for (const [name, parse] of parsers()) {
        assert.deepEqual(plain(parse(text).data), plain({ l }), `${name} ${name} ${profile}`);
      }
    }
  }
});
