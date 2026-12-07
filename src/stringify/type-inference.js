'use strict';

/**
 * DION — type inference for serialization
 * Picks the right DION symbol for a JavaScript value.
 * This inference is used only by the pretty stringifier (auto mode).
 * The canonical stringifier requires explicitly declared types.
 */

/**
 * Returns the DION type symbol for a JS value.
 * @param {unknown} value
 * @returns {{ symbol: string, isBlob: boolean, isTable: boolean }}
 */
function inferType(value) {
  if (value === null || value === undefined) return { symbol: '$', isBlob: false, isTable: false };
  if (typeof value === 'boolean') return { symbol: '?', isBlob: false, isTable: false };
  if (typeof value === 'number') return { symbol: '#', isBlob: false, isTable: false };
  if (typeof value === 'string') {
    if (value.includes('\n')) return { symbol: '$', isBlob: true, isTable: false };
    // Detects only strings in RFC 3339 format with a timezone
    if (isDateTime(value)) return { symbol: '*', isBlob: false, isTable: false };
    return { symbol: '$', isBlob: false, isTable: false };
  }
  if (Array.isArray(value)) {
    if (canBeTable(value)) return { symbol: '$', isBlob: false, isTable: true };
    return { symbol: '$', isBlob: false, isTable: false };
  }
  return { symbol: '$', isBlob: false, isTable: false };
}

/**
 * Checks whether an array can be serialized as a @Table.
 * Every item must be an object with the same keys and primitive values.
 */
function canBeTable(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return false;
  if (typeof arr[0] !== 'object' || arr[0] === null || Array.isArray(arr[0])) return false;

  const keys = Object.keys(arr[0]);
  if (keys.length === 0) return false;

  for (let i = 1; i < arr.length; i++) {
    const item = arr[i];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
    const itemKeys = Object.keys(item);
    if (itemKeys.length !== keys.length) return false;
    if (!keys.every(k => itemKeys.includes(k))) return false;
    // Checks that the values are primitive
    for (const k of keys) {
      const v = item[k];
      if (v !== null && typeof v === 'object') return false;
    }
  }
  return true;
}

/**
 * Checks whether a string is a valid RFC 3339 DateTime with a timezone.
 * Intentionally conservative — does not use regex.
 */
function isDateTime(str) {
  if (str.length < 20) return false;
  // Minimum format: YYYY-MM-DDTHH:MM:SSZ
  const tPos = str.indexOf('T');
  if (tPos !== 10) return false;
  if (str[4] !== '-' || str[7] !== '-') return false;
  if (str[13] !== ':' || str[16] !== ':') return false;
  const hasZ = str.endsWith('Z') || str.endsWith('z');
  const hasOffset = str.length > 19 && (str[str.length - 6] === '+' || str[str.length - 6] === '-');
  return hasZ || hasOffset;
}

module.exports = { inferType, canBeTable, isDateTime };
