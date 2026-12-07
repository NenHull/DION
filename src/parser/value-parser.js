'use strict';

/**
 * DION — value parser
 * Converts a rawValue (raw string) into the right JavaScript type,
 * applying every semantic rule of Data Model v1.
 */

const { DionTypeError, DionLimitError, ERROR_CODES } = require('../core/errors');
const { DEFAULT_LIMITS: DEFAULT_SET_LIMITS } = require('../core/limits');
const { utf8ByteLength } = require('../core/utf8');

// Forbidden keys — prototype pollution
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Throws DionLimitError if the key is forbidden.
 */
function assertSafeKey(key, snap) {
  // All three have 9 or 11 characters: the length check avoids hashing the key.
  const n = key ? key.length : 0;
  if ((n === 9 || n === 11) && FORBIDDEN_KEYS.has(key)) {
    throw new DionLimitError({
      code: ERROR_CODES.PROTOTYPE_POLLUTION,
      message: `Forbidden key: "${key}"`,
      limit: 0,
      actual: 0,
      line: snap?.line,
      column: snap?.column,
      offset: snap?.offset,
    });
  }
}

/**
 * Processes escape sequences in a DION string.
 */
function processEscapes(raw, snap) {
  let result = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\') {
      const next = raw[i + 1];
      i += 2;
      switch (next) {
        case '\\': result += '\\'; break;
        case 'n':  result += '\n'; break;
        case 'r':  result += '\r'; break;
        case 't':  result += '\t'; break;
        case '|':  result += '|';  break;
        case ',':  result += ',';  break;
        case ':':  result += ':';  break;
        case '[':  result += '[';  break;
        case ']':  result += ']';  break;
        case '"':  result += '"';  break;
        case undefined:
          throw new DionTypeError({
            code: ERROR_CODES.INVALID_ESCAPE,
            message: 'Escape at the end of the string with no following character',
            ...snap,
          });
        default:
          throw new DionTypeError({
            code: ERROR_CODES.INVALID_ESCAPE,
            message: `Invalid escape sequence: \\${next}`,
            ...snap,
            hint: `Valid escapes: \\\\ \\n \\r \\t \\| \\, \\: \\[ \\] \\"`,
          });
      }
    } else {
      result += ch;
      i++;
    }
  }
  return result;
}

/**
 * Parses a quoted string (between double quotes).
 */
function parseQuotedString(raw, snap) {
  // raw is already the content without the outer quotes
  return processEscapes(raw, snap);
}

/**
 * Parses an unquoted string (from the value position to the end of the line).
 */
function parseString(raw, snap, limits) {
  // Each UTF-16 unit becomes at most 3 bytes in UTF-8: if 3·length fits in the
  // limit, the string fits — avoids measuring (utf8ByteLength) every short string.
  const bytes = raw.length * 3 <= limits.maxStringBytes ? 0 : utf8ByteLength(raw);
  if (bytes > limits.maxStringBytes) {
    throw new DionLimitError({
      code: ERROR_CODES.LIMIT_STRING_BYTES,
      message: `String exceeds ${limits.maxStringBytes} bytes`,
      limit: limits.maxStringBytes,
      actual: bytes,
    });
  }

  // Quoted string
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    return parseQuotedString(raw.substring(1, raw.length - 1), snap);
  }

  // Null
  if (raw === '~') return null;

  // Unquoted string — processes escapes
  if (raw.includes('\\')) return processEscapes(raw, snap);

  return raw;
}

/**
 * Parses a number — Data Model v1 rules.
 */
const DECIMAL_NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

function parseNumber(raw, snap) {
  if (raw === '~') return null;

  const trimmed = raw.trim();

  // Explicit plus sign forbidden
  if (trimmed.startsWith('+')) {
    throw new DionTypeError({
      code: ERROR_CODES.INVALID_NUMBER,
      message: `Explicit plus sign not allowed: "${trimmed}"`,
      ...snap,
      hint: 'Use just the number without the +: #value = 42',
    });
  }

  if (trimmed === 'NaN') {
    throw new DionTypeError({
      code: ERROR_CODES.NUMBER_NAN,
      message: 'NaN is not allowed in DION',
      ...snap,
    });
  }

  // Number() alone would also take 0x10, 0b1, .5, 5. and "" (as 0): only the
  // decimal form of the spec passes, the same regex as table-mirror.js.
  if (/^-?Infinity$/.test(trimmed)) {
    throw new DionTypeError({
      code: ERROR_CODES.NUMBER_INFINITY,
      message: `Infinity is not allowed in DION: "${trimmed}"`,
      ...snap,
      hint: 'Use a finite number representable in IEEE-754',
    });
  }
  const num = DECIMAL_NUMBER.test(trimmed) ? Number(trimmed) : NaN;

  if (isNaN(num)) {
    throw new DionTypeError({
      code: ERROR_CODES.INVALID_NUMBER,
      message: `Invalid number: "${trimmed}"`,
      ...snap,
    });
  }
  if (!isFinite(num)) {
    throw new DionTypeError({
      code: ERROR_CODES.NUMBER_INFINITY,
      message: `Infinity is not allowed in DION: "${trimmed}"`,
      ...snap,
      hint: 'Use a finite number representable in IEEE-754',
    });
  }

  // Normalizes -0 to +0
  return num === 0 ? 0 : num;
}

/**
 * Parses a boolean — only 1 or 0.
 */
function parseBoolean(raw, snap) {
  if (raw === '~') return null;
  if (raw === '1') return true;
  if (raw === '0') return false;
  throw new DionTypeError({
    code: ERROR_CODES.INVALID_BOOLEAN,
    message: `Invalid boolean: "${raw}". Use 1 (true) or 0 (false)`,
    ...snap,
  });
}

/**
 * Parses a datetime — RFC 3339 with a mandatory timezone.
 */
function parseDateTime(raw, snap) {
  if (raw === '~') return null;

  const trimmed = raw.trim();

  // Basic RFC 3339 format check
  // Pattern: YYYY-MM-DDTHH:MM:SS[.frac](Z|±HH:MM)
  const hasT = trimmed.includes('T') || trimmed.includes('t');
  if (!hasT) {
    throw new DionTypeError({
      code: ERROR_CODES.INVALID_DATETIME,
      message: `Invalid DateTime: "${trimmed}". Expected format: RFC 3339`,
      ...snap,
      hint: 'E.g. *created = 2026-07-29T23:42:00-03:00',
    });
  }

  // Check for a timezone (Z, +HH:MM or -HH:MM)
  const hasTimezone = trimmed.endsWith('Z') || trimmed.endsWith('z') ||
    /[+-]\d{2}:\d{2}$/.test(trimmed);

  if (!hasTimezone) {
    throw new DionTypeError({
      code: ERROR_CODES.DATETIME_NO_TIMEZONE,
      message: `DateTime without a timezone: "${trimmed}". A timezone is required`,
      ...snap,
      hint: 'Add a timezone: 2026-07-29T23:42:00-03:00 or 2026-07-29T23:42:00Z',
    });
  }

  // Checks that it parses
  const d = new Date(trimmed);
  if (isNaN(d.getTime())) {
    throw new DionTypeError({
      code: ERROR_CODES.INVALID_DATETIME,
      message: `Invalid DateTime: "${trimmed}"`,
      ...snap,
    });
  }

  // Keeps the original string (does not convert the timezone)
  return trimmed;
}

/**
 * Parses an inline Map: "key:val, key:val"
 */
/**
 * Position of the next unescaped `ch` (preceded by an even number of `\`)
 * starting at `from`, or -1.
 */
function indexOfUnescaped(str, ch, from = 0) {
  let backslashes = 0;
  for (let i = from; i < str.length; i++) {
    const c = str[i];
    if (c === ch && (backslashes & 1) === 0) return i;
    backslashes = c === '\\' ? backslashes + 1 : 0;
  }
  return -1;
}

/**
 * Parses an inline Map: "a:1, b:2". Pairs separated by an unescaped `,`;
 * the key runs to the first unescaped `:`; string escapes applied to the
 * key and the value (`\,` and `\:` literals). A pair without `:` or with an empty key is
 * skipped.
 */
function parseMap(raw, snap) {
  if (raw === '~') return null;
  const map = {};
  let start = 0;
  while (start <= raw.length) {
    let end = indexOfUnescaped(raw, ',', start);
    if (end === -1) end = raw.length;
    const pair = raw.substring(start, end);
    start = end + 1;
    const colonIdx = indexOfUnescaped(pair, ':');
    if (colonIdx === -1) continue;
    const kRaw = pair.substring(0, colonIdx).trim();
    const vRaw = pair.substring(colonIdx + 1).trim();
    const k = kRaw.includes('\\') ? processEscapes(kRaw, snap) : kRaw;
    if (!k) continue;
    assertSafeKey(k, snap);
    map[k] = vRaw.includes('\\') ? processEscapes(vRaw, snap) : vRaw;
  }
  return map;
}

/**
 * Parses an inline Set: "[a, b, c]" or "a, b, c". Same item rules as the
 * inline array (escaped comma, string escapes), no empty items and no
 * duplicates — the first occurrence sets the order.
 */
function parseSet(raw, snap, limits = DEFAULT_SET_LIMITS) {
  if (raw === '~') return null;
  const str = raw.trim();
  const items = parseArray(isInlineArray(str) ? str : `[${str}]`, snap, limits);
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (item.length > 0 && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

/**
 * `true` if `raw` (already trimmed) is an inline array: it opens with
 * `[` and closes with an unescaped `]`. `"[a]"` (quoted) and `[a\]` are text.
 */
function isInlineArray(raw) {
  if (raw.length < 2 || raw.charCodeAt(0) !== 91 /* [ */ || raw.charCodeAt(raw.length - 1) !== 93 /* ] */) {
    return false;
  }
  let backslashes = 0;
  for (let i = raw.length - 2; i >= 0 && raw.charCodeAt(i) === 92 /* \ */; i--) backslashes++;
  return (backslashes & 1) === 0;
}

/**
 * Parses an inline Array: "[a, b, c]" → ['a', 'b', 'c'].
 * Items are text, separated by an unescaped `,` and trimmed;
 * each item goes through the string escapes (`\,` becomes a comma). `[]` → [].
 */
function parseArray(raw, snap, limits) {
  if (raw === '~') return null;
  let str = raw.trim();
  if (str.startsWith('[') && str.endsWith(']')) {
    str = str.substring(1, str.length - 1);
  }
  const items = [];
  if (str.trim() === '') return items;
  let start = 0;
  let backslashes = 0;
  for (let i = 0; i <= str.length; i++) {
    const ch = str[i];
    if (i === str.length || (ch === ',' && (backslashes & 1) === 0)) {
      if (items.length >= limits.maxArrayItems) {
        throw new DionLimitError({
          code: ERROR_CODES.LIMIT_ARRAY_ITEMS,
          message: `Array exceeds ${limits.maxArrayItems} items`,
          limit: limits.maxArrayItems,
          actual: items.length + 1,
        });
      }
      const item = str.substring(start, i).trim();
      items.push(item.includes('\\') ? processEscapes(item, snap) : item);
      start = i + 1;
      backslashes = 0;
    } else if (ch === '\\') {
      backslashes++;
    } else {
      backslashes = 0;
    }
  }
  return items;
}

/** Item converter per typed-list symbol (`#`, `?`, `*`). */
const TYPED_ITEM = {
  '#': { cast: parseNumber, code: ERROR_CODES.INVALID_NUMBER, name: 'number' },
  '?': { cast: parseBoolean, code: ERROR_CODES.INVALID_BOOLEAN, name: 'boolean' },
  '*': { cast: parseDateTime, code: ERROR_CODES.INVALID_DATETIME, name: 'DateTime' },
};

/**
 * Typed list: `#k = [1, 2.5]`, `?k = [1, 0]`, `*k = [2026-01-01T00:00:00Z]`
 * (Data Model §8). Items separated by `,`, trimmed, each one
 * following the scalar rules of the symbol; `~` is null. An empty item is an error.
 */
function parseTypedArray(symbol, raw, snap, limits) {
  const { cast, code, name } = TYPED_ITEM[symbol];
  const inner = raw.substring(1, raw.length - 1);
  const items = [];
  if (inner.trim() === '') return items;
  let start = 0;
  for (;;) {
    let end = inner.indexOf(',', start);
    if (end === -1) end = inner.length;
    if (items.length >= limits.maxArrayItems) {
      throw new DionLimitError({
        code: ERROR_CODES.LIMIT_ARRAY_ITEMS,
        message: `Array exceeds ${limits.maxArrayItems} items`,
        limit: limits.maxArrayItems,
        actual: items.length + 1,
      });
    }
    const item = inner.substring(start, end).trim();
    if (item === '') {
      throw new DionTypeError({
        code,
        message: `Empty item in a ${name} list: "${raw}"`,
        ...snap,
        hint: 'Use ~ for a null item',
      });
    }
    items.push(cast(item, snap));
    if (end === inner.length) return items;
    start = end + 1;
  }
}

/**
 * List-column cell (`$tags[]`, `#scores[]`, `?flags[]`, `*dates[]`,
 * decision 3.8): `[a, b]` with the inline-list rules of the symbol (Data Model
 * §8); `~` or an empty cell is null. Any other text is TABLE_WRONG_TYPE.
 */
function parseListCell(symbol, rawCell, snap, limits) {
  const raw = rawCell.trim();
  if (raw === '~' || raw === '') return null;
  if (!isInlineArray(raw)) {
    throw new DionTypeError({
      code: ERROR_CODES.TABLE_WRONG_TYPE,
      message: `List-column cell is not a list: "${raw}"`,
      ...snap,
      hint: 'Write the list in square brackets: [a, b], [] for empty or ~ for null',
    });
  }
  return symbol === '$' ? parseArray(raw, snap, limits) : parseTypedArray(symbol, raw, snap, limits);
}

/** Symbols that can have a list column (`k[]`). */
const LIST_CELL_SYMBOLS = '$#?*';

/** Internal symbol for a field without a symbol (never appears in the text). */
const UNTYPED = '=';

/** A number in JSON form: no `+`, no leading zeros, no `.5` or `5.`. */
const UNTYPED_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?$/;

/**
 * Value of a field without a symbol (`field=value`, `llm` profile): the type comes from
 * the text itself. `~` → null; `true`/`false` → boolean; a number in JSON
 * form (and finite) → number; the rest follows the `$` rules (text or inline
 * array). `007`, `+1` and `1e999` stay text.
 */
function inferUntyped(rawValue, snap, limits) {
  const raw = rawValue.trim();
  if (raw === '~') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (UNTYPED_NUMBER.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return castAssignment('$', raw, snap, limits);
}

/**
 * Converts the value of a @Struct/@Route assignment (`$field = value`).
 * Same as `castValue`, except that `$field = [a, b]` becomes an Array (Data Model
 * §8). @Table cells use `castValue` and stay text.
 */
function castAssignment(symbol, rawValue, snap, limits) {
  if (symbol === UNTYPED) return inferUntyped(rawValue, snap, limits);
  if (symbol === '$') {
    const raw = rawValue.trim();
    if (isInlineArray(raw)) return parseArray(raw, snap, limits);
  } else if (symbol === '#' || symbol === '?' || symbol === '*') {
    const raw = rawValue.trim();
    if (isInlineArray(raw)) return parseTypedArray(symbol, raw, snap, limits);
  }
  return castValue(symbol, rawValue, snap, limits);
}

/**
 * Dispatches to the right parser by type symbol.
 */
function castValue(symbol, rawValue, snap, limits) {
  const raw = rawValue.trim();

  switch (symbol) {
    case '$': return parseString(raw, snap, limits);
    case '#': return parseNumber(raw, snap);
    case '?': return parseBoolean(raw, snap);
    case '*': return parseDateTime(raw, snap);
    case '%': return parseMap(raw, snap);
    case '&': return parseSet(raw, snap, limits);
    default:
      throw new DionTypeError({
        code: ERROR_CODES.UNKNOWN_SYMBOL,
        message: `Unknown type symbol: "${symbol}"`,
        ...snap,
        hint: 'Valid symbols: $ # ? * % &',
      });
  }
}

module.exports = {
  castValue,
  castAssignment,
  inferUntyped,
  isInlineArray,
  UNTYPED,
  parseString,
  parseNumber,
  parseBoolean,
  parseDateTime,
  parseMap,
  parseSet,
  parseArray,
  parseTypedArray,
  parseListCell,
  LIST_CELL_SYMBOLS,
  processEscapes,
  assertSafeKey,
};
