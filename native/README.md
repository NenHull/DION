# dion-notation-native: DION's Rust accelerator

The Rust code behind the optional `dion-notation-native` package. DION itself is JavaScript (the repository root) and works without it. With the accelerator installed, `dion-notation` reads faster:

- `@Table` with 1,000 rows or more: 1.1x to 2.4x faster than `JSON.parse` (1.8x to 2.7x from a `Buffer`). JavaScript alone is 3.1x to 4.6x slower.
- Structs with a repeated shape: 1.2x to 1.7x faster than `JSON.parse`.

Numbers and method in [`docs/EVIDENCE.md`](../docs/EVIDENCE.md) §4.

```bash
npm install dion-notation dion-notation-native
```

The API does not change: `dion-notation` detects the accelerator (`DION.isNativeAvailable()`) and uses it where it helps. Any Rust error is redone in the JavaScript parser, which is the reference. The nested header and list columns are always read by JavaScript. `DION_DISABLE_NATIVE=1` turns the accelerator off.

## Contents

| Path | What it is | Published to npm |
|---|---|---|
| `index.js` | Loader: finds the binary for this platform | yes |
| `prebuilds/<platform>-<arch>/dion_node.node` | Compiled binary (generated, not in git) | yes |
| `crates/dion-core/` | Rust core: parser, scanner, columnar table, DXB header | no |
| `crates/dion-node/` | N-API bindings | no |
| `scripts/package-native.js` | Copies the Cargo build into `prebuilds/` | no |
| `scripts/verify-package.js` | Builds the tarball and checks what goes to npm | no |
| `tests/` | JS × Rust parity, integration and the table fast path | no |
| `experiments/v8-native-engine/` | Research: a runtime that embeds V8 without N-API | no |

## Build and test

Needs stable Rust and Node 18+. Run these in `native/`:

```bash
npm run build       # cargo build --release, then a copy into prebuilds/
npm run test:rust   # Rust core tests (they read the repository's conformance/)
npm test            # parity with DION in JavaScript
```

`npm test` compares Rust with DION in JavaScript at the repository root, and makes DION load this accelerator through `DION_NATIVE_PATH`. To test against another copy of DION, set `DION_JS_PATH` to its folder.

To use the accelerator from the repository root without installing the package (for benchmarks, for example):

```powershell
$env:DION_NATIVE_PATH = "native"; npm run benchmark:table
```

## Parity with DION

JavaScript is the reference. Whatever this accelerator would not read exactly the same, it hands back to JS with the `DEFER_TO_REFERENCE` error: BOM, `\r` outside `\r\n`, TAB, Unicode space at the ends of a cell, content outside a block, a directive without `]` and a `@Blob` line without `>`. Besides `npm test` here, the native fuzz target calls the binding directly:

```powershell
$env:DION_NATIVE_PATH = "native"; npm run fuzz -- --target native   # at the repository root
```

`DION.parse` does not use the generic parser (`parse_document`), because the JS parser became faster than it. DION uses the typed `@Table` path, the learned shapes (shape cache) and the validator's "valid" answer. The old columnar reader (`parse_table_columnar`, the binding's `parseTableNative`) is no longer called by DION, because it turned invalid values into null.

## CI

[`.github/workflows/native.yml`](../.github/workflows/native.yml) runs on pushes to `main` and on pull requests that touch `native/`, `src/`, `conformance/` or `scripts/fuzz.js`, and can be run by hand:

| Job | What it does |
|---|---|
| `build` | `cargo test` of the core and the N-API binary for linux-x64, linux-arm64, darwin-x64, darwin-arm64 and win32-x64; loads each binary through `index.js` |
| `parity` | `npm test` here, DION's `npm test` with the accelerator and `npm run fuzz -- --target native` (Linux, macOS arm64 and Windows) |
| `package` | Gathers the five binaries into the tarball and checks its contents with `scripts/verify-package.js` |
| `publish` | Manual only (Run workflow with `publish` checked), and only after parity passed |

Publishing needs the `NPM_TOKEN` secret in the `npm-release` environment. To check the package locally: `npm run build`, then `npm run verify:package`. The tarball goes to `dist/`.
