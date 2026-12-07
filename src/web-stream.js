'use strict';

/**
 * @Stream streaming over Web Streams (browser, Deno, Bun, edge and Node 18+):
 *
 *   const rows = response.body.pipeThrough(DION.createWebStreamParser());
 *   for await (const { stream, data } of rows) { … }
 *
 * Accepts chunks of text or bytes (Uint8Array/ArrayBuffer) and emits one
 * `{ stream, data }` object per line. Same logic and limits as the Node stream.
 */

const { DionStreamCore } = require('./stream-core');

/**
 * @param {{ maxBufferBytes?: number, maxLineLength?: number }} [options]
 * @returns {TransformStream<string|Uint8Array|ArrayBuffer, { stream: string|null, data: object }>}
 */
function createWebStreamParser(options = {}) {
  if (typeof TransformStream === 'undefined') {
    throw new TypeError('DION.createWebStreamParser: TransformStream is not available in this environment');
  }
  let core;
  return new TransformStream({
    start(controller) {
      core = new DionStreamCore(options, (event) => controller.enqueue(event));
    },
    transform(chunk) {
      core.write(chunk);
    },
    flush() {
      core.end();
    },
  });
}

module.exports = { createWebStreamParser };
