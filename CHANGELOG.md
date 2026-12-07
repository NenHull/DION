# Changelog

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). While the version is `2.0.0-alpha`, the API may change between versions.

## [Unreleased]

## [2.0.0-alpha.2] and [native 2.0.0-alpha.3]

### Changed
- `mode` accepts only `'strict'`. `'compatible'` and `'lossless'` did nothing and turned off every fast path; they are now a `TypeError`. The unused stringify options `canonical` and `emitCloseMarker` are gone (use `profile`).
- Numbers accept only the decimal form of the spec: `0x10`, `0b10`, `0o10`, `.5` and `5.` are `INVALID_NUMBER`, in JavaScript and in Rust.
- The Express middleware goes through `parseDocument`, so it uses the shape cache and the accelerator.
- `dion inspect` reports `hasNonce` and `hasSchema`.
- `createReplayGuard` refuses `maxEntries: 0`, and when its cache is full of ids still inside the window it refuses the new document (`NONCE_REPLAYED`) instead of dropping an id that could then be replayed.
- `limits` with `undefined` keeps the default; `NaN`, a negative number or a non-number is a `TypeError`.

### Fixed
- `HMACVerifier.verify` (Node) accepted a valid hash followed by extra characters; it now rejects them, like the Web Crypto version.
- `@Stream` with a single column emits its rows, and another directive ends the stream.
- The DXB decoder rejects the column names `__proto__`, `constructor` and `prototype`, and checks a checksum whose value is 0.
- `stringify` could be made to write extra lines and directives: through a string that looked like a date (it was written unescaped), a table column or nested header name with `|` or a line break, a block name with `]`, or `@Sign`/`@Encrypt`/`@Nonce` values. Dates now need the full RFC 3339 form and those names are checked.
- `limits.maxDepth` is enforced (it was never checked), a nested object counts toward `maxFields`, and `maxBlobBytes` counts the line breaks between lines.
- Replay: the same document was accepted again at the exact end of its window, and an instant ahead of the clock kept expired ids in the cache.
- The shape cache renamed keys containing `$args` or `$v(0)` from the third read of the same shape on.
- The Express middleware called `next()` inside its own `try`, so an error from the route was answered as a parse error.
- Two top-level values that are not objects each became a `@Struct[data]` and only the last one was read back; they now share one block.
- A `Map` was written as an empty object.
- `stringify` refuses `NaN` and `Infinity` (it wrote them, and the parser refused the result), writes a top-level `Set` into `@Struct[data]` instead of an empty block, sorts `%` maps with `propertyOrder: 'sorted'` and keeps trailing spaces on the last line of a `@Blob`.
- `@Table[`, `@Stream[` and `@Sign[` without `]` are a syntax error (`@Sign` was read with a wrong algorithm).
- `DION.llmGuide` described `&` as base64 bytes; it is a set. `llmGuide` is now a named ESM export.
- The table mirror keeps row and columnar readers in separate caches.
- `DION.llmGuide` documented `&` as base64 bytes instead of a set, and `llmGuide` was missing from the named ESM exports (`src/index.mjs`).
- Separated the row and columnar reader caches in `src/table-mirror.js` (removing the raw NUL byte key prefix).
- Unclosed `[` in `@Sign`, `@Table` and `@Stream` directives now raises `UNEXPECTED_DIRECTIVE`, and `DION.parseTable` raises `INVALID_LIST_ROW` on invalid table lines (matching `DION.parse`).
- `DION.stringify` now refuses non-finite numbers (`NaN`, `Infinity`, `-Infinity`), keeps top-level `Set` values instead of writing an empty struct, sorts keys inside compact `%` maps when `propertyOrder: 'sorted'`, and preserves trailing spaces on the last line of a `@Blob`.
- The Express middleware now matches only the exact `application/dion` media type (ignoring subtypes like `application/dion+dxb`).
- `DION.toGBNF` now excludes `\t` alongside spaces in text, table-cell, list-item and map-key rules.
- `encodeTableV3` now refuses mixed-type columns with a `TypeError`, and `decodeTable` rejects truncated DXB v1/v2 streams missing `OP.END`.
- `dion-notation/core` and `dion-notation/browser` now support `{ columnar: 'typed' }` in `parseTable`.
- Rust accelerator: bounded recursion depth (`LIMIT_DEPTH`) in `dion-core` parser, per-column OS-seeded `FxHasher` in `typed_table`, and buffer-overlap check in `dion-node`'s `match_shapes`.

## [native 2.0.0-alpha.2]

### Fixed
- A panic in the Rust code no longer ends the Node process. The JavaScript parser reads the document instead.

## [2.0.0-alpha.1]

First preview of DION 2, published as `dion-notation` and `dion-notation-native`.

### Added
- Parser, writer (`stringify`, `format`) and validator in plain JavaScript, with no dependencies. Runs on Node 18+, browsers, Deno and Bun.
- Blocks `@Struct`, `@Table`, `@Blob`, `@Stream`, `@Model` and `@Route`, typed lists, nested table headers and list columns.
- `llm` profile for prompts and `DION.llmGuide`, a short syntax guide built from the document.
- Streaming parser for Node streams and Web Streams.
- HMAC signatures, `@Nonce` against replay and `@Schema` fingerprints.
- `@Model` tools: object validation, TypeScript and JSON Schema output, and a GBNF grammar for constrained generation.
- `dion` CLI: `parse`, `format`, `validate`, `convert` and `inspect`.
- TypeScript types.
- DXB binary tables (experimental).
- Optional Rust accelerator, `dion-notation-native`, for large tables and repeated structs. Everything works without it.
