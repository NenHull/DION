# Status

`dion-notation@2.0.0-alpha.2` and `dion-notation-native@2.0.0-alpha.3` are on npm as previews: `npm install dion-notation@next`.

## What works

| Part | State |
|---|---|
| Parser and `stringify` (JavaScript) | Stable. Conformance tests, fuzz against the reference parser and a `stringify` round trip |
| `llm` profile and `DION.llmGuide` | Done. See [`LLM_TOKENS.md`](LLM_TOKENS.md) |
| `@Model` | Run-time validation (`validateModel`) and TypeScript, JSON Schema and GBNF generation |
| Security | HMAC over the canonical form (Node and Web Crypto), `@Nonce` against replay, `@Schema` fingerprints, parse limits, protection against prototype pollution |
| Express middleware and CLI | Done and tested |
| Portable build | ESM for Node, the browser and edge runtimes, with no dependencies. Tested in Node and Chromium, not yet in Deno or Bun |
| Streaming (`@Stream`) | JavaScript only (node:stream and Web Streams) |
| TypeScript types | `types/*.d.ts`, checked against what the API exports |
| Rust accelerator (`native/`) | Optional. Its results match JavaScript's (tests and fuzz); anything it can't read exactly like JavaScript goes back to the JavaScript parser |
| DXB binary | Experimental, tables only |
| VS Code extension | Syntax highlighting only, not published |
| Embedded V8 engine | Proof of concept, see its README in `native/experiments/` |

## Known limits

- A list that mixes objects with other values (`[{ a: 1 }, 2]`), a `Set` of objects, lists of lists and mixed lists (`[1, "a"]`) can't be written. `stringify` refuses them with an error that says why.
- A Set (`&`) that was read comes back from `stringify` as `$`, because the parser returns a plain array.
- `stringify` refuses inline arrays with a single empty item or items with spaces at the ends.
- Writing is 1.4x to 2.6x slower than `JSON.stringify`.

## Missing

- A stable (non-preview) release on npm.
- LLM accuracy on a larger sample and with other models.
- Maybe: a WebAssembly build, and streaming and DXB in Rust.

## Folders

```
src/                → the library (lexer, parser, stringify, dxb, security, schema, transport, cli)
spec/               → the specification (data model, text format, transport, DXB, EBNF)
conformance/        → conformance fixtures, also used by the Rust tests
tests/              → tests (node --test), with and without the accelerator
benchmark/          → benchmarks
scripts/            → package check, JS-only tests, browser bundle, charts
examples/           → sample documents
browser/            → portable ESM bundle (npm run build:browser)
editors/vscode/     → VS Code extension
native/             → optional Rust accelerator
docs/               → documentation and ADRs
```
