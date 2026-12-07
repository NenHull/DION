'use strict';

/**
 * Typed lists (PENDING 1.9): `#k = [1, 2]`, `?k = [1, 0]` and
 * `*k = [dates]`. Before, `[1, 2, 3]` went out as `$list = [1, 2, 3]` and came back
 * as `["1", "2", "3"]` without warning. Round-trip in both parsers and both profiles.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const DION = require('../src');

const parsers = () => [
  ['JS', DION.parseDocument],
  ...(DION.isNativeAvailable() ? [['Rust', DION.parseDocumentNative]] : []),
];
const plain = (v) => JSON.parse(JSON.stringify(v));

const DATA = {
  s: {
    numeros: [1, 2.5, -3, 0],
    com_nulo: [1, null, 3],
    flags: [true, false, true],
    flags_nulo: [false, null],
    datas: ['2026-01-01T00:00:00Z', '2026-07-29T23:42:00-03:00', null],
    textos: ['a', 'b,c', '~', '1'],
    texto_e_data: ['2026-01-01T00:00:00Z', 'x'],
    empty: [],
    so_nulos: [null, null],
  },
};

test('reading: items follow the scalar rules, ~ is null', () => {
  const text = [
    '@Struct[a]',
    '  #n = [1, 2.5, -3, 1e3, ~]',
    '  ?b = [1, 0]',
    '  *d = [2026-01-01T00:00:00Z, ~]',
    '  #empty = []',
    '  #spaces = [  4 ,5  ]',
    '  $text = [1, 2]',
    '',
  ].join('\n');
  const expected = {
    a: {
      n: [1, 2.5, -3, 1000, null], b: [true, false], d: ['2026-01-01T00:00:00Z', null],
      empty: [], spaces: [4, 5], text: ['1', '2'],
    },
  };
  for (const [name, parse] of parsers()) {
    // 3 times: the 2nd and 3rd go through the shape-cache.
    for (let i = 0; i < 3; i++) assert.deepEqual(plain(parse(text).data), expected, name);
  }
});

test('reading: an invalid or empty item is an error with the scalar\'s code', () => {
  const cases = [
    ['#x = [1, , 2]', 'INVALID_NUMBER'],
    ['#x = [1, a]', 'INVALID_NUMBER'],
    ['#x = [+1]', 'INVALID_NUMBER'],
    ['?x = [1, 2]', 'INVALID_BOOLEAN'],
    ['?x = [true]', 'INVALID_BOOLEAN'],
    ['*x = [2026-01-01T00:00:00]', 'DATETIME_NO_TIMEZONE'],
  ];
  for (const [line, code] of cases) {
    for (const [name, parse] of parsers()) {
      assert.throws(() => parse(`@Struct[a]\n  ${line}\n`), (e) => e.code === code && e.line === 2, `${name}: ${line}`);
    }
  }
});

test('in a @Table cell, [1, 2] is still a number error', () => {
  assert.throws(() => DION.parseDocument('@Table[t] #n\n[1, 2]\n'), { code: 'INVALID_NUMBER' });
});

test('stringify picks the symbol from the items and reading back gives the same', () => {
  for (const profile of ['canonical', 'llm']) {
    const text = DION.stringify(DATA, { profile });
    const eq = profile === 'llm' ? '=' : ' = ';
    for (const [k, sym] of [['numeros', '#'], ['flags', '?'], ['datas', '*'], ['textos', '$'], ['texto_e_data', '$'], ['so_nulos', '#']]) {
      assert.ok(text.includes(`${sym}${k}${eq}[`), `${profile}: ${k} should go out with ${sym}\n${text}`);
    }
    for (const [name, parse] of parsers()) {
      for (let i = 0; i < 3; i++) assert.deepEqual(plain(parse(text).data), DATA, `${profile}/${name}`);
    }
  }
});

test('stringify refuses lists that would not read back the same', () => {
  const bad = [
    [[1, 'a'], /mixed types \(numbers and strings\)/],
    [[true, 1], /mixed types \(booleans and numbers\)/],
    [['a', null], /strings with nulls/],
    [[1, 2n], /item of type bigint/],
  ];
  for (const [list, msg] of bad) {
    assert.throws(() => DION.stringify({ s: { x: list } }), (e) => e instanceof TypeError && msg.test(e.message), String(list));
  }
});

test('a Set still goes out as &', () => {
  assert.match(DION.stringify({ s: { x: new Set(['a', 'b']) } }), /&x = \[a, b\]/);
});
