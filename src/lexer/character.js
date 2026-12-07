'use strict';

/**
 * DION — character classification helpers
 * No regex, for maximum performance.
 */

/** Returns true if ch is an ASCII letter. */
function isLetter(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122); // A-Z | a-z
}

/** Returns true if ch is a decimal digit. */
function isDigit(ch) {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57; // 0-9
}

/** Returns true if ch is a hexadecimal digit. */
function isHexDigit(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 48 && c <= 57) ||  // 0-9
         (c >= 65 && c <= 70) ||  // A-F
         (c >= 97 && c <= 102);   // a-f
}

/** Returns true if ch can start an identifier. */
function isIdentStart(ch) {
  return isLetter(ch);
}

/** Returns true if ch can continue an identifier. */
function isIdentPart(ch) {
  return isLetter(ch) || isDigit(ch) || ch === '_' || ch === '-';
}

/** Returns true if ch is a valid DION type symbol. */
function isTypeSymbol(ch) {
  return ch === '$' || ch === '#' || ch === '?' ||
         ch === '*' || ch === '%' || ch === '&';
}

/** Returns true if ch is a plain space (tab is forbidden in indentation). */
function isSpace(ch) {
  return ch === ' ';
}

/** Returns true if ch is a line break. */
function isNewline(ch) {
  return ch === '\n' || ch === '\r';
}

/** Returns true if ch is a problematic control character. */
function isControlChar(ch) {
  const c = ch.charCodeAt(0);
  return c < 32 && c !== 9 && c !== 10 && c !== 13; // except tab, LF, CR
}

module.exports = { isLetter, isDigit, isHexDigit, isIdentStart, isIdentPart, isTypeSymbol, isSpace, isNewline, isControlChar };
