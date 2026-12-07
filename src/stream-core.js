'use strict';

/**
 * Core of @Stream streaming, with no Node dependency: receives chunks of
 * text or bytes and emits `{ stream, data }` per complete line. Used by
 * `src/dion-stream.js` (node:stream) and `src/web-stream.js` (TransformStream).
 *
 * The state is deliberately bounded: only the still-incomplete line is kept
 * between chunks. So the same sequence of events comes out for any
 * fragmentation of a valid input, without piling up unbounded data when the
 * sender sends no line break. Bytes go through a TextDecoder in stream
 * mode: a multibyte character split across two chunks is not corrupted.
 */

const { castValue, parseListCell, assertSafeKey, LIST_CELL_SYMBOLS } = require('./parser/value-parser');
const { splitPipe } = require('./parser/split-pipe');
const { resolveParseOptions } = require('./core/options');
const { DionLimitError, DionSyntaxError, ERROR_CODES } = require('./core/errors');
const { utf8ByteLength } = require('./core/utf8');

const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
const DEFAULT_MAX_LINE_LENGTH = 65_536;

class DionStreamCore {
  /**
   * @param {{ maxBufferBytes?: number, maxLineLength?: number, limits?: object }} options
   * @param {(event: { stream: string|null, data: object }) => void} emit
   */
  constructor(options = {}, emit) {
    this.maxBufferBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;
    this.maxLineLength = options.maxLineLength ?? DEFAULT_MAX_LINE_LENGTH;
    if (!Number.isSafeInteger(this.maxBufferBytes) || this.maxBufferBytes < 1) {
      throw new TypeError('maxBufferBytes must be a positive integer');
    }
    if (!Number.isSafeInteger(this.maxLineLength) || this.maxLineLength < 1) {
      throw new TypeError('maxLineLength must be a positive integer');
    }
    this.emit = emit;
    this.bufferText = '';
    this.limits = resolveParseOptions(options).limits;
    this.currentSchema = null;
    this.streamName = null;
    this.decoder = null;
  }

  /** Receives a chunk (string, Uint8Array/Buffer or ArrayBuffer). */
  write(chunk) {
    if (typeof chunk === 'string') {
      this._processLines(chunk);
    } else if (chunk instanceof ArrayBuffer || ArrayBuffer.isView(chunk)) {
      this.decoder ??= new TextDecoder('utf-8', { ignoreBOM: true });
      this._processLines(this.decoder.decode(chunk, { stream: true }));
    } else {
      this._processLines(String(chunk));
    }
  }

  /** End of input: processes the last line, even without a final line break. */
  end() {
    if (this.decoder) this._processLines(this.decoder.decode());
    if (this.bufferText.trim()) this._processLines('\n');
  }

  _limit(code, message, limit, actual) {
    return new DionLimitError({ code, message, limit, actual });
  }

  _processLine(rawLine) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) return;

    if (line.startsWith('@Stream[')) {
      const tagEnd = line.indexOf(']');
      if (tagEnd <= 8) {
        throw new DionSyntaxError({
          code: ERROR_CODES.UNEXPECTED_DIRECTIVE,
          message: '@Stream requires a name in square brackets',
        });
      }
      this.streamName = line.substring(8, tagEnd);
      const rest = line.substring(tagEnd + 1).trim();
      this.currentSchema = rest ? splitPipe(rest) : [];
      return;
    }

    // Any other directive closes the current stream: its lines are not rows.
    if (line.startsWith('@')) {
      this.currentSchema = null;
      this.streamName = null;
      return;
    }

    if (!this.currentSchema || this.currentSchema.length === 0) return;
    // A one-column stream has no separator in its rows.
    if (this.currentSchema.length > 1 && !line.includes('|')) return;
    const cols = splitPipe(line);
    const row = {};
    for (let index = 0; index < this.currentSchema.length; index++) {
      const schemaDef = this.currentSchema[index];
      if (!schemaDef) continue;
      const symbol = schemaDef[0];
      let keyName = schemaDef.substring(1);
      // `$tags[]`: inline list in the cell (decision 3.8), as in the parser.
      const list = keyName.endsWith('[]') && LIST_CELL_SYMBOLS.includes(symbol);
      if (list) keyName = keyName.slice(0, -2).trimEnd();
      assertSafeKey(keyName, {});
      row[keyName] = !cols[index] ? null
        : list ? parseListCell(symbol, cols[index], {}, this.limits) : castValue(symbol, cols[index], {}, this.limits);
    }
    this.emit({ stream: this.streamName, data: row });
  }

  _processLines(newData) {
    const chunkBytes = utf8ByteLength(newData);
    if (chunkBytes > this.maxBufferBytes) {
      throw this._limit(
        ERROR_CODES.LIMIT_DOCUMENT_SIZE,
        `Streaming chunk exceeds ${this.maxBufferBytes} bytes`,
        this.maxBufferBytes,
        chunkBytes
      );
    }
    const text = this.bufferText + newData;
    let lineStart = 0;
    for (let index = 0; index < text.length; index++) {
      if (text[index] !== '\n') continue;
      let lineEnd = index;
      if (lineEnd > lineStart && text[lineEnd - 1] === '\r') lineEnd--;
      const rawLine = text.substring(lineStart, lineEnd);
      const lineBytes = utf8ByteLength(rawLine);
      if (lineBytes > this.maxLineLength) {
        throw this._limit(
          ERROR_CODES.LIMIT_LINE_LENGTH,
          `Streaming line exceeds ${this.maxLineLength} bytes`,
          this.maxLineLength,
          lineBytes
        );
      }
      this._processLine(rawLine);
      lineStart = index + 1;
    }
    this.bufferText = text.substring(lineStart);
    const tailBytes = utf8ByteLength(this.bufferText);
    if (tailBytes > this.maxBufferBytes) {
      throw this._limit(
        ERROR_CODES.LIMIT_DOCUMENT_SIZE,
        `Partial streaming buffer exceeds ${this.maxBufferBytes} bytes`,
        this.maxBufferBytes,
        tailBytes
      );
    }
  }
}

module.exports = { DionStreamCore, DEFAULT_MAX_BUFFER_BYTES, DEFAULT_MAX_LINE_LENGTH };
