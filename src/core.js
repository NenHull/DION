'use strict';

/**
 * DION — portable core: only reading and writing DION text (parse, stringify,
 * validate, format) and the errors. No @Model, GBNF, LLM guide, HMAC, nonce or
 * streaming. This is the `dion-notation/core` entry, ~30% smaller than the full
 * portable entry in the browser (`npm run measure:bundle`); the full one
 * (src/browser.js) is this core plus the rest.
 */

const { parse: _parse, parseTableColumnar: _parseTableColumnar } = require('./parser/parser');
const { stringify: _stringify } = require('./stringify/canonical-stringifier');
const {
  DionSyntaxError,
  DionTypeError,
  DionSchemaError,
  DionLimitError,
  DionSignatureError,
  DxbDecodeError,
  ERROR_CODES,
} = require('./core/errors');
const { toText, isBytes } = require('./core/utf8');
const { tryTableMirror } = require('./table-mirror');
const { version } = require('../package.json');

function input(text, fn) {
  if (typeof text === 'string') return text;
  if (isBytes(text)) return toText(text);
  throw new TypeError(`DION.${fn} expects a string, Uint8Array or ArrayBuffer`);
}

function parseDocument(text, options) {
  const s = input(text, 'parseDocument');
  // A document that is a single @Table: mirror generated from the header
  // (src/table-mirror.js); null outside the simple case or when options are given.
  if (options === undefined) {
    const mirrored = tryTableMirror(s);
    if (mirrored) return mirrored;
  }
  return _parse(s, options);
}

function stringify(doc, options) {
  if (typeof doc !== 'object' || doc === null) throw new TypeError('DION.stringify expects an object');
  return _stringify(doc, options);
}

function validate(text, options) {
  try {
    _parse(input(text, 'validate'), options);
    return { valid: true, errors: [] };
  } catch (err) {
    if (err instanceof TypeError) throw err;
    return { valid: false, errors: [err] };
  }
}

const DION = {
  parse: parseDocument,
  parseDocument,
  parseValue: (text, options) => parseDocument(text, options).data,
  parseTable: (text, options) => _parseTableColumnar(input(text, 'parseTable'), options),
  stringify,
  format: (text, options) => stringify(parseDocument(text, options), options),
  validate,
  DionSyntaxError,
  DionTypeError,
  DionSchemaError,
  DionLimitError,
  DionSignatureError,
  DxbDecodeError,
  ERROR_CODES,
  version,
};

// See src/index.js: `.default` makes the types work with both require and import.
Object.defineProperty(DION, 'default', { value: DION, enumerable: false });

module.exports = DION;
