'use strict';

/**
 * DXB v2 — Decoder (Fast Header 6b + TLV + v1 Fallback)
 *
 * Decodes DXB buffers into arrays of objects with column names.
 * Includes native support for the 6-byte Fast Header, TLV and v1 compatibility.
 *
 * @see spec/dxb-spec.md
 */

const {
  MAGIC, MAGIC_V1, FAST_HEADER_SIZE, FLAGS, TLV_TAGS, OP, ENCODING,
} = require('./constants');
const { DxbDecodeError, DionLimitError, ERROR_CODES } = require('../core/errors');
const { crc32 } = require('./encoder');
const { parseFastHeader } = require('./header');
const { decodeZigzagVarint } = require('./varint');
const { assertSafeKey } = require('../parser/value-parser');

class BoundedReader {
  constructor(buf) {
    this.buf = buf;
    this.offset = 0;
  }

  ensure(n, context) {
    if (this.offset + n > this.buf.length) {
      throw new DxbDecodeError({
        code: ERROR_CODES.DXB_TRUNCATED,
        message: `DXB truncated while reading ${context} (offset=${this.offset}, needed=${n}, size=${this.buf.length})`,
        offset: this.offset,
      });
    }
  }

  readUInt8() {
    this.ensure(1, 'uint8');
    return this.buf.readUInt8(this.offset++);
  }

  readUInt16LE() {
    this.ensure(2, 'uint16');
    const v = this.buf.readUInt16LE(this.offset);
    this.offset += 2;
    return v;
  }

  readUInt32LE() {
    this.ensure(4, 'uint32');
    const v = this.buf.readUInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  readDoubleLE() {
    this.ensure(8, 'float64');
    const v = this.buf.readDoubleLE(this.offset);
    this.offset += 8;
    return v;
  }

  readBytes(n) {
    this.ensure(n, `${n} bytes`);
    const slice = this.buf.slice(this.offset, this.offset + n);
    this.offset += n;
    return slice;
  }
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** UTF-8 text of [s, e) without creating a Buffer (utf8Slice is what toString uses). */
function utf8(buf, s, e) {
  return typeof buf.utf8Slice === 'function' ? buf.utf8Slice(s, e) : buf.toString('utf8', s, e);
}

// Row builder per set of columns: an object literal with the keys in
// header order, generated once (like the @Table mirror). Names go in
// only as literals (JSON.stringify), never as code.
const BUILDERS_MAX = 256;
const builders = new Map();
let codegenBlocked = false;

function builderFor(columns) {
  const key = JSON.stringify(columns);
  let fn = builders.get(key);
  if (fn !== undefined) return fn;
  fn = null;
  if (!codegenBlocked) {
    const fields = columns.map((name, c) => `${JSON.stringify(name)}: v${c}[i]`).join(', ');
    const locals = columns.map((_, c) => `v${c} = vectors[${c}]`).join(', ');
    try {
      // eslint-disable-next-line no-new-func
      fn = new Function('vectors', 'n', `const ${locals};
const rows = new Array(n);
for (let i = 0; i < n; i++) rows[i] = { ${fields} };
return rows;`);
    } catch {
      codegenBlocked = true; // CSP without 'unsafe-eval': the generic loop is used
    }
  }
  if (builders.size >= BUILDERS_MAX) builders.delete(builders.keys().next().value);
  builders.set(key, fn);
  return fn;
}

/**
 * Rows from the column vectors. With a NULL-typed column (key
 * absent in the present rows) or a forbidden name, the generic loop writes
 * key by key, as before.
 */
function rowsFromColumns(columns, vectors, n, hasNullType) {
  if (columns.length > 0 && !hasNullType && !columns.some((c) => FORBIDDEN.has(c))) {
    const build = builderFor(columns);
    if (build) return build(vectors, n);
  }
  const rows = new Array(n);
  for (let i = 0; i < n; i++) {
    const row = {};
    for (let c = 0; c < columns.length; c++) {
      const v = vectors[c][i];
      if (v !== undefined) row[columns[c]] = v;
    }
    rows[i] = row;
  }
  return rows;
}

/**
 * Decodes a DXB buffer into an array of objects with named fields.
 * @param {Buffer} buffer
 * @param {object} [opts]
 * @param {number} [opts.maxTableRows=100000]
 * @param {number} [opts.maxStringBytes=1048576]
 * @param {boolean} [opts.verifyChecksum=true]
 * @returns {{ columns: string[], rows: object[], meta?: object }}
 */
function decodeTable(buffer, opts = {}) {
  const maxRows = opts.maxTableRows || 100_000;
  const maxString = opts.maxStringBytes || 1_048_576;
  const verifyChecksum = opts.verifyChecksum !== false;

  const r = new BoundedReader(buffer);

  // ── 1. Check the magic ──────────────────────────────────
  r.ensure(2, 'magic');
  const magic2 = buffer.slice(0, 2);

  let colCount = 0;
  let storedChecksum = 0;
  let headerFlags = 0;
  let schemaIdStored = 0;
  let rowCount = 0;
  let payloadLen = 0;
  let isV3 = false;

  if (magic2.equals(MAGIC)) {
    // ── DXB v2/v3 Fast Header (6 bytes) ─────────────────────
    const header = parseFastHeader(buffer);
    colCount = header.colCount;
    storedChecksum = header.checksum || 0;
    headerFlags = header.flags || 0;
    schemaIdStored = header.schemaId || 0;
    rowCount = header.rowCount || 0;
    payloadLen = header.payloadLen || 0;
    r.offset = header.bytesRead;

    if (header.version === 3) {
      isV3 = true;
      if (header.rowCount === undefined || header.rowCount === null) {
        throw new DxbDecodeError({
          code: ERROR_CODES.DXB_TRUNCATED,
          message: 'DXB v3 requires RowCount (TLV 0x03) — mandatory in this version',
          offset: r.offset,
        });
      }
    } else if (header.version !== 2) {
      throw new DxbDecodeError({
        code: ERROR_CODES.DXB_INVALID_MAGIC,
        message: `Unsupported DXB version: ${header.version}`,
        offset: 2,
      });
    }
  } else {
    // ── Try DXB v1 legacy (26-byte header) ─────────────
    r.ensure(4, 'v1 magic');
    const magic4 = buffer.slice(0, 4);

    if (!magic4.equals(MAGIC_V1)) {
      throw new DxbDecodeError({
        code: ERROR_CODES.DXB_INVALID_MAGIC,
        message: `Invalid magic bytes: "${magic2.toString('ascii')}" (expected "DX" or "DXB1")`,
        offset: 0,
      });
    }

    r.ensure(26, 'Legacy Header v1');
    r.offset = 4;
    const versionMajor  = r.readUInt8();  // offset 4
    const versionMinor  = r.readUInt8();  // offset 5
    const flags         = r.readUInt16LE(); // offset 6
    schemaIdStored      = r.readUInt32LE(); // offset 8
    colCount            = r.readUInt16LE(); // offset 12
    rowCount            = r.readUInt32LE(); // offset 14
    payloadLen          = r.readUInt32LE(); // offset 18
    storedChecksum      = r.readUInt32LE(); // offset 22
    headerFlags = flags;
  }

  const columns = [];
  const colTypes = [];
  let rows;
  let payloadStart;

  if (isV3) {
    // ── 2. Read columns (v3: name + typeCode + encodingMode) ──
    const colEncodings = [];
    for (let i = 0; i < colCount; i++) {
      const nameLen = r.readUInt8();
      const nameBuf = r.readBytes(nameLen);
      const colName = nameBuf.toString('utf8');
      const typeCode = r.readUInt8();
      const encodingMode = r.readUInt8();
      if (encodingMode !== ENCODING.RAW && encodingMode !== ENCODING.VARINT_ZIGZAG) {
        throw new DxbDecodeError({
          code: ERROR_CODES.DXB_INVALID_OPCODE,
          message: `Unknown or unsupported encodingMode: 0x${encodingMode.toString(16).padStart(2, '0')}`,
          offset: r.offset - 1,
        });
      }
      assertSafeKey(colName, { offset: r.offset });
      columns.push(colName);
      colTypes.push(typeCode);
      colEncodings.push(encodingMode);
    }

    if (rowCount > maxRows) {
      throw new DionLimitError({
        code: ERROR_CODES.LIMIT_TABLE_ROWS,
        message: `Table exceeds ${maxRows} rows`,
        limit: maxRows,
        actual: rowCount,
      });
    }

    // ── 3. Decode the column-major payload (v3) ──────────
    // Each column becomes a vector (null where the bitmap says absent) and the rows
    // are assembled at the end, all at once (rowsFromColumns). Before, each value was
    // written into its row's object, column by column: objects growing
    // key by key and one Buffer per string (12/05/2026: 2x slower).
    payloadStart = r.offset;
    const vectors = new Array(colCount);
    // NULL-typed column: the present row has no key at all (not null).
    const ABSENT = undefined;

    for (let c = 0; c < colCount; c++) {
      const typeCode = colTypes[c];
      const encodingMode = colEncodings[c];
      const vals = new Array(rowCount);
      vectors[c] = vals;

      const bitmapLen = Math.ceil(rowCount / 8);
      r.ensure(bitmapLen, `${bitmapLen} bytes`);
      const bm = r.offset;
      r.offset += bitmapLen;
      const present = (i) => (buffer[bm + (i >> 3)] >> (i & 7)) & 1;

      if (typeCode === OP.NULL) {
        for (let i = 0; i < rowCount; i++) vals[i] = present(i) ? ABSENT : null;
        continue;
      }

      if (typeCode === OP.BOOLEAN) {
        let count = 0;
        for (let i = 0; i < rowCount; i++) count += present(i);
        const byteLen = Math.ceil(count / 8);
        r.ensure(byteLen, `${byteLen} bytes`);
        const vb = r.offset;
        r.offset += byteLen;
        for (let i = 0, k = 0; i < rowCount; i++) {
          if (present(i)) { vals[i] = ((buffer[vb + (k >> 3)] >> (k & 7)) & 1) === 1; k++; } else vals[i] = null;
        }
        continue;
      }

      if (typeCode === OP.NUMBER) {
        if (encodingMode === ENCODING.VARINT_ZIGZAG) {
          for (let i = 0; i < rowCount; i++) {
            if (!present(i)) { vals[i] = null; continue; }
            let value, bytesRead;
            try {
              ({ value, bytesRead } = decodeZigzagVarint(buffer, r.offset));
            } catch (err) {
              throw new DxbDecodeError({
                code: ERROR_CODES.DXB_TRUNCATED,
                message: `Truncated or invalid DXB varint: ${err.message}`,
                offset: r.offset,
              });
            }
            vals[i] = value;
            r.offset += bytesRead;
          }
        } else {
          for (let i = 0; i < rowCount; i++) vals[i] = present(i) ? r.readDoubleLE() : null;
        }
        continue;
      }

      // STRING, DATETIME: text straight from the buffer, no Buffer per cell.
      for (let i = 0; i < rowCount; i++) {
        if (!present(i)) { vals[i] = null; continue; }
        const len = r.readUInt32LE();
        if (len > maxString) {
          throw new DionLimitError({
            code: ERROR_CODES.LIMIT_STRING_BYTES,
            message: `DXB string exceeds ${maxString} bytes`,
            limit: maxString,
            actual: len,
          });
        }
        r.ensure(len, `${len} bytes`);
        vals[i] = utf8(buffer, r.offset, r.offset + len);
        r.offset += len;
      }
    }

    rows = rowsFromColumns(columns, vectors, rowCount, colTypes.includes(OP.NULL));
  } else {
    // ── 2. Read columns (v1/v2: name + opCode) ─────────────
    for (let i = 0; i < colCount; i++) {
      const nameLen = r.readUInt8();
      const nameBuf = r.readBytes(nameLen);
      const colName = nameBuf.toString('utf8');
      const opCode = r.readUInt8();
      assertSafeKey(colName, { offset: r.offset });
      columns.push(colName);
      colTypes.push(opCode);
    }

    // ── 3. Decode row-major rows (v1/v2) ───────────
    payloadStart = r.offset;
    rows = [];
    let currentRow = {};
    let colIdx = 0;
    let sawEnd = false;

    while (r.offset < buffer.length) {
      const opCode = r.readUInt8();

      if (opCode === OP.END) { sawEnd = true; break; }

      if (opCode === OP.ROW_END) {
        if (colIdx > 0) {
          if (rows.length >= maxRows) {
            throw new DionLimitError({
              code: ERROR_CODES.LIMIT_TABLE_ROWS,
              message: `Table exceeds ${maxRows} rows`,
              limit: maxRows,
              actual: rows.length,
            });
          }
          rows.push(currentRow);
          currentRow = {};
          colIdx = 0;
        }
        continue;
      }

      const colName = columns[colIdx] || `col_${colIdx}`;

      switch (opCode) {
        case OP.NULL: {
          currentRow[colName] = null;
          break;
        }
        case OP.BOOLEAN: {
          currentRow[colName] = r.readUInt8() !== 0;
          break;
        }
        case OP.NUMBER: {
          currentRow[colName] = r.readDoubleLE();
          break;
        }
        case OP.STRING:
        case OP.DATETIME: {
          const len = r.readUInt32LE();
          if (len > maxString) {
            throw new DionLimitError({
              code: ERROR_CODES.LIMIT_STRING_BYTES,
              message: `DXB string exceeds ${maxString} bytes`,
              limit: maxString,
              actual: len,
            });
          }
          const strBuf = r.readBytes(len);
          currentRow[colName] = strBuf.toString('utf8');
          break;
        }
        default: {
          throw new DxbDecodeError({
            code: ERROR_CODES.DXB_INVALID_OPCODE,
            message: `Unknown OpCode: 0x${opCode.toString(16).padStart(2, '0')}`,
            offset: r.offset - 1,
          });
        }
      }

      colIdx++;
    }

    if (!sawEnd || colIdx > 0) {
      throw new DxbDecodeError({
        code: ERROR_CODES.DXB_TRUNCATED,
        message: 'DXB truncated: missing END marker',
        offset: r.offset,
      });
    }
  }

  // ── 4. Check the checksum ──────────────────────────────
  // The flag, not the value: a payload whose CRC32 is 0 is still checked.
  const hasChecksum = (headerFlags & FLAGS.HAS_CHECKSUM) !== 0 || storedChecksum !== 0;
  if (verifyChecksum && hasChecksum) {
    const payloadSlice = buffer.slice(payloadStart);
    const actualChecksum = crc32(payloadSlice);
    if (actualChecksum !== storedChecksum) {
      throw new DxbDecodeError({
        code: ERROR_CODES.DXB_OVERFLOW,
        message: `Invalid DXB checksum: expected 0x${storedChecksum.toString(16)}, got 0x${actualChecksum.toString(16)}`,
        offset: payloadStart,
      });
    }
  }

  return { columns, rows, meta: { schemaIdStored, rowCount } };
}

module.exports = { decodeTable };
