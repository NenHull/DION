'use strict';

/**
 * Benchmark Profile SIZES — Scaling by payload size
 *
 * Measures JSON.parse vs DION.parse vs DION Rust on payloads of several sizes.
 * Finds the crossover point where DION Rust beats JSON.parse.
 *
 * Goal: find at which payload size the N-API overhead
 * stops dominating and the Rust parser becomes worthwhile.
 */

const { runCase } = require('../engine');
const { parseTableNative, isNativeAvailable, stringify: dionStringify } = require('../../src/index');
const { parse: parseJS } = require('../../src/parser/parser');

const SIZES_ROWS = [10, 100, 500, 1000, 5000, 100000];

/**
 * Generates a DION table with N homogeneous rows of 4 columns.
 */
function generateTable(nRows) {
  let out = '@Table[bench] $name | #value | ?active | #score\n';
  for (let i = 0; i < nRows; i++) {
    out += `item${i} | ${i * 1.5} | ${i % 2} | ${(i * 3.14).toFixed(2)}\n`;
  }
  return out;
}

/**
 * Generates the equivalent JSON array with N objects.
 */
function generateJsonArray(nRows) {
  const rows = [];
  for (let i = 0; i < nRows; i++) {
    rows.push({
      name: `item${i}`,
      value: i * 1.5,
      active: i % 2 === 0,
      score: parseFloat((i * 3.14).toFixed(2)),
    });
  }
  return JSON.stringify(rows);
}

function runProfileSizes(opts = {}) {
  const cases = [];

  for (const nRows of SIZES_ROWS) {
    // The 100k-row point stays reproducible without making the default
    // run impractical; the other sizes use the requested configuration.
    const caseOpts = nRows >= 100000
      ? { ...opts, warmup: Math.min(opts.warmup ?? 100, 5), iterations: Math.min(opts.iterations ?? 1000, 20) }
      : opts;
    const dionText = generateTable(nRows);
    const jsonText = generateJsonArray(nRows);
    const rawBytes = Buffer.byteLength(dionText, 'utf8');

    const parsedJS = parseJS(dionText).data;

    cases.push(
      runCase({
        name: `JSON.parse (${nRows} rows / ${rawBytes}B)`,
        parseFn:     (t) => JSON.parse(t),
        stringifyFn: (o) => JSON.stringify(o),
        text:        jsonText,
        parsed:      JSON.parse(jsonText),
        ...caseOpts,
      })
    );

    cases.push(
      runCase({
        name: `DION JS (${nRows} rows / ${rawBytes}B)`,
        parseFn:     (t) => parseJS(t).data,
        // Before, it measured JSON.stringify of the result: DION's writing
        // column was actually JSON.
        stringifyFn: (o) => dionStringify({ metadata: {}, data: o }),
        text:        dionText,
        parsed:      parsedJS,
        ...caseOpts,
      })
    );

    if (isNativeAvailable()) {
      const nativeParsed = parseTableNative(dionText);
      cases.push(
        runCase({
          name: `DION Rust (${nRows} rows / ${rawBytes}B)`,
          parseFn:     (t) => parseTableNative(t),
          // Writing does not go through Rust: it measures the same DION.stringify.
          stringifyFn: () => dionStringify({ metadata: {}, data: parsedJS }),
          text:        dionText,
          parsed:      nativeParsed,
          ...caseOpts,
        })
      );
    }
  }

  return {
    profile: 'SIZES',
    description: `Scaling by size: ${SIZES_ROWS.join(', ')} rows × 4 columns`,
    itemCount: SIZES_ROWS.length,
    cases,
  };
}

module.exports = { runProfileSizes };
