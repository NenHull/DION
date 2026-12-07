'use strict';

/**
 * Benchmark Profile A — JSON-compatible
 *
 * Types: null, boolean, number, string, array, object
 * Formats: DION vs JSON
 * Base: 100 items with a nested structure
 */

const { runCase } = require('../engine');
const { generateProfileA } = require('../fixtures/generator');
const { stringify: dionStringify } = require('../../src/stringify/canonical-stringifier');
const { parseValue } = require('../../src/index');
const { jsonToDION } = require('../../src/conversion/json');

function runProfileA(opts = {}) {
  const data = generateProfileA(100);

  // ── Prepare inputs ──────────────────────────────────────────

  // JSON
  const jsonText = JSON.stringify(data);
  const jsonParsed = JSON.parse(jsonText); // object for stringify

  // DION: converts JSON → DION, then parses it to get the object
  const dionText = jsonToDION(jsonText, { rootName: 'items_wrapper' });
  const dionParsed = parseValue(dionText);

  // ── Cases ────────────────────────────────────────────────────

  const cases = [
    runCase({
      name: 'JSON.parse',
      parseFn:     (t) => JSON.parse(t),
      stringifyFn: (o) => JSON.stringify(o),
      text:        jsonText,
      parsed:      jsonParsed,
      ...opts,
    }),
    runCase({
      name: 'DION.parse',
      parseFn:     (t) => parseValue(t),
      stringifyFn: (o) => dionStringify({ metadata: {}, data: o }),
      text:        dionText,
      parsed:      dionParsed,
      ...opts,
    }),
  ];

  return {
    profile: 'A',
    description: 'JSON-compatible (null, boolean, number, string, array, object)',
    itemCount: 100,
    cases,
  };
}

module.exports = { runProfileA };
