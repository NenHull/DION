'use strict';

/**
 * UTF-8 without depending on Node: the core (lexer, parser, stringify) runs in
 * the browser, Deno, Bun and on the edge. On Node it uses Buffer (faster); elsewhere,
 * TextDecoder and a JS count that gives the same result as Buffer.byteLength
 * (a lone surrogate counts as 3 bytes — it becomes U+FFFD).
 */

const HAS_BUFFER = typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function';

function jsByteLength(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i++; } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** UTF-8 byte length of a string. */
const utf8ByteLength = HAS_BUFFER ? (str) => Buffer.byteLength(str, 'utf8') : jsByteLength;

let decoder = null;

/**
 * Text of a `string | Uint8Array | ArrayBuffer` input (Node's Buffer
 * is a Uint8Array), read as UTF-8. A leading BOM is kept in the text, as
 * `Buffer#toString` does (`ignoreBOM: true` in TextDecoder), so both
 * environments give the same result.
 * @param {string|Uint8Array|ArrayBuffer} input
 * @returns {string}
 */
function toText(input) {
  if (typeof input === 'string') return input;
  if (HAS_BUFFER && Buffer.isBuffer(input)) return input.toString('utf8');
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    decoder ??= new TextDecoder('utf-8', { ignoreBOM: true });
    return decoder.decode(input);
  }
  return input;
}

/** `true` for Uint8Array/Buffer/ArrayBuffer (byte input). */
function isBytes(input) {
  return input instanceof ArrayBuffer || ArrayBuffer.isView(input);
}

module.exports = { utf8ByteLength, jsByteLength, toText, isBytes };
