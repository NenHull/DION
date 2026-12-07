'use strict';

/**
 * DXB v2 Fast Header reader.
 *
 * This module is deliberately small: it reads only the six base bytes
 * and the TLV area. Reading columns and the payload is the decoder's job.
 * The contract is shared with native/crates/dion-core/src/header.rs.
 */

const { MAGIC, FAST_HEADER_SIZE, TLV_TAGS } = require('./constants');
const { DxbDecodeError, ERROR_CODES } = require('../core/errors');

function headerError(code, message, offset) {
  return new DxbDecodeError({ code, message, offset });
}

/**
 * @param {Buffer} buffer
 * @returns {{ version: number, profile: number, flags: number, colCount: number, extLen: number, bytesRead: number, payloadLen?: number, schemaId?: number, rowCount?: number, checksum?: number }}
 */
function parseFastHeader(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('parseFastHeader expects a Buffer');
  }
  if (buffer.length < FAST_HEADER_SIZE) {
    throw headerError(
      ERROR_CODES.DXB_TRUNCATED,
      `DXB truncated while reading the v2 Fast Header (size=${buffer.length}, needed=${FAST_HEADER_SIZE})`,
      buffer.length
    );
  }
  if (!buffer.subarray(0, 2).equals(MAGIC)) {
    throw headerError(
      ERROR_CODES.DXB_INVALID_MAGIC,
      `Invalid magic bytes: "${buffer.subarray(0, 2).toString('ascii')}" (expected "DX")`,
      0
    );
  }

  const versionProfile = buffer[2];
  const result = {
    version: (versionProfile >> 4) & 0x0F,
    profile: versionProfile & 0x0F,
    flags: buffer[3],
    colCount: buffer[4],
    extLen: buffer[5],
    bytesRead: FAST_HEADER_SIZE,
  };
  const tlvEnd = FAST_HEADER_SIZE + result.extLen;

  if (buffer.length < tlvEnd) {
    throw headerError(
      ERROR_CODES.DXB_TRUNCATED,
      `DXB truncated while reading TLV extensions (size=${buffer.length}, needed=${tlvEnd})`,
      buffer.length
    );
  }

  let offset = FAST_HEADER_SIZE;
  while (offset < tlvEnd) {
    if (offset + 2 > tlvEnd) {
      throw headerError(ERROR_CODES.DXB_TRUNCATED, 'Incomplete DXB TLV extension', offset);
    }
    const tag = buffer[offset];
    const length = buffer[offset + 1];
    offset += 2;
    if (offset + length > tlvEnd) {
      throw headerError(ERROR_CODES.DXB_TRUNCATED, 'DXB TLV value goes past ExtLen', offset);
    }

    if (length === 4) {
      const value = buffer.readUInt32LE(offset);
      if (tag === TLV_TAGS.PAYLOAD_LEN) result.payloadLen = value;
      else if (tag === TLV_TAGS.SCHEMA_ID) result.schemaId = value;
      else if (tag === TLV_TAGS.ROW_COUNT) result.rowCount = value;
      else if (tag === TLV_TAGS.CHECKSUM) result.checksum = value;
    }
    // Unknown tags, like size forms not supported yet, are skipped
    // to keep the framing extensible.
    offset += length;
  }

  result.bytesRead = tlvEnd;
  return result;
}

module.exports = { parseFastHeader };
