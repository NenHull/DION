'use strict';

/**
 * Benchmark Profile MARKET — formats used in the Node.js ecosystem.
 *
 * Compares the same set of 500 homogeneous rows in:
 *   - JSON: V8's native textual baseline;
 *   - NDJSON: a common variant in streaming pipelines;
 *   - MessagePack: compact and widely interoperable binary;
 *   - CBOR: standardized binary with extensible types;
 *   - DION: tabular text and native columnar mode, when available.
 *
 * The goal is to measure the codec's cost and size, not to claim feature
 * equivalence: DION keeps a textual tabular schema; JSON/NDJSON do not. In this load
 * every value is JSON-compatible to allow a lossless comparison.
 */

const assert = require('node:assert/strict');
const { encode: encodeMessagePack, decode: decodeMessagePack } = require('@msgpack/msgpack');
const { encode: encodeCbor, decode: decodeCbor } = require('cbor-x');
const { runCase } = require('../engine');
const { generateProfileC } = require('../fixtures/generator');
const { parseValue, parseTableNative, isNativeAvailable, stringify: dionStringify } = require('../../src');

// Writing measured through the public API (before: buildDionTable, a simplified
// writer of the benchmark's own, with no escaping or type checks).
const stringifyDion = (rows) => dionStringify({ metadata: {}, data: { products: rows } });
const { parseTableColumnar: parseTableJS } = require('../../src/parser/parser');

function buildDionTable(rows) {
  const columns = Object.keys(rows[0]);
  const symbolFor = (value) => {
    if (typeof value === 'number') return '#';
    if (typeof value === 'boolean') return '?';
    return '$';
  };
  const schema = columns.map((column) => {
    const firstValue = rows.find((row) => row[column] != null)?.[column];
    return `${symbolFor(firstValue)}${column}`;
  }).join(' | ');
  const lines = rows.map((row) => columns.map((column) => {
    const value = row[column];
    if (value == null) return '~';
    if (typeof value === 'boolean') return value ? '1' : '0';
    return String(value);
  }).join(' | '));

  return `@Table[products] ${schema}\n${lines.join('\n')}\n`;
}

function parseNdjson(text) {
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function stringifyNdjson(rows) {
  return rows.map((row) => JSON.stringify(row)).join('\n');
}

function assertEquivalentRows(actual, expected, format) {
  // Old versions of the JS parser delivered objects without a prototype (Object.create(null));
  // the strict comparison would flag them as different with the same data.
  const rows = actual.map((row) => (Object.getPrototypeOf(row) === null ? { ...row } : row));
  assert.deepEqual(rows, expected, `${format} did not preserve the benchmark load`);
}

function runProfileMarket(opts = {}) {
  const rows = generateProfileC(500);
  const jsonText = JSON.stringify(rows);
  const ndjsonText = stringifyNdjson(rows);
  const messagePackBytes = encodeMessagePack(rows);
  const cborBytes = encodeCbor(rows);
  const dionText = buildDionTable(rows);

  // Validation outside the timed window: avoids a fast benchmark of a codec
  // that cannot restore the same data.
  assertEquivalentRows(JSON.parse(jsonText), rows, 'JSON');
  assertEquivalentRows(parseNdjson(ndjsonText), rows, 'NDJSON');
  assertEquivalentRows(decodeMessagePack(messagePackBytes), rows, 'MessagePack');
  assertEquivalentRows(decodeCbor(cborBytes), rows, 'CBOR');
  assertEquivalentRows(parseValue(dionText).products, rows, 'DION @Table');

  const cases = [
    runCase({
      name: 'JSON (V8 native)',
      parseFn: (input) => JSON.parse(input),
      stringifyFn: (value) => JSON.stringify(value),
      text: jsonText,
      parsed: rows,
      ...opts,
    }),
    runCase({
      name: 'NDJSON (JSON per line)',
      parseFn: parseNdjson,
      stringifyFn: stringifyNdjson,
      text: ndjsonText,
      parsed: rows,
      ...opts,
    }),
    runCase({
      name: 'MessagePack (@msgpack/msgpack)',
      parseFn: (input) => decodeMessagePack(input),
      stringifyFn: (value) => encodeMessagePack(value),
      text: messagePackBytes,
      parsed: rows,
      ...opts,
    }),
    runCase({
      name: 'CBOR (cbor-x)',
      parseFn: (input) => decodeCbor(input),
      stringifyFn: (value) => encodeCbor(value),
      text: cborBytes,
      parsed: rows,
      ...opts,
    }),
    runCase({
      name: 'DION JS @Table (rows)',
      parseFn: (input) => parseValue(input).products,
      stringifyFn: stringifyDion,
      text: dionText,
      parsed: rows,
      ...opts,
    }),
    runCase({
      name: 'DION JS @Table (columnar)',
      parseFn: (input) => parseTableJS(input),
      stringifyFn: stringifyDion,
      text: dionText,
      parsed: rows,
      ...opts,
    }),
  ];

  if (isNativeAvailable()) {
    cases.push(runCase({
      name: 'DION Rust @Table (columnar)',
      parseFn: (input) => parseTableNative(input),
      stringifyFn: stringifyDion,
      text: dionText,
      parsed: rows,
      ...opts,
    }));
  }

  return {
    profile: 'MARKET',
    description: 'Market — 500 JSON-compatible rows; text, NDJSON and binary codecs',
    itemCount: rows.length,
    cases,
  };
}

module.exports = { runProfileMarket };
