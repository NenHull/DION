# DXB binary encoding v2: specification

> Status: [EXPERIMENTAL / OPTIMIZED]
> DXB v2 introduces the 6-byte Fast Header with an optional area of TLV (Type-Length-Value) extensions.

---

## 1. Scope

DXB v2 encodes DION tables (`@Table`) and very high-density tabular data. The Fast Header is framing exclusive to binary DXB; textual DION documents neither have nor consume this header.

---

## 2. File structure

```
[FastHeader (6b)][TLV Extensions (ExtLen bytes)][Column Names][Payload][END]
```

---

## 3. Base fast header (6 bytes)

| Offset | Size    | Type   | Field           | Description                                       |
|--------|---------|--------|-----------------|---------------------------------------------------|
| 0      | 2       | ASCII  | Magic           | `DX` (`0x44`, `0x58`)                             |
| 2      | 1       | uint8  | Version/Profile | 4-bit Version (`0x2`) \| 4-bit Profile (`0x1` Table) |
| 3      | 1       | uint8  | Flags           | Bitmask of present extensions and features        |
| 4      | 1       | uint8  | ColCount        | Number of columns (1..255)                        |
| 5      | 1       | uint8  | ExtLen          | Size in bytes of the TLV extension area (0..255)  |

The `ColCount` field is deliberate: it is not a generic `Kind` field. The low nibble of `Version/Profile` identifies the DXB profile; in the current v2, `0x1` is a table. The decision and the compatibility history are in `docs/adr/ADR-001-dxb-fast-header-scope.md`.

### 3.1. Flags bitmask

- `0x01`: Contains `PayloadLen` (TLV Tag 0x01)
- `0x02`: Contains `SchemaID` (TLV Tag 0x02)
- `0x04`: Contains `RowCount` (TLV Tag 0x03)
- `0x08`: Contains a CRC32 `Checksum` (TLV Tag 0x04)

---

## 4. Optional extension area (TLV)

If `ExtLen > 0`, the first `ExtLen` bytes right after the Fast Header hold entries in the format:

```
[uint8: tag][uint8: length][bytes: value]
```

| Tag    | Name        | Size    | Description                                |
|--------|-------------|---------|--------------------------------------------|
| `0x01` | PayloadLen  | 4 bytes | `uint32` LE: payload size in bytes        |
| `0x02` | SchemaID    | 4 bytes | `uint32` LE: CRC32 of the column names    |
| `0x03` | RowCount    | 4 bytes | `uint32` LE: total rows                   |
| `0x04` | Checksum    | 4 bytes | `uint32` LE: CRC32 of the payload         |

The decoder must ignore unknown tags and TLVs of a size not yet supported, as long as they stay within the bounds of the `ExtLen` area. The v2 encoder only writes the four tags listed, with a size of four bytes.

---

## 5. Column names

Right after the TLV extension area, for each column (repeated `ColCount` times):

```
[uint8: name_length][bytes: name_in_utf8][uint8: dion_type]
```

| DION type | Code   |
|-----------|--------|
| String    | `0x01` |
| Number    | `0x02` |
| Boolean   | `0x03` |
| Null      | `0x04` |
| DateTime  | `0x05` |

---

## 6. Payload opcodes

| OpCode | Type    | Payload                              |
|--------|---------|--------------------------------------|
| `0x01` | STRING  | `uint32` length + UTF-8 bytes        |
| `0x02` | NUMBER  | 8 bytes float64 LE                   |
| `0x03` | BOOLEAN | 1 byte (`0x00` = false, `0x01` = true)|
| `0x04` | NULL    | no payload                           |
| `0x05` | DATETIME| `uint32` length + RFC 3339 UTF-8 bytes|
| `0xFE` | ROW_END | no payload; marks the end of a row  |
| `0xFF` | END     | no payload; marks the end of the block |

---

## 7. Mandatory bounds checking

The decoder must validate before reading:

1. Correct magic bytes (`DX`)
2. `offset + 6 + ExtLen <= buffer.length` before reading columns
3. String length <= the configured `maxStringBytes`
4. Row count <= the configured `maxTableRows`
5. A recognized OpCode; an unknown one -> `DxbDecodeError`

## 8. Compatibility (v2)

| Format | JS encoder | JS decoder | Rust header reader |
|---|---:|---:|---:|
| DXB v1 (`DXB1`, 26-byte header) | No | Yes | No |
| DXB v2 (`DX`, 6-byte header + TLV) | Yes | Yes | Yes |

The header fixtures in `conformance/dxb/headers/` are the shared test source for the JavaScript reader and the Rust reader.

---

# DXB v3: compact columnar encoding

> Status: [EXPERIMENTAL]. See [`docs/adr/ADR-002-dxb-v3-compact-encoding.md`](../docs/adr/ADR-002-dxb-v3-compact-encoding.md) for the full rationale. This section is additive: DXB v2 (sections 1-8 above) remains valid and unchanged.

## 9. Scope and differences from v2

DXB v3 reuses the same 6-byte Fast Header and the same TLV area as v2 (sections 3-4 above), changing only `Version` (high nibble of byte 2) to `0x3`. The differences are in the column section and the payload:

- Column-major payload (per column) instead of row-major (per row).
- No per-cell opcode: the type is declared once per column.
- A validity bitmap per column instead of an inline `NULL` opcode.
- `NUMBER` can use `VARINT_ZIGZAG` (compact) instead of always `RAW` (fixed float64).
- Bit-packed `BOOLEAN` (1 bit per row) instead of 1 byte per cell.
- `RowCount` (TLV `0x03`) is mandatory in v3 (optional in v2), because the decoder needs it to walk the columns without end-of-row markers.
- No `ROW_END`/`END` markers in the payload (they are unnecessary, since `ColCount`/`RowCount` already delimit everything).

## 10. Column section (v3)

Repeated `ColCount` times:

```
[uint8: name_length][bytes: name_utf8][uint8: typeCode][uint8: encodingMode]
```

`typeCode` uses the same codes as section 5 (`STRING=0x01, NUMBER=0x02, BOOLEAN=0x03, NULL=0x04, DATETIME=0x05`).

| encodingMode | Name | Valid for | Description |
|---|---|---|---|
| `0x00` | RAW | all types | The same value encoding as v2, without a per-cell opcode |
| `0x01` | VARINT_ZIGZAG | `NUMBER` only | Zigzag + varint (see §12); only used when all of the column's non-null values are safe integers with `\|value\| < 2^31` |
| `0x02` | DICTIONARY | *reserved* | Not implemented in this version; the decoder must reject it |
| `0x03` | RLE | *reserved* | Not implemented in this version; the decoder must reject it |
| `0x04` | DELTA | *reserved* | Not implemented in this version; the decoder must reject it |

## 11. Payload (v3): column-major

For each column, in schema order:

```
[validity bitmap: ceil(rowCount / 8) bytes]  — bit i = 1 means row i is non-null
[values of the rows with bit=1, in order, without a per-cell opcode]
```

Value encoding by `(typeCode, encodingMode)`:

| typeCode | encodingMode | Encoding per present value |
|---|---|---|
| STRING, DATETIME | RAW | `uint32` LE length + UTF-8 bytes (same as v2, without an opcode) |
| NUMBER | RAW | 8 bytes float64 LE (same as v2, without an opcode) |
| NUMBER | VARINT_ZIGZAG | zigzag(i64) encoded as a varint (§12) |
| BOOLEAN | RAW | bit-packed: 1 bit per present value, `ceil(presentCount / 8)` bytes in total for the column |
| NULL | RAW | no value: an all-zero bitmap |

There is no `END` or `ROW_END` in the v3 payload, the end is determined by the known `ColCount` × (bitmap + values).

## 12. Varint + ZigZag

Variable-length integer encoding (inspired by Protocol Buffers), used only when `encodingMode = VARINT_ZIGZAG`:

ZigZag (maps a signed integer to a non-negative one, through arithmetic, not bit shifts, to avoid 32-bit truncation in JavaScript):

```
zigzag(n) = n >= 0 ? n * 2 : (-n * 2 - 1)
unzigzag(z) = z % 2 === 0 ? z / 2 : -(z + 1) / 2
```

Varint: 7 data bits per byte, little-endian across groups, the high bit (`0x80`) signals continuation:

```
while value >= 0x80:
  emit (value & 0x7F) | 0x80
  value = value >>> 7   (integer division by 128, without a 32-bit shift for values > 2^31)
emit value & 0x7F
```

Reference implementation: `src/dxb/varint.js`.

## 13. Additional bounds checking (v3)

Besides the checks in section 7 (which also apply to v3):

1. An unknown `encodingMode` (`0x02`-`0x04` reserved, or any value `>= 0x05`) → `DxbDecodeError`.
2. `RowCount` missing from the TLV → `DxbDecodeError` (mandatory in v3).
3. The size of each column's validity bitmap and value section must respect `offset + N <= buffer.length` before reading.
4. `VARINT_ZIGZAG` with a continuation byte beyond the reasonable limit (>5 bytes, enough for the `\|value\| < 2^31` range after zigzag) → `DxbDecodeError`.

## 14. Compatibility (v3)

| Format | JS encoder | JS decoder | Rust header reader | Rust payload decoder |
|---|---:|---:|---:|---:|
| DXB v3 (`DX`, 6b fast header, column-major) | Yes | Yes | Yes (generic header, no change) | No |
