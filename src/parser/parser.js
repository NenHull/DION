'use strict';

/**
 * DION Parser — builds the document from the Lexer's tokens.
 *
 * splitPipe: zero-alloc helper — splits a line on '|' by index,
 * without creating an intermediate array through .split().map().
 *
 * Separates:
 *  - Transport metadata (route, security)
 *  - Document data (payload)
 *
 * Returns a DionDocument with a clear interface.
 */

const { Lexer, lexLine } = require('../lexer/lexer');
const { TokenType } = require('../core/token');
const { DionSyntaxError, DionLimitError, ERROR_CODES } = require('../core/errors');
const { resolveParseOptions } = require('../core/options');
const { castValue, castAssignment, assertSafeKey, parseListCell, UNTYPED } = require('./value-parser');
const { splitPipe } = require('./split-pipe');
const { isNestedSchema, parseNestedSchema, parsePlainSchema } = require('./nested-schema');
const { utf8ByteLength, toText } = require('../core/utf8');
const { readTableBody, isDefaultLimits } = require('../table-mirror');

/**
 * A struct line without a symbol (`field=value`) as an assignment token, or
 * null if there is no `=` or the key is empty.
 */
const UNTYPED_KEY_START = /^[A-Za-z0-9_\u0080-\uffff]/;

/** A `- ...` line (or a lone `-`) inside @Struct: an item of a list of objects. */
/** Directives that close the current @Struct/@Route block. */
const BLOCK_DIRECTIVES = new Set([
  TokenType.DIRECTIVE_STRUCT, TokenType.DIRECTIVE_TABLE,
  TokenType.DIRECTIVE_BLOB, TokenType.DIRECTIVE_STREAM,
  TokenType.DIRECTIVE_MODEL, TokenType.DIRECTIVE_ROUTE,
  TokenType.DIRECTIVE_SIGN, TokenType.DIRECTIVE_ENCRYPT,
  TokenType.DIRECTIVE_NONCE, TokenType.DIRECTIVE_SCHEMA,
]);

function isListItem(tok) {
  return Boolean(tok) && tok.type === TokenType.TABLE_ROW
    && (tok.rawLine === '-' || tok.rawLine.startsWith('- '));
}

function untypedAssignment(tok) {
  const raw = tok.rawLine || '';
  const eq = raw.indexOf('=');
  if (eq <= 0) return null;
  const name = raw.substring(0, eq).trim();
  // A key starts with a letter, a digit, `_` or non-ASCII: `^x = 1` is still
  // an unknown symbol (same as Rust).
  if (name === '' || !UNTYPED_KEY_START.test(name)) return null;
  return {
    type: TokenType.ASSIGNMENT, symbol: UNTYPED, name, rawValue: raw.substring(eq + 1),
    line: tok.line, column: tok.column, offset: tok.offset, indent: tok.indent,
  };
}

/**
 * @typedef {Object} DionDocument
 * @property {{ route?: object, sign?: object, encrypt?: object }} metadata
 * @property {Record<string, unknown>} data
 */

class Parser {
  /**
   * @param {string} text
   * @param {object} options
   */
  /**
   * @param {string} text
   * @param {object} options
   * @param {{ tableMirror?: boolean }} [internal] - tableMirror: the @Tables
   *   the mirror can read arrive already read (TABLE_MIRROR); only for parse(),
   *   with the default limits.
   */
  constructor(text, options = {}, internal) {
    this.options = resolveParseOptions(options);
    this.limits = this.options.limits;

    const lex = new Lexer(text, this.limits);
    if (internal && internal.tableMirror && isDefaultLimits(this.limits)) lex.tableBody = readTableBody;
    this.tokens = lex.tokenize();
    this.pos = 0;
    this.fieldCount = 0;
  }

  // ── Token utilities ───────────────────────────────────

  _peek() { return this.tokens[this.pos] || null; }
  _advance() { return this.tokens[this.pos++]; }
  _isEOF() {
    const t = this._peek();
    return !t || t.type === TokenType.EOF;
  }

  /**
   * `+obj:` followed by a field in the SAME column: under the current rule the field belongs to the
   * parent and the object stays empty, but the draft rule said the opposite —
   * the text is ambiguous, so it is an error (decision 3.1). An intentionally empty object
   * is written as `+obj:` followed by `--`.
   */
  _checkAmbiguousIndent(openTok) {
    let j = this.pos;
    while (j < this.tokens.length && this.tokens[j].type === TokenType.COMMENT) j++;
    const next = this.tokens[j];
    if (!next || next.indent !== openTok.indent) return;
    if (next.type !== TokenType.ASSIGNMENT && next.type !== TokenType.OBJECT_OPEN
      && next.type !== TokenType.TABLE_ROW && next.type !== TokenType.LIST_OPEN) return;
    throw new DionSyntaxError({
      code: ERROR_CODES.AMBIGUOUS_INDENT,
      message: `"+${openTok.name}:" has no fields and is followed by a field in the same column`,
      line: next.line, column: next.column, offset: next.offset,
      sourceLine: next.rawLine || '',
      hint: `Indent the fields of "${openTok.name}" or, for an empty object, write "--" on the next line`,
    });
  }

  _skipComments() {
    while (!this._isEOF() && this._peek().type === TokenType.COMMENT) {
      this._advance();
    }
  }

  // ── Main parse ────────────────────────────────────────

  /**
   * @returns {DionDocument}
   */
  parse() {
    const doc = {
      metadata: {},
      data: this._newObject(),
    };

    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;

      const tok = this._peek();

      switch (tok.type) {
        case TokenType.DIRECTIVE_STRUCT:
          this._advance();
          assertSafeKey(tok.name, tok);
          doc.data[tok.name] = this._parseStruct(tok);
          break;

        case TokenType.DIRECTIVE_TABLE:
          this._advance();
          assertSafeKey(tok.name, tok);
          doc.data[tok.name] = this._parseTable(tok);
          break;

        case TokenType.DIRECTIVE_BLOB:
          this._advance();
          assertSafeKey(tok.name, tok);
          doc.data[tok.name] = this._parseBlob(tok);
          break;

        case TokenType.DIRECTIVE_STREAM:
          this._advance();
          assertSafeKey(tok.name, tok);
          doc.data[tok.name] = this._parseTable(tok); // same mechanism as Table
          break;

        case TokenType.DIRECTIVE_MODEL:
          this._advance();
          doc.data['__model__' + tok.name] = this._parseModel(tok);
          break;

        case TokenType.DIRECTIVE_ROUTE: {
          this._advance();
          // `@POST /x` and `@Route[api]` add up in metadata.route (what comes
          // later wins per key).
          let route;
          if (tok.short) {
            route = this._newObject();
            route.method = tok.method;
            route.endpoint = tok.endpoint;
          } else {
            route = this._parseStruct(tok);
          }
          doc.metadata.route = doc.metadata.route ? Object.assign(doc.metadata.route, route) : route;
          break;
        }

        case TokenType.DIRECTIVE_SIGN:
          this._advance();
          doc.metadata.sign = { algo: tok.algo, hash: tok.hash };
          break;

        case TokenType.DIRECTIVE_ENCRYPT:
          this._advance();
          doc.metadata.encrypt = { algo: tok.algo };
          break;

        case TokenType.DIRECTIVE_NONCE:
          this._advance();
          doc.metadata.nonce = { time: tok.time, id: tok.id };
          break;

        case TokenType.DIRECTIVE_SCHEMA:
          this._advance();
          // Model → fingerprint; repeating the same model keeps the last one.
          if (!doc.metadata.schema) doc.metadata.schema = {};
          doc.metadata.schema[tok.name] = tok.fingerprint;
          break;

        default:
          // Outside a block only directives, comments and empty lines fit.
          // Before, the rest was dropped without warning (even a whole
          // document, if it started with a BOM).
          throw this._outsideBlockError(tok);
      }
    }

    return doc;
  }

  // ── @Struct ────────────────────────────────────────────────

  /**
   * Converts the value of a @Struct/@Route assignment. A separate method
   * so that src/shape-cache.js can observe each value (and its position in the
   * result) while learning a document's shape.
   */
  _castAssignment(tok) {
    return castAssignment(tok.symbol, tok.rawValue, tok, this.limits);
  }

  /**
   * Creates `data` and the @Struct objects: plain objects, like those of
   * `JSON.parse` (prototype-less objects are in dictionary mode in V8, much
   * slower to write). The protection against prototype pollution is to
   * refuse `__proto__`, `constructor` and `prototype` as a key — of a field,
   * an object, a column, a map and a block (assertSafeKey).
   */
  _newObject() {
    return {};
  }

  /** Next token that is not a comment (without consuming it). */
  _peekSignificant() {
    let j = this.pos;
    while (j < this.tokens.length && this.tokens[j].type === TokenType.COMMENT) j++;
    return this.tokens[j] || null;
  }

  /** A line outside any block (before the 1st directive or after a one-line directive). */
  _outsideBlockError(tok) {
    const where = { line: tok.line, column: tok.column + (tok.indent || 0), offset: tok.offset };
    if (tok.type === TokenType.CLOSE_MARKER) {
      return new DionSyntaxError({
        code: ERROR_CODES.CLOSE_WITHOUT_BLOCK, ...where,
        message: '"--" outside a block', sourceLine: '--',
        hint: '"--" closes a +name: object inside @Struct',
      });
    }
    const raw = tok.rawLine !== undefined ? tok.rawLine : '';
    if (tok.offset === 0 && raw.charCodeAt(0) === 0xFEFF) {
      return new DionSyntaxError({
        code: ERROR_CODES.CONTENT_OUTSIDE_BLOCK, ...where,
        message: 'The document starts with a BOM (U+FEFF), which DION forbids',
        sourceLine: raw.slice(1).trim(),
        hint: 'Save the file as UTF-8 without a BOM',
      });
    }
    return new DionSyntaxError({
      code: ERROR_CODES.CONTENT_OUTSIDE_BLOCK, ...where,
      message: 'Line outside a block: the document is made of @Struct, @Table, @Blob... blocks',
      sourceLine: tok.type === TokenType.ASSIGNMENT ? `${tok.symbol}${tok.name} = ${tok.rawValue}` : raw.trim(),
      hint: 'Put the line inside a block (e.g. @Struct[data]) or turn it into a comment with //',
    });
  }

  /**
   * A @Struct/@Route line that is not a field, object, list, item or `--`
   * (UNKNOWN_SYMBOL), with the column of the first character after the spaces.
   */
  _strayLineError(tok) {
    const raw = tok.rawLine || '';
    const first = raw[0];
    const code = raw.charCodeAt(0);
    let message;
    let hint;
    if (first === '\t') {
      // The lexer only sees a TAB after spaces; in column 1, it ends up here.
      return new DionSyntaxError({
        code: ERROR_CODES.TAB_IN_INDENT,
        message: 'Tab not allowed in indentation — use spaces',
        line: tok.line, column: tok.column + tok.indent, offset: tok.offset,
        sourceLine: raw.trim(),
        hint: 'Replace the TAB with spaces in the indentation',
      });
    }
    if (raw.trimStart() !== raw) {
      const hex = code.toString(16).toUpperCase().padStart(4, '0');
      message = `Invisible character at the start of the line (U+${hex}) inside @Struct`;
      hint = 'Indent with spaces only and remove the character (BOM, non-breaking space, "\\r" without "\\n")';
    } else if (first === '-') {
      message = `Line starting with "-" inside @Struct: "${raw.trim()}"`;
      hint = 'A list item is "- " with a space (e.g. "- $name = Ana"); "--" closes an object';
    } else if (first === '/') {
      message = `Line starting with "/" inside @Struct: "${raw.trim()}"`;
      hint = 'A comment starts with "//"';
    } else {
      message = `Unknown symbol: "${first}" — inside @Struct, use $ # ? * % &`;
      hint = 'Valid symbols: $ (string) # (number) ? (boolean) * (datetime) % (map) & (set)';
    }
    return new DionSyntaxError({
      code: ERROR_CODES.UNKNOWN_SYMBOL,
      message,
      line: tok.line, column: tok.column + tok.indent, offset: tok.offset,
      sourceLine: raw.trim(),
      hint,
    });
  }

  _listItemError(tok, message, hint) {
    return new DionSyntaxError({
      code: ERROR_CODES.INVALID_LIST_ITEM,
      message,
      line: tok.line, column: tok.column + (tok.indent || 0), offset: tok.offset,
      sourceLine: tok.rawLine || '',
      hint,
    });
  }

  /**
   * The object that receives a field after a dedent: the top of the stack. If the top is
   * a list, the field is outside any item.
   */
  _activeObject(stack, tok) {
    while (stack.length > 1 && tok.indent <= stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (top.list) {
      throw this._listItemError(tok, 'Field inside a list, outside an item',
        'Start the item with "- " (e.g. "- $name = Ana") or align the field with the item\'s fields');
    }
    return top.obj;
  }

  /**
   * A `- ...` item of a list of objects (decision 3.6, the list from the drafts).
   * Opens the item on the stack and returns the token for the content on the same line (or
   * null): it is read as a line whose column is that of the text after the "- ".
   */
  _openListItem(stack, tok) {
    while (stack.length > 1 && tok.indent <= stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (!top.list) {
      throw this._listItemError(tok, 'Item "- " outside a list',
        'A list of objects starts with "+name:" and the "- " items come on the following lines, more indented');
    }
    if (top.list.length >= this.limits.maxTableRows) {
      throw new DionLimitError({
        code: ERROR_CODES.LIMIT_TABLE_ROWS,
        message: `List exceeds ${this.limits.maxTableRows} items`,
        limit: this.limits.maxTableRows,
        actual: top.list.length,
        line: tok.line, column: tok.column, offset: tok.offset,
      });
    }
    const item = this._newObject();
    top.list.push(item);
    this._checkDepth(stack, tok);
    stack.push({ obj: item, indent: tok.indent });

    const raw = tok.rawLine;
    let s = 1;
    while (raw[s] === ' ') s++;
    const content = raw.substring(s);
    if (content.trim() === '') return null;
    const inner = lexLine(content) || new Lexer(content, this.limits).tokenize()[0];
    const ok = inner.type === TokenType.ASSIGNMENT || inner.type === TokenType.OBJECT_OPEN
      || inner.type === TokenType.LIST_OPEN
      || (inner.type === TokenType.TABLE_ROW && (isListItem(inner) || untypedAssignment(inner) !== null));
    if (!ok) {
      throw this._listItemError(tok, `Invalid content after "- ": "${content.trim()}"`,
        'After "- " comes the item\'s first field (e.g. "- $name = Ana", "- +customer:") or nothing');
    }
    return { ...inner, line: tok.line, column: tok.column, offset: tok.offset, indent: tok.indent + s };
  }

  _parseStruct(directiveTok) {
    // A @Struct whose items start with "- " is a list of objects (the block's
    // value is the array). Not in @Route: metadata is an object.
    let root = this._newObject();
    const stack = [{ obj: root, indent: -1 }];
    if (directiveTok.type === TokenType.DIRECTIVE_STRUCT && isListItem(this._peekSignificant())) {
      root = [];
      stack[0] = { list: root, indent: -1 };
    }

    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;

      const tok = this._peek();

      // If it is another block directive, we leave
      if (BLOCK_DIRECTIVES.has(tok.type)) break;

      // Explicit close
      if (tok.type === TokenType.CLOSE_MARKER) {
        this._advance();
        if (stack.length > 1) stack.pop();
        continue;
      }

      // Item of a list of objects: `- $field = value` or a lone `-`
      if (isListItem(tok)) {
        this.sawListItem = true;
        const inner = this._openListItem(stack, tok);
        if (inner) this.tokens[this.pos] = inner; // the content is read on the next loop iteration
        else this._advance();
        continue;
      }

      // Nested object (or list of objects, if the children start with "- ")
      if (tok.type === TokenType.OBJECT_OPEN) {
        this._advance();
        const parent = this._activeObject(stack, tok);
        assertSafeKey(tok.name, tok);
        this._checkAmbiguousIndent(tok);
        // An object counts as a field, as the other fields do: empty nested
        // objects used to get past maxFields.
        this._checkFieldLimit(tok);
        this._checkDepth(stack, tok);
        const next = this._peekSignificant();
        if (isListItem(next) && next.indent > tok.indent) {
          const list = [];
          parent[tok.name] = list;
          stack.push({ list, indent: tok.indent });
          continue;
        }
        const nested = this._newObject();
        parent[tok.name] = nested;
        stack.push({ obj: nested, indent: tok.indent });
        continue;
      }

      // Record list: +items[] #qty | $product (decision 3.2)
      if (tok.type === TokenType.LIST_OPEN) {
        this._advance();
        const parent = this._activeObject(stack, tok);
        this._checkFieldLimit(tok);
        assertSafeKey(tok.name, tok);
        parent[tok.name] = this._parseListRows(tok);
        continue;
      }

      // Assignment
      if (tok.type === TokenType.ASSIGNMENT) {
        this._advance();
        const active = this._activeObject(stack, tok);
        this._checkFieldLimit(tok);
        assertSafeKey(tok.name, tok);
        active[tok.name] = this._castAssignment(tok);
        continue;
      }

      // TABLE_ROW inside a Struct: `field=value` without a symbol (type inferred
      // from the value, `llm` profile) or an unknown symbol.
      if (tok.type === TokenType.TABLE_ROW) {
        const untyped = untypedAssignment(tok);
        if (untyped) {
          this._advance();
          const active = this._activeObject(stack, untyped);
          this._checkFieldLimit(untyped);
          assertSafeKey(untyped.name, untyped);
          active[untyped.name] = this._castAssignment(untyped);
          continue;
        }
        // No other line fits in a @Struct. Before, a line starting
        // with "-", "/" or an invisible character (BOM, non-breaking space,
        // lone "\r") ended the block without warning, and the rest of the document was
        // dropped at the root.
        throw this._strayLineError(tok);
      }

      // @Blob line (`> text`) inside @Struct: before, it was skipped without warning.
      if (tok.type === TokenType.BLOB_LINE) {
        throw new DionSyntaxError({
          code: ERROR_CODES.UNKNOWN_SYMBOL,
          message: 'Line ">" (@Blob text) inside @Struct',
          line: tok.line, column: tok.column + tok.indent, offset: tok.offset,
          sourceLine: `> ${tok.content}`,
          hint: 'Multi-line text goes in a @Blob block; in a field, write $name = text',
        });
      }

      // Any other token (should not get here): skip
      this._advance();
    }

    return root;
  }

  /**
   * Items of a `+name[] #col | $col` list: the following lines more
   * indented than the header, one per item, with the @Table cell
   * rules. Comments are skipped; a line the lexer read as another
   * construct (assignment, object, blob, `--`) is INVALID_LIST_ROW.
   */
  _parseListRows(listTok) {
    if (isNestedSchema(listTok.schema)) {
      return this._readNestedRows(parseNestedSchema(listTok.schema, listTok, this.limits), listTok.indent);
    }
    const schema = parsePlainSchema(listTok.schema, listTok);
    if (schema.length === 0) {
      throw new DionSyntaxError({
        code: ERROR_CODES.INVALID_LIST_HEADER,
        message: `List "+${listTok.name}[]" without columns`,
        line: listTok.line, column: listTok.column, offset: listTok.offset,
        hint: `Declare the columns as in a @Table: +${listTok.name}[] #qty | $product`,
      });
    }
    const rows = [];
    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;
      const tok = this._peek();
      if (tok.indent <= listTok.indent || tok.type.startsWith('DIRECTIVE_')) break;
      if (tok.type !== TokenType.TABLE_ROW) {
        throw new DionSyntaxError({
          code: ERROR_CODES.INVALID_LIST_ROW,
          message: `Invalid line in the list "+${listTok.name}[]": expected an item (cells separated by |)`,
          line: tok.line, column: tok.column, offset: tok.offset,
          hint: 'A text starting with $ # ? * % & + > or -- goes in quotes',
        });
      }
      this._advance();
      if (rows.length >= this.limits.maxTableRows) {
        throw new DionLimitError({
          code: ERROR_CODES.LIMIT_TABLE_ROWS,
          message: `List exceeds ${this.limits.maxTableRows} items`,
          limit: this.limits.maxTableRows,
          actual: rows.length,
          line: tok.line, column: tok.column, offset: tok.offset,
        });
      }
      const cells = splitPipe(tok.rawLine);
      if (cells.length < schema.length) {
        throw new DionSyntaxError({
          code: ERROR_CODES.TABLE_MISSING_COLUMN,
          message: `List item has ${cells.length} columns; expected ${schema.length}`,
          line: tok.line, column: tok.column, offset: tok.offset,
          sourceLine: tok.rawLine,
          hint: 'Make sure the line has all the fields separated by |',
        });
      }
      const row = this._newObject();
      for (let i = 0; i < schema.length; i++) {
        const raw = cells[i];
        const col = schema[i];
        row[col.colName] = raw === '~' || raw === '' ? null
          : col.list ? parseListCell(col.symbol, raw, tok, this.limits) : castValue(col.symbol, raw, tok, this.limits);
      }
      rows.push(row);
    }
    return rows;
  }

  _nestedHeaderError(tok, message, hint) {
    return new DionSyntaxError({
      code: ERROR_CODES.INVALID_TABLE_HEADER,
      message,
      line: tok.line, column: tok.column, offset: tok.offset,
      sourceLine: tok.rawLine || '',
      hint,
    });
  }

  /**
   * Lines of one level of the nested header (decision 3.7): one per record,
   * all in the same column, more indented than `parentIndent`. If the level has
   * a list, the lines right below a record and more indented than it are
   * its items. Stops at the end of the document, at a directive or at a line with
   * an indent less than or equal to `parentIndent`.
   */
  _readNestedRows(schema, parentIndent) {
    const rows = [];
    let rowIndent = -1;
    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;
      const tok = this._peek();
      if (tok.indent <= parentIndent || tok.type.startsWith('DIRECTIVE_')) break;
      if (rowIndent === -1) rowIndent = tok.indent;
      else if (tok.indent !== rowIndent) {
        throw new DionSyntaxError({
          code: ERROR_CODES.INVALID_LIST_ROW,
          message: tok.indent < rowIndent
            ? 'Line with an indent that matches no open level'
            : 'Line more indented than the record, but the header declares no list (+name[](...)) at this level',
          line: tok.line, column: tok.column, offset: tok.offset,
          sourceLine: tok.rawLine || '',
          hint: 'Records of a level sit in the same column; the list items, right below the record and more indented',
        });
      }
      if (tok.type !== TokenType.TABLE_ROW) {
        throw new DionSyntaxError({
          code: ERROR_CODES.INVALID_LIST_ROW,
          message: 'Invalid line: expected a record (cells separated by |)',
          line: tok.line, column: tok.column, offset: tok.offset,
          hint: 'A text starting with $ # ? * % & + > or -- goes in quotes',
        });
      }
      this._advance();
      if (rows.length >= this.limits.maxTableRows) {
        throw new DionLimitError({
          code: ERROR_CODES.LIMIT_TABLE_ROWS,
          message: `Table exceeds ${this.limits.maxTableRows} rows`,
          limit: this.limits.maxTableRows,
          actual: rows.length,
          line: tok.line, column: tok.column, offset: tok.offset,
        });
      }
      const cells = splitPipe(tok.rawLine);
      if (cells.length < schema.cells) {
        throw new DionSyntaxError({
          code: ERROR_CODES.TABLE_MISSING_COLUMN,
          message: `Line has ${cells.length} columns; expected ${schema.cells}`,
          line: tok.line, column: tok.column, offset: tok.offset,
          sourceLine: tok.rawLine,
          hint: 'Make sure the line has all the fields separated by | (the object ones go in order)',
        });
      }
      this._cellIndex = 0;
      const row = this._nestedRecord(schema.cols, cells, tok);
      if (schema.list) row[schema.list.name] = this._readNestedRows(schema.list.schema, rowIndent);
      rows.push(row);
    }
    return rows;
  }

  /** A record's object: cells starting at `this._cellIndex`, in header order. */
  _nestedRecord(cols, cells, tok) {
    const obj = this._newObject();
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c];
      if (col.kind === 'value') {
        const raw = cells[this._cellIndex++];
        obj[col.name] = raw === '~' || raw === '' ? null
          : col.list ? parseListCell(col.symbol, raw, tok, this.limits) : castValue(col.symbol, raw, tok, this.limits);
      } else if (col.kind === 'object') {
        obj[col.name] = this._nestedRecord(col.cols, cells, tok);
      } else {
        obj[col.name] = null; // the list's place in the key order; the items come later
      }
    }
    return obj;
  }

  // ── @Table ─────────────────────────────────────────────────

  _parseTable(directiveTok) {
    if (this._peek().type === TokenType.TABLE_MIRROR) return this._advance().rows;
    if (isNestedSchema(directiveTok.schema)) {
      if (directiveTok.type === TokenType.DIRECTIVE_STREAM) {
        throw this._nestedHeaderError(directiveTok, '@Stream does not accept nested columns (+name(...))',
          'Nested columns belong to @Table and to +name[] lists inside @Struct');
      }
      return this._readNestedRows(parseNestedSchema(directiveTok.schema, directiveTok, this.limits), -1);
    }
    const rows = [];
    const parsedSchema = parsePlainSchema(directiveTok.schema, directiveTok);

    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;

      const tok = this._peek();

      // Another directive → end of the table
      if ([
        TokenType.DIRECTIVE_STRUCT, TokenType.DIRECTIVE_TABLE,
        TokenType.DIRECTIVE_BLOB, TokenType.DIRECTIVE_STREAM,
        TokenType.DIRECTIVE_MODEL, TokenType.DIRECTIVE_ROUTE,
        TokenType.DIRECTIVE_SIGN, TokenType.DIRECTIVE_ENCRYPT,
        TokenType.DIRECTIVE_NONCE, TokenType.DIRECTIVE_SCHEMA,
      ].includes(tok.type)) break;

      // A line the lexer read as another construct (assignment, +obj, `--`,
      // `>`): before, it was skipped without warning. Same error as the nested header.
      if (tok.type !== TokenType.TABLE_ROW) {
        throw new DionSyntaxError({
          code: ERROR_CODES.INVALID_LIST_ROW,
          message: 'Invalid line: expected a record (cells separated by |)',
          line: tok.line, column: tok.column, offset: tok.offset,
          hint: 'A text starting with $ # ? * % & + > or -- goes in quotes',
        });
      }

      this._advance();

      if (rows.length >= this.limits.maxTableRows) {
        throw new DionLimitError({
          code: ERROR_CODES.LIMIT_TABLE_ROWS,
          message: `Table exceeds ${this.limits.maxTableRows} rows`,
          limit: this.limits.maxTableRows,
          actual: rows.length,
        });
      }

      const cells = splitPipe(tok.rawLine);

      if (parsedSchema.length > 0) {
        if (cells.length < parsedSchema.length) {
          throw new DionSyntaxError({
            code: ERROR_CODES.TABLE_MISSING_COLUMN,
            message: `Table line has ${cells.length} columns; expected ${parsedSchema.length}`,
            line: tok.line, column: tok.column, offset: tok.offset,
            sourceLine: tok.rawLine,
            hint: 'Make sure the line has all the fields separated by |',
          });
        }

        const row = {};
        for (let i = 0; i < parsedSchema.length; i++) {
          const { symbol, colName, list } = parsedSchema[i];
          const cellRaw = cells[i] !== undefined ? cells[i] : '';
          row[colName] = cellRaw === '~' || cellRaw === ''
            ? null
            : list ? parseListCell(symbol, cellRaw, tok, this.limits) : castValue(symbol, cellRaw, tok, this.limits);
        }
        rows.push(row);
      } else {
        // No schema — an array of strings
        rows.push(cells);
      }
    }

    return rows;
  }

  /**
   * Parses a @Table in columnar mode — without creating JS objects per row.
   * @param {object} directiveTok
   * @returns {{ columns: string[], types: string[], length: number, data: Record<string, Array> }}
   */
  _parseTableColumnar(directiveTok) {
    if (isNestedSchema(directiveTok.schema)) {
      throw this._nestedHeaderError(directiveTok, `@Table[${directiveTok.name}] has nested columns, which columnar mode cannot represent`,
        'Read it with DION.parse');
    }
    const parsedSchema = parsePlainSchema(directiveTok.schema, directiveTok);

    const columns = parsedSchema.map(s => s.colName);
    const types = parsedSchema.map(s => (s.list ? s.symbol + '[]' : s.symbol));
    const data = {};
    for (const name of columns) {
      data[name] = [];
    }

    let length = 0;

    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;

      const tok = this._peek();

      if ([
        TokenType.DIRECTIVE_STRUCT, TokenType.DIRECTIVE_TABLE,
        TokenType.DIRECTIVE_BLOB, TokenType.DIRECTIVE_STREAM,
        TokenType.DIRECTIVE_MODEL, TokenType.DIRECTIVE_ROUTE,
        TokenType.DIRECTIVE_SIGN, TokenType.DIRECTIVE_ENCRYPT,
        TokenType.DIRECTIVE_NONCE, TokenType.DIRECTIVE_SCHEMA,
      ].includes(tok.type)) break;

      if (tok.type !== TokenType.TABLE_ROW) {
        throw new DionSyntaxError({
          code: ERROR_CODES.INVALID_LIST_ROW,
          message: 'Invalid line: expected a record (cells separated by |)',
          line: tok.line, column: tok.column, offset: tok.offset,
          hint: 'A text starting with $ # ? * % & + > or -- goes in quotes',
        });
      }

      this._advance();

      if (length >= this.limits.maxTableRows) {
        throw new DionLimitError({
          code: ERROR_CODES.LIMIT_TABLE_ROWS,
          message: `Table exceeds ${this.limits.maxTableRows} rows`,
          limit: this.limits.maxTableRows,
          actual: length,
        });
      }

      const cells = splitPipe(tok.rawLine);

      if (parsedSchema.length > 0) {
        if (cells.length < parsedSchema.length) {
          throw new DionSyntaxError({
            code: ERROR_CODES.TABLE_MISSING_COLUMN,
            message: `Table line has ${cells.length} columns; expected ${parsedSchema.length}`,
            line: tok.line, column: tok.column, offset: tok.offset,
            sourceLine: tok.rawLine,
            hint: 'Make sure the line has all the fields separated by |',
          });
        }

        for (let i = 0; i < parsedSchema.length; i++) {
          const { symbol, colName, list } = parsedSchema[i];
          const cellRaw = cells[i] !== undefined ? cells[i] : '';
          const val = cellRaw === '~' || cellRaw === ''
            ? null
            : list ? parseListCell(symbol, cellRaw, tok, this.limits) : castValue(symbol, cellRaw, tok, this.limits);
          data[colName].push(val);
        }
      }
      length++;
    }

    return { columns, types, length, data };
  }

  // ── @Blob ──────────────────────────────────────────────────

  _parseBlob(directiveTok) {
    const lines = [];
    let totalBytes = 0;

    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;

      const tok = this._peek();

      if ([
        TokenType.DIRECTIVE_STRUCT, TokenType.DIRECTIVE_TABLE,
        TokenType.DIRECTIVE_BLOB, TokenType.DIRECTIVE_STREAM,
        TokenType.DIRECTIVE_MODEL, TokenType.DIRECTIVE_ROUTE,
        TokenType.DIRECTIVE_SIGN, TokenType.DIRECTIVE_ENCRYPT,
        TokenType.DIRECTIVE_NONCE, TokenType.DIRECTIVE_SCHEMA,
      ].includes(tok.type)) break;

      // Before, the line ended the blob and the rest of the document was
      // dropped at the root, without warning.
      if (tok.type !== TokenType.BLOB_LINE) {
        throw new DionSyntaxError({
          code: ERROR_CODES.UNKNOWN_SYMBOL,
          message: 'Line without ">" inside @Blob',
          line: tok.line, column: tok.column + (tok.indent || 0), offset: tok.offset,
          sourceLine: tok.rawLine !== undefined ? tok.rawLine.trim() : '',
          hint: 'Each line of the text starts with "> " (e.g. "> First line")',
        });
      }

      this._advance();
      // The lines are joined with a line break: one byte between each two.
      totalBytes += utf8ByteLength(tok.content) + (lines.length > 0 ? 1 : 0);

      if (totalBytes > this.limits.maxBlobBytes) {
        throw new DionLimitError({
          code: ERROR_CODES.LIMIT_BLOB_BYTES,
          message: `Blob exceeds ${this.limits.maxBlobBytes} bytes`,
          limit: this.limits.maxBlobBytes,
          actual: totalBytes,
        });
      }

      lines.push(tok.content);
    }

    return lines.join('\n');
  }

  // ── @Model ─────────────────────────────────────────────────

  _parseModel(directiveTok) {
    const fields = [];

    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;

      const tok = this._peek();

      if ([
        TokenType.DIRECTIVE_STRUCT, TokenType.DIRECTIVE_TABLE,
        TokenType.DIRECTIVE_BLOB, TokenType.DIRECTIVE_STREAM,
        TokenType.DIRECTIVE_MODEL, TokenType.DIRECTIVE_ROUTE,
        TokenType.DIRECTIVE_SIGN, TokenType.DIRECTIVE_ENCRYPT,
        TokenType.DIRECTIVE_NONCE, TokenType.DIRECTIVE_SCHEMA,
      ].includes(tok.type)) break;

      if (tok.type === TokenType.MODEL_FIELD) {
        this._advance();
        fields.push({ name: tok.name, symbol: tok.symbol, isArray: tok.isArray });
        continue;
      }

      // The lexer only emits MODEL_FIELD/COMMENT inside @Model; any other
      // token here is an internal error, not something to ignore silently.
      throw new Error(`Unexpected token inside @Model: ${tok.type}`);
    }

    return { name: directiveTok.name, fields };
  }

  /**
   * Parses only the document's tables, in columnar form (without creating JS objects per row).
   * @returns {Record<string, { columns: string[], types: string[], length: number, data: Record<string, Array> }>}
   */
  parseTable() {
    const result = {};

    while (!this._isEOF()) {
      this._skipComments();
      if (this._isEOF()) break;

      const tok = this._peek();

      if (tok.type === TokenType.DIRECTIVE_TABLE || tok.type === TokenType.DIRECTIVE_STREAM) {
        this._advance();
        assertSafeKey(tok.name, tok);
        result[tok.name] = this._parseTableColumnar(tok);
      } else {
        this._advance();
      }
    }

    return result;
  }

  // ── Helpers ────────────────────────────────────────────────

  /** Before opening a level: the root block is level 0, each object, list or item adds one. */
  _checkDepth(stack, tok) {
    if (stack.length > this.limits.maxDepth) {
      throw new DionLimitError({
        code: ERROR_CODES.LIMIT_DEPTH,
        message: `Document exceeds ${this.limits.maxDepth} levels of nesting`,
        limit: this.limits.maxDepth,
        actual: stack.length,
        line: tok.line, column: tok.column, offset: tok.offset,
      });
    }
  }

  _checkFieldLimit(tok) {
    this.fieldCount++;
    if (this.fieldCount > this.limits.maxFields) {
      throw new DionLimitError({
        code: ERROR_CODES.LIMIT_FIELDS,
        message: `Document exceeds ${this.limits.maxFields} fields`,
        limit: this.limits.maxFields,
        actual: this.fieldCount,
      });
    }
  }
}

/**
 * Convenience function — parses and returns a DionDocument.
 * @param {string|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {DionDocument}
 */
function parse(text, options) {
  return new Parser(toText(text), options).parse();
}

/**
 * Same as parse(), but the @Tables the mirror can read (src/table-mirror.js)
 * come read by it, even in documents with other blocks. This is what
 * DION.parse uses; parse() stays as the reference for the tests.
 * @param {string|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {DionDocument}
 */
function parseWithMirror(text, options) {
  return new Parser(toText(text), options, { tableMirror: true }).parse();
}

/**
 * Parses DION tables directly in columnar form (no JS objects per row).
 * @param {string|Uint8Array|ArrayBuffer} text
 * @param {object} [options]
 * @returns {Record<string, { columns: string[], types: string[], length: number, data: Record<string, Array> }>}
 */
function parseTableColumnar(text, options) {
  return new Parser(toText(text), options).parseTable();
}

module.exports = { Parser, parse, parseWithMirror, parseTableColumnar, isListItem, untypedAssignment };
