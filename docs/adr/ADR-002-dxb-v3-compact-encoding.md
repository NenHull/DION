# ADR-002: DXB v3, compact columnar encoding

Status: Accepted

## Context

DXB v2 leaves room to be smaller and faster on the table path:

1. Each cell writes a 1-byte opcode even though the column header already declares the column's type once.
2. `NUMBER` always takes 8 bytes (`float64`), even for small integers that would fit in 1 or 2.
3. `NULL` is an inline opcode in each cell. Columnar formats such as Apache Arrow and Parquet use a validity bitmap per column instead.
4. The payload is row-major (`row1_col1, row1_col2, ..., row2_col1, ...`), which rules out per-column tricks. A validity bitmap or varint per column needs the values of one column to sit together (column-major).

None of this touches the 6-byte fast header ([ADR-001](ADR-001-dxb-fast-header-scope.md)). Its `Version` field (high nibble of byte 2) already has room: v2 = `0x2`, v3 = `0x3`. `parse_fast_header` (JS and Rust) does not look at the version, so it needs no change.

## Decision

Add DXB v3, a new payload profile for tables. The fast header and the TLV area stay identical to v2; only the column section and the payload change:

1. Extended column section: each column entry gets an extra `encodingMode` byte (`[nameLen][name][typeCode][encodingMode]`).
2. Column-major payload: for each column, in schema order, the encoder writes a validity bitmap (`ceil(rowCount/8)` bytes, 1 bit per row) followed by the values of the non-null rows only, with no opcode per cell. Because the decoder cannot walk the columns without the row count, `RowCount` (TLV `0x03`) becomes mandatory in v3; in v2 it is optional.
3. No `ROW_END`/`END` markers. `ColCount` and `RowCount` are known up front, so every value's position is fixed.
4. `NUMBER` has two modes: `RAW` (float64, 8 bytes, as in v2) and `VARINT_ZIGZAG` (zigzag + varint, 1 to 5 bytes). The encoder uses `VARINT_ZIGZAG` only when every non-null value in the column is a safe integer with `|value| < 2^31`; a single value outside that range, or a non-integer, makes the whole column `RAW`. The range is conservative on purpose so that encoding with floating-point arithmetic can never lose precision (see `src/dxb/varint.js`). The cost is that integers near the ends of JavaScript's safe range (up to 2^53) are not compressed. Revisit with `BigInt` only if a real use case needs very large integers.
5. Bit-packed `BOOLEAN`: 1 bit per non-null row instead of 1 byte per cell.
6. `STRING`/`DATETIME` keep their value format (`uint32` length + UTF-8 bytes) and only lose the per-cell opcode.
7. Reserved modes, not implemented in this version: `DICTIONARY` (0x02), `RLE` (0x03), `DELTA` (0x04). A v3 decoder that finds one of these codes today must reject it with `DxbDecodeError`; no current encoder produces them. See Phase 3.3 of the roadmap.

DXB v2 is not changed, removed or deprecated. `encodeTable`/`decodeTable` (v2) stay exactly as they are; `encodeTableV3` and v3 decoding inside `decodeTable` are additions.

## Consequences

- Reading: `decodeTable()` now dispatches on `header.version` (2 → the existing v2 payload, 3 → the v3 payload). `parse_fast_header` does not change in JS or Rust.
- The Rust core (`native/crates/dion-core`) still has no full DXB payload decoder; it only reads the fast header. For now DXB v3 exists only in JavaScript, as DXB v2 already did.
- v3 needs new conformance fixtures: roundtrip, validity bitmap, varint fallback and rejection of an unknown `encodingMode`.
- Size and speed gains have to be measured with the existing benchmark (`npm run benchmark:profile-dxb`). This ADR does not promise any.

## Compatibility

| Format | JS encoder | JS decoder | Rust header reader | Rust payload decoder |
|---|---:|---:|---:|---:|
| DXB v1 (`DXB1`, 26-byte header) | No | Yes (legacy) | No | No |
| DXB v2 (`DX`, 6b fast header, row-major) | Yes | Yes | Yes | No |
| DXB v3 (`DX`, 6b fast header, column-major) | Yes | Yes | Yes (generic header, no change) | No |

## Reassessment

Reopen to add `DICTIONARY`/`RLE`/`DELTA` only after this ADR has been validated in production with conformance fixtures and a real benchmark. Widen the `VARINT_ZIGZAG` range to JavaScript's whole safe-integer interval only if a real use case with large integers justifies the extra complexity of `BigInt` arithmetic.
