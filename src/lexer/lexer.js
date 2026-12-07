'use strict';

/**
 * DION Lexer — a true tokenizer
 *
 * Turns the source text into tokens with line, column and offset.
 * It does NOT interpret semantics — it only classifies tokens.
 * Zero regex in the main scan.
 */

const { TokenType } = require('../core/token');
const { DionSyntaxError, DionLimitError, ERROR_CODES } = require('../core/errors');
const { isTypeSymbol } = require('./character');
const { utf8ByteLength } = require('../core/utf8');

/** `+name[] schema`: name without `:` `[` `]`, then `[]` and the column header. */
const LIST_HEADER = /^\s*([^:[\]]*?)\s*\[\]\s*(.*)$/;

/** Methods accepted in the `@METHOD /path` shortcut. */
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

const { NONCE_TIME, NONCE_ID, SCHEMA_FINGERPRINT, isSchemaName } = require('../core/transport-rules');

class Lexer {
  /**
   * @param {string} text - Full text of the document
   * @param {object} limits - Resource limits
   */
  constructor(text, limits) {
    this.text = text;
    this.limits = limits;
    this.length = text.length;
    this.pos = 0;
    this.line = 1;
    this.column = 1;
    this.directiveCount = 0;
    /** (text, position, header) → { rows, pos, nl } | null; see Parser. */
    this.tableBody = null;
  }

  // ── Errors ──────────────────────────────────────────────────

  _getSourceLine(lineNumber) {
    let start = 0;
    for (let line = 1; line < lineNumber; line++) {
      const nl = this.text.indexOf('\n', start);
      if (nl === -1) return '';
      start = nl + 1;
    }
    const end = this.text.indexOf('\n', start);
    return end === -1 ? this.text.substring(start) : this.text.substring(start, end);
  }

  _syntaxError(code, message, snap, hint = '') {
    return new DionSyntaxError({
      code, message,
      line: snap.line, column: snap.column, offset: snap.offset,
      sourceLine: this._getSourceLine(snap.line),
      hint,
    });
  }

  // ── Main tokenization ──────────────────────────────────

  /**
   * Tokenizes the whole text and returns an array of tokens.
   *
   * One line per loop iteration: the end of the line comes from `indexOf('\n')`, and
   * each token is cut out in one go, without walking character by character. Every
   * token starts at the beginning of the line, so the column is always 1 (indentation
   * goes in `indent`). The "\r" of a CRLF is a terminator, not content: without this,
   * an empty cell at the end of the line became "\r" in Windows files.
   *
   * @returns {Array<import('../core/token').Token>}
   */
  tokenize() {
    const tokens = [];
    let inModel = false;
    const { maxDocumentBytes, maxLineLength, maxDirectiveCount } = this.limits;
    const text = this.text;
    const len = this.length;

    // Document size check (each UTF-16 unit takes at most
    // 3 bytes in UTF-8: below that, no need to count).
    if (len * 3 > maxDocumentBytes) {
      const documentBytes = utf8ByteLength(text);
      if (documentBytes > maxDocumentBytes) {
        throw new DionLimitError({
          code: ERROR_CODES.LIMIT_DOCUMENT_SIZE,
          message: `Document exceeds ${maxDocumentBytes} bytes`,
          limit: maxDocumentBytes,
          actual: documentBytes,
        });
      }
    }

    let pos = this.pos;
    let line = this.line;
    let eofColumn = 1;

    while (pos < len) {
      const offset = pos;

      // Indentation: spaces only; a TAB right after them is an error. (A TAB in
      // column 1 becomes a TABLE_ROW: in a @Table it is the cell; in a @Struct, the
      // parser raises TAB_IN_INDENT.)
      let i = pos;
      while (i < len && text.charCodeAt(i) === 32) i++;
      const indent = i - pos;
      if (indent > 0 && i < len && text.charCodeAt(i) === 9) {
        throw this._syntaxError(ERROR_CODES.TAB_IN_INDENT, 'Tab not allowed in indentation — use spaces',
          { line, column: 1, offset }, 'Replace the TAB with spaces in the indentation');
      }
      pos = i;

      // Only spaces until the end of the text
      if (pos >= len) { eofColumn = 1 + indent; break; }

      const c = text.charCodeAt(pos);

      // Empty or whitespace-only line: "\n", "\r\n" or "\r" at the end of the text.
      // A lone "\r" in the middle of the text is line content (before, it stalled the
      // loop: neither the "\r" nor the line advanced).
      if (c === 10) { pos++; line++; continue; }
      if (c === 13) {
        const n = text.charCodeAt(pos + 1);
        if (n === 10) { pos += 2; line++; continue; }
        if (pos + 1 >= len) { pos++; line++; continue; }
      }

      // End of the line and length (from the first character after the indentation)
      let lineEnd = text.indexOf('\n', pos);
      if (lineEnd === -1) lineEnd = len;
      if (lineEnd - pos > maxLineLength) {
        throw this._syntaxError(ERROR_CODES.LIMIT_LINE_LENGTH,
          `Line exceeds ${maxLineLength} characters`, { line, column: 1, offset });
      }
      // End of the content without the "\r" of a CRLF
      const contentEnd = lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
      const next = lineEnd < len ? lineEnd + 1 : len;
      const c1 = pos + 1 < len ? text.charCodeAt(pos + 1) : -1;

      // Comment
      if (c === 47 && c1 === 47) { // "//"
        tokens.push({ type: TokenType.COMMENT, content: text.substring(pos, contentEnd), line, column: 1, offset, indent });
        pos = next; line++;
        continue;
      }

      // Directive (@)
      if (c === 64) {
        if (++this.directiveCount > maxDirectiveCount) {
          throw new DionLimitError({
            code: ERROR_CODES.LIMIT_DIRECTIVES,
            message: `Number of directives exceeds ${maxDirectiveCount}`,
            limit: maxDirectiveCount,
            actual: this.directiveCount,
          });
        }
        const rest = text.substring(pos + 1, pos + 1 <= contentEnd ? contentEnd : pos + 1);
        const tok = this._readDirective(rest, { line, column: 1, offset }, indent);
        pos = next; line++;
        // Inside @Model the lines are field declarations (no "="),
        // so the lexer must know which block it is in.
        inModel = tok.type === TokenType.DIRECTIVE_MODEL;
        tokens.push(tok);
        // Lines of a @Table the mirror can read (src/table-mirror.js):
        // a single token with the finished rows, and reading resumes at the next
        // directive. If the mirror gives up, the lines come one by one.
        if (this.tableBody && tok.type === TokenType.DIRECTIVE_TABLE) {
          const body = this.tableBody(text, pos, tok.schema);
          if (body) {
            tokens.push({ type: TokenType.TABLE_MIRROR, rows: body.rows, line, column: 1, offset: pos, indent: 0 });
            pos = body.pos;
            line += body.nl;
          }
        }
        continue;
      }

      // @Model field declaration: $name, #age, $tags[]
      if (inModel) {
        tokens.push(this._readModelField(pos, contentEnd, { line, column: 1, offset }, indent));
        pos = next; line++;
        continue;
      }

      // Close marker (--)
      if (c === 45 && c1 === 45) {
        tokens.push({ type: TokenType.CLOSE_MARKER, line, column: 1, offset, indent });
        pos = next; line++;
        continue;
      }

      // Nested object (+name:) or record list (+items[] ...)
      if (c === 43) {
        const tok = objectOpenToken(text.substring(pos + 1, Math.max(pos + 1, contentEnd)));
        tok.line = line; tok.column = 1; tok.offset = offset; tok.indent = indent;
        tokens.push(tok);
        pos = next; line++;
        continue;
      }

      // Blob line (> text)
      if (c === 62) {
        let s = pos + 1;
        if (s < len && text.charCodeAt(s) === 32) s++;
        tokens.push({ type: TokenType.BLOB_LINE, content: text.substring(s, Math.max(s, contentEnd)), line, column: 1, offset, indent });
        pos = next; line++;
        continue;
      }

      // Type symbol → assignment: $ # ? * % &
      if (c === 36 || c === 35 || c === 63 || c === 42 || c === 37 || c === 38) {
        const symbol = text[pos];
        const eq = text.indexOf('=', pos + 1);
        if (eq === -1 || eq > lineEnd) {
          const name = text.substring(pos + 1, lineEnd).trim();
          throw this._syntaxError(ERROR_CODES.MISSING_EQUALS,
            `Expected "=" after "${symbol}${name}"`, { line, column: 1, offset }, 'E.g. $name = value');
        }
        let v = eq + 1;
        if (v < len && text.charCodeAt(v) === 32) v++; // one space after the "="
        tokens.push({
          type: TokenType.ASSIGNMENT, symbol, name: text.substring(pos + 1, eq).trim(),
          rawValue: text.substring(v, Math.max(v, contentEnd)), line, column: 1, offset, indent,
        });
        pos = next; line++;
        continue;
      }

      // Table line (contains | or is a bare value — no symbol)
      tokens.push({ type: TokenType.TABLE_ROW, rawLine: text.substring(pos, contentEnd), line, column: 1, offset, indent });
      pos = next; line++;
    }

    this.pos = pos;
    this.line = line;
    tokens.push({ type: TokenType.EOF, line, column: eofColumn, offset: pos, indent: 0 });
    return tokens;
  }

  /** `rest`: the text after the "@", without the line break. */
  _readDirective(rest, snap, indent) {
    if (rest.length < 3) {
      throw this._syntaxError(ERROR_CODES.UNEXPECTED_DIRECTIVE,
        `Malformed directive: @${rest}`, snap);
    }

    const c0 = rest[0];
    const c1 = rest[1];

    if (c0 === 'S') {
      if (c1 === 't') {
        const c2 = rest[2];
        if (c2 === 'r' && rest.startsWith('Struct[')) {
          const name = this._extractBracket(rest, 'Struct[');
          return { type: TokenType.DIRECTIVE_STRUCT, name, ...snap, indent };
        }
        if (c2 === 'r' && rest.startsWith('Stream[')) {
          const bracketEnd = rest.indexOf(']');
          if (bracketEnd === -1) {
            throw this._syntaxError(ERROR_CODES.UNEXPECTED_DIRECTIVE,
              'Unclosed "[" in @Stream directive', snap, 'E.g. @Stream[events] $msg');
          }
          const name = rest.substring(7, bracketEnd);
          const schema = rest.substring(bracketEnd + 1).trim();
          return { type: TokenType.DIRECTIVE_STREAM, name, schema, ...snap, indent };
        }
      } else if (c1 === 'i' && rest.startsWith('Sign[')) {
        const bracketEnd = rest.indexOf(']');
        if (bracketEnd === -1) {
          throw this._syntaxError(ERROR_CODES.UNEXPECTED_DIRECTIVE,
            'Unclosed "[" in @Sign directive', snap, 'E.g. @Sign[HMAC-SHA256] <hex>');
        }
        const algo = rest.substring(5, bracketEnd);
        const hash = rest.substring(bracketEnd + 1).trim();
        return { type: TokenType.DIRECTIVE_SIGN, algo, hash, ...snap, indent };
      } else if (c1 === 'c' && rest.startsWith('Schema[')) {
        return this._readSchemaRef(rest, snap, indent);
      }
    } else if (c0 === 'T' && c1 === 'a' && rest.startsWith('Table[')) {
      const bracketEnd = rest.indexOf(']');
      if (bracketEnd === -1) {
        throw this._syntaxError(ERROR_CODES.UNEXPECTED_DIRECTIVE,
          'Unclosed "[" in @Table directive', snap, 'E.g. @Table[users] #id | $name');
      }
      const name = rest.substring(6, bracketEnd);
      const schema = rest.substring(bracketEnd + 1).trim();
      return { type: TokenType.DIRECTIVE_TABLE, name, schema, ...snap, indent };
    } else if (c0 === 'B' && c1 === 'l' && rest.startsWith('Blob[')) {
      const name = this._extractBracket(rest, 'Blob[');
      return { type: TokenType.DIRECTIVE_BLOB, name, ...snap, indent };
    } else if (c0 === 'M' && c1 === 'o' && rest.startsWith('Model[')) {
      const name = this._extractBracket(rest, 'Model[');
      return { type: TokenType.DIRECTIVE_MODEL, name, ...snap, indent };
    } else if (c0 === 'R' && c1 === 'o' && rest.startsWith('Route[')) {
      const name = this._extractBracket(rest, 'Route[');
      return { type: TokenType.DIRECTIVE_ROUTE, name, ...snap, indent };
    } else if (c0 === 'N' && c1 === 'o' && rest.startsWith('Nonce[')) {
      return this._readNonce(rest, snap, indent);
    } else if (c0 === 'E' && c1 === 'n' && rest.startsWith('Encrypt[')) {
      const algo = this._extractBracket(rest, 'Encrypt[');
      return { type: TokenType.DIRECTIVE_ENCRYPT, algo, ...snap, indent };
    }

    // `@POST /path` — @Route shortcut with method + endpoint (decision 3.3).
    const space = rest.search(/\s/);
    const word = space === -1 ? rest : rest.substring(0, space);
    if (HTTP_METHODS.has(word)) {
      const endpoint = space === -1 ? '' : rest.substring(space).trim();
      if (!endpoint) {
        throw this._syntaxError(ERROR_CODES.UNEXPECTED_DIRECTIVE,
          `@${word} requires a path`, snap, `E.g. @${word} /api/v1/resource`);
      }
      return { type: TokenType.DIRECTIVE_ROUTE, short: true, method: word, endpoint, ...snap, indent };
    }

    throw this._syntaxError(ERROR_CODES.UNEXPECTED_DIRECTIVE,
      `Unknown directive: @${rest.split('[')[0]}`, snap,
      'Valid directives: @Struct, @Table, @Blob, @Stream, @Model, @Route, @Sign, @Nonce, @Schema, @Encrypt and @GET/@POST/@PUT/@PATCH/@DELETE/@HEAD/@OPTIONS /path');
  }

  /** `@Nonce[instant] id` — against replay (src/security/replay.js). */
  _readNonce(rest, snap, indent) {
    const end = rest.indexOf(']');
    const time = end === -1 ? '' : rest.substring(6, end).trim();
    const id = end === -1 ? '' : rest.substring(end + 1).trim();
    if (!NONCE_TIME.test(time)) {
      throw this._syntaxError(ERROR_CODES.INVALID_NONCE, `@Nonce with an invalid instant: "${time}"`, snap,
        'E.g. @Nonce[2026-11-23T10:00:00Z] 6f1c2a9e-… (RFC 3339 date and time with a timezone)');
    }
    if (!NONCE_ID.test(id)) {
      throw this._syntaxError(ERROR_CODES.INVALID_NONCE, `@Nonce with an invalid id: "${id}"`, snap,
        'The id has 1 to 128 characters: letters, digits and . _ : -');
    }
    return { type: TokenType.DIRECTIVE_NONCE, time, id, ...snap, indent };
  }

  /** `@Schema[Model] fingerprint` — see DION.checkSchema. */
  _readSchemaRef(rest, snap, indent) {
    const end = rest.indexOf(']');
    const name = end === -1 ? '' : rest.substring(7, end).trim();
    const fingerprint = end === -1 ? '' : rest.substring(end + 1).trim();
    if (!isSchemaName(name)) {
      throw this._syntaxError(ERROR_CODES.INVALID_SCHEMA_REF, `@Schema with an invalid model name: "${name}"`, snap,
        'E.g. @Schema[User] 3f2a…(64 hexadecimal digits)');
    }
    if (!SCHEMA_FINGERPRINT.test(fingerprint)) {
      throw this._syntaxError(ERROR_CODES.INVALID_SCHEMA_REF, `@Schema with an invalid fingerprint: "${fingerprint}"`, snap,
        'The fingerprint is 64 lowercase hexadecimal digits (DION.modelFingerprint)');
    }
    return { type: TokenType.DIRECTIVE_SCHEMA, name, fingerprint, ...snap, indent };
  }

  _extractBracket(str, prefix) {
    const start = prefix.length;
    const end = str.indexOf(']', start);
    return end === -1 ? str.substring(start) : str.substring(start, end);
  }

  /** @Model line, from `pos` (the symbol) to `contentEnd` (without the line break). */
  _readModelField(pos, contentEnd, snap, indent) {
    const ch = this.text[pos];
    if (!isTypeSymbol(ch)) {
      throw this._syntaxError(ERROR_CODES.UNKNOWN_SYMBOL,
        `Unknown symbol: "${ch}" — inside @Model, use $ # ? * % &`, snap,
        'E.g. $name, #age, $tags[]');
    }
    const symbol = ch;
    const line = this.text.substring(pos + 1, Math.max(pos + 1, contentEnd));

    if (line.includes('=')) {
      throw this._syntaxError(ERROR_CODES.MODEL_FIELD_VALUE,
        `A @Model field takes no value: "${symbol}${line.trim()}"`, snap,
        '@Model declares only the type and the name. E.g. $name');
    }

    let name = line.trim();
    const isArray = name.endsWith('[]');
    if (isArray) name = name.slice(0, -2).trimEnd();
    if (name === '' || /[\s\[\]]/.test(name)) {
      throw this._syntaxError(ERROR_CODES.INVALID_IDENTIFIER,
        `Invalid field name in @Model: "${symbol}${line.trim()}"`, snap);
    }

    return { type: TokenType.MODEL_FIELD, symbol, name, isArray, ...snap, indent };
  }
}

/**
 * `+name:` or `+items[] #qty | $product` (the text after the "+", without the line
 * break). The record list (decision 3.2) has its items on the more indented
 * lines that follow, as in a @Table.
 */
function objectOpenToken(text) {
  const list = text.indexOf('[]') === -1 ? null : LIST_HEADER.exec(text);
  if (list && list[1] !== '') {
    return { type: TokenType.LIST_OPEN, name: list[1], schema: list[2].trim() };
  }
  const colon = text.indexOf(':');
  const name = (colon === -1 ? text : text.substring(0, colon)).trim();
  return { type: TokenType.OBJECT_OPEN, name };
}

/** The "\r" of a CRLF is a terminator, not content (as in `tokenize`). */
function dropCR(s) {
  return s.length > 0 && s.charCodeAt(s.length - 1) === 13 ? s.substring(0, s.length - 1) : s;
}

/**
 * Token for the content of a single line (the text after the "- " of a list
 * item, decision 3.6), without creating a Lexer: gives the same token as
 * `new Lexer(content).tokenize()[0]` in the common cases — assignment, `+obj:`,
 * `+list[]` and a line without a symbol. In the others (directive, comment, `--`,
 * `>`, symbol without "=", empty text or text starting with a space) it returns null, and
 * the caller uses the Lexer, which gives the usual errors.
 */
function lexLine(content) {
  if (content.length === 0) return null;
  const ch = content[0];
  if (isTypeSymbol(ch)) {
    const eq = content.indexOf('=');
    if (eq === -1) return null; // MISSING_EQUALS: the Lexer builds the error
    let v = eq + 1;
    if (content[v] === ' ') v++;
    return {
      type: TokenType.ASSIGNMENT, symbol: ch,
      name: content.substring(1, eq).trim(),
      rawValue: dropCR(content.substring(v)),
    };
  }
  if (ch === '+') return objectOpenToken(dropCR(content.substring(1)));
  if (ch === '@' || ch === '>' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') return null;
  if ((ch === '/' || ch === '-') && content[1] === ch) return null; // comment, "--"
  return { type: TokenType.TABLE_ROW, rawLine: dropCR(content) };
}

module.exports = { Lexer, lexLine };
