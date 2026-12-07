'use strict';

/**
 * The stringify `llm` profile and struct fields without a symbol (`field=value`,
 * type inferred from the value). Round-trip in both parsers when the addon is present.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const DION = require('../src');

const parsers = () => [
  ['JS', DION.parseDocument],
  ...(DION.isNativeAvailable() ? [['Rust', DION.parseDocumentNative]] : []),
];
const plain = (v) => JSON.parse(JSON.stringify(v));

test('field without a symbol: type inferred from the value', () => {
  const text = [
    '@Struct[c]',
    ' name=Server A',
    ' port=8080',
    ' rate=-1.5e3',
    ' active=true',
    ' debug=false',
    ' nickname=~',
    ' code=007',
    ' positive=+1',
    ' huge=1e999',
    ' quoted="true"',
    ' tags=[a, b, a]',
    ' +sub:',
    '  route=/api?x=1',
    ' after=1',
    '',
  ].join('\n');
  const expected = {
    c: {
      name: 'Server A', port: 8080, rate: -1500, active: true, debug: false, nickname: null,
      code: '007', positive: '+1', huge: '1e999', quoted: 'true', tags: ['a', 'b', 'a'],
      sub: { route: '/api?x=1' }, after: 1,
    },
  };
  for (const [name, parse] of parsers()) assert.deepEqual(plain(parse(text).data), expected, name);
});

test('a line without a symbol that is not a field is still an error', () => {
  for (const line of ['  ^x = 1', '  no equals']) {
    for (const [name, parse] of parsers()) {
      assert.throws(() => parse(`@Struct[a]\n${line}\n`), (e) => e.code === 'UNKNOWN_SYMBOL', `${name}: ${line}`);
    }
  }
});

test('llm profile: scalars without a symbol only when they read back the same', () => {
  const data = {
    c: {
      name: 'Ana', n: 8080, f: -1.5, ok: true, nothing: null, data: '2026-07-30T02:42:00Z',
      num_txt: '42', bool_txt: 'false', tilde: '~', zero: '007', empty: '', space: ' x ',
      quotes: '"q"', comma: 'a, b', big: 1e21, sub: { k: 'v' }, list: ['a', 'a'], map: { x: '1' },
      '$sym': 'x',
    },
  };
  const out = DION.stringify({ data, metadata: {} }, { profile: 'llm' });
  assert.match(out, /^name=Ana$/m);
  assert.match(out, /^n=8080$/m);
  assert.match(out, /^ok=true$/m);
  assert.match(out, /^nothing=~$/m);
  assert.match(out, /^\$num_txt=42$/m, 'text that looks like a number gets $');
  assert.match(out, /^\$bool_txt=false$/m);
  assert.match(out, /^\$\$sym=x$/m, 'a key that starts with a symbol gets $');
  for (const [name, parse] of parsers()) assert.deepEqual(plain(parse(out).data), plain(data), name);
});

test('stringify (canonical and llm): a random structure survives the round-trip', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const values = [0, 1, -2.5, 1e-7, 123456789, true, false, null, '', 'x', '1', 'true', '~', ' a', 'a|b',
    'a, b', '[x]', '"q"', 'São Paulo', '2026-01-01T00:00:00Z', '007', '-0', '1e999', 'k=v'];
  const keys = ['a', 'b_1', 'Ação', '9x', '$t', 'x-y', 'z.w'];
  const make = (depth) => {
    const o = {};
    for (let i = 0; i < 4; i++) {
      const k = keys[rnd(keys.length)] + i;
      const r = rnd(6);
      if (depth < 2 && r === 0) o[k] = make(depth + 1);
      else if (r === 1) o[k] = { [keys[rnd(keys.length)].replace('$', 'd')]: String(values[rnd(values.length)] ?? '~').trim(), 'k:2': 'a, b' };
      else if (r === 2) o[k] = [String(values[rnd(values.length)]), 'x, y', 'z'];
      else if (r === 3) {
        // Record list (+k[] …): same keys, one type per column.
        const n = rnd(4);
        o[k] = Array.from({ length: n }, (_, j) => ({ n: j * 1.5, s: [' a', 'a|b', '$x', '--', '~', '1'][rnd(6)], b: j % 2 === 0, z: null }));
        if (n === 0) o[k] = [];
      }
      else o[k] = values[rnd(values.length)];
    }
    return o;
  };
  for (let i = 0; i < 200; i++) {
    const data = { s: make(0) };
    for (const profile of ['canonical', 'llm']) {
      const out = DION.stringify({ data, metadata: {} }, { profile });
      for (const [name, parse] of parsers()) {
        assert.deepEqual(plain(parse(out).data), plain(data), `${name} ${profile}\n${out}`);
      }
    }
  }
});

test('the canonical form does not change with the llm profile', () => {
  const doc = { data: { c: { name: 'Ana', n: 1 } }, metadata: {} };
  assert.equal(DION.stringify(doc), '@Struct[c]\n  $name = Ana\n  #n = 1\n');
});

test('stringify refuses a key that cannot be represented', () => {
  for (const k of ['a=b', ' x', 'x ', '', 'a\nb']) {
    assert.throws(() => DION.stringify({ data: { c: { [k]: 1 } }, metadata: {} }), TypeError, JSON.stringify(k));
  }
});

test('llm profile: @Struct fields in column 0 and list items with 1 space', () => {
  // `cli` has a number, so it goes out as a nested object (`+cli:`), not a map.
  const data = { order: { id: 1, cli: { name: 'A', n: 2 }, items: [{ s: 'a', q: 1 }, { s: 'b', q: 2 }], st: 'ok' } };
  const out = DION.stringify({ data, metadata: {} }, { profile: 'llm' });
  assert.equal(out, '@Struct[order]\nid=1\n+cli:\n name=A\n n=2\n+items[] $s|#q\n a|1\n b|2\nst=ok\n');
  assert.deepEqual(plain(DION.parse(out).data), data);
});
