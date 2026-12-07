'use strict';

/**
 * DION streaming engine (@Stream) for node:stream — a Transform in objectMode.
 * The logic lives in `src/stream-core.js`, shared with the Web TransformStream
 * da Web (`src/web-stream.js`).
 */

const { Transform } = require('node:stream');
const { DionStreamCore } = require('./stream-core');

class DionStreamEngine extends Transform {
  /**
   * @param {{ maxBufferBytes?: number, maxLineLength?: number }} [options]
   */
  constructor(options = {}) {
    super({ readableObjectMode: true, writableObjectMode: false });
    this.core = new DionStreamCore(options, (event) => this.push(event));
  }

  _transform(chunk, encoding, callback) {
    try {
      this.core.write(chunk);
      callback();
    } catch (error) {
      callback(error);
    }
  }

  _flush(callback) {
    try {
      this.core.end();
      callback();
    } catch (error) {
      callback(error);
    }
  }
}

module.exports = DionStreamEngine;
