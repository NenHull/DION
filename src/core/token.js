'use strict';

/**
 * DION — token definitions
 * Emitted by the Lexer and consumed by the Parser.
 */

const TokenType = Object.freeze({
  // Directives
  DIRECTIVE_STRUCT:   'DIRECTIVE_STRUCT',
  DIRECTIVE_TABLE:    'DIRECTIVE_TABLE',
  DIRECTIVE_BLOB:     'DIRECTIVE_BLOB',
  DIRECTIVE_STREAM:   'DIRECTIVE_STREAM',
  DIRECTIVE_MODEL:    'DIRECTIVE_MODEL',
  DIRECTIVE_ROUTE:    'DIRECTIVE_ROUTE',
  DIRECTIVE_SIGN:     'DIRECTIVE_SIGN',
  DIRECTIVE_ENCRYPT:  'DIRECTIVE_ENCRYPT',
  DIRECTIVE_NONCE:    'DIRECTIVE_NONCE',
  DIRECTIVE_SCHEMA:   'DIRECTIVE_SCHEMA',

  // Data
  ASSIGNMENT:         'ASSIGNMENT',    // $name = value
  MODEL_FIELD:        'MODEL_FIELD',   // $name or $name[] (inside @Model)
  OBJECT_OPEN:        'OBJECT_OPEN',   // +name:
  LIST_OPEN:          'LIST_OPEN',     // +name[] #col | $col (record list)
  CLOSE_MARKER:       'CLOSE_MARKER',  // --
  BLOB_LINE:          'BLOB_LINE',     // > text
  TABLE_ROW:          'TABLE_ROW',     // val | val | val
  TABLE_MIRROR:       'TABLE_MIRROR',  // @Table lines already read by the mirror (rows)

  // Meta
  COMMENT:            'COMMENT',
  EOF:                'EOF',
});

/**
 * @typedef {Object} Token
 * @property {string} type       - TokenType
 * @property {string} [name]     - Directive or variable name
 * @property {string} [symbol]   - Type symbol ($, #, ?, *, %, &)
 * @property {string} [rawValue] - Raw value (before casting)
 * @property {string} [schema]   - Table schema (for TABLE_ROW and DIRECTIVE_TABLE)
 * @property {string} [algo]     - Algorithm (for SIGN, ENCRYPT)
 * @property {string} [hash]     - Hexadecimal hash (for SIGN)
 * @property {number} line       - Line (1-indexed)
 * @property {number} column     - Starting column (1-indexed)
 * @property {number} offset     - Byte offset in the document
 * @property {number} indent     - Indentation level (number of spaces)
 */

module.exports = { TokenType };
