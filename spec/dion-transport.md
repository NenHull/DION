# DION transport metadata v1

Specification of the transport metadata: `@Route`, `@Sign`, `@Nonce`, `@Schema`, `@Encrypt`. This layer is optional and separate from the [DION Data Model](dion-data-model.md): a valid DION document may have none of these directives, and the core data model does not depend on them.

Implementation mapping: `src/lexer/lexer.js` (tokenization), `src/parser/parser.js` (`doc.metadata.{route,sign,nonce,schema,encrypt}`), `src/security/canonicalization.js`, `src/security/hmac.js` (signature verification), `src/security/replay.js` (replay) and `src/schema/fingerprint.js` (fingerprint). The Rust parser (`native/crates/dion-core/src/parser.rs`) applies the same rules.

---

## 1. `@Route`: routing metadata

A structural block (same syntax as `@Struct`) that describes the document's destination/transport context. The parser does not interpret or validate it beyond the struct syntax, the meaning of the fields is defined by the application.

```dion
@Route[api]
  $method = POST
  $endpoint = /api/v1/resource
  $version = 1
```

- `@Route[name]` opens the block; the `name` is free (the struct's identifier).
- The content is a plain `@Struct`: it accepts any typed field (`$ # ? * % &`).
- Available in `doc.metadata.route` after the parse (a plain object, the same shape as a `@Struct`).
- Single-line shortcut for `method` + `endpoint`: `@POST /api/v1/resource` (methods `GET POST PUT PATCH DELETE HEAD OPTIONS`, uppercase; the path is mandatory). It and `@Route[api]` add up in `metadata.route`, the later one winning per key. The `llm` profile writes the shortcut; the canonical form keeps `@Route[api]`, the HMAC base. See [text format §5](dion-text-format.md).

---

## 2. `@Sign`: HMAC signature

A single-line directive, not a block:

```dion
@Sign[HMAC-SHA256] 3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a
```

- Syntax: `@Sign[` + algorithm + `]` + space + hexadecimal hash.
- Tokenized as `{ algo, hash }` (`src/lexer/lexer.js`); available in `doc.metadata.sign` after the parse.
- The hash covers the canonicalized payload, not the document's raw text. This is intentional: formatting variations (spacing, indentation, line breaks) must not invalidate a valid signature.
- Canonicalization (`src/security/canonicalization.js::canonicalizeForSigning`):
  1. Removes the `@Sign` directive itself from the document (it cannot sign itself).
  2. Serializes the rest with `propertyOrder: 'sorted'` through `src/stringify/canonical-stringifier.js`.
  3. The HMAC (`src/security/hmac.js::HMACVerifier`) is computed over that canonical string, with the algorithm declared in brackets: `sha256` through Node `crypto`, and `sha256`, `sha384` or `sha512` through Web Crypto (`DION.signHMAC` / `DION.verifyHMAC`, `src/security/hmac-web.js`).
- Verification uses `crypto.timingSafeEqual` to avoid timing attacks.
- Without a `secretKey` (nor `DION_SECRET_KEY`), `verify()` and `sign()` throw `DionSignatureError` `SIGNATURE_NOT_CONFIGURED`. Until 2026-11-23, `verify()` returned `true` in that case: a server without the key accepted any document as signed. To turn verification off on purpose: `enabled: false` or `allowUnsigned: true`.
- `@Sign` alone does not prevent replay: a valid signed document stays valid if it is captured and sent again. For that, use `@Nonce` (§2a).

---

## 2a. `@Nonce`: protection against replay

```dion
@Nonce[2026-11-23T10:00:00Z] 6f1c2a9e-3b7d-4c55-9a1e-2f0b8d4c7a10
```

- Syntax: `@Nonce[` + an RFC 3339 instant with a timezone (`YYYY-MM-DDTHH:MM:SS`, an optional fraction of 1 to 9 digits, `Z` or `±HH:MM`) + `] ` + an id of 1 to 128 characters `[A-Za-z0-9._:-]`. Anything else: `DionSyntaxError` `INVALID_NONCE`.
- Available in `doc.metadata.nonce` as `{ time, id }` (the instant stays as text, like `*`).
- It is part of the signed text (canonicalization only removes the `@Sign`): changing the instant or the id invalidates the signature.
- Sender: `doc.metadata.nonce = DION.createNonce()` (the current instant in UTC and a random 128-bit id).
- Receiver: `new HMACVerifier({ secretKey, replay: true })` (or `replay: { maxAgeMs, clockSkewMs, maxEntries }`). After the signature checks out, `verify()` throws `DionSignatureError`:
  - `NONCE_MISSING`: document without `@Nonce`;
  - `NONCE_EXPIRED`: instant older than `maxAgeMs` (default: 5 min);
  - `NONCE_FUTURE`: instant ahead of the receiver's clock by more than `clockSkewMs` (default: 30 s);
  - `NONCE_REPLAYED`: id already seen within the window.
- With Web Crypto: `await DION.verifyHMAC(...)` and then `DION.createReplayGuard(options).check(doc)`. The guard must only be consulted after the signature; otherwise anyone can fill the cache with ids.
- The guard keeps the ids in memory, per process, until they leave the window (at most `maxEntries`, default 100,000, minimum 1; when the cache is full of ids still inside the window, a new document is refused with `NONCE_REPLAYED` instead of dropping an id that could then be replayed). With several servers behind a load balancer, the application needs a shared guard (for example Redis): any object with `check(doc)` works in `replay`.
- In the Express middleware: `dionMiddleware({ verifySignature: true, security: { secretKey, replay: true } })` answers 401 with the code.

The idea comes from the `stNum`/`sqNum` numbers of IEC 61850 GOOSE and from the time window of signed webhooks.

---

## 2b. `@Schema`: fingerprint of the `@Model`

```dion
@Schema[User] 3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a
```

- Declares that the data follows the `@Model` `User` with that fingerprint. The `@Model` does not need to be in the document.
- Syntax: `@Schema[` + name (`[A-Za-z_][A-Za-z0-9_.-]*`, up to 128, without `__proto__`/`constructor`/`prototype`) + `] ` + 64 lowercase hexadecimal digits. Anything else: `INVALID_SCHEMA_REF`. There can be one per model; repeating the same model keeps the last one.
- Available in `doc.metadata.schema` as `{ Name: fingerprint }`; it is part of the signed text; the canonical form writes them sorted by name.
- Fingerprint (`DION.modelFingerprint(model)`): SHA-256, in UTF-8, of `DION-MODEL-1` + a line break, followed by one line per field, in the declared order: symbol + name + `[]` if a list + a line break (`\n`). The model's name is not included. Changing a symbol, name, order, `[]` or the set of fields changes the fingerprint.
- Receiver: `DION.checkSchema(doc, models)`, with `models` = `{ Name: model }` or a parsed document with the `@Model`s; without `models`, it uses the document's own `@Model`s. Throws `DionSchemaError` `SCHEMA_MISMATCH` (another version) or `SCHEMA_UNKNOWN_MODEL` (the receiver does not have the model).

The idea comes from Kafka's Schema Registry, where each message carries the schema's id.

---

## 3. `@Encrypt`: encryption marker

A single-line directive:

```dion
@Encrypt[AES-256-GCM]
```

- Syntax: `@Encrypt[` + algorithm + `]`, with no extra payload on the line itself.
- Tokenized as `{ algo }`; available in `doc.metadata.encrypt` after the parse.
- This spec only describes the metadata marker. Encrypting/decrypting the document body itself is not part of the DION v1 parser; it is up to the application's transport layer (e.g. a middleware) to interpret this directive before or after the parse.

---

## 4. Canonical order

When present, the transport directives come before the data blocks in the canonical form emitted by the stringifier:

```
@Route → @Nonce → @Schema (by name) → @Sign → @Encrypt → @Model → @Struct/@Table/@Blob
```

See `spec/dion-text-format.md` §5 for the full list of blocks and `src/stringify/canonical-stringifier.js` for the implementation of the fixed order.

---

## 5. Layer separation

| Layer               | Spec file                  |
|---------------------|----------------------------|
| DION Data Model     | `spec/dion-data-model.md`  |
| DION Text Format    | `spec/dion-text-format.md` |
| Transport Metadata  | `spec/dion-transport.md` (this file) |
| DXB Binary Encoding | `spec/dxb-spec.md`         |

A consumer that only needs the data model (e.g. a local configuration file) can ignore this specification entirely.
