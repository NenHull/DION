'use strict';

/**
 * DION — canonical stringifier
 *
 * Produces a deterministic, stable text representation.
 * Needed for: HMAC, stable diffs, caching, hashing, benchmarks.
 *
 * Canonical rules:
 *  - Directive order: @Route → @Nonce → @Schema → @Sign → @Encrypt → @Model → @Struct → @Table → @Blob
 *  - One space on each side of =
 *  - Indentation: 2 spaces per level
 *  - Final line break: always (LF)
 *  - -- only after an empty object (+obj: then --)
 *  - Properties: keeps insertion order by default
 *  - "sorted" mode: sorts keys alphabetically (for hashing)
 *  - Number format: Number.toString() — no unnecessary zeros
 *  - DateTime: keeps the original RFC 3339 string
 *  - null: always ~
 *  - boolean: always 1 or 0
 */

const { serializeString, escapeUnquoted, escapeQuoted } = require('./escaping');
const { isDateTime } = require('./type-inference');

/** Line start that the lexer reads as something other than a table line. */
const LINE_START_SPECIAL = /^(?:[$#?*%&+>@]|--|\/\/)/;

/**
 * Inline array/set item. The parser does not strip quotes from items or handle `~`,
 * so the item always goes out unquoted, with `,` `[` `]` `|` `\`
 * escaped. Non-text items go out as text (the parser returns text).
 */
const { inferUntyped } = require('../parser/value-parser');
const { DEFAULT_LIMITS } = require('../core/limits');
const { NONCE_TIME, NONCE_ID, SCHEMA_FINGERPRINT, isSchemaName } = require('../core/transport-rules');

/** Methods of the `@METHOD /path` shortcut (same list as the lexer). */
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** Same rule as the parser for the key of a field without a symbol. */
const UNTYPED_KEY = /^[A-Za-z0-9_\u0080-\uffff][^=]*$/;
const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?$/;

/**
 * Text of the value of `k=v` (llm profile), or null if the field needs a symbol:
 * a key outside the rule, a non-scalar value, or text that would read back differently
 * (e.g. the string "42" would read as a number — it goes out as `$k=42`).
 */
function untypedText(k, v) {
  if (!UNTYPED_KEY.test(k) || k !== k.trim()) return null;
  let text;
  if (v === null || v === undefined) text = '~';
  else if (typeof v === 'boolean') text = v ? 'true' : 'false';
  else if (typeof v === 'number') text = Object.is(v, -0) ? '0' : String(v);
  else if (typeof v === 'string') {
    if (v.includes('\n')) return null;
    // Raw text when it reads back the same (`date=2026-10-15T14:30:00Z`, `url=http://x`):
    // ':' and ',' only need escaping in maps and lists. Otherwise, the safe form.
    text = isRawSafe(v) ? v : serializeString(v);
  } else return null;
  // Shortcut: boolean, null and a simple decimal number always read back the same;
  // the full re-read (inferUntyped) is left for text and numbers with an
  // exponent, NaN or Infinity.
  if (typeof v !== 'string' && (typeof v !== 'number' || PLAIN_NUMBER.test(text))) return text;
  try {
    const back = inferUntyped(text, {}, DEFAULT_LIMITS);
    return back === (v === undefined ? null : Object.is(v, -0) ? 0 : v) ? text : null;
  } catch {
    return null;
  }
}

/**
 * Text the parser reads back the same without escapes or quotes, as a field
 * value or a cell: not empty, no `\` `|` or control characters, no spaces at the ends,
 * does not start with `"` or `[` (quoted text / array) and is not `~` (null).
 */
function isRawSafe(v) {
  return v !== '' && v !== '~' && v.charCodeAt(0) !== 34 && v.charCodeAt(0) !== 91
    && v.charCodeAt(0) !== 32 && v.charCodeAt(v.length - 1) !== 32 && !RAW_UNSAFE.test(v);
}
const RAW_UNSAFE = /[\\|\u0000-\u001f]/;
/**
 * A @Struct key with no representation: spaces at the ends (the regex's `\s` is the
 * same set `trim()` strips), `=` or a line break. A single test
 * instead of `k !== k.trim()` + a regex.
 */
const BAD_KEY = /^\s|\s$|[=\n\r]/;
const hasOwn = Object.prototype.hasOwnProperty;
/** @Struct keys already approved by BAD_KEY (memory limit: OK_KEYS_MAX). */
const okKeys = new Set();
const OK_KEYS_MAX = 4096;

/**
 * `k:v, k:v` text of an object that fits in a `%` map, or null. It fits when
 * it has 1 to 8 pairs, every value is text and each pair reads back the same: the parser trims
 * spaces from the ends of key and value and ignores an empty key. A single loop (before:
 * Object.values + Object.entries twice + every + map + join).
 */
function compactMap(v, sorted) {
  const keys = sorted ? Object.keys(v).sort() : Object.keys(v);
  if (keys.length === 0 || keys.length > 8) return null;
  let out = '';
  for (let i = 0; i < keys.length; i++) {
    const mk = keys[i];
    const mv = v[mk];
    if (typeof mv !== 'string' || mk === '') return null;
    // Fast path: a single regex per text. With no spaces at the ends and
    // nothing to escape, the text goes out as is.
    const k2 = PLAIN_MAP_TEXT.test(mk) ? mapText(mk) : mk;
    if (k2 === null) return null;
    const v2 = PLAIN_MAP_TEXT.test(mv) ? mapText(mv) : mv;
    if (v2 === null) return null;
    out += (i > 0 ? ', ' : '') + k2 + ':' + v2;
  }
  return out;
}
/** Map text that needs attention: spaces at the ends or something to escape. */
const PLAIN_MAP_TEXT = /^\s|\s$|[\\\n\r\t|,:[\]]/;
/** Same rule as before for the slow case: null if it does not read back the same. */
function mapText(s) {
  if (s !== s.trim() || s.includes('\n')) return null;
  return escapeUnquoted(s);
}

// ── Row writer generated per shape ─────────────────────
//
// In a table, every row has the same columns and each column a single type
// (guaranteed by _tableColumns). Instead of deciding the type of each cell on
// every row (_tableCell), a function is generated once that writes all the
// rows already knowing each column's type, and it is kept for the
// next stringify with the same shape. The output is the same as _tableCell's:
// the texts go through the same escape functions (HELPERS).
//
// Where generating code is forbidden (Content-Security-Policy without 'unsafe-eval'),
// `new Function` throws: the generic writer keeps being used.

/** Text of a `$` cell (same rule as _tableCell for text). */
function textCell(v, untyped) {
  if (v === '') return '""';
  if (untyped && isRawSafe(v)) return v;
  const s = serializeString(v);
  return s.charCodeAt(0) === 34 /* " */ && s.includes('|') ? s.replace(/\|/g, '\\|') : s;
}
/** A 1st text cell that starts like another construct goes in quotes. */
function firstCell(v, cell) {
  return typeof v === 'string' && LINE_START_SPECIAL.test(cell) ? escapeQuoted(v).replace(/\|/g, '\\|') : cell;
}
function rejectNonFinite(n) {
  throw new TypeError(`DION.stringify: non-finite number (${n}) has no representation in DION`);
}
const HELPERS = Object.freeze({ text: (v) => textCell(v, false), first: firstCell, badNum: rejectNonFinite });
const HELPERS_LLM = Object.freeze({ text: (v) => textCell(v, true), first: firstCell, badNum: rejectNonFinite });

/** Below this, generating the function costs more than it saves (if it is not in the cache). */
const COMPILE_MIN_ROWS = 16;
const WRITER_CACHE_MAX = 256;
const writerCache = new Map();
let compileDisabled = false;

function rowWriterFor(keys, types, sep, untyped, nrows) {
  if (compileDisabled) return null;
  const sig = `${untyped ? 1 : 0}${sep}${types.join('')}${JSON.stringify(keys)}`;
  let fn = writerCache.get(sig);
  if (fn !== undefined) return fn;
  if (nrows < COMPILE_MIN_ROWS) return null;
  try {
    fn = compileRowWriter(keys, types, sep);
  } catch {
    compileDisabled = true; // CSP: the generic writer is used
    return null;
  }
  if (writerCache.size >= WRITER_CACHE_MAX) writerCache.delete(writerCache.keys().next().value);
  writerCache.set(sig, fn);
  return fn;
}

/**
 * Generates `(rows, indent, h) => text`. Column names go in only as string
 * literals (JSON.stringify), never as code.
 */
function compileRowWriter(keys, types, sep) {
  let body = 'let out = "";\nfor (let i = 0; i < rows.length; i++) {\n  const r = rows[i];\n';
  const cells = [];
  for (let c = 0; c < keys.length; c++) {
    const v = `v${c}`;
    body += `  const ${v} = r[${JSON.stringify(keys[c])}];\n`;
    let cell;
    if (types[c] === '#') cell = `(Number.isFinite(${v}) ? (${v} === 0 ? "0" : "" + ${v}) : h.badNum(${v}))`;
    else if (types[c] === '?') cell = `${v} ? "1" : "0"`;
    else if (types[c] === '*') cell = v;                                   // DateTime goes out raw
    else cell = `h.text(${v})`;
    if (c === 0 && (types[c] === '$' || types[c] === '*')) cell = `h.first(${v}, ${cell})`;
    cells.push(`(${v} == null ? "~" : ${cell})`);
  }
  body += `  out += indent + ${cells.join(` + ${JSON.stringify(sep)} + `)} + "\\n";\n}\nreturn out;`;
  // eslint-disable-next-line no-new-func
  return new Function('rows', 'indent', 'h', body);
}

// ── @Struct field writer generated per key set ─
//
// Configs and request bodies repeat the same objects (same keys,
// in the same order). For each key set seen a 2nd time, a function is
// generated that writes the fields with the start of each line (`  #port = `)
// already prepared as text, without testing the key or building the prefix every time.
// The type of each value is still decided on the spot (typeof), so the output is the
// same as the _stringifyStruct loop's. The key sets live in a prefix
// tree (one Map per level), with at most STRUCT_NODES_MAX nodes.

const STRUCT_NODES_MAX = 50000;
const structRoots = new Map();
let structNodes = 0;

function newNode() { structNodes++; return { next: null, fn: null, seen: 0 }; }

function structWriterFor(keys, childIndent, eq) {
  if (compileDisabled) return null;
  const rootKey = childIndent + '\u0000' + eq;
  let node = structRoots.get(rootKey);
  if (node === undefined) {
    if (structNodes >= STRUCT_NODES_MAX) return null;
    node = newNode();
    structRoots.set(rootKey, node);
  }
  for (let i = 0; i < keys.length; i++) {
    let nx = node.next === null ? undefined : node.next.get(keys[i]);
    if (nx === undefined) {
      if (structNodes >= STRUCT_NODES_MAX) return null;
      nx = newNode();
      (node.next || (node.next = new Map())).set(keys[i], nx);
    }
    node = nx;
  }
  if (node.fn !== null) return node.fn || null; // false = key with no representation
  if (++node.seen < 2) return null;              // 1st time: generic loop
  for (const k of keys) {
    if (k === '' || BAD_KEY.test(k)) { node.fn = false; return null; } // the loop throws the error
  }
  try {
    node.fn = compileStructWriter(keys, childIndent, eq);
  } catch {
    compileDisabled = true; // CSP: the generic loop is used
    return null;
  }
  return node.fn;
}

/** Generates `(obj, self, depth) => text`; keys go in only as literals (JSON.stringify). */
function compileStructWriter(keys, ci, eq) {
  const lit = (s) => JSON.stringify(s);
  let body = 'let out = "", v;\n';
  for (const k of keys) {
    const K = lit(k);
    body += `v = o[${K}];\n`
      + `if (v == null) out += ${lit(`${ci}$${k}${eq}~\n`)};\n`
      + `else if (typeof v === "number") out += ${lit(`${ci}#${k}${eq}`)} + (Number.isFinite(v) ? (v === 0 ? "0" : "" + v) : badNum(v)) + "\\n";\n`
      + `else if (typeof v === "boolean") out += v ? ${lit(`${ci}?${k}${eq}1\n`)} : ${lit(`${ci}?${k}${eq}0\n`)};\n`
      + `else if (typeof v === "string") out += isDT(v) ? ${lit(`${ci}*${k}${eq}`)} + v + "\\n" : ${lit(`${ci}$${k}${eq}`)} + ser(v) + "\\n";\n`
      + `else out += self._complexField(${K}, v, depth, ${lit(ci)});\n`;
  }
  body += 'return out;';
  // eslint-disable-next-line no-new-func
  return new Function('isDT', 'ser', 'badNum', `return function (o, self, depth) {\n${body}\n};`)(isDateTime, serializeString, rejectNonFinite);
}

/** Name of the list item type, for error messages. */
const LIST_KIND_NAMES = { '#': 'numbers', '?': 'booleans', '$': 'strings', '*': 'strings' };

/** An object that becomes a `- ` item of a list (not an array, Set or null). */
function isRecord(v) {
  if (v instanceof Date || v instanceof Map) throw DATE_FOUND;
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Set);
}

/**
 * Internal signal: there is a `Date` or a `Map` in the data. The stringify restarts with
 * the dates replaced by text and the Maps by plain objects (datesToText); a Map
 * used to come out as an empty object. Checking only where an object shows up
 * leaves the common case, without dates, with no extra scan at all.
 */
const DATE_FOUND = { dateFound: true };

/** Column name in the nested header: no `| ( ) [ ]` and no spaces at the ends. */
const NESTED_NAME_BAD = /[|()[\]\n\r]|^\s|\s$/;
// A plain table column: the header splits at '|' and trims each name.
const TABLE_COL_BAD = /[|\n\r]|^\s|\s$/;
// A block name runs to the first ']' on the directive's line.
const BLOCK_NAME_BAD = /[\]\n\r]/;
// @Sign / @Encrypt: an algorithm name and a hexadecimal hash, nothing else on the line.
const ALGO_NAME = /^[A-Za-z0-9_-]+$/;
const HEX_HASH = /^[0-9a-fA-F]+$/;

function assertBlockName(name, what) {
  if (typeof name !== 'string' || name === '' || BLOCK_NAME_BAD.test(name)) {
    throw new TypeError(`DION.stringify: the ${what} name ${JSON.stringify(name)} cannot be written ` +
      '(empty, or with "]" or a line break)');
  }
}
/** Maximum depth the stringify tries to write in nested form. */
const NESTED_MAX_DEPTH = 32;

/**
 * Text item of a `[a, b]` list. The parser strips the spaces from the ends
 * of each item and reads `[]` as an empty list, and there is no escape for that: before,
 * `[' x']` came back as `['x']` and `['']` came back as `[]`, without warning. Now it is an error.
 */
function listText(k, item, count) {
  const text = escapeUnquoted(item);
  if (text.trim() !== text || (count === 1 && text === '')) {
    throw new TypeError(`DION.stringify: the field "${k}" is a list with the item ${JSON.stringify(item)}; ` +
      'list items do not keep spaces at the ends, and [""] would be read as an empty list');
  }
  return text;
}

function serializeItem(i) {
  if (i === null || i === undefined) return '';
  if (typeof i === 'boolean') return i ? '1' : '0';
  return escapeUnquoted(String(i));
}

/**
 * Replaces each `Date` with its RFC 3339 text (`toISOString`, like
 * `JSON.stringify`), which becomes a `*` field. Copies only the path to the dates:
 * with none, it returns the value itself. An invalid date is an error.
 */
function datesToText(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError('DION.stringify: invalid date (Invalid Date)');
    return value.toISOString();
  }
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map) {
    const obj = {};
    for (const [k, v] of value) {
      if (typeof k !== 'string') {
        throw new TypeError(`DION.stringify: a Map key must be a string (got ${typeof k})`);
      }
      Object.defineProperty(obj, k, { value: datesToText(v), enumerable: true, writable: true, configurable: true });
    }
    return obj;
  }
  if (Array.isArray(value)) {
    let copy = null;
    for (let i = 0; i < value.length; i++) {
      const v = value[i];
      if (v === null || typeof v !== 'object') continue;
      const w = datesToText(v);
      if (w !== v) (copy || (copy = value.slice()))[i] = w;
    }
    return copy || value;
  }
  if (value instanceof Set) {
    const items = [...value];
    const out = datesToText(items);
    return out === items ? value : new Set(out);
  }
  let copy = null;
  for (const k in value) {
    if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
    const v = value[k];
    if (v === null || typeof v !== 'object') continue;
    const w = datesToText(v);
    if (w !== v) {
      if (!copy) copy = { ...value };
      copy[k] = w;
    }
  }
  return copy || value;
}

class CanonicalStringifier {
  /**
   * @param {object} [opts]
   * @param {'preserve'|'sorted'} [opts.propertyOrder='preserve']
   */
  constructor(opts = {}) {
    this.propertyOrder = opts.propertyOrder || 'preserve';
    this.INDENT = '  '; // 2 spaces per level
    // 'llm' profile: @Table cells separated by '|' without spaces — the
    // parser already accepts it (it trims) and it saves ~4-7 points of tokens versus
    // ' | ' (benchmark/llm/tokens.mjs). It is not the canonical form: HMAC and
    // DION.format keep using ' | '.
    if (opts.profile !== undefined && opts.profile !== 'canonical' && opts.profile !== 'llm') {
      throw new TypeError(`DION: invalid profile "${opts.profile}". Use: canonical, llm`);
    }
    this.cellSeparator = opts.profile === 'llm' ? '|' : ' | ';
    // Structs in the 'llm' profile: `=` without spaces and 1 space per level (the
    // parser accepts any consistent indentation and trims the value).
    this.EQ = opts.profile === 'llm' ? '=' : ' = ';
    if (opts.profile === 'llm') this.INDENT = ' ';
    this.untyped = opts.profile === 'llm';
    // llm profile: @Struct fields in column 0 (the parser requires no indent
    // below the directive). Each level less removes 1 token per line in
    // list items: o200k merges " SKU" into one token, but "  SKU" becomes two.
    this.levelShift = opts.profile === 'llm' ? -1 : 0;
  }

  /** Indent of one level inside @Struct (level 1 = top-level field). */
  _ind(level) {
    return this.INDENT.repeat(Math.max(0, level + this.levelShift));
  }

  /**
   * Serializes a DionDocument or a plain object.
   * @param {object} doc - DionDocument { metadata, data } or a plain object
   * @returns {string}
   */
  stringify(doc) {
    // Normalizes the input: accepts a DionDocument or a plain object
    const isDoc = doc && typeof doc === 'object' && 'data' in doc && 'metadata' in doc;
    const metadata = isDoc ? doc.metadata : {};
    const data = isDoc ? doc.data : doc;
    try {
      return this._stringify(metadata, data);
    } catch (err) {
      if (err !== DATE_FOUND) throw err;
    }
    try {
      return this._stringify(metadata, datesToText(data));
    } catch (err) {
      // The signal never leaves here: without dates, nobody else throws it.
      if (err === DATE_FOUND) throw new TypeError('DION.stringify: date (Date) in an unsupported place');
      throw err;
    }
  }

  _stringify(metadata, data) {

    let out = '';

    // 1. @Route
    if (metadata.route && typeof metadata.route === 'object') {
      let route = metadata.route;
      // llm profile: method + endpoint become `@POST /path` (1 line instead
      // of 3). The canonical form keeps @Route — it is the basis of the HMAC.
      const { method, endpoint } = route;
      if (this.untyped && HTTP_METHODS.has(method) && typeof endpoint === 'string'
        && endpoint !== '' && endpoint === endpoint.trim() && !/[\r\n]/.test(endpoint)) {
        out += `@${method} ${endpoint}\n`;
        route = Object.fromEntries(Object.entries(route).filter(([k]) => k !== 'method' && k !== 'endpoint'));
      }
      if (Object.keys(route).length > 0) {
        out += this._stringifyStruct('__route__', route, 0).replace('@Struct[__route__]', '@Route[api]');
      }
      out += '\n';
    }

    // 1b. @Nonce and @Schema — they go into the signed text (only @Sign stays out).
    if (metadata.nonce) {
      const { time, id } = metadata.nonce;
      if (typeof time !== 'string' || typeof id !== 'string' || !NONCE_TIME.test(time) || !NONCE_ID.test(id)) {
        throw new TypeError(`DION.stringify: invalid metadata.nonce (${JSON.stringify(metadata.nonce)}): ` +
          'time in RFC 3339 with a timezone and an id of 1 to 128 characters [A-Za-z0-9._:-] — use DION.createNonce()');
      }
      out += `@Nonce[${time}] ${id}\n`;
    }
    if (metadata.schema) {
      for (const name of Object.keys(metadata.schema).sort()) {
        const fp = metadata.schema[name];
        if (!isSchemaName(name) || !SCHEMA_FINGERPRINT.test(fp)) {
          throw new TypeError(`DION.stringify: invalid metadata.schema["${name}"] — a model name ` +
            'and a fingerprint of 64 hexadecimal digits (DION.modelFingerprint)');
        }
        out += `@Schema[${name}] ${fp}\n`;
      }
    }

    // 2. @Sign
    if (metadata.sign) {
      const { algo, hash } = metadata.sign;
      if (typeof algo !== 'string' || !ALGO_NAME.test(algo) || typeof hash !== 'string' || !HEX_HASH.test(hash)) {
        throw new TypeError('DION.stringify: invalid metadata.sign — an algorithm name [A-Za-z0-9_-] and a hexadecimal hash');
      }
      out += `@Sign[${metadata.sign.algo}] ${metadata.sign.hash}\n`;
    }

    // 3. @Encrypt
    if (metadata.encrypt) {
      if (typeof metadata.encrypt.algo !== 'string' || !ALGO_NAME.test(metadata.encrypt.algo)) {
        throw new TypeError('DION.stringify: invalid metadata.encrypt — an algorithm name [A-Za-z0-9_-]');
      }
      out += `@Encrypt[${metadata.encrypt.algo}]\n`;
    }

    if (out) out += '\n';

    // 4. @Model (before the data)
    const dataKeys = [];
    for (const k of Object.keys(data)) {
      if (k.startsWith('__model__')) {
        out += this._stringifyModel(k.substring(9), data[k]);
        out += '\n';
      } else {
        dataKeys.push(k);
      }
    }

    // 5. Data (@Struct, @Table, @Blob)
    const sortedDataKeys = this.propertyOrder === 'sorted' ? dataKeys.sort() : dataKeys;

    // Top-level primitives all go into one @Struct[data], at the place of the
    // first: one block per value made the parser keep only the last one.
    let loose = null;
    let looseAt = -1;
    for (const key of sortedDataKeys) {
      const value = data[key];
      if (value === null || value === undefined) continue;
      assertBlockName(key, 'block');

      let cols;
      if (typeof value === 'string' && value.includes('\n')) {
        out += this._stringifyBlob(key, value);
      } else if (Array.isArray(value) && (cols = this._tableColumns(value))) {
        // The already checked columns go along: before, the list was walked
        // twice (~30% of the time to write a table).
        out += this._stringifyTable(key, value, cols);
      } else if (Array.isArray(value) && (cols = this._nestedShape(value, 0, true))) {
        // Records with objects or a list inside, all with the same shape:
        // nested header (decision 3.7).
        out += `@Table[${key}] ${this._nestedSchemaText(cols)}\n` + this._nestedRows(value, cols, '', key);
      } else if (Array.isArray(value) && value.length > 0 && value.every(isRecord)) {
        // Objects that do not fit in a table: @Struct with one `- ` item per object.
        out += `@Struct[${key}]\n` + this._recordItems(value, this._ind(1));
      } else if (value instanceof Date) {
        throw DATE_FOUND;
      } else if (typeof value === 'object' && !Array.isArray(value) && !(value instanceof Set)) {
        out += this._stringifyStruct(key, value, 0);
      } else {
        // Primitive at the top
        if (loose === null) { loose = {}; looseAt = out.length; }
        loose[key] = value;
        continue;
      }
      out += '\n';
    }
    if (loose !== null) {
      if (hasOwn.call(data, 'data') && !hasOwn.call(loose, 'data')) {
        throw new TypeError('DION.stringify: top-level values that are not objects go into @Struct[data], ' +
          'and the document already has a block named "data"');
      }
      out = out.slice(0, looseAt) + this._stringifyStruct('data', loose, 0) + '\n' + out.slice(looseAt);
    }

    // Guarantees a final newline and removes duplicate \n at the end
    // llm profile: no blank lines between blocks (they do not change the meaning and
    // cost tokens). Text never has a raw line break (it is escaped) and
    // a blob line starts with "> ", so only separators go away.
    if (this.untyped) out = out.replace(/\n{2,}/g, '\n');
    return out.replace(/\n+$/, '') + '\n';
  }

  // ── Struct ──────────────────────────────────────────────────

  _stringifyStruct(key, obj, depth) {
    if (obj instanceof Map) throw DATE_FOUND;
    const indent = this._ind(depth);
    let out = '';

    if (depth === 0) {
      out += `@Struct[${key}]\n`;
    } else {
      out += `${indent}+${key}:\n`;
    }

    const keys = this._sortKeys(Object.keys(obj));
    const childIndent = this._ind(depth + 1);

    // Empty nested object: `--` right below. Without it, a following field in the
    // same column as `+k:` would be ambiguous (AMBIGUOUS_INDENT error).
    if (depth > 0 && keys.length === 0) {
      out += `${childIndent}--\n`;
    }

    return out + this._structFields(obj, keys, depth, childIndent);
  }

  /** Fields of an object at `childIndent` (level depth + 1). */
  _structFields(obj, keys, depth, childIndent) {
    let out = '';
    // Canonical form: a writer generated for this key set, from the
    // 2nd time it shows up (see structWriterFor). Same output as the loop
    // below. The llm profile picks the symbol per value and stays in the loop.
    if (!this.untyped) {
      const writer = structWriterFor(keys, childIndent, this.EQ);
      if (writer) return out + writer(obj, this, depth);
    }

    for (const k of keys) {
      const v = obj[k];

      // The name runs to the 1st '=' and goes out with no spaces at the ends: a key with '=',
      // a line break or a space at the end has no representation (before, it produced
      // text the parser refused or read with another key).
      if (!okKeys.has(k)) {
        if (k === '' || BAD_KEY.test(k)) {
          throw new TypeError(`DION.stringify: the key ${JSON.stringify(k)} cannot be represented in @Struct ` +
            '(empty key, with "=", a line break or spaces at the ends)');
        }
        // Config keys repeat across calls: each one is tested once.
        if (okKeys.size < OK_KEYS_MAX) okKeys.add(k);
      }

      // llm profile: a scalar without a symbol (`k=v`) when reading it back gives the same
      // value — type inferred from the text (see inferUntyped). Otherwise, with a symbol.
      if (this.untyped) {
        const text = untypedText(k, v);
        if (text !== null) {
          out += `${childIndent}${k}=${text}\n`;
          continue;
        }
      }

      if (v === null || v === undefined) {
        out += `${childIndent}$${k}${this.EQ}~\n`;
        continue;
      }

      if (typeof v === 'boolean') {
        out += `${childIndent}?${k}${this.EQ}${v ? '1' : '0'}\n`;
        continue;
      }

      if (typeof v === 'number') {
        out += `${childIndent}#${k}${this.EQ}${this._serializeNumber(v)}\n`;
        continue;
      }

      if (typeof v === 'string') {
        // Text with a line break goes out escaped (\n) through serializeString.
        if (isDateTime(v)) {
          out += `${childIndent}*${k}${this.EQ}${v}\n`;
        } else {
          out += `${childIndent}$${k}${this.EQ}${serializeString(v)}\n`;
        }
        continue;
      }

      out += this._complexField(k, v, depth, childIndent);
    }

    return out;
  }

  /**
   * A @Struct field whose value is not null, boolean, number or text:
   * a list, a Set, a `%` map or a nested object (and the fallback).
   */
  _complexField(k, v, depth, childIndent) {
    if (v instanceof Date) throw DATE_FOUND;
    // Array → `$k = [...]` (order and duplicates kept). Only a real Set
    // becomes `&k = [...]`: before, an array with duplicates became a Set and
    // lost items. The parser delivers `&` as a plain Array, so a `&`
    // that was read comes back as `$` with the same items.
    if (Array.isArray(v) || v instanceof Set) {
      const isSet = v instanceof Set;
      const items = [...v];
      if (items.some((i) => i !== null && typeof i === 'object')) {
        if (items.some((i) => i instanceof Date)) throw DATE_FOUND;
        // Record list (decision 3.2): `+k[] #col | $col` and one line
        // per item, one level below.
        const cols = isSet ? null : this._tableColumns(items);
        if (cols) {
          const schema = cols.keys.map((ck, c) => `${cols.types[c]}${ck}`).join(this.cellSeparator);
          return `${childIndent}+${k}[] ${schema}\n` + this._tableRows(items, cols, this._ind(depth + 2), k);
        }
        // Items with objects or a list inside, all with the same shape:
        // nested header (decision 3.7).
        const shape = isSet ? null : this._nestedShape(items, 0, true);
        if (shape) {
          return `${childIndent}+${k}[] ${this._nestedSchemaText(shape)}\n`
            + this._nestedRows(items, shape, this._ind(depth + 2), k);
        }
        // Does not fit in a table (an object or list inside, different keys or
        // types): `+k:` and one `- ` item per object (decision 3.6).
        if (!isSet && items.every(isRecord)) {
          return `${childIndent}+${k}:\n` + this._recordItems(items, this._ind(depth + 2));
        }
        // Before, each object became "[object Object]" without warning.
        throw new TypeError(`DION.stringify: the field "${k}" is a list that mixes objects with other values ` +
          `(${isSet ? 'a Set with objects' : this._whyNotTable(items)}) — in a list, either every item ` +
          'is an object ("- " items) or none is ([a, b] list)');
      }
      if (isSet) {
        let list = '';
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          list += (i > 0 ? ', ' : '') + (typeof item === 'string' ? listText(k, item, items.length) : serializeItem(item));
        }
        return `${childIndent}&${k}${this.EQ}[${list}]\n`;
      }
      return `${childIndent}${this._typedList(k, items)}\n`;
    }

    if (typeof v === 'object') {
      const mapStr = compactMap(v, this.propertyOrder === 'sorted');
      if (mapStr !== null) return `${childIndent}%${k}${this.EQ}${mapStr}\n`;
      return this._stringifyStruct(k, v, depth + 1);
    }

    // Fallback
    return `${childIndent}$${k}${this.EQ}${serializeString(String(v))}\n`;
  }

  /**
   * `- ` items of a list of objects (decision 3.6): the dash at
   * `dashIndent` and the item's fields two characters to the right; the 1st field
   * goes on the dash line. An empty object is a lone `-`.
   */
  _recordItems(items, dashIndent) {
    const fieldCol = dashIndent.length + 2;
    // Level whose fields sit at column fieldCol: _ind(depth + 1) === fieldCol spaces.
    const depth = fieldCol / this.INDENT.length - 1 - this.levelShift;
    const childIndent = this._ind(depth + 1);
    let out = '';
    for (const item of items) {
      const keys = this._sortKeys(Object.keys(item));
      if (keys.length === 0) {
        out += `${dashIndent}-\n`;
        continue;
      }
      out += `${dashIndent}- ${this._structFields(item, keys, depth, childIndent).substring(fieldCol)}`;
    }
    return out;
  }

  /**
   * List of simple values (Data Model §8): the symbol comes from the items —
   * `#` numbers, `?` booleans, `*` if every text is a DateTime, `$` text. Nulls
   * (`~`) only in `#`, `?` and `*`; a list of only nulls goes out as `#`. Before,
   * `[1, 2]` went out as `$k = [1, 2]` and came back as `["1", "2"]` without warning.
   */
  _typedList(k, items) {
    let kind = null;
    let hasNull = false;
    for (const i of items) {
      let ik;
      if (i === null || i === undefined) { hasNull = true; continue; }
      if (typeof i === 'number') ik = '#';
      else if (typeof i === 'boolean') ik = '?';
      else if (typeof i === 'string') ik = isDateTime(i) ? '*' : '$';
      else {
        throw new TypeError(`DION.stringify: the field "${k}" is a list with an item of type ${typeof i}; ` +
          'lists accept numbers, booleans, strings and nulls');
      }
      if (kind === null || kind === ik) kind = ik;
      else if ((kind === '*' && ik === '$') || (kind === '$' && ik === '*')) kind = '$'; // plain text and DateTime: text
      else {
        throw new TypeError(`DION.stringify: the field "${k}" is a list with mixed types ` +
          `(${LIST_KIND_NAMES[kind]} and ${LIST_KIND_NAMES[ik]}); ` +
          'a list has a single type: #k = [1, 2], ?k = [1, 0], $k = [a, b] or *k = [dates]');
      }
    }
    if (kind === null) kind = items.length > 0 ? '#' : '$';
    if (hasNull && kind === '$') {
      throw new TypeError(`DION.stringify: the field "${k}" is a list of strings with nulls; ` +
        'in $k = [...] the item ~ is the text "~" — nulls only fit in #, ? and * lists');
    }
    let list = '';
    for (let n = 0; n < items.length; n++) {
      const i = items[n];
      const text = i === null || i === undefined ? '~'
        : kind === '#' ? this._serializeNumber(i)
          : kind === '?' ? (i ? '1' : '0')
            : kind === '*' ? i
              : listText(k, i, items.length);
      list += (n > 0 ? ', ' : '') + text;
    }
    return `${kind}${k}${this.EQ}[${list}]`;
  }

  // ── Table ───────────────────────────────────────────────────

  /**
   * Columns of a record list, or null if it does not fit in a table:
   * every item is an object with the same keys and scalar values, and
   * each column has a single type (`#` numbers, `?` booleans, `*` if every text
   * is a DateTime, `$` text; nulls in any of them). Before, the type came from the 1st
   * cell and a mixed column produced text the parser refused.
   * @returns {{ keys: string[], types: string[] } | null}
   */
  _tableColumns(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const first = rows[0];
    if (first instanceof Map) throw DATE_FOUND;
    if (!first || typeof first !== 'object' || Array.isArray(first) || first instanceof Set) return null;
    const keys = this._sortKeys(Object.keys(first));
    if (keys.length === 0) return null;
    const ncols = keys.length;
    // A key ending in "[]" in the header would be read as a list column (3.8).
    // Nor can a name with '|', a line break or spaces at the ends.
    for (let c = 0; c < ncols; c++) {
      const k = keys[c];
      if (k === '' || k.endsWith('[]') || TABLE_COL_BAD.test(k)) return null;
    }
    const kinds = keys.map(() => null);
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!row || typeof row !== 'object' || Array.isArray(row) || row instanceof Set) return null;
      const rk = Object.keys(row);
      if (rk.length !== ncols) return null;
      for (let c = 0; c < ncols; c++) {
        const key = keys[c];
        // Common case: the keys come in the same order and a text comparison
        // is enough. Otherwise, it checks whether the key exists in the object.
        if (rk[c] !== key && !hasOwn.call(row, key)) return null;
        const v = row[key];
        if (v === null || v === undefined) continue;
        let kind;
        if (typeof v === 'number') kind = '#';
        else if (typeof v === 'boolean') kind = '?';
        else if (typeof v === 'string') kind = isDateTime(v) ? '*' : '$';
        else if (v instanceof Date) throw DATE_FOUND;
        else return null; // object, array, Set: does not fit in a cell
        const prev = kinds[c];
        if (prev === null) kinds[c] = kind;
        else if (prev !== kind) {
          // Plain text and DateTime mixed: the column is text.
          if ((prev === '*' || prev === '$') && (kind === '*' || kind === '$')) kinds[c] = '$';
          else return null;
        }
      }
    }
    return { keys, types: kinds.map((k) => k || '$') };
  }

  /**
   * Shape of a record list for the nested header (decision 3.7),
   * or null if it does not fit: every item is an object with the same
   * keys; each key is always scalar (a single type, nulls aside), always an
   * object (with the same shape, no list inside) or always a list of objects
   * (at most one per level, with at least one item in total).
   * @returns {{ cols: object[], cells: number, list: object|null } | null}
   */
  _nestedShape(rows, depth, allowList) {
    if (depth > NESTED_MAX_DEPTH || rows.length === 0 || !isRecord(rows[0])) return null;
    const keys = this._sortKeys(Object.keys(rows[0]));
    if (keys.length === 0) return null;
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!isRecord(row)) return null;
      const rk = Object.keys(row);
      if (rk.length !== keys.length) return null;
      for (let c = 0; c < keys.length; c++) {
        if (rk[c] !== keys[c] && !hasOwn.call(row, keys[c])) return null;
      }
    }
    const cols = [];
    let cells = 0;
    let list = null;
    for (const k of keys) {
      if (k === '' || NESTED_NAME_BAD.test(k)) return null;
      const first = rows.find((row) => row[k] !== null && row[k] !== undefined);
      const sample = first === undefined ? null : first[k];
      if (isRecord(sample)) {
        const values = [];
        for (const row of rows) {
          if (!isRecord(row[k])) return null;
          values.push(row[k]);
        }
        const sub = this._nestedShape(values, depth + 1, false);
        if (!sub) return null;
        cols.push({ kind: 'object', name: k, cols: sub.cols });
        cells += sub.cells;
      } else if (Array.isArray(sample)) {
        const items = [];
        let records = false;
        for (const row of rows) {
          const v = row[k];
          if (v === null || v === undefined) continue;
          if (!Array.isArray(v)) return null;
          for (const item of v) {
            if (isRecord(item)) records = true;
            items.push(item);
          }
        }
        if (!records) {
          // List of simple values: inline list in the cell, `$tags[]` (decision 3.8).
          const type = this._cellListType(rows, k);
          if (type === null) return null;
          cols.push({ kind: 'value', name: k, type, list: true });
          cells++;
          continue;
        }
        if (!allowList || list) return null;
        for (const row of rows) if (!Array.isArray(row[k])) return null;
        const sub = this._nestedShape(items, depth + 1, true);
        if (!sub) return null;
        list = { kind: 'list', name: k, schema: sub };
        cols.push(list);
      } else {
        let type = null;
        for (const row of rows) {
          const v = row[k];
          if (v === null || v === undefined) continue;
          let kind;
          if (typeof v === 'number') kind = '#';
          else if (typeof v === 'boolean') kind = '?';
          else if (typeof v === 'string') kind = isDateTime(v) ? '*' : '$';
          else if (v instanceof Date) throw DATE_FOUND;
          else return null; // object in only some rows, Set, etc.
          if (type === null) type = kind;
          else if (type !== kind) {
            if ((type === '*' || type === '$') && (kind === '*' || kind === '$')) type = '$';
            else return null;
          }
        }
        cols.push({ kind: 'value', name: k, type: type || '$' });
        cells++;
      }
    }
    if (cells === 0) return null;
    return { cols, cells, list };
  }

  /**
   * Symbol of the list column `k` (`$`, `#`, `?` or `*`), or null if some
   * list does not come back the same from the cell: mixed types, text with nulls,
   * a non-finite number, `['']` (which would be `[]`) or text with spaces at the ends.
   */
  _cellListType(rows, k) {
    let kind = null;
    let hasNull = false;
    for (const row of rows) {
      const v = row[k];
      if (v === null || v === undefined) continue;
      if (v.length === 1 && v[0] === '') return null;
      for (const i of v) {
        let ik;
        if (i === null || i === undefined) { hasNull = true; continue; }
        if (typeof i === 'number') {
          if (!Number.isFinite(i)) return null;
          ik = '#';
        } else if (typeof i === 'boolean') ik = '?';
        else if (typeof i === 'string') {
          ik = isDateTime(i) ? '*' : '$';
          const t = escapeUnquoted(i);
          if (t.trim() !== t) return null;
        } else if (i instanceof Date) throw DATE_FOUND;
        else return null;
        if (kind === null || kind === ik) kind = ik;
        else if ((kind === '*' || kind === '$') && (ik === '*' || ik === '$')) kind = '$';
        else return null;
      }
    }
    if (kind === null) return hasNull ? '#' : '$';
    if (hasNull && kind === '$') return null;
    return kind;
  }

  /** List-column cell: `[a, b]` (inline-list escapes; `|` goes out as `|`). */
  _listCell(items, kind) {
    if (items === null || items === undefined) return '~';
    let list = '';
    for (let n = 0; n < items.length; n++) {
      const i = items[n];
      const text = i === null || i === undefined ? '~'
        : kind === '#' ? this._serializeNumber(i)
          : kind === '?' ? (i ? '1' : '0')
            : kind === '*' ? i
              : escapeUnquoted(i);
      list += (n > 0 ? ', ' : '') + text;
    }
    return `[${list}]`;
  }

  /** Header of a nested shape: `#id | +customer($name) | +items[]($sku)`. */
  _nestedSchemaText(shape) {
    return shape.cols.map((c) => (c.kind === 'value' ? `${c.type}${c.name}${c.list ? '[]' : ''}`
      : c.kind === 'object' ? `+${c.name}(${this._nestedSchemaText(c)})`
        : `+${c.name}[](${this._nestedSchemaText(c.schema)})`)).join(this.cellSeparator);
  }

  /** Rows in nested form; the list items, one level below each record. */
  _nestedRows(rows, shape, indent, key) {
    const sep = this.cellSeparator;
    const itemIndent = indent + this.INDENT;
    let out = '';
    for (const row of rows) {
      const cells = [];
      const first = this._nestedCells(row, shape.cols, cells, key);
      // A 1st cell that starts like another construct goes in quotes (see _tableRows).
      if (typeof first === 'string' && LINE_START_SPECIAL.test(cells[0])) {
        cells[0] = escapeQuoted(first).replace(/\|/g, '\\|');
      }
      out += indent + cells.join(sep) + '\n';
      if (shape.list) out += this._nestedRows(row[shape.list.name], shape.list.schema, itemIndent, key);
    }
    return out;
  }

  /** Cells of a record, in header order; returns the value of the 1st one. */
  _nestedCells(obj, cols, cells, key) {
    let first;
    for (const c of cols) {
      if (c.kind === 'value') {
        if (cells.length === 0) first = obj[c.name];
        cells.push(c.list ? this._listCell(obj[c.name], c.type) : this._tableCell(obj[c.name], c.type, c.name, key));
      } else if (c.kind === 'object') {
        const before = cells.length;
        const f = this._nestedCells(obj[c.name], c.cols, cells, key);
        if (before === 0) first = f;
      }
    }
    return first;
  }

  /** The reason, in words, why `_tableColumns(rows)` is null (for the error). */
  _whyNotTable(rows) {
    const first = rows.find((r) => r && typeof r === 'object' && !Array.isArray(r) && !(r instanceof Set));
    if (!first) return 'the items are not objects';
    const keys = Object.keys(first);
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || row instanceof Set) return 'some items are not objects';
      const rk = Object.keys(row);
      if (rk.length !== keys.length || !keys.every((k) => Object.prototype.hasOwnProperty.call(row, k))) {
        return 'the items do not have the same keys';
      }
      for (const k of keys) {
        const v = row[k];
        if (v !== null && typeof v === 'object') {
          return `the column "${k}" contains ${Array.isArray(v) ? 'an array' : v instanceof Set ? 'a Set' : 'an object'}`;
        }
      }
    }
    return 'a column has mixed types';
  }

  _stringifyTable(key, rows, cols = this._tableColumns(rows)) {
    const sep = this.cellSeparator;
    const schema = cols.keys.map((k, c) => `${cols.types[c]}${k}`).join(sep);
    return `@Table[${key}] ${schema}\n` + this._tableRows(rows, cols, '', key);
  }

  /** Table/list rows, with `indent` before each one. */
  _tableRows(rows, { keys, types }, indent, key) {
    const sep = this.cellSeparator;
    const ncols = keys.length;
    // Writer generated for this row shape (see compiledRowWriter):
    // same output, without deciding each cell's type on every row.
    const writer = rowWriterFor(keys, types, sep, this.untyped, rows.length);
    if (writer) return writer(rows, indent, this.untyped ? HELPERS_LLM : HELPERS);
    let out = '';
    // A loop with no closure or array per row: ~2x faster than map + join.
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      let line = indent;
      for (let c = 0; c < ncols; c++) {
        if (c > 0) line += sep;
        let cell = this._tableCell(row[keys[c]], types[c], keys[c], key);
        // A 1st cell that starts like another construct (assignment, object,
        // blob, directive, `--`, `//`) would make the lexer read the line as that:
        // it goes in quotes.
        if (c === 0 && typeof row[keys[c]] === 'string' && LINE_START_SPECIAL.test(cell)) {
          cell = escapeQuoted(row[keys[c]]).replace(/\|/g, '\\|');
        }
        line += cell;
      }
      out += line + '\n';
    }
    return out;
  }

  _tableCell(v, type, k, key) {
    if (v === null || v === undefined) return '~';
    if (typeof v === 'number') return this._serializeNumber(v);
    if (typeof v === 'boolean') return v ? '1' : '0';
    // An empty cell is null: empty text needs quotes (before, it came back as null).
    if (v === '') return '""';
    // '*' column: every text in it is a DateTime (see the comment below), it goes out raw
    // in both profiles — without going through the llm profile's raw-text test.
    if (type === '*') return v;
    // llm profile: raw text when it reads back the same (no quotes because of `:` or `,`).
    if (this.untyped && typeof v === 'string' && isRawSafe(v)) return v;
    if (typeof v === 'object') {
      // Before, it became "[object Object]" (or "1,2" for arrays) without warning.
      throw new TypeError(
        `DION.stringify: the column "${k}" of @Table[${key}] contains ${Array.isArray(v) ? 'an array' : 'an object'}; ` +
        'table cells only accept simple values — normalize into separate tables');
    }
    // A DateTime goes out as is: the '*' parser does not accept quotes (and an
    // RFC 3339 value never contains '|'). Before, it went out in quotes and the stringify's own
    // output did not parse. The column is '*' only when _tableColumns saw
    // that every text in it is a DateTime: no need to check again.
    if (type === '*') return v;
    // Quotes do not protect '|' in a cell: the separator is looked for before
    // the quotes are opened. The quoted form does not escape '|' (and escapes every '\'),
    // so every '|' in it is literal and becomes `\|`.
    const s = serializeString(String(v));
    return s.charCodeAt(0) === 34 /* " */ && s.includes('|') ? s.replace(/\|/g, '\\|') : s;
  }

  // ── Blob ────────────────────────────────────────────────────

  _stringifyBlob(key, text) {
    const lines = text.split('\n');
    let out = `@Blob[${key}]\n`;
    for (const line of lines) {
      out += `> ${line}\n`;
    }
    return out;
  }

  // ── Model ───────────────────────────────────────────────────

  _stringifyModel(name, model) {
    assertBlockName(name, '@Model');
    let out = `@Model[${name}]\n`;
    if (model && model.fields) {
      for (const f of model.fields) {
        out += `${this.INDENT}${f.symbol}${f.name}${f.isArray ? '[]' : ''}\n`;
      }
    }
    return out;
  }

  // ── Helpers ─────────────────────────────────────────────────

  _serializeNumber(n) {
    if (!Number.isFinite(n)) rejectNonFinite(n);
    // -0 === 0: both go out as "0" (normalizes -0) without calling Object.is.
    return n === 0 ? '0' : String(n);
  }

  _sortKeys(keys) {
    if (this.propertyOrder === 'sorted') return [...keys].sort();
    return keys; // preserve — insertion order
  }
}

/**
 * Function shortcut for the canonical stringify.
 * @param {object} doc
 * @param {object} [opts]
 * @returns {string}
 */
function stringify(doc, opts) {
  return new CanonicalStringifier(opts).stringify(doc);
}

module.exports = { CanonicalStringifier, stringify };
