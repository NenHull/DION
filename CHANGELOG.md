# Changelog

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). While the version is `2.0.0-alpha`, the API may change between versions.

## [Unreleased]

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
