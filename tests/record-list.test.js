'use strict';

/**
 * Lists of objects with `- ` items (decision 3.6, the list from the drafts):
 * `+items:` followed by `- $field = value`, and `@Struct[name]` whose items are
 * `- `. Before, "several orders, each with a customer and items" had no text
 * form and `stringify` refused it. Reading in both parsers, errors and round
 * trip in both profiles.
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
    customer: { name: 'Ana', age: 30 },
    items: [{ sku: 'SKU-1', qty: 2, price: 9.9 }],
    paid: true,
  },
  {
    id: 1001,
    customer: { name: 'Bia', age: null },
    items: [{ sku: 'SKU-2', qty: 1, price: 19.9 }, { sku: 'SKU-3', qty: 3, price: 0.5 }],
    paid: false,
  },
];

test('reading: +name: with "- " items becomes a list of objects', () => {
  const text = [
    '@Struct[carrinho]',
    '  $dono = Ana',
    '  +items:',
    '    - $produto = Notebook',
    '      #price = 4500',
    '    // comment between items',
    '    - $produto = Mouse',
    '      #price = 120',
    '  ?aberto = 1',
    '',
  ].join('\n');
  const expected = {
    carrinho: { dono: 'Ana', items: [{ produto: 'Notebook', price: 4500 }, { produto: 'Mouse', price: 120 }], aberto: true },
  };
  for (const [name, parse] of parsers()) {
    assert.deepEqual(plain(parse(text).data), expected, name);
  }
});

test('reading: top-level list, empty item, item that starts with an object, CRLF', () => {
  const text = [
    '@Struct[l]',
    '  -',
    '  - +o:',
    '      $a = 1',
    '    #b = 2',
    '  -',
    '    $c = x',
    '  - +sub:',
    '      - x=1',
    '      - y=true',
    '@Struct[after]',
    '  $z = 1',
    '',
  ].join('\r\n');
  const expected = {
    l: [{}, { o: { a: '1' }, b: 2 }, { c: 'x' }, { sub: [{ x: 1 }, { y: true }] }],
    after: { z: '1' },
  };
  for (const [name, parse] of parsers()) {
    assert.deepEqual(plain(parse(text).data), expected, name);
  }
});

test('reading: "- " in @Table and in +list[] is still cell text', () => {
  const text = '@Table[t] $a | #b\n- x | 1\n@Struct[s]\n  +l[] $a | #b\n    - y | 2\n';
  for (const [name, parse] of parsers()) {
    assert.deepEqual(plain(parse(text).data), { t: [{ a: '- x', b: 1 }], s: { l: [{ a: '- y', b: 2 }] } }, name);
  }
});

test('errors: item outside a list, field outside an item, invalid content', () => {
  const cases = [
    ['@Struct[s]\n  $a = 1\n  - $b = 2\n', 'INVALID_LIST_ITEM', 3],          // item without +name:
    ['@Struct[s]\n  +l:\n    - $a = 1\n   $b = 2\n', 'INVALID_LIST_ITEM', 4], // field in the list's column
    ['@Struct[s]\n  +l:\n    - $a = 1\n      - $b = 2\n', 'INVALID_LIST_ITEM', 4], // list inside an item without a name
    ['@Struct[s]\n  +l:\n    - Notebook\n', 'INVALID_LIST_ITEM', 3],
    ['@Struct[s]\n  +l:\n    - > x\n', 'INVALID_LIST_ITEM', 3],
    ['@Struct[s]\n  - $a = 1\n  $b = 2\n', 'INVALID_LIST_ITEM', 3],          // field after the top-level items
    ['@Route[api]\n  - $a = 1\n', 'INVALID_LIST_ITEM', 2],                    // @Route is not a list
    ['@Struct[s]\n  +l:\n  - $a = 1\n', 'AMBIGUOUS_INDENT', 3],               // item in the +l: column
    ['@Struct[s]\n  +l:\n    - #a = x\n', 'INVALID_NUMBER', 3],
  ];
  // Rust only has to refuse: parseDocument redoes it in JS, which gives the canonical error.
  for (const [text, code, line] of cases) {
    for (const [name, parse] of [['JS', parseReference], ['parseDocument', DION.parseDocument]]) {
      assert.throws(() => parse(text), (e) => e.code === code && e.line === line, `${name}: ${JSON.stringify(text)}`);
    }
    if (DION.isNativeAvailable()) assert.throws(() => DION.parseDocumentNative(text), `Rust: ${JSON.stringify(text)}`);
  }
});

test('stringify: a list that does not fit a table goes out with "- " items and comes back the same', () => {
  const data = {
    orders: ORDERS,
    cfg: {
      mixed: [{ a: 1 }, { a: 'x' }],          // different types in the same key
      keys: [{ a: 1 }, { b: 1 }],            // different keys
      empties: [{}, {}],
      deep: [{ l: [{ m: [{ n: 1 }, { o: [1, 2] }] }] }],
    },
  };
  for (const profile of ['canonical', 'llm']) {
    const text = DION.stringify({ metadata: {}, data }, { profile });
    for (const [name, parse] of parsers()) {
      assert.deepEqual(plain(parse(text).data), plain(data), `${name} ${profile}\n${text}`);
    }
  }
});

test('stringify: item shape in both profiles; a flat list stays a table', () => {
  // Different shapes (the 2nd customer has a city): does not fit the nested header.
  const data = { orders: [{ id: 1, customer: { name: 'Ana' }, ok: true }, { id: 2, customer: { name: 'Bia', city: 'Recife' }, ok: false }] };
  assert.equal(DION.stringify({ metadata: {}, data }), [
    '@Struct[orders]',
    '  - #id = 1',
    '    %customer = name:Ana',
    '    ?ok = 1',
    '  - #id = 2',
    '    %customer = name:Bia, city:Recife',
    '    ?ok = 0',
    '',
  ].join('\n'));
  assert.equal(DION.stringify({ metadata: {}, data }, { profile: 'llm' }), [
    '@Struct[orders]',
    '- id=1',
    '  %customer=name:Ana',
    '  ok=true',
    '- id=2',
    '  %customer=name:Bia, city:Recife',
    '  ok=false',
    '',
  ].join('\n'));
  // Flat items: a table, as before (it is shorter).
  assert.match(DION.stringify({ metadata: {}, data: { s: { l: [{ x: 1 }, { x: 2 }] } } }), /\+l\[\] #x\n/);
});

test('stringify: a list that mixes objects and other values is refused', () => {
  assert.throws(() => DION.stringify({ metadata: {}, data: { s: { l: [{ a: 1 }, 2] } } }), /mixes objects/);
  assert.throws(() => DION.stringify({ metadata: {}, data: { s: { l: [{ a: 1 }, null] } } }), /mixes objects/);
  assert.throws(() => DION.stringify({ metadata: {}, data: { s: { l: new Set([{ a: 1 }]) } } }), /a Set with objects/);
});

test('stringify: the generated writer (3rd call) gives the same output for items', () => {
  const doc = { metadata: {}, data: { orders: ORDERS } };
  const first = DION.stringify(doc);
  DION.stringify(doc);
  assert.equal(DION.stringify(doc), first);
});

test('content after "- ": lexLine gives the same token as the Lexer, or null', () => {
  const { Lexer, lexLine } = require('../src/lexer/lexer');
  const { DEFAULT_LIMITS } = require('../src/core/limits');
  const BS = String.fromCharCode(92);
  const pieces = ['$', '#', '?', '%', '&', '+', '-', '/', '@', '>', '=', ' = ', ' ', '\t', '\r',
    'a', '[]', '[', ']', ':', '|', BS, ',', '~', '1', 'x y', 'ç', '(', ')'];
  const strip = (t) => {
    const o = { ...t };
    for (const k of ['line', 'column', 'offset', 'indent']) delete o[k];
    return Object.fromEntries(Object.entries(o).sort());
  };
  let seed = 3;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let fast = 0;
  for (let i = 0; i < 20000; i++) {
    let c = '';
    for (let n = 1 + Math.floor(rnd() * 6); n > 0; n--) c += pieces[Math.floor(rnd() * pieces.length)];
    const got = lexLine(c);
    if (!got) continue;
    fast++;
    assert.deepEqual(strip(got), strip(new Lexer(c, DEFAULT_LIMITS).tokenize()[0]), JSON.stringify(c));
  }
  assert.ok(fast > 5000);
});
