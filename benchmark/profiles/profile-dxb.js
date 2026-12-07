'use strict';

/**
 * Benchmark Profile DXB — DXB v2 (row-major) vs v3 (compact column-major)
 *
 * Measures the size and decoding speed of the DXB binary in both versions
 * on the same table (see ADR-002).
 */

const { runCase } = require('../engine');
const { encodeTable, encodeTableV3 } = require('../../src/dxb/encoder');
const { decodeTable } = require('../../src/dxb/decoder');

const ROW_COUNT = 500;

function generateRows(nRows) {
  const rows = [];
  for (let i = 0; i < nRows; i++) {
    rows.push({
      id: i,
      name: `user_${i % 20}`,
      active: i % 2 === 0,
      score: i * 1.5,
    });
  }
  return rows;
}

function runProfileDxb(opts = {}) {
  const rows = generateRows(ROW_COUNT);
  const bufV2 = encodeTable(rows);
  const bufV3 = encodeTableV3(rows);

  const decodedV2 = decodeTable(bufV2).rows;
  const decodedV3 = decodeTable(bufV3).rows;

  const cases = [
    runCase({
      name: `DXB v2 decode (${ROW_COUNT} rows)`,
      parseFn:     (buf) => decodeTable(buf).rows,
      stringifyFn: (r) => encodeTable(r),
      text:        bufV2,
      parsed:      decodedV2,
      ...opts,
    }),
    runCase({
      name: `DXB v3 decode (${ROW_COUNT} rows)`,
      parseFn:     (buf) => decodeTable(buf).rows,
      stringifyFn: (r) => encodeTableV3(r),
      text:        bufV3,
      parsed:      decodedV3,
      ...opts,
    }),
  ];

  return {
    profile: 'DXB',
    description: `DXB v2 × v3 — ${ROW_COUNT} rows, 4 columns (integer id, categorical string, boolean, float)`,
    itemCount: ROW_COUNT,
    cases,
  };
}

module.exports = { runProfileDxb };
