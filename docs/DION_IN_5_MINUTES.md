# DION in 5 minutes

DION is a text format for data, like JSON, with two differences you notice day to day:

- A list of records becomes a table. Each field's name appears once, in the header, instead of on every line.
- Each field states its type: `#` number, `?` boolean, `*` date, `$` text. The reader checks the type and reports a mismatch with its line and column.

In tables and nested data DION takes 36% to 58% of JSON's bytes, tables read about as fast as with `JSON.parse`, and a prompt costs fewer tokens. To try it with nothing installed beyond the package, run `npm run playground` and open the file it prints.

```bash
npm install dion-notation@next
```

## 1. A table

```dion
@Table[users] #id | $name | ?active | *signup
1 | Ana Silva | 1 | 2026-01-10T09:00:00Z
2 | João Souza | 0 | 2026-02-03T14:30:00Z
```

```javascript
const DION = require('dion-notation');
const { data } = DION.parse(text);
// data.users → [{ id: 1, name: 'Ana Silva', active: true, signup: '2026-01-10T09:00:00Z' }, ...]
```

`DION.stringify({ users })` goes the other way: a list of objects with the same keys becomes a `@Table`.

## 2. An object

```dion
@Struct[config]
  $host = db.internal
  #port = 5432
  ?ssl = 1
  $nickname = ~
  +pool:
    #min = 2
    #max = 10
```

- `+name:` opens an object; its fields are indented more.
- `~` is null.
- `//` starts a comment.

## 3. The types

| symbol | type | example |
|---|---|---|
| `$` | text | `$name = Ana` or `$name = "  with spaces  "` |
| `#` | number | `#price = 150.5` |
| `?` | boolean | `?active = 1` (1 is true, 0 is false) |
| `*` | RFC 3339 date | `*created = 2026-07-29T23:42:00-03:00` |
| `%` | map | `%perm = admin:rw, user:r` |
| `&` | set | `&tags = [a, b]` |
| `[]` | list | `$colors = [blue, green]`, `#scores = [7, 8.5]` |

A text with `|`, `,`, `:`, `[` or `]` uses an escape (`\|`, `\,`...); quotes keep spaces at the ends (`"  x  "`), but do not protect the `|`. `stringify` decides on its own.

## 4. Lists and nested data

A list of records inside an object:

```dion
@Struct[order]
  #id = 5001
  $customer = Maria
  +items[] $sku | #qty | #price
    KEYBOARD | 1 | 199.9
    MOUSE | 2 | 59.9
```

Several records with an object and a list inside each one: the header describes the shape, and no key repeats.

```dion
@Table[orders] #id | +customer($name | $city) | +items[]($sku | #qty)
1000 | Ana | Recife
  KEYBOARD | 1
  MOUSE | 2
1001 | Bruno | Curitiba
  CABLE | 3
```

`+customer(...)` takes cells of the line; `+items[](...)` comes on the lines below, indented more. A list of simple values fits in a cell: `@Table[t] #id | $tags[]` and then `1 | [new, vip]`.

Text with several lines:

```dion
@Blob[notice]
> First line.
> Second line.
```

## 5. Errors

The reader does not guess. A TAB in the indentation, a number that is not a number or a line outside a block are errors with a code, line and column:

<!-- expect-error: INVALID_NUMBER -->
```dion
@Struct[s]
  #port = 80a
```

```javascript
try {
  DION.parse(text);
} catch (err) {
  console.log(err.code, err.line, err.column); // INVALID_NUMBER 2 ...
  console.log(err.format());                    // message with the line and the position marked
}
DION.validate(text); // { valid: false, errors: [...] } without throwing
```

## 6. With language models

The `llm` profile writes the shortest form: tables without spaces around the `|` and fields without a symbol (`port=8080`), with the type coming from the value.

```javascript
const text = DION.stringify({ users }, { profile: 'llm' });
const guide = DION.llmGuide(text);
// "DION: @Table[t] #a|$b, 1 row per record. $text #number ?1/0 *date"
const prompt = `${guide}\n\n${text}\n\nHow many users are active?`;
```

No model was trained on DION, so the text goes with a short guide. `DION.llmGuide` explains only what the text uses: 25 to 54 tokens (o200k) in the measured sets. The token savings are measured in [LLM_TOKENS.md](LLM_TOKENS.md). So is the accuracy: Claude Sonnet 5.5 read DION with 100% correct answers, the same as JSON (small sample; [LLM_TOKENS.md](LLM_TOKENS.md) §3a). `DION.llmGuide(text, { lang: 'pt' })` writes the guide in Portuguese.

## 7. Browser and TypeScript

```javascript
import DION from 'dion-notation/browser';          // everything that runs without Node
import { parse, stringify } from 'dion-notation/core'; // just reading and writing: 25.7 KB gzipped
```

The types ship with the package: `parse<T>()` returns `DionDocument<T>`, and the errors are classes (`DionSyntaxError`, `DionTypeError`...) with a typed `code`.

## Going further

- Format specification: [`spec/dion-text-format.md`](../spec/dion-text-format.md)
- Full API: [README](../README.md#api)
- `@Model`, GBNF and code generation: [README](../README.md#code-generation-model)
- Measured performance: [README](../README.md#performance) and [EVIDENCE.md](EVIDENCE.md)
