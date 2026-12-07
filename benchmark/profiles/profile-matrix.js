'use strict';

/**
 * Profile MATRIX — sensitivity of the tabular parser.
 *
 * Keeps payloads deterministic and validates the results before measuring.
 * Covers schema width, short/long strings, nulls and String/Buffer input.
 */

const assert = require('node:assert/strict');
const { runCase } = require('../engine');
const { parseTableNative, isNativeAvailable } = require('../../src');
const { parseTableColumnar } = require('../../src/parser/parser');

function buildTable(columnCount, stringSize, withNulls) {
  const columns = [];
  for (let index = 0; index < columnCount; index++) {
    columns.push(index % 3 === 0 ? `$text${index}` : index % 3 === 1 ? `#num${index}` : `?flag${index}`);
  }
  const text = 'x'.repeat(stringSize);
  const lines = [];
  for (let row = 0; row < 250; row++) {
    const values = columns.map((column, index) => {
      if (withNulls && (row + index) % 11 === 0) return '~';
      if (column[0] === '$') return `${text}${row}`;
      if (column[0] === '#') return String(row * (index + 1));
      return String((row + index) % 2);
    });
    lines.push(values.join(' | '));
  }
  return `@Table[matrix] ${columns.join(' | ')}\n${lines.join('\n')}\n`;
}

function equivalentShape(value, expectedRows, expectedColumns) {
  const table = value.matrix || value;
  assert.equal(table.length ?? table.rowCount, expectedRows);
  assert.equal(table.columns.length, expectedColumns);
}

function runProfileMatrix(opts = {}) {
  const cases = [];
  for (const columnCount of [4, 8, 32]) {
    for (const [label, stringSize, withNulls] of [
      ['curta', 8, false],
      ['longa+nulos', 128, true],
    ]) {
      const text = buildTable(columnCount, stringSize, withNulls);
      for (const [inputLabel, input] of [['string', text], ['Buffer', Buffer.from(text)]]) {
        const parsedJs = parseTableColumnar(input);
        equivalentShape(parsedJs, 250, columnCount);
        const suffix = `${columnCount} col / ${label} / ${inputLabel}`;
        cases.push(runCase({
          name: `DION JS (${suffix})`,
          parseFn: parseTableColumnar,
          stringifyFn: JSON.stringify,
          text: input,
          parsed: parsedJs,
          ...opts,
        }));
        if (isNativeAvailable()) {
          const parsedNative = parseTableNative(input);
          equivalentShape(parsedNative, 250, columnCount);
          cases.push(runCase({
            name: `DION Rust (${suffix})`,
            parseFn: parseTableNative,
            stringifyFn: JSON.stringify,
            text: input,
            parsed: parsedNative,
            ...opts,
          }));
        }
      }
    }
  }
  return {
    profile: 'MATRIX',
    description: 'Table: 4/8/32 columns; short/long strings+nulls; String/Buffer',
    itemCount: cases.length,
    cases,
  };
}

module.exports = { runProfileMatrix };
