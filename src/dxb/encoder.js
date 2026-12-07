'use strict';

/**
 * DXB v2 — Encoder (Fast Header 6b + TLV)
 *
 * Encodes a DION table in the binary DXB format with a 6-byte Fast Header.
 * Supports optional extensions through TLV (PayloadLen, SchemaID, RowCount, Checksum).
 *
 * @see spec/dxb-spec.md
 */

const {
  MAGIC, VERSION_MAJOR, VERSION_V3, FAST_HEADER_SIZE, FLAGS, TLV_TAGS, OP, ENCODING,
} = require('./constants');
const { isVarintEligible, encodeZigzagVarint } = require('./varint');

let nativeCrc32 = null;
try {
  const { crc32: z } = require('zlib');
  if (typeof z === 'function' && z(Buffer.from('123456789')) === 0xCBF43926) nativeCrc32 = z;
} catch { /* no zlib: table in JS */ }

/**
 * CRC32 lookup table (256 entries, IEEE 802.3 polynomial 0xEDB88320).
 * Computed once, when the module loads.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * Computes the CRC32 of a buffer through the lookup table (8x fewer iterations than
 * the equivalent bit-by-bit version).
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  // Node 20.15+/22.2+: zlib's native CRC-32 (same polynomial), ~10x faster.
  if (nativeCrc32) return nativeCrc32(buf);
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Computes the Schema ID as the CRC32 of the column names joined with |
 * @param {string[]} columnNames
 * @returns {number}
 */
function schemaId(columnNames) {
  return crc32(Buffer.from(columnNames.join('|'), 'utf8'));
}

/**
 * Infers the OpCode of a JavaScript value.
 * @param {unknown} value
 * @returns {number} OP code
 */
function inferOpCode(value) {
  if (value === null || value === undefined) return OP.NULL;
  if (typeof value === 'boolean') return OP.BOOLEAN;
  if (typeof value === 'number') return OP.NUMBER;
  if (typeof value === 'string') {
    if (value.length >= 20 && value[10] === 'T' && (value.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(value))) {
      return OP.DATETIME;
    }
    return OP.STRING;
  }
  return OP.STRING;
}

/**
 * Computes how many bytes a cell will take in the payload, without writing
 * anything — used in the first pass to size the single buffer up front.
 * @param {unknown} val
 * @returns {number}
 */
function cellByteSize(val) {
  if (val === null || val === undefined) return 1; // opcode NULL
  if (typeof val === 'boolean') return 2; // opcode + 1 byte
  if (typeof val === 'number') return 9; // opcode + float64 (8 bytes)
  if (typeof val === 'string') return 5 + Buffer.byteLength(val, 'utf8'); // opcode + len(4) + bytes
  return 5 + Buffer.byteLength(String(val), 'utf8');
}

/**
 * Writes a cell into the payload buffer starting at `offset`.
 * Returns the new offset (after the written value).
 * @param {Buffer} payload
 * @param {number} offset
 * @param {unknown} val
 * @returns {number}
 */
function writeCell(payload, offset, val) {
  if (val === null || val === undefined) {
    payload.writeUInt8(OP.NULL, offset);
    return offset + 1;
  }
  if (typeof val === 'boolean') {
    payload.writeUInt8(OP.BOOLEAN, offset);
    payload.writeUInt8(val ? 1 : 0, offset + 1);
    return offset + 2;
  }
  if (typeof val === 'number') {
    payload.writeUInt8(OP.NUMBER, offset);
    payload.writeDoubleLE(val, offset + 1);
    return offset + 9;
  }
  const strVal = typeof val === 'string' ? val : String(val);
  const opCode = typeof val === 'string' ? inferOpCode(val) : OP.STRING;
  const byteLen = Buffer.byteLength(strVal, 'utf8');
  payload.writeUInt8(opCode, offset);
  payload.writeUInt32LE(byteLen, offset + 1);
  payload.write(strVal, offset + 5, 'utf8');
  return offset + 5 + byteLen;
}

/**
 * Encodes a table as DXB v2.
 * @param {object[]} rows - Array of objects with the same keys
 * @param {object} [opts]
 * @param {boolean} [opts.checksum=true]
 * @param {boolean} [opts.includeSchemaId=true]
 * @returns {Buffer}
 */
function encodeTable(rows, opts = {}) {
  const useChecksum = opts.checksum !== false;
  const includeSchemaId = opts.includeSchemaId !== false;

  if (!Array.isArray(rows) || rows.length === 0) {
    throw new TypeError('encodeTable: rows must be a non-empty array');
  }

  const columns = Object.keys(rows[0]);
  const colCount = columns.length;
  const rowCount = rows.length;

  if (colCount > 255) {
    throw new RangeError('encodeTable: DXB v2 supports up to 255 columns');
  }

  // ── Infer the opCode per column and build the names section (single buffer) ──
  const colOpCodes = new Array(colCount);
  let colSectionSize = 0;
  for (let c = 0; c < colCount; c++) {
    const name = columns[c];
    let opCode = OP.STRING;
    for (const row of rows) {
      if (row[name] !== null && row[name] !== undefined) {
        opCode = inferOpCode(row[name]);
        break;
      }
    }
    colOpCodes[c] = opCode;
    colSectionSize += 1 + Buffer.byteLength(name, 'utf8') + 1;
  }

  const colSection = Buffer.allocUnsafe(colSectionSize);
  let colOffset = 0;
  for (let c = 0; c < colCount; c++) {
    const name = columns[c];
    const nameByteLen = Buffer.byteLength(name, 'utf8');
    colSection.writeUInt8(nameByteLen, colOffset);
    colOffset += 1;
    colOffset += colSection.write(name, colOffset, 'utf8');
    colSection.writeUInt8(colOpCodes[c], colOffset);
    colOffset += 1;
  }

  // ── Payload: the 1st pass computes the exact size, the 2nd writes directly ──
  // Avoids thousands of small Buffer.allocUnsafe()/Buffer.concat() calls per cell.
  let payloadSize = 0;
  for (const row of rows) {
    for (const col of columns) {
      payloadSize += cellByteSize(row[col]);
    }
    payloadSize += 1; // ROW_END
  }
  payloadSize += 1; // END

  const payload = Buffer.allocUnsafe(payloadSize);
  let offset = 0;
  for (const row of rows) {
    for (const col of columns) {
      offset = writeCell(payload, offset, row[col]);
    }
    payload.writeUInt8(OP.ROW_END, offset);
    offset += 1;
  }
  payload.writeUInt8(OP.END, offset);
  offset += 1;

  // ── Build the optional TLV extensions ────────────
  const tlvEntries = [];
  let flagsBitmask = 0;

  // TLV 0x01: PayloadLen
  const bPayloadLen = Buffer.allocUnsafe(6); // tag(1) + len(1) + val(4)
  bPayloadLen.writeUInt8(TLV_TAGS.PAYLOAD_LEN, 0);
  bPayloadLen.writeUInt8(4, 1);
  bPayloadLen.writeUInt32LE(payload.length, 2);
  tlvEntries.push(bPayloadLen);
  flagsBitmask |= FLAGS.HAS_PAYLOAD_LEN;

  // TLV 0x02: SchemaID
  if (includeSchemaId) {
    const bSchemaId = Buffer.allocUnsafe(6);
    bSchemaId.writeUInt8(TLV_TAGS.SCHEMA_ID, 0);
    bSchemaId.writeUInt8(4, 1);
    bSchemaId.writeUInt32LE(schemaId(columns), 2);
    tlvEntries.push(bSchemaId);
    flagsBitmask |= FLAGS.HAS_SCHEMA_ID;
  }

  // TLV 0x03: RowCount
  const bRowCount = Buffer.allocUnsafe(6);
  bRowCount.writeUInt8(TLV_TAGS.ROW_COUNT, 0);
  bRowCount.writeUInt8(4, 1);
  bRowCount.writeUInt32LE(rowCount, 2);
  tlvEntries.push(bRowCount);
  flagsBitmask |= FLAGS.HAS_ROW_COUNT;

  // TLV 0x04: Checksum
  if (useChecksum) {
    const chk = crc32(payload);
    const bChecksum = Buffer.allocUnsafe(6);
    bChecksum.writeUInt8(TLV_TAGS.CHECKSUM, 0);
    bChecksum.writeUInt8(4, 1);
    bChecksum.writeUInt32LE(chk, 2);
    tlvEntries.push(bChecksum);
    flagsBitmask |= FLAGS.HAS_CHECKSUM;
  }

  const tlvBuffer = Buffer.concat(tlvEntries);
  const extLen = tlvBuffer.length;

  if (extLen > 255) {
    throw new RangeError('encodeTable: TLV extensions exceed 255 bytes');
  }

  // ── Fast Header Base (6 bytes) ───────────────────
  const header = Buffer.allocUnsafe(FAST_HEADER_SIZE);
  MAGIC.copy(header, 0);                               // [0..1] Magic "DX"
  header.writeUInt8((VERSION_MAJOR << 4) | 0x01, 2);  // [2] Version=2 (high 4b), Profile=Table (low 4b)
  header.writeUInt8(flagsBitmask, 3);                 // [3] Flags bitmask
  header.writeUInt8(colCount, 4);                     // [4] ColCount
  header.writeUInt8(extLen, 5);                       // [5] ExtLen

  return Buffer.concat([header, tlvBuffer, colSection, payload]);
}

// ── DXB v3 — compact columnar encoding (see ADR-002, spec/dxb-spec.md §9-14) ──

/**
 * Infers a column's typeCode from its first non-null value
 * (same heuristic as v2 `inferOpCode`, applied column by column).
 * @param {object[]} rows
 * @param {string} colName
 * @returns {number}
 */
function inferColumnType(rows, colName) {
  for (const row of rows) {
    const v = row[colName];
    if (v !== null && v !== undefined) {
      return inferOpCode(v);
    }
  }
  return OP.STRING;
}

/**
 * Encodes the present (non-null) values of a column, in the format
 * given by (typeCode, encodingMode). Does not include the validity bitmap
 * (built separately by the caller).
 * @param {number} typeCode
 * @param {number} encodingMode
 * @param {unknown[]} presentValues
 * @returns {Buffer}
 */
function encodeColumnValues(typeCode, encodingMode, presentValues) {
  if (typeCode === OP.NULL || presentValues.length === 0) {
    return Buffer.alloc(0);
  }

  if (typeCode === OP.BOOLEAN) {
    const byteLen = Math.ceil(presentValues.length / 8);
    const buf = Buffer.alloc(byteLen);
    for (let i = 0; i < presentValues.length; i++) {
      if (presentValues[i]) buf[i >> 3] |= (1 << (i & 7));
    }
    return buf;
  }

  if (typeCode === OP.NUMBER) {
    if (encodingMode === ENCODING.VARINT_ZIGZAG) {
      const parts = presentValues.map((v) => encodeZigzagVarint(v));
      const total = parts.reduce((sum, p) => sum + p.length, 0);
      const buf = Buffer.allocUnsafe(total);
      let offset = 0;
      for (const part of parts) {
        for (const byte of part) buf.writeUInt8(byte, offset++);
      }
      return buf;
    }
    const buf = Buffer.allocUnsafe(presentValues.length * 8);
    for (let i = 0; i < presentValues.length; i++) {
      buf.writeDoubleLE(presentValues[i], i * 8);
    }
    return buf;
  }

  // STRING, DATETIME — uint32 length + UTF-8 bytes, no opcode per cell.
  const strBufs = presentValues.map((v) => Buffer.from(typeof v === 'string' ? v : String(v), 'utf8'));
  const total = strBufs.reduce((sum, b) => sum + 4 + b.length, 0);
  const buf = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const strBuf of strBufs) {
    buf.writeUInt32LE(strBuf.length, offset);
    offset += 4;
    strBuf.copy(buf, offset);
    offset += strBuf.length;
  }
  return buf;
}

/**
 * Encodes a table as DXB v3 (column-major, compact).
 *
 * Differences from `encodeTable` (v2): payload organized by column
 * (not by row), no opcode per cell (the type is declared per column),
 * a validity bitmap per column instead of an inline NULL opcode, NUMBER with
 * automatic fallback to VARINT_ZIGZAG when the whole column is made of
 * small safe integers, and bit-packed BOOLEAN.
 *
 * `encodeTable` (v2) is unchanged — this is an additive function.
 *
 * @param {object[]} rows - Array of objects with the same keys
 * @param {object} [opts]
 * @param {boolean} [opts.checksum=true]
 * @param {boolean} [opts.includeSchemaId=true]
 * @returns {Buffer}
 */
function encodeTableV3(rows, opts = {}) {
  const useChecksum = opts.checksum !== false;
  const includeSchemaId = opts.includeSchemaId !== false;

  if (!Array.isArray(rows) || rows.length === 0) {
    throw new TypeError('encodeTableV3: rows must be a non-empty array');
  }

  const columns = Object.keys(rows[0]);
  const colCount = columns.length;
  const rowCount = rows.length;

  if (colCount > 255) {
    throw new RangeError('encodeTableV3: DXB v3 supports up to 255 columns');
  }

  const bitmapLen = Math.ceil(rowCount / 8);

  const colMeta = [];
  const colDataBufs = [];

  for (const name of columns) {
    let typeCode = inferColumnType(rows, name);

    const bitmap = Buffer.alloc(bitmapLen);
    const presentValues = [];
    for (let i = 0; i < rowCount; i++) {
      const v = rows[i][name];
      if (v !== null && v !== undefined) {
        const rowOp = inferOpCode(v);
        if (rowOp !== typeCode) {
          // Plain string and RFC 3339 datetime string share the string wire format.
          if ((typeCode === OP.DATETIME && rowOp === OP.STRING) || (typeCode === OP.STRING && rowOp === OP.DATETIME)) {
            typeCode = OP.STRING;
          } else {
            throw new TypeError(
              `encodeTableV3: column "${name}" mixes incompatible types at row ${i} ` +
              `(expected type 0x${typeCode.toString(16)}, got ${typeof v}); use encodeTable (v2) for mixed columns`
            );
          }
        }
        bitmap[i >> 3] |= (1 << (i & 7));
        presentValues.push(v);
      }
    }

    let encodingMode = ENCODING.RAW;
    if (typeCode === OP.NUMBER && presentValues.length > 0 && presentValues.every(isVarintEligible)) {
      encodingMode = ENCODING.VARINT_ZIGZAG;
    }

    const valueBuf = encodeColumnValues(typeCode, encodingMode, presentValues);
    colMeta.push({ name, typeCode, encodingMode });
    colDataBufs.push(Buffer.concat([bitmap, valueBuf]));
  }

  // ── Columns section: name + typeCode + encodingMode ──
  let colSectionSize = 0;
  for (const { name } of colMeta) {
    colSectionSize += 1 + Buffer.byteLength(name, 'utf8') + 2;
  }
  const colSection = Buffer.allocUnsafe(colSectionSize);
  let colOffset = 0;
  for (const { name, typeCode, encodingMode } of colMeta) {
    const nameByteLen = Buffer.byteLength(name, 'utf8');
    colSection.writeUInt8(nameByteLen, colOffset);
    colOffset += 1;
    colOffset += colSection.write(name, colOffset, 'utf8');
    colSection.writeUInt8(typeCode, colOffset);
    colOffset += 1;
    colSection.writeUInt8(encodingMode, colOffset);
    colOffset += 1;
  }

  const payload = Buffer.concat(colDataBufs);

  // ── TLV: RowCount is mandatory in v3 (the decoder must know in advance
  // how many rows each column has, since there are no ROW_END/END markers). ──
  const tlvEntries = [];
  let flagsBitmask = 0;

  const bPayloadLen = Buffer.allocUnsafe(6);
  bPayloadLen.writeUInt8(TLV_TAGS.PAYLOAD_LEN, 0);
  bPayloadLen.writeUInt8(4, 1);
  bPayloadLen.writeUInt32LE(payload.length, 2);
  tlvEntries.push(bPayloadLen);
  flagsBitmask |= FLAGS.HAS_PAYLOAD_LEN;

  if (includeSchemaId) {
    const bSchemaId = Buffer.allocUnsafe(6);
    bSchemaId.writeUInt8(TLV_TAGS.SCHEMA_ID, 0);
    bSchemaId.writeUInt8(4, 1);
    bSchemaId.writeUInt32LE(schemaId(columns), 2);
    tlvEntries.push(bSchemaId);
    flagsBitmask |= FLAGS.HAS_SCHEMA_ID;
  }

  const bRowCount = Buffer.allocUnsafe(6);
  bRowCount.writeUInt8(TLV_TAGS.ROW_COUNT, 0);
  bRowCount.writeUInt8(4, 1);
  bRowCount.writeUInt32LE(rowCount, 2);
  tlvEntries.push(bRowCount);
  flagsBitmask |= FLAGS.HAS_ROW_COUNT;

  if (useChecksum) {
    const chk = crc32(payload);
    const bChecksum = Buffer.allocUnsafe(6);
    bChecksum.writeUInt8(TLV_TAGS.CHECKSUM, 0);
    bChecksum.writeUInt8(4, 1);
    bChecksum.writeUInt32LE(chk, 2);
    tlvEntries.push(bChecksum);
    flagsBitmask |= FLAGS.HAS_CHECKSUM;
  }

  const tlvBuffer = Buffer.concat(tlvEntries);
  const extLen = tlvBuffer.length;

  if (extLen > 255) {
    throw new RangeError('encodeTableV3: TLV extensions exceed 255 bytes');
  }

  const header = Buffer.allocUnsafe(FAST_HEADER_SIZE);
  MAGIC.copy(header, 0);
  header.writeUInt8((VERSION_V3 << 4) | 0x01, 2); // Version=3, Profile=Table
  header.writeUInt8(flagsBitmask, 3);
  header.writeUInt8(colCount, 4);
  header.writeUInt8(extLen, 5);

  return Buffer.concat([header, tlvBuffer, colSection, payload]);
}

module.exports = { encodeTable, encodeTableV3, crc32, schemaId };
