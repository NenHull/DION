'use strict';

/**
 * @Table mirror: a JavaScript reader generated from the header.
 *
 * The header (`@Table[t] #id | $name | ?active`) gives the shape of every
 * row. Instead of the generic path (lexer → tokens → cells → conversion
 * cell by cell → object), a function is generated once per shape that
 * walks the text in a single pass, converts each column already knowing
 * its type and builds the object with literal keys. The JS engine compiles it like
 * any code: it does not need to know what DION is. Measured: ~0.9x the time of
 * JSON.parse for the same data (DION does not repeat the keys on every row).
 *
 * The mirror only accepts what it is sure to read the same way as the reference parser
 * (src/parser/parser.js). Quoted text and escapes (`\|`, `\n`...) are
 * read by the parser's own functions. Anything else — an escape outside
 * text, an invalid escape, a tab, a line of another kind, a missing column, a number outside the simple form, a date outside strict RFC
 * 3339, limits — makes it return null, and the caller uses the reference
 * parser, which gives the result or the canonical error.
 *
 * The rows are plain objects, as in JSON.parse and in the reference parser.
 */

const { DEFAULT_LIMITS } = require('./core/limits');
const { FORBIDDEN_NAMES } = require('./core/transport-rules');
const { utf8ByteLength } = require('./core/utf8');
const { isNestedSchema, parseNestedSchema, parsePlainSchema } = require('./parser/nested-schema');
const { parseListCell, processEscapes } = require('./parser/value-parser');

/** A document that starts (after empty lines/comments) with @Table. */
const TABLE_START = /^(?:[ \t]*(?:\/\/[^\n]*)?\r?\n)*[ ]*@Table\[/;

/** RFC 3339 date with ranges the reference parser's `new Date` always accepts. */
const DATETIME = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
/** A number the reference parser's `Number()` reads the same way. */
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/;
/** Whitespace the reference parser's `trim()` would strip from the ends. */
const WHITESPACE = /\s/;
function isEdgeSpace(code) {
  return code < 33 || code === 160 || code === 0xFEFF || (code > 0x167F && WHITESPACE.test(String.fromCharCode(code)));
}

const CACHE_MAX = 256;
const rowReaders = new Map();
const colReaders = new Map();
let codegenBlocked = false;

// The mirror uses the default limits; with user limits, the reference parser is used.
const LIMITS = DEFAULT_LIMITS;

/** Symbol → code that reads the cell [a, b) into `v${i}`, or gives up (return null). */
function cellCode(sym, i) {
  const v = `v${i}`;
  const isNull = `(b === a || (b - a === 1 && s.charCodeAt(a) === 126))`;
  switch (sym) {
    case '#':
      return `let ${v};
      if (${isNull}) ${v} = null;
      else {
        let q = a, neg = false, n = 0;
        if (s.charCodeAt(q) === 45) { neg = true; q++; }
        const d0 = q;
        while (q < b) { const d = s.charCodeAt(q) - 48; if (d < 0 || d > 9) break; n = n * 10 + d; q++; }
        if (q === b && q > d0 && q - d0 < 16) ${v} = neg ? (n === 0 ? 0 : -n) : n;
        else { const t = s.slice(a, b); if (!NUMBER.test(t)) return null; ${v} = +t; if (!isFinite(${v})) return null; if (${v} === 0) ${v} = 0; }
      }`;
    case '?':
      return `let ${v};
      if (${isNull}) ${v} = null;
      else if (b - a === 1 && s.charCodeAt(a) === 49) ${v} = true;
      else if (b - a === 1 && s.charCodeAt(a) === 48) ${v} = false;
      else return null;`;
    case '*':
      return `let ${v};
      if (${isNull}) ${v} = null;
      else { ${v} = s.slice(a, b); if (!DATETIME.test(${v})) return null; }`;
    default: // '$'
      // Like the reference parser's parseString: in quotes, the content
      // without them; a `\` anywhere goes through the same escapes (an invalid
      // escape: give up, and the reference parser gives the error).
      return `let ${v};
      if (${isNull}) ${v} = null;
      else {
        if (isEdgeSpace(s.charCodeAt(a)) || isEdgeSpace(s.charCodeAt(b - 1))) return null;
        if (s.charCodeAt(a) === 34 && b - a >= 2 && s.charCodeAt(b - 1) === 34) ${v} = s.slice(a + 1, b - 1);
        else ${v} = s.slice(a, b);
        if (esc) { try { ${v} = processEscapes(${v}, NO_SNAP); } catch { return null; } }
      }`;
  }
}

/**
 * List column (`$tags[]`, decision 3.8): the cell goes to the same function as the
 * reference parser; if it refuses, the mirror gives up and the reference
 * parser gives the error with the position.
 */
function listCellCode(sym, i) {
  const v = `v${i}`;
  return `let ${v};
      if (b === a || (b - a === 1 && s.charCodeAt(a) === 126)) ${v} = null;
      else { try { ${v} = parseListCell(${JSON.stringify(sym)}, s.slice(a, b), NO_SNAP, LIMITS); } catch { return null; } }`;
}

/**
 * Shape accepted by the mirror: only `$ # ? *` columns (with or without a list in the
 * cell) and, in the nested header, objects and lists. A repeated key behaves
 * as in the reference parser: in a literal, the position is that of the first one and the
 * value, that of the last one.
 */
function supported(cols) {
  for (const col of cols) {
    if (col.kind === 'value' && !'#?*$'.includes(col.symbol)) return false;
    if (col.kind === 'object' && !supported(col.cols)) return false;
    if (col.kind === 'list' && !supported(col.schema.cols)) return false;
  }
  return true;
}

/**
 * Generates the reader for a table shape: `(s, pos, stop, out) => rows | null`.
 * `level` is a header level (`{ cols, list }`, as parseNestedSchema
 * returns; the plain header becomes a single level of values). Each level is a
 * function `L<k>(parentIndent)` that reads one line per record and, if the level has
 * a list, the items right below it, more indented (decision 3.7) — the same
 * rules as `_readNestedRows`. `nested`: in the nested header the indent of the
 * records is checked; in the plain one, as in the reference parser, it is not.
 *
 * `stop`: on a directive line (`@...`), stops and returns the rows read
 * (a table inside a document with other blocks); without it, gives up.
 * `out.pos` receives where reading stopped and `out.nl`, how many line breaks
 * went by. Column names go in only as literals (JSON.stringify), never
 * as code.
 *
 * `columnar` (plain header only): instead of one object per row, each
 * value goes into its column's vector and the reader returns the vectors, in
 * header order. This is what DION.parseTable uses without the accelerator.
 */
function compileReader(root, nested, columnar = false) {
  const levels = [];
  function gen(level, checkIndent) {
    const k = levels.length;
    levels.push('');
    const values = [];
    const literal = (cols) => `{ ${cols.map((col) => {
      const key = JSON.stringify(col.name);
      if (col.kind === 'value') { values.push(col); return `${key}: v${values.length - 1}`; }
      if (col.kind === 'object') return `${key}: ${literal(col.cols)}`;
      return `${key}: null`; // the list's place in the key order; the items come later
    }).join(', ')} }`;
    const row = literal(level.cols);
    const child = level.list ? gen(level.list.schema, true) : -1;
    const cols = columnar ? `[${values.map(() => '[]').join(', ')}]` : '';
    let body = `function L${k}(parentIndent) {
  ${columnar ? `const cols = ${cols}; let count = 0;` : 'const rows = [];'} let rowIndent = -1;
  while (pos < N) {
    let p = pos;
    while (p < N && s.charCodeAt(p) === 32) p++;
    if (p >= N) { pos = N; break; }
    const c = s.charCodeAt(p);
    if (c === 10) { pos = p + 1; nl++; continue; }
    if (c === 13) { if (s.charCodeAt(p + 1) === 10) { pos = p + 2; nl++; continue; } return null; }
    let e = s.indexOf('\\n', p); if (e === -1) e = N;
    if (e - p > MAX_LINE) return null;
    let le = e; if (s.charCodeAt(le - 1) === 13) le--;
    if (c === 47 && s.charCodeAt(p + 1) === 47) { pos = e + 1; if (e < N) nl++; continue; }
    if (c === 64) { if (!stop) return null; break; }
`;
    if (checkIndent) {
      body += `    const ind = p - pos;
    if (ind <= parentIndent) break;
    if (rowIndent === -1) rowIndent = ind; else if (ind !== rowIndent) return null;
`;
    }
    body += `    if (c === 9 || c === 36 || c === 35 || c === 63 || c === 42 || c === 37 || c === 38 || c === 43 || c === 62) return null;
    if (c === 45 && s.charCodeAt(p + 1) === 45) return null;
    if (${columnar ? 'count' : 'rows.length'} >= MAX_ROWS) return null;
    let a = p, b, q, esc;
`;
    // Splits like splitPipe: `\` escapes the next character, so `\|`
    // stays in the cell and `\\|` separates. Escapes only in text and in list cells.
    values.forEach((col, i) => {
      body += `    q = a; esc = false;
    while (q < le) { const ch = s.charCodeAt(q); if (ch === 124) break; if (ch === 92) { esc = true; q += 2; continue; } q++; }
    if (q > le) q = le;
    ${col.list || col.symbol === '$' ? '' : 'if (esc) return null;'}
    ${i === values.length - 1 ? '' : 'if (q >= le) return null;'}
    b = q;
    while (a < b && s.charCodeAt(a) === 32) a++;
    while (b > a && s.charCodeAt(b - 1) === 32) b--;
    ${col.list ? listCellCode(col.symbol, i) : cellCode(col.symbol, i)}
    a = q + 1;
`;
    });
    body += columnar
      ? `    ${values.map((_, i) => `cols[${i}].push(v${i});`).join(' ')} count++;
    pos = e + 1; if (e < N) nl++;
`
      : `    const row = ${row};
    pos = e + 1; if (e < N) nl++;
`;
    if (child >= 0) {
      body += `    const items = L${child}(rowIndent); if (items === null) return null;
    row[${JSON.stringify(level.list.name)}] = items;
`;
    }
    body += columnar ? `  }
  return cols;
}
` : `    rows.push(row);
  }
  return rows;
}
`;
    levels[k] = body;
    return k;
  }
  gen(root, nested);
  const code = `let s = '', N = 0, pos = 0, nl = 0, stop = false;
${levels.join('')}
return function readTable(text, start, stopAtDirective, out) {
  s = text; N = text.length; pos = start; nl = 0; stop = stopAtDirective;
  const rows = L0(-1);
  s = '';
  if (rows === null) return null;
  out.pos = pos < N ? pos : N; out.nl = nl;
  return rows;
};`;
  // eslint-disable-next-line no-new-func
  return new Function('NUMBER', 'DATETIME', 'isEdgeSpace', 'parseListCell', 'processEscapes', 'NO_SNAP', 'LIMITS', 'MAX_LINE', 'MAX_ROWS', code)(
    NUMBER, DATETIME, isEdgeSpace, parseListCell, processEscapes, Object.freeze({}), LIMITS, LIMITS.maxLineLength, LIMITS.maxTableRows);
}

/** Header level (as parseNestedSchema returns it), or null if the mirror cannot read it. */
function levelFor(schemaStr) {
  try {
    if (isNestedSchema(schemaStr)) {
      const root = parseNestedSchema(schemaStr, {}, LIMITS);
      return supported(root.cols) ? { level: root, nested: true } : null;
    }
    const cols = parsePlainSchema(schemaStr, {});
    if (cols.length === 0) return null;
    const level = { cols: cols.map((c) => ({ kind: 'value', symbol: c.symbol, name: c.colName, list: c.list })), list: null };
    return supported(level.cols) ? { level, nested: false } : null;
  } catch {
    return null; // invalid header, forbidden key: the reference parser gives the error
  }
}

/** Repeated column names: the reference columnar mode mixes the vectors. */
function hasRepeatedNames(cols) {
  return new Set(cols.map((c) => c.name)).size !== cols.length;
}

function readerFor(schemaStr, columnar = false) {
  const cache = columnar ? colReaders : rowReaders;
  let reader = cache.get(schemaStr);
  if (reader !== undefined) return reader;
  reader = null;
  const found = levelFor(schemaStr);
  if (found && (!columnar || (!found.nested && !hasRepeatedNames(found.level.cols)))) {
    try {
      reader = compileReader(found.level, found.nested, columnar);
      if (columnar) {
        const cols = found.level.cols;
        const run = reader;
        reader = Object.assign((...args) => run(...args), {
          columns: cols.map((c) => c.name),
          types: cols.map((c) => (c.list ? `${c.symbol}[]` : c.symbol)),
        });
      }
    } catch {
      codegenBlocked = true; // CSP without 'unsafe-eval': the reference parser is used
      return null;
    }
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(schemaStr, reader);
  return reader;
}

/**
 * Rows of a @Table that starts at `pos` (right after the header), in a
 * document with other blocks: reads up to the next directive or the end. Returns
 * `{ rows, pos, nl }` or null (the lexer goes on line by line, as usual).
 * Only with the default limits: the caller checks.
 */
function readTableBody(s, pos, schemaStr) {
  if (codegenBlocked) return null;
  const reader = readerFor(schemaStr);
  if (!reader) return null;
  const out = { pos: 0, nl: 0 };
  const rows = reader(s, pos, true, out);
  return rows === null ? null : { rows, pos: out.pos, nl: out.nl };
}

/**
 * Reads a document that is a single @Table through the mirror. Returns the
 * DionDocument, or null for the caller to use the reference parser.
 * @param {string} s
 */
function tryTableMirror(s) {
  const h = readHeader(s);
  if (!h) return null;
  const reader = readerFor(h.schema);
  if (!reader) return null;

  const rows = reader(s, h.bodyStart, false, { pos: 0, nl: 0 });
  if (rows === null) return null;
  const data = {};
  data[h.name] = rows;
  return { metadata: {}, data };
}

/**
 * Like tryTableMirror, but in DION.parseTable's (columnar) shape:
 * `{ [name]: { columns, types, length, data } }`, or null for the caller
 * to use the reference parser. Plain header only and no repeated
 * column name.
 * @param {string} s
 */
function tryTableMirrorColumnar(s) {
  const h = readHeader(s);
  if (!h) return null;
  const reader = readerFor(h.schema, true);
  if (!reader) return null;

  const vectors = reader(s, h.bodyStart, false, { pos: 0, nl: 0 });
  if (vectors === null) return null;
  const data = {};
  reader.columns.forEach((name, i) => { data[name] = vectors[i]; });
  const res = {};
  res[h.name] = { columns: reader.columns.slice(), types: reader.types.slice(), length: vectors[0].length, data };
  return res;
}

/**
 * Header of a document that is a single @Table, read the way the lexer reads it:
 * `{ name, schema, bodyStart }`, or null (outside the simple case, a forbidden name).
 */
function readHeader(s) {
  if (codegenBlocked || !TABLE_START.test(s.length > 4096 ? s.slice(0, 4096) : s)) return null;
  if (s.length * 3 > LIMITS.maxDocumentBytes && utf8ByteLength(s) > LIMITS.maxDocumentBytes) return null;

  // Lines before the header: only empty ones and comments (TABLE_START accepts
  // a tab in them; the reference parser does not, so here it gives up).
  const L = s.length;
  let pos = 0;
  let p;
  for (;;) {
    p = pos;
    while (p < L && s.charCodeAt(p) === 32) p++;
    const c = s.charCodeAt(p);
    if (c === 64) break; // '@'
    let e = s.indexOf('\n', p);
    if (e === -1) return null;
    if (c === 10 || (c === 13 && s.charCodeAt(p + 1) === 10)) { pos = p + (c === 13 ? 2 : 1); continue; }
    if (c === 47 && s.charCodeAt(p + 1) === 47 && e - p <= LIMITS.maxLineLength) { pos = e + 1; continue; }
    return null;
  }

  // Header, as the lexer reads it: name up to the 1st ']' and the rest trimmed.
  let e = s.indexOf('\n', p);
  if (e === -1) e = L;
  if (e - p > LIMITS.maxLineLength) return null;
  let le = e;
  if (s.charCodeAt(le - 1) === 13) le--;
  const rest = s.slice(p + 1, le);
  const bracketEnd = rest.indexOf(']');
  if (bracketEnd === -1) return null;
  const name = rest.substring(6, bracketEnd);
  // Forbidden name: the reference parser gives the error (PROTOTYPE_POLLUTION).
  if (FORBIDDEN_NAMES.has(name)) return null;
  return { name, schema: rest.substring(bracketEnd + 1).trim(), bodyStart: e + 1 };
}

/** Tests only: empties the reader cache. */
function clearMirrorCache() {
  rowReaders.clear();
  colReaders.clear();
}

/** true if `limits` has the default values (the mirror only uses those). */
function isDefaultLimits(limits) {
  for (const k in DEFAULT_LIMITS) if (limits[k] !== DEFAULT_LIMITS[k]) return false;
  return true;
}

module.exports = { tryTableMirror, tryTableMirrorColumnar, readTableBody, isDefaultLimits, clearMirrorCache };
