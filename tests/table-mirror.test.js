'use strict';

/**
 * @Table mirror (src/table-mirror.js): a reader generated from the
 * header. It must read exactly like the reference parser when it
 * accepts, and return null (DION.parse uses the reference parser) in
 * any case it is not sure about.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const DION = require('../src');
const { parse: parseReference, parseTableColumnar } = require('../src/parser/parser');
const { tryTableMirror, tryTableMirrorColumnar } = require('../src/table-mirror');

const plain = (v) => JSON.parse(JSON.stringify(v));
const keys = (doc) => Object.values(doc.data).map((rows) => rows.map((r) => Object.keys(r)));

test('the mirror reads the same as the reference parser', () => {
  const docs = [
    '@Table[u] #id | $name | ?active | *when\n1 | Ana | 1 | 2026-01-01T00:00:00Z\n2 | Bia | 0 | ~\n',
    '// header\n\n  @Table[u] #id|$name\r\n  1|Ana\r\n\r\n// note\n   2|  Bia  \n3||\n',
    '@Table[t] #n | #m\n-0 | 007\n1.5 | -2.25\n1e3 | 1E-3\n123456789012345678 | -0.0\n',
    '@Table[t] $a | $a | #2 | #1\nx | y | 2 | 1\n',          // repeated name and numeric keys
    '@Table[t] $x | #y\n- a | 1 | extra | more\n[a, b] | 2\n',  // cell with "- " and "[", extra columns
    '@Table[empty] #id | $name\n',
    '@Table[t] *d\n2026-12-31T23:59:59.123+03:00\n2026-02-30t10:00:00z\n',
    // list column (decision 3.8)
    '@Table[t] #id | $tags[] | #n[] | ?b[] | *d[]\n1 | [a, "b, c"] | [1, ~, 2.5] | [1, 0] | [2026-01-01T00:00:00Z]\n2 | ~ | [] |  | ~\n',
    // nested header (decision 3.7): object, list, list inside an item, comment and blank line
    '@Table[p] #id | +c($name | +e($city)) | +items[]($sku | #q | +sub[](#x)) | $st\n'
      + '1 | Ana | Recife | pago\n  A | 1\n    10\n    // note\n\n    11\n  B | 2\n2 | Bia | ~ | ok\n3 | Cy | Rio | ~\n  C | 3\n',
    // key repeated across value, object and list: position of the first, value of the last
    '@Table[t] #a | +a($x) | +a[](#y)\n1 | z\n  5\n',
  ];
  for (const text of docs) {
    const m = tryTableMirror(text);
    assert.notEqual(m, null, `espelho recusou: ${JSON.stringify(text)}`);
    const r = parseReference(text);
    assert.deepEqual(plain(m), plain(r), JSON.stringify(text));
    assert.deepEqual(keys(m), keys(r), `key order: ${JSON.stringify(text)}`);
    assert.deepEqual(plain(DION.parse(text)), plain(r));
  }
});

test('the mirror returns null outside the simple case, and DION.parse reads through the reference', () => {
  const docs = [
    '@Table[t] #a\n1\\|2\n',                     // escape outside text
    '@Table[t] $a\n"a\\qb"\n',                   // invalid escape → error
    '@Table[t] $a\nend\\\n',                     // backslash at the end of the cell → error
    '@Table[t] #a | $b\n1 | x\n2\n',             // missing column → error
    '@Table[t] #a\n\t1\n',                       // tab in the indentation → error
    '@Table[t] #a\n1\n@Struct[s]\n  $x = 1\n',   // another block
    '@Table[t] #a\n1\n$x = 1\n',                 // line of another kind
    '@Table[t] #a\n0x10\n',                      // number outside the simple form
    '@Table[t] #a\nabc\n',                       // invalid number → error
    '@Table[t] ?a\nyes\n',                       // invalid boolean → error
    '@Table[t] *a\n2026-01-01T24:00:00Z\n',      // date outside the strict form (the reference decides)
    '@Table[t] $a\n x\n',                   // Unicode space at the end
    '@Table[t] %m | &s\na:1 | [x]\n',            // mapa e conjunto
    '@Table[t] $tags[]\n[a, b\n',                // list column that is not a list → error
    '@Table[t] #id | +c($n)\n1\n',               // nested header, missing cell → error
    '@Table[t] #id | +l[]($n)\n1\n    x\n  y\n',  // item indented at another level → error
    '@Table[t] #id | +l[]($n)\n1\n  $x = 1\n',   // line of another kind in the list → error
    '@Table[t] #id | +c(%m)\n1 | a:1\n',         // map inside the object
    '@Table[t] #__proto__\n1\n',                 // forbidden key → error
    '\t\n@Table[t] #a\n1\n',                     // tab before the header
  ];
  for (const text of docs) {
    assert.equal(tryTableMirror(text), null, JSON.stringify(text));
    let ref, got;
    try { ref = plain(parseReference(text)); } catch (e) { ref = { code: e.code, line: e.line }; }
    try { got = plain(DION.parse(text)); } catch (e) { got = { code: e.code, line: e.line }; }
    assert.deepEqual(got, ref, JSON.stringify(text));
  }
});

test('the mirror reads quoted and escaped text the same as the reference', () => {
  const docs = [
    '@Table[t] $a\n"a|b"\n',                      // quotes do not protect the |: the cell is "a
    '@Table[t] $a | #b\n"a\\|b" | 1\n',            // \| inside the quotes
    '@Table[t] $a | #b\na\\|b | 2\n',              // \| without quotes
    '@Table[t] $a | #b\n" z" | 3\n"" | 4\n"~" | 5\n" | 6\n',
    '@Table[t] $a | #b\n"x\\ny\\t\\"q\\"\\\\" | 7\n',
    '@Table[t] $a | #b\na\\\\ | 8\n',              // \\ and then the |
    '@Table[t] $a | $tags[]\n"x" | [a\\, b, c]\n',
  ];
  for (const text of docs) {
    const got = tryTableMirror(text);
    assert.notEqual(got, null, JSON.stringify(text));
    assert.deepEqual(plain(got), plain(parseReference(text)), JSON.stringify(text));
  }
});

test('mirror rows are plain objects, as in JSON.parse', () => {
  const doc = DION.parse('@Table[t] #id\n1\n');
  assert.equal(Object.getPrototypeOf(doc.data.t[0]), Object.prototype);
  assert.equal(doc.data.t[0].hasOwnProperty('id'), true);
});

test('round trip: what stringify writes, the mirror reads the same as the reference', () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({
    id: i - 150,
    name: ['Ana', 'João da Silva', 'São Paulo', '', 'a|b', 'x, y: z', '$5', '--x', '"q"', null][i % 10],
    active: i % 3 === 0 ? null : i % 2 === 0,
    saldo: [0, -0.5, 1e21, 3.14159, 1e-7][i % 5],
    created: i % 4 === 0 ? null : `2026-0${1 + (i % 9)}-1${i % 10}T10:00:00Z`,
  }));
  for (const profile of ['canonical', 'llm']) {
    const text = DION.stringify({ metadata: {}, data: { t: rows } }, { profile });
    const r = parseReference(text);
    assert.deepEqual(plain(DION.parse(text)), plain(r), profile);
    assert.deepEqual(plain(r.data.t), plain(rows), profile);
  }
  // With text that needs quotes, the mirror gives up on the whole document.
  const simple = rows.map((r) => ({ ...r, name: `n${r.id}` }));
  for (const profile of ['canonical', 'llm']) {
    const text = DION.stringify({ metadata: {}, data: { t: simple } }, { profile });
    assert.notEqual(tryTableMirror(text), null, profile);
    assert.deepEqual(plain(tryTableMirror(text).data.t), plain(simple), profile);
  }
});

test('@Table inside a document with other blocks: mirror in the lexer, same result and same errors', () => {
  const NL = String.fromCharCode(10);
  const docs = [
    ['@Struct[cfg]', '$v = 1', '@Table[t] #id | $n | $tags[]', '1 | a | [x]', '// c', '', '2 | b | ~', '@Table[p] #id | +items[]($s | #q)', '1', '  A | 2', '@Struct[z]', '#k = 3'],
    ['@Table[a] #x', '1', '@Table[b] #x', '2', '@Blob[f]', '> oi'],
    ['@Struct[s]', '$a = 1', '@Table[t] #id', '1', '@Struct[z]', '$b'],              // error after the table: same line
    ['@Struct[s]', '$a = 1', '@Table[t] #id', '1', '  @Struct[z]', '$b = 2'],        // an indented directive ends the table
    ['@Struct[s]', '$a = 1', '@Table[t] #id | $x', '1 | "a|b"', '@Struct[z]', '$b = 2'], // espelho desiste: lexer segue
    ['@Struct[s]', '$a = 1', '@Table[t] #id', 'x', '@Struct[z]', '$b = 2'],          // error in the table
    ['@Struct[s]', '$a = 1', '@Table[__proto__] #id', '1'],                          // forbidden name
  ];
  for (const lines of docs) {
    const text = lines.join(NL) + NL;
    let ref, got;
    try { ref = plain(parseReference(text)); } catch (e) { ref = { code: e.code, line: e.line, column: e.column }; }
    try { got = plain(DION.parse(text)); } catch (e) { got = { code: e.code, line: e.line, column: e.column }; }
    assert.deepEqual(got, ref, JSON.stringify(text));
  }
  // with user limits the mirror stays out (it only knows the defaults)
  const big = ['@Struct[s]', '$a = 1', '@Table[t] #id', '1', '2', '3'].join(NL);
  assert.throws(() => DION.parse(big, { limits: { maxTableRows: 2 } }), (e) => e.code === 'LIMIT_TABLE_ROWS');
});

test('the columnar mirror (DION.parseTable without the accelerator) reads the same as the reference parseTableColumnar', () => {
  const docs = [
    '@Table[u] #id | $name | ?active | *when\n1 | Ana | 1 | 2026-01-01T00:00:00Z\n2 | Bia | 0 | ~\n',
    '// header\n\n  @Table[u] #id|$name\r\n  1|Ana\r\n\r\n// note\n   2|  Bia  \n3||\n',
    '@Table[t] #n | #m\n-0 | 007\n1.5 | -2.25\n1e3 | 1E-3\n',
    '@Table[t] $x | #y\n- a | 1 | extra | more\n[a, b] | 2\n',
    '@Table[empty] #id | $name\n',
    '@Table[t] #id | $tags[] | #n[]\n1 | [a, "b, c"] | [1, ~, 2.5]\n2 | ~ | []\n',
    '@Table[t] $s\n"a \\| b"\nc\\|d\n',
  ];
  for (const text of docs) {
    const m = tryTableMirrorColumnar(text);
    assert.notEqual(m, null, `espelho colunar recusou: ${JSON.stringify(text)}`);
    const r = parseTableColumnar(text);
    assert.deepEqual(m, r, JSON.stringify(text));
    assert.deepEqual(DION.parseTable(text), r);
    assert.deepEqual(DION.parseTable(Buffer.from(text)), r);
  }

  // Outside the simple case: null, and DION.parseTable gives the same as the reference (or the same error).
  const recusados = [
    '@Table[t] $a | $a\nx | y\n',               // repeated name: the reference merges both into the same vector
    '@Table[p] #id | +c($name)\n1 | Ana\n',     // nested header: the reference gives an error
    '@Struct[a]\n#x = 1\n@Table[t] #id\n1\n',   // other blocks
    '@Table[t] ?b\nmaybe\n',                    // invalid value: canonical error
    '@Table[__proto__] #id\n1\n',
  ];
  const result = (fn, text) => {
    try { return fn(text); } catch (e) { return `${e.code} ${e.line}:${e.column}`; }
  };
  for (const text of recusados) {
    assert.equal(tryTableMirrorColumnar(text), null, JSON.stringify(text));
    assert.deepEqual(result(DION.parseTable, text), result(parseTableColumnar, text), JSON.stringify(text));
  }

  // Row and columnar caches are separate: a schema starting with "c\0" cannot hit the columnar entry.
  assert.notEqual(tryTableMirrorColumnar('@Table[t] #id | $name\n1 | Ana\n'), null);
  assert.equal(tryTableMirror('@Table[t] c\u0000#id | $name\n1 | Ana\n'), null);
});

