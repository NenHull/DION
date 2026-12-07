'use strict';

/**
 * DXB v2 — constants (Fast Header + TLV)
 * Header, opcodes and settings of the binary protocol.
 * @see spec/dxb-spec.md
 */

/** Magic bytes of a DXB v2 file (2 bytes) */
const MAGIC = Buffer.from('DX', 'ascii');
const MAGIC_V1 = Buffer.from('DXB1', 'ascii');

/** Protocol version */
const VERSION_MAJOR = 2;
const VERSION_MINOR = 0;

/** DXB v3 version (compact columnar encoding — see ADR-002) */
const VERSION_V3 = 3;

/** Per-column encoding modes (DXB v3 — see spec/dxb-spec.md §10) */
const ENCODING = Object.freeze({
  RAW: 0x00,
  VARINT_ZIGZAG: 0x01,
  DICTIONARY: 0x02, // reserved — not implemented
  RLE: 0x03,        // reserved — not implemented
  DELTA: 0x04,       // reserved — not implemented
});

/** Base size of the Fast Header in bytes */
const FAST_HEADER_SIZE = 6;
const HEADER_SIZE = 6;

/** Flag bitmasks */
const FLAGS = Object.freeze({
  HAS_PAYLOAD_LEN: 0x01,
  HAS_SCHEMA_ID:   0x02,
  HAS_ROW_COUNT:   0x04,
  HAS_CHECKSUM:    0x08,
});

/** Tags for TLV extensions */
const TLV_TAGS = Object.freeze({
  PAYLOAD_LEN: 0x01,
  SCHEMA_ID:   0x02,
  ROW_COUNT:   0x03,
  CHECKSUM:    0x04,
});

/** OpCodes */
const OP = Object.freeze({
  STRING:  0x01,
  NUMBER:  0x02,
  BOOLEAN: 0x03,
  NULL:    0x04,
  DATETIME:0x05,
  ROW_END: 0xFE,
  END:     0xFF,
});

/** DION types to OpCode */
const DION_TYPE_TO_OP = Object.freeze({
  'string':   OP.STRING,
  'number':   OP.NUMBER,
  'boolean':  OP.BOOLEAN,
  'null':     OP.NULL,
  'datetime': OP.DATETIME,
});

const OP_TO_DION_TYPE = Object.fromEntries(
  Object.entries(DION_TYPE_TO_OP).map(([k, v]) => [v, k])
);

module.exports = {
  MAGIC,
  MAGIC_V1,
  VERSION_MAJOR,
  VERSION_MINOR,
  VERSION_V3,
  ENCODING,
  FAST_HEADER_SIZE,
  HEADER_SIZE,
  FLAGS,
  TLV_TAGS,
  OP,
  DION_TYPE_TO_OP,
  OP_TO_DION_TYPE,
};
