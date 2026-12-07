'use strict';

/**
 * DION — string escaping utilities
 * Used by the canonical stringifier and the pretty stringifier.
 */

/** Characters that need escaping in unquoted strings */
const ESCAPE_MAP = {
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '|':  '\\|',
  ',':  '\\,',
  ':':  '\\:',
  '[':  '\\[',
  ']':  '\\]',
};

/**
 * Decides whether a string needs the quoted form.
 * It needs quoting if it contains any special char or is ambiguous.
 * @param {string} str
 * @returns {boolean}
 */
/** Any ESCAPE_MAP character, quote or control character (< 32). */
const NEEDS_QUOTING = /[\\|,:[\]"\u0000-\u001f]/;
/** Any ESCAPE_MAP character. */
const NEEDS_ESCAPE = /[\\\n\r\t|,:[\]]/;
const ESCAPE_ALL = /[\\\n\r\t|,:[\]]/g;

function needsQuoting(str) {
  if (str === '') return false;
  if (str === '~') return true; // Would be read as null
  if (str === '0' || str === '1') return true; // Could be a bool
  // The parser trims the spaces around an unquoted value.
  if (str.charCodeAt(0) === 32 || str.charCodeAt(str.length - 1) === 32) return true;
  // Regex instead of a per-character loop: ~3x faster when stringifying tables.
  return NEEDS_QUOTING.test(str);
}

/**
 * Escapes a string for the unquoted form.
 * @param {string} str
 * @returns {string}
 */
function escapeUnquoted(str) {
  return NEEDS_ESCAPE.test(str) ? str.replace(ESCAPE_ALL, (ch) => ESCAPE_MAP[ch]) : str;
}

/**
 * Escapes a string for the quoted form (between double quotes).
 * @param {string} str
 * @returns {string}
 */
function escapeQuoted(str) {
  let result = '"';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '"') result += '\\"';
    else if (ch === '\\') result += '\\\\';
    else if (ch === '\n') result += '\\n';
    else if (ch === '\r') result += '\\r';
    else if (ch === '\t') result += '\\t';
    else if (ch.charCodeAt(0) < 32) {
      // Control character → \uXXXX
      result += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
    } else {
      result += ch;
    }
  }
  result += '"';
  return result;
}

/**
 * Serializes a string to DION.
 * Uses the unquoted form when possible; quoted when needed.
 * @param {string} str
 * @returns {string}
 */
function serializeString(str) {
  if (needsQuoting(str)) return escapeQuoted(str);
  // Every character escapeUnquoted would replace (\ \n \r \t | , : [ ]) also
  // makes needsQuoting return true: there is nothing to escape here, and the 2nd regex was
  // wasted work.
  return str;
}

module.exports = { needsQuoting, escapeUnquoted, escapeQuoted, serializeString, ESCAPE_MAP };
