'use strict';

/**
 * Benchmark Profile B — Config
 *
 * Types: string, number, boolean, datetime, nested objects, arrays
 * Formats: DION vs JSON
 * Base: a multi-level application configuration object
 */

const { runCase } = require('../engine');
const { generateProfileB } = require('../fixtures/generator');
const { stringify: dionStringify } = require('../../src/stringify/canonical-stringifier');
const { parseValue } = require('../../src/index');
const { jsonToDION } = require('../../src/conversion/json');

function runProfileB(opts = {}) {
  const data = generateProfileB();

  // JSON
  const jsonText = JSON.stringify(data);
  const jsonParsed = JSON.parse(jsonText);

  // DION
  const dionText = jsonToDION(jsonText, { rootName: 'config' });
  const dionParsed = parseValue(dionText);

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
    profile: 'B',
    description: 'Config (string, number, boolean, nested objects)',
    itemCount: 1,
    cases,
  };
}

module.exports = { runProfileB };
