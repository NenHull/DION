'use strict';

const { requireJs, JS_DIR } = require('./helpers/dion-js');

const assert = require('node:assert/strict');
const test = require('node:test');

const DION = requireJs('src');

test('the native addon is loaded', () => {
  assert.equal(
    DION.isNativeAvailable(),
    true,
    'Build the addon with "npm run build" (in native/) before this test.'
  );
});

test('the addon takes a Buffer and keeps the table types', () => {
  const input = Buffer.from('@Table[items] $name | #price | ?active\nMouse | 99.5 | 1\n', 'utf8');
  const table = DION.parseTable(input).items;

  assert.deepEqual(table.columns, ['name', 'price', 'active']);
  assert.deepEqual(table.data.name, ['Mouse']);
  assert.deepEqual(table.data.price, [99.5]);
  assert.deepEqual(table.data.active, [true]);
});

test('typed columnar mode exposes vectors and a validity bitmap', () => {
  const input = '@Table[items] #price | ?active\n99.5 | 1\n~ | ~\n';
  const table = DION.parseTable(input, { columnar: 'typed' }).items;

  assert.ok(table.data.price instanceof Float64Array);
  assert.ok(table.data.active instanceof Uint8Array);
  assert.deepEqual(Array.from(table.data.price), [99.5, 0]);
  assert.deepEqual(Array.from(table.data.active), [1, 0]);
  assert.deepEqual(Array.from(table.validity.price), [1, 0]);
  assert.deepEqual(Array.from(table.validity.active), [1, 0]);
});

test('options the binding does not support yet use the JS parser', () => {
  const document = '@Struct[config]\n$host = localhost\n';
  const table = '@Table[items] #price\n99.5\n';

  assert.throws(() => DION.parseDocument(document, { mode: 'invalid' }), TypeError);
  assert.throws(() => DION.parseTable(table, { mode: 'invalid' }), TypeError);
  assert.equal(DION.validate(document, { mode: 'invalid' }).valid, false);
});

test('inspectHeader reads the 6-byte fast header and TLV', () => {
  const header = Buffer.from([
    0x44, 0x58, 0x21, 0x01, 0x01, 0x06,
    0x01, 0x04, 0x40, 0x00, 0x00, 0x00,
  ]);
  const parsed = DION.inspectHeader(header);

  assert.equal(parsed.version, 2);
  assert.equal(parsed.profile, 1);
  assert.equal(parsed.colCount, 1);
  assert.equal(parsed.payloadLen, 64);
  assert.equal(parsed.bytesRead, 12);
});

test('a Rust panic reaches JS as DEFER_TO_REFERENCE instead of ending the process', () => {
  const binding = require('../index.js');
  assert.throws(() => binding.panicGuardSelfTest(), /^Error: \[DEFER_TO_REFERENCE\] Internal error in the Rust accelerator \(panic guard self-test\)/);
  // The process is still running and the addon still answers.
  const doc = DION.parse('@Table[items] #price\n1\n2\n');
  assert.deepEqual(doc.data.items.map((row) => row.price), [1, 2]);
});
