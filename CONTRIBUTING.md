# Contributing

Bug reports, documents that DION reads wrongly and pull requests are welcome. For a larger change, open an issue first so we can agree on the approach.

## Setup

```bash
git clone https://github.com/NenHull/DION.git
cd DION
npm ci
npm test
```

DION is plain JavaScript and needs Node 18 or later. The JS parser is the reference: when the specification, the JS parser and the Rust accelerator disagree, the specification and the JS parser decide.

## Before opening a pull request

- `npm test` passes.
- A parser change comes with a test, and, when it changes what a document means, a case in `conformance/`.
- `npm run fuzz -- --n 30000` finds no divergence.
- A change users will notice has an entry in the `[Unreleased]` section of `CHANGELOG.md`.

## Rust accelerator

The code is in `native/` and needs a stable Rust toolchain. See [docs/BUILD.md](docs/BUILD.md).

```bash
cd native
npm run test:rust
npm run build
npm test
```

From the repository root, `DION_NATIVE_PATH=native npm test` runs the whole suite through the accelerator, and `DION_NATIVE_PATH=native node scripts/fuzz.js --target native --n 30000` compares it with the JS parser.

## Licence

Contributions are accepted under the project's [MIT licence](LICENSE).
