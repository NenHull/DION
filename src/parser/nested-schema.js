'use strict';

/**
 * Header with a nested schema (decision 3.7, "form B").
 *
 *   @Table[orders] #id | +customer($name | $city) | +items[]($sku | #qty) | $status
 *   1000 | Ana | Recife | paid
 *     SKU-TV | 1
 *     SKU-MOUSE | 2
 *
 * - `+name(columns)`: an object whose fields take cells of the row itself,
 *   in header order.
 * - `+name[](columns)`: a list of objects; takes no cell. The items come on the
 *   following lines, more indented than the record's line, with the
 *   columns declared in parentheses (which may have their own
 *   objects and a list).
 * - At most one list per level (the indentation says whose item each one is) and
 *   no list inside an object.
 *
 * - `$tags[]` (also `#`, `?`, `*`): an inline list in the cell, `[a, b]`
 *   (decision 3.8). Also valid in the plain header (parsePlainSchema).
 *
 * A header is read this way only if some column starts with `+`; otherwise,
 * the plain reading applies (`split('|')`, parsePlainSchema).
 */

const { DionSyntaxError, DionLimitError, ERROR_CODES } = require('../core/errors');
const { assertSafeKey, LIST_CELL_SYMBOLS } = require('./value-parser');

const SCALAR_SYMBOLS = '$#?*%&';
const NAME_STOP = '|()[]';

/** true if the header has some `+...` column (so it is read as nested). */
function isNestedSchema(schemaStr) {
  if (!schemaStr || schemaStr.indexOf('+') === -1) return false;
  for (const def of schemaStr.split('|')) {
    if (def.trim().startsWith('+')) return true;
  }
  return false;
}

/**
 * Reads the nested header. Each level returns
 * `{ cols, cells, list }`: `cols` in header order, `cells` the number of
 * cells a row of that level takes, and `list` the list column (or null).
 */
function parseNestedSchema(schemaStr, tok, limits) {
  let i = 0;
  const s = schemaStr;
  const fail = (message, hint) => new DionSyntaxError({
    code: ERROR_CODES.INVALID_TABLE_HEADER,
    message,
    line: tok.line, column: tok.column, offset: tok.offset,
    sourceLine: tok.rawLine || '',
    hint: hint || 'E.g. #id | +customer($name | $city) | +items[]($sku | #qty)',
  });
  const listSymbolError = (c, name) => fail(`List column "${c}${name}[]": only $ # ? * can hold a list in the cell`,
    'E.g. $tags[] with the cell [a, b]');
  const skip = () => { while (s[i] === ' ') i++; };
  const readName = () => {
    const start = i;
    while (i < s.length && !NAME_STOP.includes(s[i])) i++;
    const name = s.substring(start, i).trim();
    if (name === '') throw fail(`Column without a name in the header: "${s}"`);
    assertSafeKey(name, tok);
    return name;
  };

  // `closing`: false at the top; 'object' or 'list' say what the parentheses open.
  function level(depth, closing) {
    if (depth > limits.maxDepth) {
      throw new DionLimitError({
        code: ERROR_CODES.LIMIT_DEPTH,
        message: `Nested header exceeds ${limits.maxDepth} levels`,
        limit: limits.maxDepth, actual: depth,
        line: tok.line, column: tok.column, offset: tok.offset,
      });
    }
    const cols = [];
    let cells = 0;
    let list = null;
    for (;;) {
      skip();
      const c = s[i];
      if (c === '+') {
        i++;
        const name = readName();
        skip();
        let isList = false;
        if (s[i] === '[') {
          if (s[i + 1] !== ']') throw fail(`Expected "[]" after "+${name}"`);
          i += 2;
          isList = true;
          skip();
        }
        if (s[i] !== '(') {
          throw fail(`Expected "(" after "+${name}${isList ? '[]' : ''}": the inner columns go in parentheses`);
        }
        i++;
        const inner = level(depth + 1, isList ? 'list' : 'object');
        i++; // ')'
        if (isList) {
          if (list) {
            throw fail(`More than one list on the same level ("+${list.name}[]" and "+${name}[]")`,
              'The indentation ties each item to its record: only one list fits per level');
          }
          if (inner.cells === 0) throw fail(`The items of "+${name}[]" have no value column`);
          list = { kind: 'list', name, schema: inner };
          cols.push(list);
        } else {
          if (inner.list) {
            throw fail(`List "+${inner.list.name}[]" inside the object "+${name}"`, 'Declare the list at the record level, outside the object parentheses');
          }
          if (inner.cols.length === 0) throw fail(`Object "+${name}" without columns`);
          cols.push({ kind: 'object', name, cols: inner.cols, cells: inner.cells });
          cells += inner.cells;
        }
      } else if (c !== undefined && SCALAR_SYMBOLS.includes(c)) {
        i++;
        const name = readName();
        skip();
        // `$tags[]`: inline list in the cell (decision 3.8).
        let isList = false;
        if (s[i] === '[') {
          if (s[i + 1] !== ']') throw fail(`Expected "[]" after "${c}${name}"`);
          if (!LIST_CELL_SYMBOLS.includes(c)) throw listSymbolError(c, name);
          i += 2;
          isList = true;
        }
        cols.push({ kind: 'value', symbol: c, name, list: isList });
        cells++;
      } else {
        throw fail(c === undefined || c === '|' || c === ')'
          ? `Empty column in the header: "${s}"`
          : `Invalid column in the header, starting with "${c}": "${s}"`);
      }
      skip();
      if (s[i] === '|') { i++; continue; }
      if (closing) {
        if (s[i] === ')') return { cols, cells, list };
        throw fail(`Unclosed parenthesis in the header: "${s}"`);
      }
      if (i >= s.length) return { cols, cells, list };
      throw fail(`Unexpected character "${s[i]}" in the header: "${s}"`);
    }
  }

  const root = level(0, false);
  if (root.cells === 0) throw fail('The record has no value column (only lists)');
  return root;
}

/**
 * Plain header (no `+` column): `$name | #age | $tags[]`, separated
 * by `|`, with the name after the symbol. A name ending in `[]` is a list
 * column (decision 3.8; before, it became the key "tags[]").
 * @returns {{ symbol: string, colName: string, list: boolean }[]}
 */
function parsePlainSchema(schemaStr, tok) {
  const cols = [];
  if (!schemaStr) return cols;
  for (const raw of schemaStr.split('|')) {
    const colDef = raw.trim();
    if (colDef === '') continue;
    const symbol = colDef[0];
    let colName = colDef.substring(1);
    let list = false;
    if (colName.endsWith('[]')) {
      colName = colName.slice(0, -2).trimEnd();
      list = true;
      if (!LIST_CELL_SYMBOLS.includes(symbol)) {
        throw new DionSyntaxError({
          code: ERROR_CODES.INVALID_TABLE_HEADER,
          message: `List column "${colDef}": only $ # ? * can hold a list in the cell`,
          line: tok.line, column: tok.column, offset: tok.offset,
          hint: 'E.g. $tags[] with the cell [a, b]',
        });
      }
    }
    assertSafeKey(colName, tok);
    cols.push({ symbol, colName, list });
  }
  return cols;
}

module.exports = { isNestedSchema, parseNestedSchema, parsePlainSchema };
