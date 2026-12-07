'use strict';

/**
 * Documents where the Rust accelerator diverged from the reference parser
 * (found on 2026-12-05 by the fuzzer with the accelerator). Each one goes through every
 * public entry point that may use Rust and must give the same result
 * (or the same error) as the JS parser. Without the accelerator, it checks JS-only mode.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const DION = require('../src');
const { parse: ref, parseTableColumnar: refColumnar } = require('../src/parser/parser');

const DOCS = [
  // `\r` loose at the start of a table row: Rust dropped the row.
  '@Table[t] ?id\n\r0\n1\n',
  '@Table[t] ?q|$x\n\r1|~\n',
  '@Table[t] #x\n\r123456789012345\n~\n-2\n',
  // Whitespace that only JS trim() removes (NBSP, TAB): Rust kept it.
  '@Table[t] $a\n x\n',
  '@Table[t] $a\nx \n',
  '@Table[t] $a|#n\nx\t|1\n',
  '@Table[t] $a\n x\n',
  // A TAB-only line inside the table: JS reads or refuses it; Rust ignored it.
  '@Table[t] $x\n~\n\t\n',
  '@Table[t] $c|*x\na|2026-12-31T23:59:59.5+03:00\n\t\n',
  '@Table[t] ?x\n0\n\t\n0\n',
  // Malformed header.
  '@Table[t $id[]\n[]\n~\n',
  '@Table[\\t[]] $q|$id\n~|~\n',
  // BOM and content outside a block: Rust accepted it and dropped blocks.
  '﻿@Struct[s]\r\nnome=" x"\r\n@Table[t] #id\r\n1\r\n',
  'loose text\n@Struct[s]\n  $a = 1\n',
  '>',
  '--\n@Struct[s]\n  $a = 1\n',
  // A line without `>` in a @Blob.
  '@Blob[b]\n> a\nsem marcador\n',
  // A directive without `]` (JS accepts @Struct[s).
  '@Struct[s\nx y=false\n@Table[t] #9k[]\n[2.5, 0, 0]\n',
  // Quotes and escapes in columnar mode (the old columnar reader did not strip them).
  '@Table[t] $q\n"[x]"\n',
  '@Table[t] $q|#n\n"a\\|b"|1\n',
  // Invalid number and boolean in columnar mode (they became null).
  '@Table[t] #n\n12x\n',
  '@Table[t] ?b\n2\n',
  // Lone surrogate (cut emoji): it has no UTF-8 form.
  '@Struct[s]\n  $a = x\ud83d\n',
  '@Table[t] $a\n\ud83dy\n',
];

const outcome = (fn) => {
  try {
    return JSON.stringify(fn());
  } catch (e) {
    return `ERR ${e.code} ${e.line}:${e.column}`;
  }
};

test(`accelerator parity (${DION.isNativeAvailable() ? 'with Rust' : 'JS only'}): parse, validate and parseTable`, () => {
  for (const doc of DOCS) {
    const expected = outcome(() => ref(doc));
    const label = JSON.stringify(doc);
    assert.equal(outcome(() => DION.parse(doc)), expected, `DION.parse ${label}`);
    assert.equal(outcome(() => DION.parseDocument(doc)), expected, `DION.parseDocument ${label}`);
    assert.equal(DION.validate(doc).valid, !expected.startsWith('ERR'), `DION.validate ${label}`);
    if (DION.isNativeAvailable()) {
      assert.equal(outcome(() => DION.parseDocumentNative(doc)), expected, `DION.parseDocumentNative ${label}`);
    }
    if (/^\s*@Table\[/.test(doc)) {
      const colExpected = outcome(() => refColumnar(doc));
      assert.equal(outcome(() => DION.parseTable(doc)), colExpected, `DION.parseTable ${label}`);
    }
  }
});

test('parseTable with the accelerator: same shape as JS-only mode (no validity key in plain mode)', () => {
  const doc = '@Table[t] #n|?b|$s|*d\n1|1|a|2026-01-01T00:00:00Z\n~|0|"b"|~\n';
  assert.deepEqual(DION.parseTable(doc), refColumnar(doc));
  const typed = DION.parseTable(doc, { columnar: 'typed' }).t;
  assert.ok(typed.data.n instanceof Float64Array);
  assert.deepEqual([...typed.validity.n], [1, 0]);
  assert.deepEqual(typed.data.s, ['a', 'b']);
});
