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

// The same pattern as table-mirror.js. A DateTime is written without escaping,
// so only the full RFC 3339 form passes: checking a few positions let a string
// carry line breaks and whole directives into the output.
const DATETIME = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** Checks whether a string is an RFC 3339 DateTime with a timezone. */
function isDateTime(str) {
  return str.length >= 20 && DATETIME.test(str);
}

module.exports = { inferType, canBeTable, isDateTime };
