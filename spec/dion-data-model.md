# DION data model v1

Formal semantic specification, independent of the syntax.

---

## 1. Fundamental types

The stable v1 version supports the following types:

| Type     | Description                                |
|----------|--------------------------------------------|
| Null     | Absence of a value                         |
| Boolean  | Logical value true or false                |
| Number   | IEEE-754 floating-point number             |
| String   | Unicode UTF-8 text                         |
| DateTime | Instant in time with a mandatory timezone  |
| Array    | Ordered sequence of values                 |
| Object   | Mapping from strings to values             |
| Table    | Homogeneous collection of objects with a schema |
| Blob     | Untyped multi-line block of text           |

---

## 2. Extended types

| Type | Semantics                                                   |
|------|-------------------------------------------------------------|
| Map  | Collection of key/value pairs with string keys              |
| Set  | Collection of unique values with insertion order preserved  |

### Set rules
- Keeps the first occurrence of each unique value.
- Insertion order is preserved.
- Two sets are equivalent if and only if they contain the same elements in the same order.

---

## 3. Number v1

Representation: IEEE-754 double-precision (float64), equivalent to JavaScript `Number`.

### Mandatory rules
- `NaN`: forbidden (raises `DionTypeError`)
- `Infinity`: forbidden (raises `DionTypeError`)
- `-Infinity`: forbidden (raises `DionTypeError`)
- Decimal separator: dot (`.`)
- Exponential notation: allowed (`1.5e10`, `2.3E-4`)
- Explicit plus sign: forbidden (`+42` is an error; use `42`)
- Negative zero (`-0`): normalized to `+0`

### Future extensions (outside the v1 scope)
- BigInt (`#i`)
- Exact decimal (`#d`)
- Binary BigInt (`#b`)

---

## 4. DateTime v1

Representation: full RFC 3339 with a mandatory timezone.

### Accepted format
```
YYYY-MM-DDTHH:MM:SS[.fraction]timezone
```

Valid examples:
```
2026-07-29T23:42:00-03:00
2026-07-30T02:42:00Z
2026-01-01T00:00:00.123+05:30
```

### Rules
- The timezone is mandatory. Dates without a timezone raise `DionTypeError`.
- The parser does not silently convert dates without a timezone. Kept by the decision of 2026-11-23 (pending item 3.5): without a timezone, the value is ambiguous across servers; a text without a timezone can go in `$`.
- The canonical representation preserves the original timezone.

---

## 5. String v1

May contain any valid Unicode text (UTF-8).

### Mandatory escapes

| Sequence  | Meaning                               |
|-----------|---------------------------------------|
| `\\`      | Literal backslash                     |
| `\n`      | New line (LF, U+000A)                 |
| `\r`      | Carriage return (CR, U+000D)          |
| `\t`      | Tab (U+0009)                          |
| `\|`      | Literal pipe (required in tables)     |
| `\,`      | Literal comma in an inline collection |
| `\:`      | Literal colon in an inline map        |
| `\[`      | Literal opening bracket               |
| `\]`      | Literal closing bracket               |
| `\"`      | Double quote in a quoted string       |

### String forms
1. Unquoted (short form): `$name = Maria`, from the `=` to the end of the line
2. Quoted (long form): `$expr = "a, b: c | d"`, which allows any content

The quoted form is recommended for strings with special characters.

---

## 6. Boolean v1

| Value  | Representation |
|--------|----------------|
| `true` | `1`            |
| `false`| `0`            |

Any other value raises `DionTypeError`.

---

## 7. Null

Represented by the symbol `~` in any value position.

```dion
$nickname = ~
#code = ~
```

---

## 8. Array v1

Ordered sequence of values, delimited by `[` and `]`, separated by `,`.

```dion
$tags = [alpha, beta, gamma]
```

- Applies to `$field = [...]` assignments in `@Struct` and `@Route`, and to list-column cells (`$tags[]`, text format §7, decision 3.8). In other `@Table` cells, `[a, b]` is text.
- The items are text: separated by unescaped `,`, with no spaces at the ends and with the string escapes applied (`\,` is a literal comma, `\]` is a literal bracket). Order and repetitions are preserved; `[]` is the empty array; `[a, , b]` has an empty item.
- `"[a, b]"` (quoted), `\[a, b\]` and `[a, b` (unclosed) are text.
- Limits of the inline form: an array with a single empty item (`['']`) has no representation (`[]` is empty), and spaces at the ends of an item are lost.
- Typed lists: `#scores = [7, 8.5, ~]`, `?flags = [1, 0]` and `*dates = [2026-01-01T00:00:00Z, ~]`. The items are separated by `,`, with no spaces at the ends, and each one follows the rules of the symbol's scalar (§3, §6, §4). Here `~` is null. An empty item (`[1, , 2]`) or an invalid one is an error, with the scalar's code (`INVALID_NUMBER`, `INVALID_BOOLEAN`, `INVALID_DATETIME`/`DATETIME_NO_TIMEZONE`). As with `$`, this applies to assignments in `@Struct` and `@Route` and to list columns (`#scores[]`), not to the other `@Table` cells.
- In a `$` list, the item `~` is the text `"~"`, not null.
- `stringify` picks the symbol from the items: `#` if all are numbers, `?` if all are booleans, `*` if every text is a DateTime and `$` for text. Nulls fit in `#`, `?` and `*`, and a list of only nulls comes out as `#`. A list with mixed types (`[1, "a"]`) or with texts and nulls is refused with an error, because it would not read back the same.
- Set (`&`) uses the same item rules, without empty items and without repetitions. The parser delivers it as an Array; `stringify` emits `&` for a JavaScript `Set` and `$` for an Array.
- Nested arrays are not supported in the inline form; use `@Struct` with sub-arrays.
- Array of objects: there are three forms, and the items are always all objects (an array that mixes objects with other values has no representation). See the text format §7.
  - `+items[] #qty | $product`: flat items, one line per item.
  - Nested header `+items[] #id | +customer($name) | +parts[](#n)`, also in `@Table`: items with objects or a list inside, all with the same shape.
  - `+items:` with one `- ` item per object: any shape.

---

## 9. Object v1

Ordered mapping from string keys to DION values.

- Property order is preserved (insertion order).
- Two objects are semantically equivalent if they have the same keys and values, regardless of order.
- The keys `__proto__`, `constructor` and `prototype` are forbidden (they raise `DionLimitError` with the code `PROTOTYPE_POLLUTION`): as a field, `+object:`, a `+k[]` list, a column, a `%` map key and a block name (`@Struct[...]`, `@Table[...]`, `@Blob[...]`, `@Stream[...]`).
- The objects read are plain objects, like those from `JSON.parse`.

---

## 10. Table v1

Homogeneous collection of objects where every record shares the same schema.

- The schema is declared on the opening line `@Table[name]`.
- Every record must have exactly the schema's columns.
- Extra columns raise `DionSyntaxError`.
- Missing columns raise `DionSyntaxError`.

---

## 11. Blob v1

Multi-line block of text with no content typing.

- Each line starts with `>` followed by a space.
- The content is joined with `\n`.
- There is no line limit (subject to `maxBlobBytes`).

---

## 12. Layer separation

This data model is independent of the upper layers:

| Layer               | Spec file                  |
|---------------------|----------------------------|
| DION Data Model     | `spec/dion-data-model.md`  |
| DION Text Format    | `spec/dion-text-format.md` |
| Transport Metadata  | `spec/dion-transport.md`   |
| DXB Binary Encoding | `spec/dxb-spec.md`         |

The data model can be used in configuration files without bringing in concepts of HTTP, transport or signing.
