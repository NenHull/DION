'use strict';

/**
 * DION (Data I/O Notation) — public API v2
 *
 * DION offers an API similar to JSON's for parsing and serialization.
 * It is not a drop-in replacement for JSON — it has an extended data model
 * with extra types (DateTime, Map, Set, Table, Blob) and transport metadata.
 *
 * @see spec/dion-data-model.md
 * @see spec/dion-text-format.md
 */

const { parseWithMirror: _parse, parseTableColumnar: _parseTableColumnar } = require('./parser/parser');
const { stringify: _stringify } = require('./stringify/canonical-stringifier');
const { resolveParseOptions, resolveStringifyOptions } = require('./core/options');
const { assertSafeKey } = require('./parser/value-parser');
const {
  DionSyntaxError, DionTypeError, DionSchemaError,
  DionLimitError, DionSignatureError, DxbDecodeError,
  ERROR_CODES,
} = require('./core/errors');
const { encodeTable: _dxbEncode, encodeTableV3: _dxbEncodeV3 } = require('./dxb/encoder');
const { decodeTable: _dxbDecode } = require('./dxb/decoder');
const DionStreamEngine = require('./dion-stream');
const { createWebStreamParser } = require('./web-stream');
const { toText, isBytes } = require('./core/utf8');

// Node 18 has no global Web Crypto; signHMAC, verifyHMAC and createNonce use this one.
require('./security/webcrypto').setWebCryptoFallback(require('node:crypto').webcrypto);

/**
 * Parses a .dion text and returns the full DionDocument.
 * Includes transport metadata (route, sign, encrypt) and data.
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text - DION text or Buffer
 * @param {object} [options]
 * @param {'strict'} [options.mode='strict'] - the only mode
 * @param {object} [options.limits] - Resource limits
 * @returns {{ metadata: object, data: object }}
 */
/**
 * Converts errors thrown by the Rust addon into DION's specific JS error types.
 * @param {Error} err
 * @returns {Error}
 */
/**
 * string and Buffer pass straight through (the addon reads the Buffer without copying); Uint8Array
 * and ArrayBuffer become UTF-8 text (TextDecoder).
 */
function normalizeInput(text, fn) {
  if (typeof text === 'string' || Buffer.isBuffer(text)) return text;
  if (isBytes(text)) return toText(text);
  throw new TypeError(`DION.${fn} expects a string, Buffer, Uint8Array or ArrayBuffer`);
}

function wrapNativeError(err) {
  const msg = err.message || '';
  const match = msg.match(/^\[([A-Z_]+)\]\s*(.*?)\s*\(line\s*(\d+),\s*col\s*(\d+)\)/);
  if (match) {
    const [, code, message, lineStr, colStr] = match;
    const line = parseInt(lineStr, 10);
    const column = parseInt(colStr, 10);
    const opts = {
      code,
      message,
      line,
      column,
    };
    const limitCodes = [
      'LIMIT_DOCUMENT_SIZE', 'LIMIT_DEPTH', 'LIMIT_FIELDS', 'LIMIT_ARRAY_ITEMS',
      'LIMIT_TABLE_ROWS', 'LIMIT_BLOB_BYTES', 'LIMIT_STRING_BYTES',
      'LIMIT_LINE_LENGTH', 'LIMIT_DIRECTIVES', 'PROTOTYPE_POLLUTION'
    ];
    const typeCodes = [
      'INVALID_NUMBER', 'NUMBER_NAN', 'NUMBER_INFINITY', 'INVALID_BOOLEAN',
      'INVALID_DATETIME', 'DATETIME_NO_TIMEZONE', 'INVALID_ESCAPE'
    ];
    if (limitCodes.includes(code)) {
      // Rust uses line 0 for "no position" (a limit of the whole document).
      return new DionLimitError(line > 0 ? opts : { code, message });
    }
    if (typeCodes.includes(code)) {
      return new DionTypeError(opts);
    }
    return new DionSyntaxError(opts);
  }
  return err;
}

/**
 * Parses a .dion text and returns the full DionDocument.
 * Includes transport metadata (route, sign, encrypt) and data.
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text - DION text or Buffer
 * @param {object} [options]
 * @param {'strict'} [options.mode='strict'] - the only mode
 * @param {object} [options.limits] - Resource limits
 * @returns {{ metadata: object, data: object }}
 */
function parseDocument(text, options) {
  text = normalizeInput(text, 'parseDocument');
  // Effective options (limits, mode) are applied only by the JS parser — the binding
  // does not receive them yet, and the fast paths assume the default limits.
  if (hasEffectiveOptions(options)) {
    // Only `limits` (and strict mode): a single @Table still goes through Rust, with
    // the user's limits (see nativeTableLimits).
    const limits = isNativeAvailable() ? nativeTableLimits(options) : null;
    const fast = limits ? tryFastTableDocument(text, limits, options) : null;
    return fast || _parse(text, options);
  }

  if (isNativeAvailable()) {
    const fast = tryFastTableDocument(text);
    if (fast) return fast;
  }

  const str = typeof text === 'string' ? text : text.toString('utf8');

  // A document that is a single @Table: mirror generated from the header
  // (src/table-mirror.js). Returns null outside the simple case.
  const mirrored = tryTableMirror(str);
  if (mirrored) return mirrored;

  // Documents with only @Struct/@Route (configs, request bodies): a parser
  // specialized per shape once the shape has repeated (src/shape-cache.js).
  if (!hasNonStructBlock(str)) {
    const hit = tryCompiled(str);
    if (hit !== MISS) return hit;
    // Reference parse that learns the shape — except during backoff
    // (shapes that do not repeat), when the generic path below is used.
    if (shouldLearn()) return parseAndLearn(str);
  }

  // Rust's generic parser (parseDocumentNative) is not used here: since
  // the lexer rewrite, the JS parser reads multi-block documents ~2.7x faster
  // than Rust can hand the objects over through N-API (12/05/2026).
  return _parse(text);
}

/**
 * A document with a header that only the JS parser reads on Node: nested (`+name(`
 * or `+name[](`, decision 3.7) or with a list column (`$tags[]`, decision 3.8),
 * on a @Table line or a `+list[]` line. A false positive only costs going through JS.
 */
const NESTED_HEADER = /^[ \t]*(?:@Table\[[^\]\n]*\]|\+[^:\n[\]]*\[\])[^\n]*(?:\+[^|\n()]*(?:\[\])?[ ]*\(|\[\])/m;
function hasNestedHeader(str) {
  return (str.indexOf('(') !== -1 || str.indexOf('[]') !== -1) && NESTED_HEADER.test(str);
}

// Blocks the shape-cache does not specialize (the document takes the generic path).
const NON_STRUCT_NAMES = ['Table[', 'Blob[', 'Stream[', 'Model[', 'Sign[', 'Nonce[', 'Schema['];

/**
 * Does the document have one of these blocks? Same as
 * /^[ \t]*@(?:Table|Blob|Stream|Model|Sign|Nonce|Schema)\[/m, without the regex
 * trying every line start: it only looks at the "@"s. (The regex's `^` also accepts
 * "\r", U+2028 and U+2029 before the line.)
 */
function hasNonStructBlock(str) {
  for (let i = str.indexOf('@'); i !== -1; i = str.indexOf('@', i + 1)) {
    let j = i - 1;
    let c = str.charCodeAt(j);
    while (c === 32 || c === 9) c = str.charCodeAt(--j);
    if (j >= 0 && c !== 10 && c !== 13 && c !== 0x2028 && c !== 0x2029) continue;
    for (const name of NON_STRUCT_NAMES) if (str.startsWith(name, i + 1)) return true;
  }
  return false;
}

/**
 * Parses a .dion text and returns only the data (no transport metadata).
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {object}
 */
function parseValue(text, options) {
  const doc = parseDocument(text, options);
  return doc.data;
}

/**
 * Parses tables in columnar form without creating JS objects per row (high-performance mode).
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {Record<string, { columns: string[], types: string[], length: number, data: Record<string, Array> }>}
 */
function parseTable(text, options) {
  text = normalizeInput(text, 'parseTable');
  // `columnar: 'typed'` describes only the output shape. Any other
  // option has to be applied by the JS parser.
  // No options: the accelerator, otherwise the columnar mirror (src/table-mirror.js), and
  // outside the simple case the reference parser, which gives the result or the error.
  const simple = hasOnlyColumnarOption(options);
  const res = (simple && isNativeAvailable() && tryFastColumnar(text))
    || (simple && tryTableMirrorColumnar(typeof text === 'string' ? text : text.toString('utf8')))
    || _parseTableColumnar(text, options);
  return options?.columnar === 'typed' ? toTypedColumnar(res) : res;
}

/**
 * Columnar mode through Rust's typed path (the same one parseDocument uses), or
 * null outside the simple case. It used to use Rust's old columnar reader,
 * which turned an invalid number or boolean into null and did not strip quotes
 * or escapes from the text (12/05/2026). On error, JS gives the canonical one.
 */
function tryFastColumnar(text) {
  const head = typeof text === 'string' ? text.slice(0, 4096) : text.toString('utf8', 0, 4096);
  if (!TABLE_START.test(head) || hasNestedHeader(head)) return null;
  let table;
  try {
    table = parseTableTypedNative(text);
  } catch {
    return null;
  }
  if (!table) return null;
  // Repeated column name: the reference merges the values into the same vector.
  if (new Set(table.columns).size !== table.columns.length) return null;
  assertSafeKey(table.name, {});
  const data = {};
  table.columns.forEach((name, j) => { data[name] = columnValues(table, j); });
  const res = {};
  res[table.name] = { columns: table.columns, types: table.types, length: table.rowCount, data };
  return res;
}

/**
 * DION.parseTableNative: the document's 1st table in the binding's shape
 * (name, rowCount, columns, types, data, validity), read through the typed path
 * or, outside the simple case, by the JS parser.
 */
function parseTableNativeStrict(text) {
  if (!isNativeAvailable()) return parseTableNative(text); // throws "accelerator missing"
  const blocks = parseTable(text, { columnar: 'typed' });
  const name = Object.keys(blocks)[0];
  if (name === undefined) return parseTableNative(text); // no @Table: the binding's error
  const b = blocks[name];
  return { name, rowCount: b.length, columns: b.columns, types: b.types, data: b.data, validity: b.validity };
}

// A document that starts (after empty lines/comments) with @Table.
const TABLE_START = /^(?:[ \t]*(?:\/\/[^\n]*)?\r?\n)*[ ]*@Table\[/;

/**
 * Fast path for documents that are a single @Table: Rust returns
 * columns in bulk and the rows are built in JS (src/fast-table.js) —
 * ~2x faster than JSON.parse for the same objects (docs/EVIDENCE.md §4.3).
 *
 * Returns `null` for anything that is not the happy case; errors also fall back to the
 * JS parser, which is the reference for codes, messages and positions.
 */
function tryFastTableDocument(text, limits, options) {
  const head = typeof text === 'string' ? text.slice(0, 4096) : text.toString('utf8', 0, 4096);
  // Nested header: the typed path does not read it (avoids copying the text to Rust for nothing).
  if (!TABLE_START.test(head) || hasNestedHeader(head)) return null;
  let table;
  try {
    table = parseTableTypedNative(text, limits);
  } catch {
    return _parse(text, options); // canonical error (or, if accepted, the reference result)
  }
  if (!table) return null;
  assertSafeKey(table.name, {});
  const data = {};
  data[table.name] = materializeRows(table);
  return { metadata: {}, data };
}

/**
 * Limits for Rust's typed path, or null if the options require the
 * JS parser. In a document that is only a @Table, Rust applies
 * maxDocumentBytes, maxLineLength (in bytes — equal to or stricter than
 * JS, which counts characters) and maxTableRows, and returns null when they overflow (JS
 * then gives the canonical error). The other limits do not apply to such a
 * document, except maxStringBytes (a cell fits in the line: requires
 * maxStringBytes >= maxLineLength) and maxDirectiveCount (>= 1).
 */
function nativeTableLimits(options) {
  for (const key of Object.keys(options)) {
    if (key === 'limits') continue;
    if (key === 'mode' && (options.mode === undefined || options.mode === 'strict')) continue;
    return null;
  }
  let limits;
  try {
    limits = resolveParseOptions(options).limits;
  } catch {
    return null; // invalid option: JS throws the error
  }
  if (limits.maxStringBytes < limits.maxLineLength || limits.maxDirectiveCount < 1) return null;
  return limits;
}

function hasEffectiveOptions(options) {
  if (options == null) return false;
  // `mode: 'strict'` is the default: it keeps the fast paths. Any other mode
  // is rejected by the reference parser.
  return Object.keys(options).some((key) => key !== 'mode' || options.mode !== 'strict');
}

function hasOnlyColumnarOption(options) {
  if (!hasEffectiveOptions(options)) return true;
  return Object.keys(options).every((key) => key === 'columnar');
}

function toTypedColumnar(blocks) {
  for (const block of Object.values(blocks)) {
    block.validity = {};
    for (let index = 0; index < block.columns.length; index++) {
      const name = block.columns[index];
      const symbol = block.types[index];
      const source = block.data[name];
      if (symbol === '#') {
        const values = new Float64Array(source.length);
        const validity = new Uint8Array(source.length);
        for (let row = 0; row < source.length; row++) {
          if (source[row] != null) { values[row] = source[row]; validity[row] = 1; }
        }
        block.data[name] = values;
        block.validity[name] = validity;
      } else if (symbol === '?') {
        const values = new Uint8Array(source.length);
        const validity = new Uint8Array(source.length);
        for (let row = 0; row < source.length; row++) {
          if (source[row] != null) { values[row] = source[row] ? 1 : 0; validity[row] = 1; }
        }
        block.data[name] = values;
        block.validity[name] = validity;
      }
    }
  }
  return blocks;
}

/**
 * Compatibility with the previous API — same as parseDocument.
 * Returns { metadata, data } instead of { route, security, payload }.
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {{ metadata: object, data: object }}
 */
function parse(text, options) {
  return parseDocument(text, options);
}

/**
 * Serializes a DionDocument or an object to .dion text.
 *
 * @param {object} doc - DionDocument { metadata, data } or a plain object
 * @param {object} [options]
 * @param {'preserve'|'sorted'} [options.propertyOrder='preserve']
 * @param {'canonical'|'llm'} [options.profile='canonical']
 * @returns {string}
 */
function stringify(doc, options) {
  if (typeof doc !== 'object' || doc === null) {
    throw new TypeError('DION.stringify expects an object');
  }
  return _stringify(doc, options);
}

/**
 * Formats a .dion text in canonical form.
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {string}
 */
function format(text, options) {
  const doc = parseDocument(text, options);
  return stringify(doc, options);
}

/**
 * Validates a DION text without returning the data.
 * Faster than parse() for use in a gateway/middleware/CI
 * when the consumer only needs to know whether the document is valid.
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {{ valid: boolean, errors: Error[] }}
 */
function validate(text, options) {
  text = normalizeInput(text, 'validate');
  // Rust only answers "valid": it defers to JS everything it does not read
  // exactly the same way (DEFER_TO_REFERENCE) and does not know all the new syntax
  // (llm profile, `- ` items...). Any other answer is redone by the JS
  // parser, which has the final word, the code and the error position.
  if (isNativeAvailable() && !hasEffectiveOptions(options) && validateNative(text).valid) {
    return { valid: true, errors: [] };
  }
  try {
    _parse(text, options);
    return { valid: true, errors: [] };
  } catch (err) {
    return { valid: false, errors: [err] };
  }
}

/**
 * Creates an incremental streaming parser for real-time processing.
 * Compatible with Node.js streams (Transform stream in objectMode).
 *
 * @param {object} [options]
 * @returns {DionStreamEngine}
 */
function createStreamParser(options) {
  return new DionStreamEngine(options);
}

const { materializeRows, columnValues } = require('./fast-table');
const { MISS, tryCompiled, shouldLearn, parseAndLearn } = require('./shape-cache');
const { tryTableMirror, tryTableMirrorColumnar } = require('./table-mirror');
const {
  isNativeAvailable,
  parseTableTypedNative,
  parseTableNative,
  parseDocumentNative,
  validateNative,
  parseFastHeaderNative
} = require('./native');

/**
 * Native functions exposed in the public API throw the same error types as the
 * JS parser (DionSyntaxError/DionTypeError/DionLimitError, with code, line and
 * column), not the raw N-API `Error('[CODE] … (line N, col M)')` from the Rust addon.
 */
function withDionErrors(fn, fallback) {
  return function wrapped(...args) {
    try {
      return fn(...args);
    } catch (err) {
      // Any refusal from Rust (including what it defers: @Stream, BOM,
      // content outside a block...) is redone by the reference parser, which gives
      // the result or the canonical error (code, line and column). The generic
      // Rust parser does not know all the new syntax and sometimes refuses with another
      // code (12/05/2026).
      if (fallback) return fallback(...args);
      throw wrapNativeError(err);
    }
  };
}

const DION = {
  // Main API
  parse,
  parseDocument,
  parseValue,
  parseTable,
  stringify,
  format,

  // Validation (without materializing data — native when available)
  validate,

  // Validation of an object against a parsed @Model
  validateModel: require('./schema/validate-model').validateModel,
  // @Model fingerprint and @Schema check
  modelFingerprint: require('./schema/fingerprint').modelFingerprint,
  checkSchema: require('./schema/fingerprint').checkSchema,
  // GBNF grammar for a @Model (constrained generation: llama.cpp, vLLM, SGLang)
  toGBNF: require('./grammar/gbnf').toGBNF,
  // Syntax guide tailored to the text that goes into a prompt
  llmGuide: require('./llm-guide').llmGuide,

  // Incremental streaming
  createStreamParser,
  // Streaming with Web Streams (TransformStream) — browser, Deno, Bun, edge
  createWebStreamParser,

  // HMAC of the canonical payload with Web Crypto (async; same hash as HMACVerifier)
  signHMAC: require('./security/hmac-web').signHMAC,
  verifyHMAC: require('./security/hmac-web').verifyHMAC,
  // Against replay: @Nonce in the document + a guard on the receiver
  createNonce: require('./security/replay').createNonce,
  createReplayGuard: require('./security/replay').createReplayGuard,

  // DXB (binary format) — encode() is v2 (row-major); encodeV3() is v3
  // (column-major, more compact and faster — see ADR-002). decode() reads
  // both versions automatically.
  dxb: {
    encode: _dxbEncode,
    encodeV3: _dxbEncodeV3,
    decode: _dxbDecode,
  },

  // Native addon in Rust
  isNativeAvailable,
  parseTableNative: withDionErrors(parseTableNativeStrict),
  parseDocumentNative: withDionErrors(parseDocumentNative, (text) => _parse(text)),
  validateNative,
  parseFastHeaderNative,
  inspectHeader: parseFastHeaderNative, // canonical name (Section 6.4 of the report)

  // Error classes (re-exported for instanceof checks)
  DionSyntaxError,
  DionTypeError,
  DionSchemaError,
  DionLimitError,
  DionSignatureError,
  DxbDecodeError,
  ERROR_CODES,

  // Version
  version: require('../package.json').version,
};

// `require('dion-notation').default` is also DION: the types
// (types/index.d.ts) describe a module with a default export and named
// exports, so they work with both require and import.
Object.defineProperty(DION, 'default', { value: DION, enumerable: false });

module.exports = DION;
