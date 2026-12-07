'use strict';

/**
 * DION — typed error classes
 * Every exception from the parser, the validator and DXB derives from these.
 */

/**
 * Syntax error from the text parser.
 * @property {string}  code       - Stable error code (e.g. "UNKNOWN_SYMBOL")
 * @property {number}  line       - Line of the error (1-indexed)
 * @property {number}  column     - Column of the error (1-indexed)
 * @property {number}  offset     - Byte offset from the start of the document
 * @property {number}  length     - Length of the offending token
 * @property {string}  sourceLine - Full source line, for display
 * @property {string}  hint       - Suggested fix (optional)
 */
class DionSyntaxError extends Error {
  constructor({ code, message, line = 0, column = 0, offset = 0, length = 1, sourceLine = '', hint = '' } = {}) {
    super(message || code);
    this.name = 'DionSyntaxError';
    this.code = code;
    this.line = line;
    this.column = column;
    this.offset = offset;
    this.length = length;
    this.sourceLine = sourceLine;
    this.hint = hint;
  }

  /**
   * Returns a rich text representation for the CLI and logs.
   */
  format() {
    const loc = `[L${this.line}:C${this.column}]`;
    const pointer = ' '.repeat(Math.max(0, this.column - 1)) + '^'.repeat(Math.max(1, this.length));
    const lines = [`DionSyntaxError ${loc}: ${this.message}`];
    if (this.sourceLine) {
      lines.push(`  ${this.sourceLine}`);
      lines.push(`  ${pointer}`);
    }
    if (this.hint) lines.push(`  Hint: ${this.hint}`);
    return lines.join('\n');
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      line: this.line,
      column: this.column,
      offset: this.offset,
      length: this.length,
      sourceLine: this.sourceLine,
      hint: this.hint,
    };
  }
}

/**
 * Semantic type error (e.g. NaN, invalid boolean, datetime without a timezone).
 */
class DionTypeError extends DionSyntaxError {
  constructor(opts) {
    super(opts);
    this.name = 'DionTypeError';
  }
}

/**
 * Schema error (validation against @Model).
 */
class DionSchemaError extends Error {
  constructor({ code, message, field = '', modelName = '' } = {}) {
    super(message || code);
    this.name = 'DionSchemaError';
    this.code = code;
    this.field = field;
    this.modelName = modelName;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, field: this.field, modelName: this.modelName };
  }
}

/**
 * Resource limit error (DoS protection).
 */
class DionLimitError extends Error {
  /**
   * `line`/`column`/`offset` are optional: present when the limit concerns one
   * point in the text (a forbidden key), absent when it concerns the whole document.
   */
  constructor({ code, message, limit = 0, actual = 0, line, column, offset } = {}) {
    super(message || code);
    this.name = 'DionLimitError';
    this.code = code;
    this.limit = limit;
    this.actual = actual;
    if (line !== undefined) this.line = line;
    if (column !== undefined) this.column = column;
    if (offset !== undefined) this.offset = offset;
  }

  toJSON() {
    const json = { name: this.name, code: this.code, message: this.message, limit: this.limit, actual: this.actual };
    if (this.line !== undefined) Object.assign(json, { line: this.line, column: this.column, offset: this.offset });
    return json;
  }
}

/**
 * HMAC signature verification error.
 */
class DionSignatureError extends Error {
  constructor({ code = 'SIGNATURE_MISMATCH', message = 'HMAC signature verification failed' } = {}) {
    super(message);
    this.name = 'DionSignatureError';
    this.code = code;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message };
  }
}

/**
 * DXB binary decoding error.
 */
class DxbDecodeError extends Error {
  constructor({ code, message, offset = 0 } = {}) {
    super(message || code);
    this.name = 'DxbDecodeError';
    this.code = code;
    this.offset = offset;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, offset: this.offset };
  }
}

// Standard error codes
const ERROR_CODES = {
  // Syntax
  UNKNOWN_SYMBOL:         'UNKNOWN_SYMBOL',
  MISSING_EQUALS:         'MISSING_EQUALS',
  INVALID_IDENTIFIER:     'INVALID_IDENTIFIER',
  IMPOSSIBLE_INDENT:      'IMPOSSIBLE_INDENT',
  AMBIGUOUS_INDENT:       'AMBIGUOUS_INDENT',
  INVALID_LIST_HEADER:    'INVALID_LIST_HEADER',
  INVALID_LIST_ROW:       'INVALID_LIST_ROW',
  INVALID_LIST_ITEM:      'INVALID_LIST_ITEM',
  INVALID_TABLE_HEADER:   'INVALID_TABLE_HEADER',
  CLOSE_WITHOUT_BLOCK:    'CLOSE_WITHOUT_BLOCK',
  CONTENT_OUTSIDE_BLOCK:  'CONTENT_OUTSIDE_BLOCK',
  UNEXPECTED_DIRECTIVE:   'UNEXPECTED_DIRECTIVE',
  MODEL_FIELD_VALUE:      'MODEL_FIELD_VALUE',
  INVALID_NONCE:          'INVALID_NONCE',
  INVALID_SCHEMA_REF:     'INVALID_SCHEMA_REF',
  INVALID_UTF8:           'INVALID_UTF8',
  TAB_IN_INDENT:          'TAB_IN_INDENT',

  // Type
  INVALID_NUMBER:         'INVALID_NUMBER',
  NUMBER_NAN:             'NUMBER_NAN',
  NUMBER_INFINITY:        'NUMBER_INFINITY',
  INVALID_BOOLEAN:        'INVALID_BOOLEAN',
  INVALID_DATETIME:       'INVALID_DATETIME',
  DATETIME_NO_TIMEZONE:   'DATETIME_NO_TIMEZONE',
  INVALID_ESCAPE:         'INVALID_ESCAPE',

  // Table
  TABLE_MISSING_COLUMN:   'TABLE_MISSING_COLUMN',
  TABLE_EXTRA_COLUMN:     'TABLE_EXTRA_COLUMN',
  TABLE_WRONG_TYPE:       'TABLE_WRONG_TYPE',

  // Limits
  LIMIT_DOCUMENT_SIZE:    'LIMIT_DOCUMENT_SIZE',
  LIMIT_DEPTH:            'LIMIT_DEPTH',
  LIMIT_FIELDS:           'LIMIT_FIELDS',
  LIMIT_ARRAY_ITEMS:      'LIMIT_ARRAY_ITEMS',
  LIMIT_TABLE_ROWS:       'LIMIT_TABLE_ROWS',
  LIMIT_BLOB_BYTES:       'LIMIT_BLOB_BYTES',
  LIMIT_STRING_BYTES:     'LIMIT_STRING_BYTES',
  LIMIT_LINE_LENGTH:      'LIMIT_LINE_LENGTH',
  LIMIT_DIRECTIVES:       'LIMIT_DIRECTIVES',

  // Security
  PROTOTYPE_POLLUTION:    'PROTOTYPE_POLLUTION',
  SIGNATURE_MISMATCH:     'SIGNATURE_MISMATCH',
  SIGNATURE_NOT_CONFIGURED: 'SIGNATURE_NOT_CONFIGURED',
  NONCE_MISSING:          'NONCE_MISSING',
  NONCE_EXPIRED:          'NONCE_EXPIRED',
  NONCE_FUTURE:           'NONCE_FUTURE',
  NONCE_REPLAYED:         'NONCE_REPLAYED',

  // Schema (@Schema × @Model)
  SCHEMA_MISMATCH:        'SCHEMA_MISMATCH',
  SCHEMA_UNKNOWN_MODEL:   'SCHEMA_UNKNOWN_MODEL',

  // DXB
  DXB_INVALID_MAGIC:      'DXB_INVALID_MAGIC',
  DXB_INVALID_OPCODE:     'DXB_INVALID_OPCODE',
  DXB_TRUNCATED:          'DXB_TRUNCATED',
  DXB_OVERFLOW:           'DXB_OVERFLOW',
};

module.exports = {
  DionSyntaxError,
  DionTypeError,
  DionSchemaError,
  DionLimitError,
  DionSignatureError,
  DxbDecodeError,
  ERROR_CODES,
};
