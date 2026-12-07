<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/NenHull/DION/main/docs/img/logo/dion-logo-dark.svg">
    <img src="https://raw.githubusercontent.com/NenHull/DION/main/docs/img/logo/dion-logo.svg" alt="DION" width="320">
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dion-notation"><img src="https://img.shields.io/npm/v/dion-notation/next?label=npm%40next" alt="npm version"></a>
  <a href="https://github.com/NenHull/DION/actions/workflows/ci.yml"><img src="https://github.com/NenHull/DION/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/NenHull/DION" alt="MIT license"></a>
  <a href="https://nenhull.github.io/DION/playground.html"><img src="https://img.shields.io/badge/try%20it-playground-blue" alt="Playground"></a>
</p>

# DION (Data I/O Notation) v2

DION is a typed text format for data, configuration and requests, with an API that works like `JSON`'s.

I built it for two reasons. I wanted to spend fewer tokens when I send data to a language model, and I didn't want to pay for that with speed: reading DION had to be about as fast as `JSON.parse`. TOON already existed, and I knew it, but I wanted to see if I could go a bit further. On the data I measured, DION uses fewer tokens than TOON and reads faster, and it keeps the types.

Besides the JSON types, DION has DateTime, Map, Set, Table and Blob, and a document can carry transport metadata such as a route or a signature. Because the data model is different, DION can't take JSON's place unchanged. `dion convert` and [`src/conversion/json.js`](src/conversion/json.js) (`fromJSON` / `toJSON`) convert between the two and document what gets lost.

- **Fewer LLM tokens (`o200k_base`):** 67%–72% of compact JSON on tables, and **67%** on nested orders with a customer and items (vs **103%** for TOON), with a dynamic syntax guide (`DION.llmGuide`) of 25–54 tokens.
- **Fast parsing:** ~1.0x–1.1x `JSON.parse` on `@Table` in plain JavaScript with zero dependencies (3x–12x faster than YAML and TOON in [`docs/EVIDENCE.md`](docs/EVIDENCE.md) §8), and up to **2.4x faster than `JSON.parse`** with the optional Rust accelerator.
- **Constrained generation for local LLMs:** `DION.toGBNF` compiles a `@Model` into a GBNF grammar for llama.cpp/vLLM/SGLang (**20/20** valid outputs on Qwen2.5 1.5B vs **0/20** with a prompt guide alone).

## Installation

```bash
npm install dion-notation@next
```

The current version, `2.0.0-alpha.2`, is a preview published under the `next` tag. It is plain JavaScript with no dependencies. The optional Rust accelerator, `dion-notation-native`, reads large tables and repeated structs faster (`npm install dion-notation@next dion-notation-native@next`); its code is in [`native/`](native/). Everything works without it.

## Quick start

If this is your first look at the format, [DION in 5 minutes](docs/DION_IN_5_MINUTES.md) covers all of it with examples.

```javascript
const DION = require('dion-notation');

// Parses a .dion text — returns DionDocument { metadata, data }
const doc = DION.parseDocument(`
@Struct[user]
  $name = Maria Silva
  #age = 28
  ?active = 1
  *created = 2026-07-29T23:42:00-03:00
  %permissions = admin:rw, editor:r
  &tags = [premium, beta, premium]
`);

console.log(doc.data.user);
// { name: 'Maria Silva', age: 28, active: true, created: '2026-07-29T23:42:00-03:00', ... }

// Serializes back to .dion (canonical form)
const text = DION.stringify(doc);

// Data only (without transport metadata)
const data = DION.parseValue(text);
```

## Supported types

| Symbol | Type     | Example                              |
|---------|----------|--------------------------------------|
| `$`     | String   | `$name = Maria Silva`                |
| `#`     | Number   | `#price = 150.50`                    |
| `?`     | Boolean  | `?active = 1` (1=true, 0=false)      |
| `*`     | DateTime | `*created = 2026-07-29T23:42:00-03:00`|
| `%`     | Map      | `%roles = admin:rw, user:r`          |
| `&`     | Set      | `&tags = [a, b, a]` → `[a, b]`       |
| `~`     | Null     | `$nickname = ~`                      |
| `[]`    | Array    | `$items = [a, b, c]`                 |

## Blocks

### @Struct (typed object)

```dion
@Struct[config]
  $host = localhost
  #port = 5432
  ?ssl = 1
  +pool:
    #min = 2
    #max = 10
  +replicas[] $host | #weight
    db-1 | 2
    db-2 | 1
```

`+name:` opens an object whose fields are indented below it; an empty object is `+name:` followed by `--`. `+name[]` with columns opens a list of records, one per line. When the items have objects or lists inside, write `+name:` and then one `- $field = value` item per object, with the item's other fields lined up under the first. `@POST /api/v1/orders` is a shortcut for `@Route[api]` with `$method` and `$endpoint`.

### @Table (tabular data)

```dion
@Table[products] $name | #price | ?available
Notebook Pro | 4500.00 | 1
Gaming Mouse | 299.99  | 0
```

### @Blob (multi-line text)

```dion
@Blob[description]
> First line.
> Second line.
```

## API

```javascript
const DION = require('dion-notation');

// Parse
const doc   = DION.parse(text);           // same as parseDocument
const doc   = DION.parseDocument(text);   // returns { metadata, data }
const data  = DION.parseValue(text);      // returns only data

// Stringify
const text  = DION.stringify(doc);        // canonical form

// Utilities
const clean = DION.format(text);          // canonical reformat

// Parse options
DION.parseDocument(text, {
  mode: 'strict',   // the only mode
  limits: {
    maxDocumentBytes: 10 * 1024 * 1024,
    maxDepth: 64,
    maxTableRows: 100_000,
  }
});

// Input: string, Buffer, Uint8Array or ArrayBuffer (UTF-8)
DION.parseDocument(new TextEncoder().encode(text));
```

### ESM, browser, Deno, Bun and edge

```javascript
import DION, { parseDocument, stringify } from 'dion-notation'; // Node (ESM)
import DION from 'dion-notation/browser';                        // portable, no Node
import { parse, stringify } from 'dion-notation/core';          // only reads and writes text, smaller
```

The portable entry (`browser/dion.browser.mjs`) is an ESM module with no dependencies, and bundlers pick it through the `browser` condition. It has parse, stringify, `validate`, `validateModel`, `createWebStreamParser` and `signHMAC`/`verifyHMAC`. The native addon, DXB, `createStreamParser` (node:stream), `HMACVerifier`, the Express middleware and the CLI need Node.

The core entry (`dion-notation/core`) only has `parse`, `parseDocument`, `parseValue`, `parseTable`, `stringify`, `format`, `validate` and the error classes. Gzipped, the core is 26.8 KB and the full portable entry 36.2 KB (`npm run measure:bundle`).

```javascript
// Streaming with Web Streams (also in Node 18+)
const rows = response.body.pipeThrough(DION.createWebStreamParser());
for await (const { stream, data } of rows) console.log(stream, data);
```

### TypeScript

The package ships its types (`types/*.d.ts`) for `require` and `import`, in Node and in the browser:

```typescript
import DION, { parse, DionSyntaxError, type DionDocument } from 'dion-notation';

interface User { id: number; name: string }
const doc: DionDocument<{ users: User[] }> = parse('@Table[users] #id | $name\n1 | Ana\n');
try { parse(text); } catch (e) { if (e instanceof DionSyntaxError) console.log(e.code, e.line); }
```

`parse<T>` doesn't check the shape at run time. Use a `@Model` with `validateModel` for that.

## CLI

```bash
dion parse    file.dion                 # Parse → JSON
dion format   file.dion                 # Canonical reformat
dion validate file.dion                 # Validates (exit 0 = ok)
dion convert  file.json --to dion       # Converts JSON → DION
dion convert  file.dion --to json       # Converts DION → JSON
dion convert  schema.dion --to ts       # TypeScript interfaces of the @Model blocks
dion convert  schema.dion --to json-schema  # JSON Schema of the @Model blocks
dion inspect  file.dion                 # Inspects the structure
```

## Code generation (@Model)

A model field has a type and a name (`[]` marks a list) and no value. See the [specification](spec/dion-text-format.md).

```dion
@Model[User]
$name
#age
?active
*created
&groups
```

```javascript
const { generateFromParsed } = require('dion-notation/src/schema/generators/typescript');
const ts = generateFromParsed(DION.parseValue(text));
// export interface User { name: string; age: number; active: boolean; created: string; groups: string[]; }
```

The CLI does the same with `dion convert schema.dion --to ts` (or `--to json-schema`).

`validateModel` checks an object against a `@Model` at run time and returns the list of problems instead of throwing:

```javascript
const doc = DION.parseDocument(text);
const { valid, errors } = DION.validateModel(doc.data.user, doc.data.__model__User);
// errors: [{ path: 'age', code: 'MODEL_TYPE_MISMATCH', message: 'age: expected number, got string' }]
// Undeclared fields are an error, unless { allowExtra: true }; null is accepted in any field.
```

## Security

HMAC-SHA256 signs the canonical form of the document, so reformatting the text doesn't break the signature.

```javascript
const { HMACVerifier } = require('dion-notation/src/security/hmac');
const verifier = new HMACVerifier({ secretKey: process.env.SECRET });
const hash = verifier.sign(doc);     // hash of the canonical form
const ok   = verifier.verify(doc, hash); // true/false

// Outside Node (or async): Web Crypto, same hash
const h = await DION.signHMAC(doc, secret);
const v = await DION.verifyHMAC(doc, secret, h);
```

With no key configured, `sign()` and `verify()` throw `SIGNATURE_NOT_CONFIGURED`. To turn signing off on purpose, pass `enabled: false` or `allowUnsigned: true`.

A signature alone doesn't stop someone from sending a captured document again. For that, the sender adds a `@Nonce` (an instant and an id) that goes into the signed text, and the receiver refuses documents that are too old, dated in the future or already seen:

```javascript
doc.metadata.nonce = DION.createNonce();          // @Nonce[2026-11-23T10:00:00Z] 6f1c…
const verifier = new HMACVerifier({ secretKey, replay: { maxAgeMs: 5 * 60_000 } });
verifier.verify(received, received.metadata.sign.hash); // throws NONCE_REPLAYED, NONCE_EXPIRED…
```

To catch a sender and a receiver using different versions of a model, `@Schema[User] <fingerprint>` records which version the data was written with, and the receiver compares it with its own:

```javascript
const fp = DION.modelFingerprint(models.data.__model__User); // SHA-256 of the fields, in order
doc.metadata.schema = { User: fp };
DION.checkSchema(received, models); // throws SCHEMA_MISMATCH if the sender used another version
```

[spec/dion-transport.md](spec/dion-transport.md) has the details.

## Express middleware

```javascript
const dionMiddleware = require('dion-notation/src/transport/middleware/express');

app.use(dionMiddleware({
  limit: '1mb',
  mode: 'strict',
  maxDepth: 64,
  timeout: 5000,
  verifySignature: false,       // true requires security.secretKey or DION_SECRET_KEY
}));
```

The middleware only handles requests with `Content-Type: application/dion`; if a charset is given, it must be UTF-8. It answers `400` for syntax, type and limit errors, `401` for a bad signature, `408` on timeout and `413` when the body is larger than `limit`. If `verifySignature` is `true` and no key is configured, it throws at startup instead of letting unsigned requests through.

## Binary format (DXB)

DXB is experimental and only encodes tables. It has two payload versions: v2 stores rows, and v3 stores columns, which makes it smaller and faster to decode (see [ADR-002](docs/adr/ADR-002-dxb-v3-compact-encoding.md)). `decodeTable` reads both.

```javascript
const { encodeTable, encodeTableV3 } = require('dion-notation/src/dxb/encoder');
const { decodeTable } = require('dion-notation/src/dxb/decoder');

const buf = encodeTable(rows);                     // v2 — Buffer with header + column names
const buf3 = encodeTableV3(rows);                  // v3 — column-major, ~32% smaller, faster
const { columns, rows: decoded } = decodeTable(buf3); // decodeTable reads v2 and v3 automatically
```

## Use with LLMs

This is where the project started. `DION.stringify(doc, { profile: 'llm' })` writes the compact form meant for prompts. Tables take about 30% fewer tokens than compact JSON and keep their types. For nested data the header describes the inner object and list once (`+customer($name|$city)`, `+items[]($sku|#qty)`), so no key repeats. A small config comes out about even with JSON.

<!-- chart:tokens -->
```text
Tokens per format, % of compact JSON (o200k_base, lower is better)

users: table, 100 rows
  JSON     ████████████████████████████████████████       100%
  TOON     █████████████████████████████▎                  73%
  CSV      ███████████████████████████▋                    69%
  DION llm ████████████████████████████▊                   72%

metrics: time series, 200 rows
  JSON     ████████████████████████████████████████       100%
  TOON     █████████████████████████████▎                  73%
  CSV      ██████████████████████████▊                     67%
  DION llm ██████████████████████████▊                     67%

orders: 30 nested orders
  JSON     ████████████████████████████████████████       100%
  TOON     █████████████████████████████████████████▎     103%
  CSV      cannot write nested data
  DION llm ██████████████████████████▊                     67%

order: 1 order, 25 items
  JSON     ████████████████████████████████████████       100%
  TOON     ████████████████████████████▍                   71%
  CSV      cannot write nested data
  DION llm ████████████████████████████                    70%

config: nested struct
  JSON     ████████████████████████████████████████       100%
  TOON     ██████████████████████████████████████████████ 122%
  CSV      cannot write nested data
  DION llm █████████████████████████████████████████▎     103%
```
<!-- /chart:tokens -->

The model also needs a short explanation of the syntax. `DION.llmGuide(text)` writes one with only what the text uses, 25 to 54 tokens (`{ lang: 'pt' }` writes it in Portuguese). In a first, small accuracy test, Claude Sonnet 5.5 answered every reading question correctly in DION, as it did in JSON. [docs/LLM_TOKENS.md](docs/LLM_TOKENS.md) has the numbers and how to run them.

```javascript
const text = DION.stringify({ users }, { profile: 'llm' });
const prompt = `${DION.llmGuide(text)}

${text}

How many users are active?`;
// DION: @Table[t] #a|$b, 1 row per record. $text #number ?1/0 *date
```

For local models, `DION.toGBNF(model)` turns a `@Model` into a GBNF grammar. llama.cpp (and vLLM/xgrammar or SGLang) then only lets the model write DION the parser accepts, with the model's fields in order and with the right types:

```bash
dion convert schema.dion --to gbnf --model User --name users > users.gbnf
llama-cli -m model.gguf --grammar-file users.gbnf -p "List 5 fictional users"
```

With a small local model (Qwen2.5 1.5B), 20 of 20 outputs with the grammar were valid DION, against 0 of 20 with only the guide. `--max-rows N` caps the table, and `--as struct` writes a single record. Closed APIs such as Claude and GPT don't accept a grammar.

<!-- chart:gbnf -->
```text
Valid DION from Qwen2.5 1.5B on llama.cpp (out of 20)

guide + GBNF grammar  ████████████████████████████████████████ 20/20
guide only                                                      0/20
```
<!-- /chart:gbnf -->

## Performance

The other goal was speed. `JSON.parse` is native code inside V8 and DION is plain JavaScript. From a table's header, DION generates a JavaScript reader for that row shape (`src/table-mirror.js`), and V8 compiles it like any other function, so a `@Table` reads in about the same time as `JSON.parse`. Reading time against `JSON.parse`:

<!-- chart:speed -->
```text
Reading time, DION ÷ JSON.parse (lower is better, 1.0x = same time)

@Table, 100 to 10,000 rows       ████████████░░                        1.0x to 1.1x
@Table, 100,000 rows             █████████████▎░░░░                    1.1x to 1.5x
@Table, 1,000 rows, quoted text  █████████▉                            0.82x
200 nested orders                █████████▏                            0.76x
100 records, list column         ████████████                          1.0x
@Table after a @Struct           █████████████▎                        1.1x
struct, repeated shape           █████████████████████▋░░░░░░          1.8x to 2.3x
struct, always-different shape   ███████████████████▎░░░░░░░░░░░░░░░░▸ 1.6x to 5.0x
                                 0x          1x          2x          3x
                                 ░ range across sizes   ▸ goes past 3x
```
<!-- /chart:speed -->

DION reads faster than YAML, TOML, XML, CSV and TOON on the same data. Writing is slower: 1.4x to 2.6x the time of `JSON.stringify`. Tables and nested data take 36 to 58% of JSON's bytes; small structs are a bit larger.

With the optional Rust accelerator (`dion-notation-native`, in [`native/`](native/)), a `@Table` of 1,000 rows or more reads 1.1x to 2.4x faster than `JSON.parse`.

[docs/EVIDENCE.md](docs/EVIDENCE.md) has all the numbers and what they don't prove.

## Documentation

- [DION in 5 minutes](docs/DION_IN_5_MINUTES.md): the whole format, with examples
- [Playground](https://nenhull.github.io/DION/playground.html), also built locally by `npm run playground` (`dist/playground.html`, a page you open without a server). Write DION to see the JSON (or the error, with line and column), or paste JSON to see the DION, the llm profile and the LLM guide.
- [Data model v1](spec/dion-data-model.md)
- [Text format v1](spec/dion-text-format.md)
- [Transport metadata](spec/dion-transport.md)
- [EBNF grammar](spec/dion.ebnf)
- [DXB binary spec](spec/dxb-spec.md)
- [Status: what works and what is missing](docs/STATUS.md)
- [Build and release](docs/BUILD.md)
- [Changelog](CHANGELOG.md)
- [Benchmarks](docs/EVIDENCE.md) ([with charts](https://nenhull.github.io/DION/evidence.html))
- [DION for LLMs: tokens and accuracy](docs/LLM_TOKENS.md)
- [Architecture decisions (ADRs)](docs/adr/)

## Development

```bash
npm test                                              # DION tests (no Rust needed)
npm run test:js                                       # suite in JavaScript-only mode
npm run verify:package                                # packs, installs and tests the package
npm run fuzz                                          # fuzz against the reference parser (--seed, --n, --target)
npm run benchmark:fast                                # quick benchmarks
npm run benchmark:table && npm run benchmark:struct   # DION vs JSON.parse
npm run benchmark:llm-tokens                          # tokens per format (DION, JSON, YAML, CSV, TOON)
npm run charts                                        # the README charts in the terminal (charts:write updates them)
```

`DION_DISABLE_NATIVE=1` forces JavaScript-only mode. To use a locally built accelerator, build it in [`native/`](native/) and set `DION_NATIVE_PATH=native`. [docs/BUILD.md](docs/BUILD.md) has the details, and [`examples/`](examples/) has sample documents.

## License

MIT
