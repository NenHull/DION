'use strict';

/**
 * DXB v3 — Varint + ZigZag
 *
 * Variable-length integer encoding inspired by Protocol Buffers, used by the
 * VARINT_ZIGZAG encodingMode (only for integer, safe NUMBER columns).
 *
 * ZigZag uses arithmetic (multiplication/division), not bit shifts — JavaScript's
 * bitwise operators truncate to 32 bits, which would corrupt
 * any value outside that range.
 *
 * @see spec/dxb-spec.md §12
 */

/** Largest integer magnitude eligible for VARINT_ZIGZAG (see ADR-002). */
const VARINT_SAFE_LIMIT = 2 ** 31;

/**
 * Returns true if the value is a safe integer within the range eligible
 * for VARINT_ZIGZAG.
 * @param {number} val
 * @returns {boolean}
 */
function isVarintEligible(val) {
  return Number.isInteger(val) && Math.abs(val) < VARINT_SAFE_LIMIT;
}

/**
 * Maps a signed integer to a non-negative integer (zigzag).
 * @param {number} n
 * @returns {number}
 */
function zigzagEncode(n) {
  return n >= 0 ? n * 2 : (-n * 2 - 1);
}

/**
 * Reverses the zigzag mapping.
 * @param {number} z
 * @returns {number}
 */
function zigzagDecode(z) {
  return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
}

/**
 * Encodes a non-negative integer as a varint (7 bits per byte, LE).
 * @param {number} value - must be a non-negative integer
 * @returns {number[]} varint bytes
 */
function encodeVarintBytes(value) {
  const bytes = [];
  let v = value;
  while (v >= 0x80) {
    bytes.push((v & 0x7F) | 0x80);
    v = Math.floor(v / 128);
  }
  bytes.push(v & 0x7F);
  return bytes;
}

/**
 * Encodes a signed integer (zigzag + varint) into a byte array.
 * @param {number} n
 * @returns {number[]}
 */
function encodeZigzagVarint(n) {
  return encodeVarintBytes(zigzagEncode(n));
}

/**
 * Decodes a varint starting at `buf[offset..]`.
 * @param {Buffer} buf
 * @param {number} offset
 * @param {number} [maxBytes=5] - limit of continuation bytes (bounds check)
 * @returns {{ value: number, bytesRead: number }}
 */
function decodeVarint(buf, offset, maxBytes = 5) {
  let result = 0;
  let shift = 1;
  let i = 0;
  while (i < maxBytes) {
    if (offset + i >= buf.length) {
      throw new RangeError('Varint truncated: the buffer ended before the end of the sequence');
    }
    const byte = buf[offset + i];
    result += (byte & 0x7F) * shift;
    i++;
    if ((byte & 0x80) === 0) {
      return { value: result, bytesRead: i };
    }
    shift *= 128;
  }
  throw new RangeError(`Varint exceeds the limit of ${maxBytes} continuation bytes`);
}

/**
 * Decodes a signed integer (zigzag + varint) starting at `buf[offset..]`.
 * @param {Buffer} buf
 * @param {number} offset
 * @returns {{ value: number, bytesRead: number }}
 */
function decodeZigzagVarint(buf, offset) {
  const { value: zz, bytesRead } = decodeVarint(buf, offset);
  return { value: zigzagDecode(zz), bytesRead };
}

module.exports = {
  VARINT_SAFE_LIMIT,
  isVarintEligible,
  zigzagEncode,
  zigzagDecode,
  encodeVarintBytes,
  encodeZigzagVarint,
  decodeVarint,
  decodeZigzagVarint,
};
