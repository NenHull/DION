# dion-v8-engine: a DION engine native to V8

**Status: research in progress, new code from scratch.** It reuses no code from `native/crates/dion-core` or `native/crates/dion-node` (N-API). It only reuses DION's **concepts and semantics**, documented in `spec/` at the project root.

---

## 1. The problem

The Rust core (`native/crates/dion-core` + `native/crates/dion-node`) talks to V8 through **N-API**, the stable ABI layer Node.js exposes to native addons. N-API is great for portability: the compiled binary works on any Node version above a baseline, with no recompiling. The catch is that **every JS value it creates goes through a boundary call** (`napi_create_string`, `napi_create_double`, `napi_set_named_property`...). Measured: for small documents with many fields, that per-field cost is the performance floor, and it can't be removed without leaving N-API.

This project tests a different hypothesis: **what if the DION parser built the V8 objects directly, in the same isolate, with no translation layer in between?** That is how `JSON.parse` itself works inside: it is not an addon calling V8, it is code that already speaks V8's native language.

## 2. What "V8 understands DION natively" means here

The options, before picking one:

| Option | What it is | Why not |
|---|---|---|
| Fork V8 (add a `%DionParse` builtin in Torque, like the real `JSON.parse`) | Literally makes DION part of the engine, like JSON | It would need a V8 fork kept in sync with every Node version. Months or years of work, not something this project can maintain. |
| V8 Fast API Calls (`v8-fast-api-calls.h`) | The mechanism V8 itself uses for fast built-ins | **Not usable here**: V8 fast-path functions **cannot allocate objects or strings, or trigger GC**. They only work for primitives and TypedArrays, not for building an arbitrary tree of DION objects. Node's N-API does not support it either, and V8's own header documents the restriction. |
| **Embed V8 directly (chosen)** | A runtime of its own that creates its own `v8::Isolate`, defines `DION.parse` as a native function through `v8::FunctionTemplate` and builds `v8::Object`/`v8::String`/`v8::Number` **directly**, with no N-API and no intermediate serialization | This is what Deno does (through `deno_core`/`rusty_v8`) to expose native APIs to V8. Real, buildable, no fork. |

**The trade-off**: this engine **does not run inside an existing Node.js process** like an ordinary library. `require('dion-notation')` stays the N-API package for anyone who just wants DION in a regular Node app. `dion-v8-engine` is the seed of a **runtime of its own** (the way Deno is its own runtime, not a library inside another one), focused on DION: a small executable that embeds V8 and exposes `DION.parse`/`DION.stringify` as native globals inside its own isolate.

## 3. DION concepts and semantics (taken from `spec/`, not copied from code)

This is what needs implementing. The source of truth stays `spec/` at the project root, not this folder:

- **Data model** (`spec/dion-data-model.md`): Null, Boolean, Number (IEEE-754 float64, no NaN/Infinity/explicit `+`), String (UTF-8, 10 escape sequences), DateTime (RFC 3339, timezone required), Array, Object (the keys `__proto__`/`constructor`/`prototype` are forbidden), Table (fixed schema per row), Blob (multi-line text), and the extended Map/Set types (Set dedups and keeps the first occurrence).
- **Text format** (`spec/dion-text-format.md`): type prefixes (`$ # ? * % &`), `@Struct`/`@Table`/`@Blob`/`@Route`/`@Model` blocks, indentation with spaces only, canonical form.
- **Transport metadata** (`spec/dion-transport.md`): `@Route`/`@Sign`/`@Encrypt`, an optional layer kept apart from the core data model.
- **Binary DXB** (`spec/dxb-spec.md`): v2 (row-major) and v3 (column-major, varint+zigzag, validity bitmap). Out of scope for this engine's first version; the focus is the text parser.

## 4. Planned architecture

```
src/
  main.rs        V8 bootstrap (Platform, Isolate, Context), defines the native globals
  binding.rs     FunctionTemplate for DION.parse/DION.stringify, Rust -> v8::Local<Value> bridge
  scanner.rs     reusing the DESIGN (not the code) of the zero-copy scanner already validated
  value_to_v8.rs DIRECT construction of v8::Object/v8::String/v8::Number/v8::Array from the
                 parser, with no intermediate serialized type
```

The main structural difference from `native/crates/dion-core`: there, the parser produces a `Value<'a>` (a Rust enum) that is LATER converted to JS through N-API (`value_to_js` in `native/crates/dion-node/src/lib.rs`), so two passes and two data models. Here the goal is for the parser to **build `v8::Local<Value>` directly while parsing**, in one pass, with no intermediate `Value<'a>`, closer to V8's own internal parser.

## 5. Current state

- [x] Cargo project created (`Cargo.toml`, `v8` dependency: the `rusty_v8` crate, version `150.4.0`, maintained by the Deno team).
- [x] First build confirmed. It downloads a prebuilt static libv8, about 1 min 50 s the first time; `target/` reaches about 850 MB, which is why it is in `.gitignore`.
- [x] Minimal isolate running, with `DION.parse` registered as a global (`src/binding.rs::install_dion_global`).
- [x] A simple `@Struct` parser (`$`/`#`/`?`) that builds the `v8::Object` directly, in one pass, with no intermediate `Value` (`src/parser.rs`). **The proof of concept works end to end**: `cargo run` runs a V8 script that calls `DION.parse(...)`, gets a native `v8::Object`, runs `JSON.stringify` on it (so it is a real V8 object, like any other) and checks the expected result with `assert_eq!`.
- [ ] Full grammar: `@Table`/`@Blob`/nesting (`+name:`)/DateTime/Map/Set/`@Route`/`@Sign`/`@Encrypt`.
- [ ] `DION.stringify` (V8 Object -> canonical DION text). Only `parse` exists so far.
- [ ] A fair benchmark against the current N-API path (`native/crates/dion-node`), on the same loads as the main project's `benchmark/`. Not comparable yet (the parser is too small), but it is the next step once the grammar covers `@Table`.
- [ ] Decide and document the real distribution API. Today this is a standalone binary (`cargo run` prints and exits); it could become a CLI (`dion-v8-engine run script.js`), a REPL or an embedded server.

## 5.1 What the measurement showed

The hypothesis behind this engine was that the N-API boundary was the performance floor. Measuring it showed that the floor was crossing the boundary **once per value**, not N-API itself. With columns crossing in batches, the regular N-API package already reads `@Table` about 2x faster than `JSON.parse`, and building the objects costs only about 6% of the total. For tables, this engine has nothing to gain. It stays as an experiment for **small, nested documents**, which have no columnar form. Update: for structs with a **repeated shape**, the shape cache also beat `JSON.parse` without embedding V8. What is left for this engine is shapes that never repeat.

## 6. How to run

```bash
cd native/experiments/v8-native-engine
cargo run
```

The first run fetches the static `libv8` (it can take 1 to 2 minutes); later runs are almost instant.

## 7. Known risks

1. **It is not an ordinary npm library**, it is a runtime. If the goal is for everyone on Node to keep using `require('dion-notation')`, this engine does not replace the N-API package. It is an alternative for running DION as a dedicated service (a "dion-server"), not as a dependency of any Node app.
2. **No stable ABI.** Unlike N-API, direct V8 code breaks between V8/Node versions and has to be rebuilt for each one. `deno_core`/Deno accept the same cost.
3. **`rusty_v8` brings a heavy prebuilt libv8**: a slower first build and a bigger binary.
4. No performance promises yet: measure only once something works.
