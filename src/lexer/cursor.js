'use strict';

/**
 * DION — character reading cursor
 * Keeps the position (line, column, offset) during the scan.
 */
class Cursor {
  /**
   * @param {string} text - Full text of the document
   */
  constructor(text) {
    this.text = text;
    this.length = text.length;
    this.pos = 0;      // current offset in characters
    this.line = 1;     // current line (1-indexed)
    this.column = 1;   // current column (1-indexed)
  }

  /** Returns the current character without advancing. */
  peek() {
    return this.pos < this.length ? this.text[this.pos] : null;
  }

  /** Returns the character after the current one without advancing. */
  peekNext() {
    return this.pos + 1 < this.length ? this.text[this.pos + 1] : null;
  }

  /** Advances and returns the current character. Updates line/column. */
  advance() {
    const ch = this.text[this.pos];
    if (ch === '\n') {
      this.line++;
      this.column = 1;
    } else {
      this.column++;
    }
    this.pos++;
    return ch;
  }

  /** True when the end of the text is reached. */
  isEOF() {
    return this.pos >= this.length;
  }

  /** Snapshot of the current position, for errors. */
  snapshot() {
    return { line: this.line, column: this.column, offset: this.pos };
  }

  /**
   * Advances until \n or EOF.
   * @returns {string} Line content (without \n)
   */
  readLine() {
    const start = this.pos;
    while (this.pos < this.length && this.text[this.pos] !== '\n') {
      this.column++;
      this.pos++;
    }
    const content = this.text.substring(start, this.pos);
    // Consumes the \n
    if (this.pos < this.length && this.text[this.pos] === '\n') {
      this.line++;
      this.column = 1;
      this.pos++;
    }
    return content;
  }

  /**
   * Counts spaces from the current position (does not advance).
   * Returns the indentation level.
   */
  peekIndent() {
    let i = this.pos;
    let count = 0;
    while (i < this.length && this.text[i] === ' ') {
      count++;
      i++;
    }
    return count;
  }
}

module.exports = { Cursor };
