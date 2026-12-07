'use strict';

// DION.toGBNF: constrained-generation grammar from a @Model.
// The property that matters: every text the grammar accepts is DION the
// parser reads, with the @Model's fields and the right types. The test samples
// thousands of texts from the grammar itself (tests/helpers/gbnf.js) and checks them.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const DION = require('../src');
const { accepts, sample, parseGrammar } = require('./helpers/gbnf');

const B = '\\';
const model = (src, name) => DION.parseDocument(src).data[`__model__${name}`];
const USER = model('@Model[User]\n  $name\n  #age\n  ?active\n  *created\n', 'User');
const PROFILE = model('@Model[Profile]\n  $name\n  #score\n  ?active\n  *created\n  %attrs\n  &tags\n  $nicknames[]\n', 'Profile');

function rng(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

/** Samples `n` texts from the grammar and checks each one with the parser. */
function fuzz(grammar, m, key, isTable, n, seed) {
  const rules = parseGrammar(grammar);
  const rnd = rng(seed);
  for (let i = 0; i < n; i++) {
    const text = sample(rules, rnd);
    assert.ok(accepts(rules, text), `the sample itself should be accepted: ${JSON.stringify(text)}`);
    let doc;
    try { doc = DION.parseDocument(text); } catch (e) { assert.fail(`${e.code}: ${e.message}\n${JSON.stringify(text)}`); }
    const records = isTable ? doc.data[key] : [doc.data[key]];
    if (isTable) assert.equal(records.length, text.split('\n').length - 2, `one line per record: ${JSON.stringify(text)}`);
    for (const r of records) {
      const v = DION.validateModel(r, m);
      assert.ok(v.valid, `${JSON.stringify(v.errors)}\n${JSON.stringify(text)}`);
    }
  }
}

test('toGBNF table: 3000 sampled texts are valid DION and follow the @Model', () => {
  fuzz(DION.toGBNF(USER, { name: 'users' }), USER, 'users', true, 3000, 11);
  // numeric 1st column (the "-" of a negative number is allowed at the start of the line)
  const m = model('@Model[M]\n  #v\n  $s\n', 'M');
  fuzz(DION.toGBNF(m, { name: 'm' }), m, 'm', true, 1000, 12);
});

test('toGBNF struct: 3000 sampled texts are valid DION and follow the @Model', () => {
  fuzz(DION.toGBNF(PROFILE, { as: 'struct', name: 'profile' }), PROFILE, 'profile', false, 3000, 13);
});

test('toGBNF struct: typed lists (#scores[], ?flags[], *dates[]) — 1000 sampled texts', () => {
  const m = model('@Model[L]\n  #scores[]\n  ?flags[]\n  *dates[]\n', 'L');
  const g = DION.toGBNF(m, { as: 'struct', name: 'l' });
  fuzz(g, m, 'l', false, 1000, 29);
  const ok = '@Struct[l]\n#scores=[7, 8.5, ~]\n?flags=[1, 0]\n*dates=[]\n';
  assert.equal(accepts(parseGrammar(g), ok), true);
  assert.equal(accepts(parseGrammar(g), ok.replace('[7, ', '[seven, ')), false);
  assert.equal(accepts(parseGrammar(g), ok.replace('[1, 0]', '[1, 2]')), false);
  // The stringify output passes the grammar.
  const text = DION.stringify({ metadata: {}, data: { l: { scores: [1, null], flags: [true], dates: ['2026-01-01T00:00:00Z'] } } }, { profile: 'llm' });
  assert.equal(accepts(parseGrammar(g), text), true, text);
});

test('toGBNF table: accepts the stringify output (llm profile) and refuses what would break', () => {
  const g = DION.toGBNF(USER, { name: 'users' });
  const rows = [
    { name: 'Ana', age: 31, active: true, created: '2026-11-23T10:00:00Z' },
    { name: '//not a comment', age: -2.5, active: false, created: '2026-02-28T23:59:59.5-03:00' },
    { name: '$x', age: 0, active: null, created: null },
    { name: 'a|b', age: 1e21, active: true, created: '2026-11-23T10:00:00Z' },
    { name: '', age: 7, active: true, created: '2026-11-23T10:00:00Z' },
  ];
  const text = DION.stringify({ metadata: {}, data: { users: rows } }, { profile: 'llm' });
  assert.ok(accepts(g, text), text);

  const head = '@Table[users] $name|#age|?active|*created\n';
  for (const bad of [
    '//x|1|1|~\n',                         // would become a comment: the line would vanish
    '$x|1|1|~\n',                          // starts like a field
    'Ana|one|1|~\n',                       // invalid number
    'Ana|1|true|~\n',                      // a boolean is 1/0
    'Ana|1|1|2026-13-01T00:00:00Z\n',      // month 13
    'Ana|1|1|2026-11-23T10:00:00\n',       // no timezone
    'Ana|1e999|1|~\n',                     // viraria Infinity
    'Ana|1|1\n',                           // missing column
    `a${B}qb|1|1|~\n`,                     // invalid escape
  ]) {
    assert.equal(accepts(g, head + bad), false, bad);
  }
});

test('toGBNF struct: fields in @Model order and dangerous map keys refused', () => {
  const g = DION.toGBNF(PROFILE, { as: 'struct', name: 'profile' });
  const ok = '@Struct[profile]\n$name=Ana Souza\n#score=9.5\n?active=1\n*created=~\n%attrs=color:blue, full name:Ana\n&tags=[a, b]\n$nicknames=[]\n';
  assert.ok(accepts(g, ok));
  assert.ok(DION.validateModel(DION.parseDocument(ok).data.profile, PROFILE).valid);

  const swap = ok.replace('$name=Ana Souza\n#score=9.5\n', '#score=9.5\n$name=Ana Souza\n');
  assert.equal(accepts(g, swap), false, 'swapped order');
  assert.equal(accepts(g, ok.replace('$name=Ana Souza', '$name=[Ana]')), false, 'would become a list');
  for (const key of ['__proto__', 'constructor', 'prototype', '__proto__ ']) {
    assert.equal(accepts(g, ok.replace('color:blue', `${key}:x`)), false, key);
  }
  for (const key of ['__proto__x', 'construct', 'proto']) {
    assert.ok(accepts(g, ok.replace('color:blue', `${key}:x`)), key);
  }
});

test('toGBNF: maxRows limits the rows; map key and value have a cap', () => {
  // Findings from the test with llama.cpp + Qwen2.5 1.5B: without a limit, the table never
  // stopped and was cut in the middle of a line; a map key without ":"
  // grew until the token limit.
  const g = DION.toGBNF(USER, { name: 'users', maxRows: 2 });
  const head = '@Table[users] $name|#age|?active|*created\n';
  const row = 'Ana|1|1|~\n';
  assert.ok(accepts(g, head + row + row));
  assert.equal(accepts(g, head + row + row + row), false);
  assert.throws(() => DION.toGBNF(USER, { maxRows: 0 }), /maxRows/);

  const s = DION.toGBNF(PROFILE, { as: 'struct', name: 'profile' });
  const doc = (attrs) => `@Struct[profile]\n$name=A\n#score=1\n?active=1\n*created=~\n%attrs=${attrs}\n&tags=[]\n$nicknames=[]\n`;
  assert.ok(accepts(s, doc(`${'k'.repeat(64)}:${'v'.repeat(255)}`)));
  assert.equal(accepts(s, doc(`${'k'.repeat(65)}:v`)), false);
  assert.equal(accepts(s, doc(`k:${'v'.repeat(256)}`)), false);
});

test('toGBNF: options and fields with no representation', () => {
  assert.doesNotMatch(DION.toGBNF(USER, { nulls: false }), /null/);
  assert.match(DION.toGBNF(USER), /^root ::= "@Table\[User\] /m);
  assert.throws(() => DION.toGBNF(PROFILE), /does not fit in a @Table cell/);
  assert.throws(() => DION.toGBNF(model('@Model[N]\n  %m[]\n', 'N'), { as: 'struct' }), /has no text form/);
  assert.throws(() => DION.toGBNF(USER, { name: 'with space' }), /invalid block name/);
  assert.throws(() => DION.toGBNF({}), /parsed @Model/);
});

test('CLI: dion convert schema.dion --to gbnf', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dion-gbnf-'));
  const file = path.join(dir, 'schema.dion');
  fs.writeFileSync(file, '@Model[User]\n  $name\n  #age\n@Model[Order]\n  #id\n  &tags\n');
  const cli = path.join(__dirname, '..', 'src', 'cli', 'index.js');
  const run = (...a) => execFileSync(process.execPath, [cli, 'convert', file, '--to', 'gbnf', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const g = run('--model', 'User', '--name', 'users');
    assert.match(g, /^root ::= "@Table\[users\] \$name\|#age\\n" row\*$/m);
    assert.match(run('--model', 'Order', '--as', 'struct'), /^f2 ::= "&tags=" /m);
    assert.throws(() => run(), /several @Models/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GBNF: refuses tab-padded tokens that would bypass syntax or prototype-pollution guards', () => {
  const gTable = parseGrammar(DION.toGBNF(USER, { as: 'table', name: 'users' }));
  assert.equal(accepts(gTable, '@Table[users] $name|#age|?active|*since\n\t~|1|1|~\n'), false);
  const gStruct = parseGrammar(DION.toGBNF(PROFILE, { as: 'struct', name: 'p' }));
  assert.equal(accepts(gStruct, '@Struct[p]\n$name=\t~\n%meta=\n&tags=[]\n$roles=[]\n'), false);
  assert.equal(accepts(gStruct, '@Struct[p]\n$name=ok\n%meta=\t__proto__:1\n&tags=[]\n$roles=[]\n'), false);
  assert.equal(accepts(gStruct, '@Struct[p]\n$name=ok\n%meta=__proto__\t:1\n&tags=[]\n$roles=[]\n'), false);
});
