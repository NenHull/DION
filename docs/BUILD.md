# Build process

How DION is built, tested and packaged. The CI workflow, [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), is what actually runs, so it wins over this page if the two disagree; the scripts are in `package.json`.

## 1. Concept

DION is plain JavaScript: the `dion-notation` package has no Rust, no binary and no compile step. The Rust accelerator lives in `native/`, with its own `package.json`, and is published as the optional package `dion-notation-native`:

```
┌───────────────────────────────┐
│  dion-notation (this project) │  src/{lexer,parser,stringify,core,
│  JavaScript only, no build    │  dxb,security,schema,conversion,
│  no binary in the package     │  transport,cli}, src/index.js
└──────────────┬────────────────┘
               │ src/native.js: DION_NATIVE_PATH or
               │ require('dion-notation-native'); absent → JS only, no error
┌──────────────▼────────────────┐
│  dion-notation-native         │  native/: crates/dion-core,
│  optional accelerator (Rust)  │  crates/dion-node, index.js, prebuilds/
└───────────────────────────────┘
```

DION works without the accelerator. When it is installed, `@Table` and structs with a repeated shape read faster, and if the Rust side fails on an input the JS parser, which is the reference, reads it again. The nested header and list columns are always read by JS.

- To use the published accelerator: `npm install dion-notation@next dion-notation-native@next` (while the versions are previews).
- To use one you built locally without installing it, set `DION_NATIVE_PATH=native` (handy for benchmarks).
- `DION_DISABLE_NATIVE=1` turns the accelerator off even when it is present.

## 2. Local build

```bash
npm install                # devDependencies only: benchmarks and the LLM token/accuracy scripts
npm run build:browser      # regenerates browser/dion.browser.mjs and browser/dion.core.mjs (versioned; a test checks they are up to date)
```

That is all for DION. The accelerator is built in `native/` with `npm run build` (needs Rust; see [`native/README.md`](../native/README.md)).

## 3. Scripts (`package.json`)

| Script | Effect |
|---|---|
| `build:browser` | Generates the portable ESM bundle in `browser/` |
| `verify:package` | `scripts/verify-package.js`: packs into `dist/`, checks that the package has no tests, Rust or binaries, installs it in a temporary folder (no network) and tests the API, ESM, browser bundle and CLI |
| `validate` / `format` | Shortcuts for the CLI (`src/cli/index.js`) |

## 4. Tests

| Script | Coverage |
|---|---|
| `npm test` | The DION suite (`tests/`). With an accelerator present (installed or through `DION_NATIVE_PATH`), some tests also compare against the Rust result |
| `npm run test:js` | The same suite with `DION_DISABLE_NATIVE=1`, so DION is tested without Rust even when the accelerator is installed |
| `npm run test:conformance` | Only the `conformance/` fixtures |

JS × Rust parity and the Rust core tests run in `native/` (`npm test` and `npm run test:rust` there); `cargo test` reads the `conformance/` fixtures at the repository root. The `native.yml` workflow runs them on every change to `native/`, `src/` or `conformance/`.

## 5. CI (`.github/workflows/ci.yml`)

Runs on `ubuntu-latest` and `windows-latest` × Node 18/20/22, and on `macos-15-intel` with Node 22:

1. `npm ci` (dependencies locked by `package-lock.json`)
2. `npm test`
3. `npm run verify:package` (tarball installed and tested)
4. `tsc -p types/tsconfig.json` (Ubuntu, Node 22)
5. `npm run fuzz -- --n 30000` (Ubuntu, Node 22)
6. `npm run benchmark:gate` (informational; it never fails the build, see `scripts/check-benchmark.js`)

A second job (`package`) builds and verifies the tarball (`dist/`). A third (`publish`) runs only when triggered by hand (`workflow_dispatch`, `publish: true`) and publishes to npm with `NPM_TOKEN`, a GitHub secret that is never written in the code. No step needs Rust.

## 6. What goes in the npm package (`package.json` → `files`)

```
src/, browser/, types/*.d.ts, spec/, docs/, conformance/, examples/, README.md, CHANGELOG.md, LICENSE
```

Only JavaScript ships. `tests/`, `benchmark/` and `scripts/` are left out, and `verify:package` refuses any `.node` file.

## 7. Release checklist

1. `npm ci`
2. `npm test && npm run test:js`
3. `npm run verify:package`
4. Move the "Unreleased" section of [`CHANGELOG.md`](../CHANGELOG.md) to the new version and update `version` in `package.json`
5. Trigger the workflow with `publish: true` (needs the `NPM_TOKEN` secret and the `npm-release` environment)

The accelerator has its own release cycle (the `native.yml` workflow, run manually with `publish`), and DION does not wait for it.

## 8. See also

- [`docs/STATUS.md`](STATUS.md): what works and what is missing
- [`.github/workflows/ci.yml`](../.github/workflows/ci.yml): the pipeline itself
