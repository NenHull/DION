# ADR-001: scope of the DXB fast header

Status: Accepted

## Context

The report `DION_Rust_Header_Optimization_Report_v1.md` proposed a generic six-byte header for the configuration, table, streaming and DXB profiles. The implementation already had a six-byte header, but only in DXB v2, with `ColCount` at offset 4.

Turning that byte into `Kind` now would mean moving `ColCount`, adding framing to textual DION and changing a DXB protocol that already works. That is a lot of extra scope, and nothing shows that the text parser would gain from binary framing.

## Decision

The six-byte fast header belongs to DXB v2 only. Textual DION describes itself through directives (`@Struct`, `@Table`, `@Blob` and others) and has no fast header.

The byte at offset 4 stays `ColCount`. The low nibble of `Version/Profile` says which kind of DXB it is; today profile `0x1` is a table. A new DXB profile needs its own version and documentation and cannot redefine existing fields.

## Consequences

- The current DXB v2 encoder and decoder stay compatible.
- Textual DION gets no binary framing until there is a proven use for it.
- A generic `Kind`, metadata and compression stay out of the v2 header. A future DXB version can propose them.
- The specification, the JS reader and the Rust reader must share header fixtures.

## Compatibility

| Format | Current writing | Current reading |
|---|---|---|
| DXB v1 (`DXB1`, 26-byte header) | No | Yes, through the legacy JS decoder |
| DXB v2 (`DX`, 6-byte fast header) | Yes | Yes, JS and the Rust reader |
| Textual DION | Uses no header | JS/Rust textual parser |

## Reassessment

Reopen this decision only if a benchmark shows that a common framing helps more than one DION profile, and there is a versioned plan to migrate the protocol.
