# DION text format v1

Specification of the textual syntax of the `.dion` file.

---

## 1. Encoding

- Mandatory encoding: UTF-8
- BOM: forbidden
- Line break: LF (`\n`) or CRLF (`\r\n`): both accepted by the parser
- Canonical form: LF only

---

## 2. General structure

A DION document is made of zero or more blocks, separated by blank lines and/or comments.

```
document = { block }
block    = directive + data_lines
```

Each block starts with a directive (`@Struct`, `@Table`, `@Blob`, etc.) and holds the corresponding data lines.

Outside a block (before the first directive, or after a single-line directive such as `@POST /x`, `@Sign`, `@Encrypt`, `@Nonce` and `@Schema`) only blank lines and comments fit. Any other line is a `CONTENT_OUTSIDE_BLOCK` error, including a BOM at the start of the document; `--` outside a block is `CLOSE_WITHOUT_BLOCK`. No line is dropped without a warning (decision of 2026-12-03: before, these lines were ignored).

---

## 3. Comments

A line starting with `//` is ignored by the parser. Inline comments are not supported.

```dion
// This is a full comment
$name = Maria  // this is NOT a comment — it is part of the value
```

---

## 4. Type symbols

| Symbol  | Type     | Example                      |
|---------|----------|------------------------------|
| `$`     | String   | `$name = Maria Silva`        |
| `#`     | Number   | `#price = 150.50`            |
| `?`     | Boolean  | `?active = 1`                |
| `*`     | DateTime | `*created = 2026-07-29T23:42:00-03:00` |
| `%`     | Map      | `%roles = admin:rw, user:r`  |
| `&`     | Set      | `&tags = [alpha, beta]`      |
| `~`     | Null     | `$nickname = ~`              |
| `[]`    | Array    | `$items = [a, b, c]`, `#scores = [7, 8.5]`, `?flags = [1, 0]`, `*dates = [2026-01-01T00:00:00Z]` |

### Field without a symbol (inferred type)

In `@Struct` and `@Route`, a field may come without a symbol: `name=value`. The type comes from the value:

| Value | Result |
|---|---|
| `~` | null |
| `true` / `false` | Boolean |
| a number in JSON form (`-?(0\|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?`) and finite | Number |
| anything else | the `$` rules (text, quoted text or inline array) |

- `007`, `+1`, `.5` and `1e999` are text; `"true"` (quoted) is text.
- The key starts with a letter, a digit, `_` or a non-ASCII character and runs up to the first `=`. A line starting with any other character is still `UNKNOWN_SYMBOL`.
- DateTime is not inferred: without `*`, `2026-07-30T02:42:00Z` is text (the JavaScript value is the same; the `*` only validates the timezone).
- It is the form used by the `stringify` `llm` profile for scalars that read back the same; the canonical form always uses a symbol.

---

## 5. Blocks

### @Struct: object with named properties
```dion
@Struct[user]
  $name = Maria
  #age = 28
  ?active = 1
  *created = 2026-07-29T23:42:00-03:00
  +address:
    $street = Main Ave.
    #number = 100
```

Each line of a `@Struct` (and of a `@Route`) is a field (`$name = ...` or `name=...`), an object or list (`+name:`, `+name[]`), a `- ` item or `--`. Anything else is an error: a TAB at the start of the line is `TAB_IN_INDENT`; a line starting with `-` (without the item's space), `/` (without the comment's second `/`), `>` or an invisible character (BOM, non-breaking space, `\r` without `\n`) is `UNKNOWN_SYMBOL`.

### @Table: high-density homogeneous array
```dion
@Table[products] $name | #price | ?available
Notebook Pro | 4500.00 | 1
Gaming Mouse | 299.99  | 1
USB Keyboard | 89.90   | 0
```

A line that starts like another construct (`$x = 1`, `+obj:`, `--`, `> text`) inside a `@Table` or `@Stream` is an `INVALID_LIST_ROW` error, as in the nested header; a text that starts with those characters goes in quotes.

### @Blob: multi-line text
```dion
@Blob[description]
> First line of the text.
> Second line of the text.
> May contain any content.
```

Every line of a `@Blob` starts with `>`; any other line is an `UNKNOWN_SYMBOL` error.

### @Route: transport metadata (not part of the data model)
```dion
@Route[api]
  $method = POST
  $endpoint = /api/v1/resource
  $version = 1
```

Single-line shortcut for `method` + `endpoint` (decision of 2026-11-23):

```dion
@POST /api/v1/resource
```

Accepted methods: `GET POST PUT PATCH DELETE HEAD OPTIONS` (uppercase). The path is the rest of the line, with no spaces at the ends, and is mandatory. The shortcut and `@Route[api]` add up in `metadata.route` (what comes later wins per key). The `stringify` `llm` profile uses the shortcut; the canonical form keeps `@Route[api]` (the HMAC base). The drafts' `@Headers`/`@Auth` were not adopted.

### @Stream: real-time data channel [EXPERIMENTAL]
```dion
@Stream[telemetry] $sensor | #temp | #humidity
room-1 | 23.5 | 65
room-2 | 24.1 | 62
```

### @Model: structural definition for code generation
```dion
@Model[User]
$name
#age
?active
*created
%permissions
&groups
$tags[]
```

- Each line is `symbol + name`, optionally followed by `[]` (a list of that type). Indentation is optional.
- Fields have no `=` and no value: `$name = x` inside `@Model` is a `MODEL_FIELD_VALUE` error.
- Lines that do not start with `$ # ? * % &` (e.g. `+obj:`, `> text`) are an `UNKNOWN_SYMBOL` error; an empty name or one with spaces/brackets is `INVALID_IDENTIFIER`.
- Comments and blank lines are allowed; the block ends at the next directive.
- Parse result: `data["__model__<Name>"] = { name, fields: [{ name, symbol, isArray }] }`. The generators in `src/schema/generators/` (TypeScript, JSON Schema) consume this shape.

---

## 6. Indentation

- Indentation uses spaces only (TAB is forbidden → `DionSyntaxError`)
- The width does not need to be fixed, but it must be consistent within the block
- A new level must have more spaces than the parent level
- Going back a level can only point to a previously opened level
- The `--` marker is optional: it closes the open object
- The canonical stringifier emits `--` only for an empty object (`+obj:` followed by `--`)
- A field in the same column right after `+obj:` is an error (`AMBIGUOUS_INDENT`): an object's fields are indented more than the `+obj:`; an empty object is written with `--`. Decision of 2026-11-23 (the v1 drafts' rule was the opposite; instead of changing the meaning of existing documents, the ambiguous case became an error)

---

## 7. Nested object (`+`)

The `+` operator opens a new object at the current indentation level:

```dion
@Struct[order]
  #total = 450.00
  +customer:
    $name = João
    $email = joao@example.com
  +delivery:
    $street = B Street
    #zip = 12345678
  +notes:
    --
```

### List of records (`+name[]`)

A list of objects with the same keys inside a record uses a column header, like `@Table`, and one line per item, indented more than the header:

```dion
@Struct[order]
  #id = 1001
  +items[] #qty | $product | ?gift
    2 | Pen | 0
    1 | Notebook | 1
  $status = paid
```

→ `order.items = [{ qty: 2, product: 'Pen', gift: false }, { qty: 1, product: 'Notebook', gift: true }]`

- The cells follow the `@Table` rules (`|`, `\|`, `~` and an empty cell = null).
- The list ends at the first line with indentation less than or equal to the header's; comments between items are ignored.
- Empty list: the header without items (`+items[] #qty`), or `$items = []`.
- Errors: `INVALID_LIST_HEADER` (header without columns), `INVALID_LIST_ROW` (a line that is another construct: a text starting with `$ # ? * % & + >` or `--` goes in quotes), `TABLE_MISSING_COLUMN`.
- Items with objects or lists inside use the `- ` form below. Decision of 2026-11-23 (3.2), completed on 2026-11-25 (3.6).

### List of objects with `- ` items

When the items do not fit in a table (they have an object or a list inside, different keys or types), each item starts with `- ` (the list form from the original drafts):

```dion
@Struct[order]
  #id = 1001
  +items:
    - $sku = SKU-1
      #qty = 2
      +packaging:
        $type = box
    - $sku = SKU-2
      #qty = 1
  ?paid = 1
```

→ `order.items = [{ sku: 'SKU-1', qty: 2, packaging: { type: 'box' } }, { sku: 'SKU-2', qty: 1 }]`

- `+name:` followed by `- ` items indented more than it is a list; without them, it is an object, as before. An item in the same column as the `+name:` is `AMBIGUOUS_INDENT`.
- The text after the `- ` is the item's 1st field, and the other fields sit in the same column as it (two characters to the right of the dash). The 1st field can be `+obj:`, `+list[] ...` or another `+name:` list. Fields without a symbol (`- id=1`) work as in any struct.
- A `-` alone on the line opens an item whose fields come on the lines below, indented more than the dash; without fields, it is an empty object.
- The item ends at the next line with indentation less than or equal to the dash's; the list, at the next line that is not an item. Comments between items are ignored.
- List at the top: a `@Struct[name]` whose 1st line is a `- ` item has the list as its value (`data.name = [...]`). Not in `@Route`.
- Empty list: `$items = []`. The items are always objects; lists of simple values use `[a, b]` (§8 of the data model).
- In `@Table` and in the `+name[]` lines, `- x` is still cell text.
- Errors (`INVALID_LIST_ITEM`): a `- ` item outside a list (no `+name:` above), a field in the list's column outside any item, text that is not a field after the `- ` (`- Notebook`, `- > x`).
- `stringify` uses the `+name[]` table when the items are flat (it is shorter), the nested header (below) when they all have the same shape, and `- ` in the other cases. A list that mixes objects with other values (`[{ a: 1 }, 2]`, `[{ a: 1 }, null]`) has no form and is refused with an error.

### Nested header (`+name(...)` and `+name[](...)`)

When every record has the same shape, the header of a `@Table` (or of a `+name[]` inside a `@Struct`) also describes the inner objects and list. Each record becomes a positional line, and the list's items come right below it, indented more. No key repeats (decision 3.7):

```dion
@Table[orders] #id | +customer($name | $city) | +items[]($sku | #qty) | $status
1000 | Ana | Recife | paid
  SKU-1 | 2
  SKU-2 | 1
1001 | Bia | ~ | open
```

→ `orders = [{ id: 1000, customer: { name: 'Ana', city: 'Recife' }, items: [{ sku: 'SKU-1', qty: 2 }, { sku: 'SKU-2', qty: 1 }], status: 'paid' }, { id: 1001, customer: { name: 'Bia', city: null }, items: [], status: 'open' }]`

- `+name(columns)` is an object. Its fields take cells of the line itself, in the header's order, and may contain other objects (`+customer($name | +addr($city | $state))`). The object is never null; each field can be `~`.
- `+name[](columns)` is a list of objects and takes no cell. The items are the following lines indented more than the record's line, all in the same column and with the columns in parentheses. Those columns can have objects and, again, a list, whose items sit one level further down. A record without items has an empty list.
- At most one list per level (it is the indentation that ties each item to its record) and no list inside an object.
- In the resulting list, the key sits in the position where the header declares it.
- The header is only read this way if some column starts with `+`. Without that, nothing changes: in a plain table, an indented line is still a record.
- The cells follow the `@Table` rules. The 1st cell of a line that would start like another construct (`$5`, `--x`) goes in quotes.
- Errors:
  - `INVALID_TABLE_HEADER`: unclosed parenthesis, empty column or one without a symbol, two lists on the same level, a list inside an object, an object without columns, a record with only lists, or a nested header in `@Stream` and in columnar mode (`DION.parseTable`).
  - `INVALID_LIST_ROW`: a line whose indentation matches no level, a line indented more with no list in the header, or a line that is not a record (`$x = 1`).
  - `TABLE_MISSING_COLUMN`: cells are missing.
- `stringify` picks this form when every record has the same keys, each key is always a scalar (of a single type), always an object (with the same shape), always a list of simple values (list column, below) or always a list of objects (at most one per level, with at least one item in total), and the names have no `| ( ) [ ]`. Otherwise, it uses the `- ` items.

### List column (`$tags[]`)

A column whose name ends in `[]` holds in its cell a list of simple values, written like the symbol's inline list (data model §8). It applies in `@Table`, in `+name[]`, in the nested header (including inside objects and items) and in `@Stream` (decision 3.8):

```dion
@Table[items] #id | $tags[] | #scores[] | +meta(#version)
1 | [tag0, category0] | [7, 8.5, ~] | 3
2 | [] | ~ | 4
```

→ `items = [{ id: 1, tags: ['tag0', 'category0'], scores: [7, 8.5, null], meta: { version: 3 } }, { id: 2, tags: [], scores: null, meta: { version: 4 } }]`

- Symbols: `$` (text items; `~` is the text "~"), `#`, `?` and `*` (scalar items; `~` is null). `%` and `&` have no list column (`INVALID_TABLE_HEADER`).
- The cell is `[...]`, `[]` (empty list), `~` or empty (null list). Any other text is `TABLE_WRONG_TYPE`; an invalid item gives the scalar's error (`INVALID_NUMBER`, …).
- Inside the cell, `|` needs an escape (`\|`), as in any cell; `,`, `[` and `]` follow the inline list's escapes.
- Change: before, `$tags[]` in a header became the key `"tags[]"`, with the cell read as text. `stringify` no longer writes a key ending in `[]` as a table column (it goes to the `- ` items).
- `stringify` uses the list column when every list in the column has the same item type and comes back the same from the cell. Left out (`- ` items): `['']`, which would be read as `[]`; text with spaces at the ends; text with nulls; mixed types.

---

## 8. Special values

### Null
```dion
$field = ~
```

### Boolean
```dion
?active = 1
?deleted = 0
```

### Number
```dion
#integer = 42
#decimal = 3.14
#negative = -273.15
#exponential = 1.5e10
```

### DateTime (RFC 3339 with a mandatory timezone)
```dion
*created = 2026-07-29T23:42:00-03:00
*utc = 2026-07-30T02:42:00Z
```

### Quoted string (long form)
```dion
$expression = "a, b: c | d"
$multitoken = "a value with spaces and special characters"
```

---

## 9. Escaping in strings

| Sequence  | Result             |
|-----------|--------------------|
| `\\`      | `\`                |
| `\n`      | New line           |
| `\r`      | Carriage return    |
| `\t`      | Tab                |
| `\|`      | `|`                |
| `\,`      | `,`                |
| `\:`      | `:`                |
| `\[`      | `[`                |
| `\]`      | `]`                |
| `\"`      | `"` (in quoted)    |

---

## 10. Canonical form

The canonical stringifier produces a deterministic form:

- Directives in the order: `@Route` → `@Nonce` → `@Schema` → `@Sign` → `@Encrypt` → `@Model` → `@Struct` → `@Table` → `@Blob`
- Space around `=`: exactly one space on each side
- Indentation: 2 spaces per level
- Final line break: always present (LF)
- `--` only after an empty object (`+obj:` followed by `--`), see §6
- Property order: preserved by default; `sorted` for hashing
- Number format: no unnecessary trailing zeros (`1.5` not `1.50`)
- DateTime: full RFC 3339 with the timezone preserved
- Always with a type symbol (never the inferred form)

`llm` profile (`DION.stringify(doc, { profile: 'llm' })`, for prompts, not canonical): table cells separated by `|` without spaces; in structs, `=` without spaces, top fields at column 0 (the indentation below the directive is optional), 1 space per level from there on and scalars without a symbol when reading back gives the same value.

---

## 11. File extension and MIME

| Extension | Purpose                      |
|-----------|------------------------------|
| `.dion`   | Text format and schemas      |
| `.dxb`    | Binary protocol              |
| `.ts`     | TypeScript generated by dionc|

MIME type: `application/dion; charset=utf-8`
