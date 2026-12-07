'use strict';

/**
 * Benchmark Profile C — Tabular
 *
 * Types: homogeneous arrays of objects with a fixed schema
 * Formats: DION (@Table) vs JSON (array of objects) vs JSON (NDJSON-style)
 * Base: 500 rows of products
 *
 * This is DION's strong point — @Table removes key repetition.
 */

const { runCase } = require('../engine');
const { generateProfileC } = require('../fixtures/generator');
const { stringify: dionStringify } = require('../../src/stringify/canonical-stringifier');
const { parseValue } = require('../../src/index');

function buildDionTable(rows) {
  if (rows.length === 0) return '';

  const keys = Object.keys(rows[0]);

  // Infer types
  function inferSymbol(val) {
    if (val === null || val === undefined) return '$';
    if (typeof val === 'boolean') return '?';
    if (typeof val === 'number') return '#';
    return '$';
  }

  const colTypes = {};
  for (const k of keys) {
    for (const row of rows) {
      if (row[k] !== null && row[k] !== undefined) {
        colTypes[k] = inferSymbol(row[k]);
        break;
      }
    }
    if (!colTypes[k]) colTypes[k] = '$';
  }

  const schema = keys.map(k => `${colTypes[k]}${k}`).join(' | ');
  let out = `@Table[produtos] ${schema}\n`;

  for (const row of rows) {
    const cells = keys.map(k => {
      const v = row[k];
      if (v === null || v === undefined) return '~';
      if (typeof v === 'boolean') return v ? '1' : '0';
      return String(v);
    });
    out += cells.join(' | ') + '\n';
  }

  return out;
}

function runProfileC(opts = {}) {
  const rows = generateProfileC(500);

  // JSON — array of objects
  const jsonText = JSON.stringify(rows);
  const jsonParsed = JSON.parse(jsonText);

  // DION — @Table
  const dionTableText = buildDionTable(rows);
  const dionParsed = parseValue(dionTableText);

  // NDJSON — one line per object (a fair comparison for streaming)
  const ndjsonText = rows.map(r => JSON.stringify(r)).join('\n');

  const { parseTableNative, isNativeAvailable } = require('../../src/index');
  const { parseTableColumnar: parseTableJS } = require('../../src/parser/parser');
  const dionColumnarParsed = parseTableJS(dionTableText);

  const cases = [
    runCase({
      name: 'JSON.parse (array)',
      parseFn:     (t) => JSON.parse(t),
      stringifyFn: (o) => JSON.stringify(o),
      text:        jsonText,
      parsed:      jsonParsed,
      ...opts,
    }),
    runCase({
      name: 'NDJSON parse (line-by-line)',
      parseFn:     (t) => t.split('\n').filter(Boolean).map(l => JSON.parse(l)),
      stringifyFn: (o) => (Array.isArray(o) ? o : o.produtos || []).map(r => JSON.stringify(r)).join('\n'),
      text:        ndjsonText,
      parsed:      jsonParsed,
      ...opts,
    }),
    runCase({
      name: 'DION JS @Table parse (rows)',
      parseFn:     (t) => parseValue(t),
      stringifyFn: (o) => dionStringify({ metadata: {}, data: o }),
      text:        dionTableText,
      parsed:      dionParsed,
      ...opts,
    }),
    runCase({
      name: 'DION JS parseTable (columnar)',
      parseFn:     (t) => parseTableJS(t),
      stringifyFn: (o) => dionStringify({ metadata: {}, data: o }),
      text:        dionTableText,
      parsed:      dionColumnarParsed,
      ...opts,
    }),
  ];

  if (isNativeAvailable()) {
    const dionNativeParsed = parseTableNative(dionTableText);
    cases.push(
      runCase({
        name: 'DION RUST parseTableNative',
        parseFn:     (t) => parseTableNative(t),
        stringifyFn: (o) => dionStringify({ metadata: {}, data: o }),
        text:        dionTableText,
        parsed:      dionNativeParsed,
        ...opts,
      })
    );
  }

  return {
    profile: 'C',
    description: 'Tabular — 500 rows of homogeneous objects',
    itemCount: 500,
    cases,
  };
}

module.exports = { runProfileC };
