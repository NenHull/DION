# DION for LLMs: tokens and accuracy

I started DION to save tokens when sending data to a language model. This page checks whether it does, and where.

## 1. Tokens (`o200k_base`, the GPT-4o/4.1/5 tokenizer)

Percentage of compact JSON's tokens (lower is better). `cl100k_base` gives nearly the same numbers.

| data | compact JSON | YAML | CSV | Markdown | TOON | DION | **DION LLM profile** |
|---|---|---|---|---|---|---|---|
| users: uniform table, 100 rows | 5,664 tokens | 120% | **69%** | 79% | 73% | 77% | **72%** |
| metrics: time series, 200 rows | 7,237 tokens | 125% | **67%** | 81% | 73% | 75% | **67%** |
| orders: 30 orders with a customer and items | 3,243 tokens | 122% | — | 86%¹ | 103% | 74% | **67%** |
| order: 1 order with a customer and 25 items | 626 tokens | 129% | — | — | 71% | 88% | **70%** |
| config: nested struct | 218 tokens | 122% | — | — | 122% | 153% | **103%** |

¹ Markdown cannot write records with objects or lists inside, so the orders become two tables (`orders` and `items`, linked by `order_id`).

How DION gets there:
- Tables don't repeat the keys, like CSV and TOON, but keep the types in the header.
- For the orders, the header describes the customer and the items once: `@Table[orders] #id|*date|+customer($name|$email|$city)|+items[]($sku|#qty|#price)|#total|$status`, with each order's items on the indented lines below it. Nothing is normalized and no key repeats.
- In the `llm` profile, struct fields have no type symbol when the value already says it (`port=8080`, `debug=false`, `name=store`). The symbol only appears when reading the value back would give something else (`$zip=007`).
- Tables are written with `|` and no spaces.

The type symbols (`$ # ? *`) cost about 0.2% on tables, where they appear only in the header, and about 16 points on structs.

### Syntax guide

No model was trained on DION, so the prompt carries a short guide. The fixed guide has 123 tokens (TOON's has 41) and explains the whole format. `DION.llmGuide(text)` explains only what the text uses:

| set | tailored guide | fixed guide | TOON's guide |
|---|---|---|---|
| users (table) | **29** | 123 | 41 |
| metrics (table) | **25** | 123 | 41 |
| config | **28** | 123 | 41 |
| orders (nested header) | **54** | 123 | 41 |
| order (struct with a list and a map) | **54** | 123 | 41 |

For the users table it writes `DION: @Table[t] #a|$b, 1 row per record. $text #number ?1/0 *date`. With `{ lang: 'pt' }` it writes the guide in Portuguese.

### 1b. Claude tokens (`count_tokens`)

Anthropic's own count, compact JSON = 100%. In parentheses, `o200k_base` for the same text. This round used an earlier version of the datasets with the same structure and sizes, so the numbers differ a little from §1.

| set | DION (LLM profile) | TOON | CSV | YAML | pretty JSON |
|---|---|---|---|---|---|
| users | **62%** (72%) | 64% (73%) | 61% (69%) | 105% (118%) | 129% (145%) |
| metrics | **52%** (64%) | 55% (69%) | 51% (64%) | 109% (122%) | 136% (149%) |
| orders (nested) | **59%** (64%) | 88% (98%) | — | 102% (115%) | 137% (156%) |
| order | **58%** (63%) | 58% (64%) | — | 104% (118%) | 139% (158%) |
| config | **98%** (101%) | 101% (114%) | — | 102% (115%) | 133% (154%) |

DION saves more with Claude's tokenizer than with OpenAI's: 38 to 48% fewer tokens than compact JSON on tables and nested data. JSON's punctuation (`"`, `:`, `,`, `{}`) costs more there.

## 2. What the numbers say

- DION saves the most on tables and lists of records: 28 to 33% fewer tokens than compact JSON with `o200k`.
- Small configs come out about even with JSON in the `llm` profile and ahead of TOON and YAML. The canonical form is meant for APIs and signing, not prompts.
- TOON is the direct competitor. With the `llm` profile DION uses fewer tokens in every case measured: 1 to 6 points on tables and the single order, 19 on the config and 36 on the nested orders. TOON's fixed guide is smaller.
- Parse speed doesn't matter for prompts; tokens and accuracy do.

## 3. Accuracy

![Claude tokens per format and Claude Sonnet 5.5 reading accuracy](img/llm-tokens-accuracy.svg)

Claude Sonnet 5.5, `medium` effort, each question asked 3 times (on the same earlier datasets as §1b):

| task | format | correct |
|---|---|---|
| reading | DION (LLM profile), no guide | 66/66 |
| reading | DION + short, tailored or long guide | 66/66 each |
| reading | compact JSON, YAML, TOON | 66/66 each |
| reading | Markdown | 51/51 |
| reading | CSV (flat tables only) | 33/33 |
| generation | DION, short guide and tailored guide | 3/3 each |
| generation | YAML, TOON | 3/3 each |

- Reading was 100% in every format, DION with no guide included.
- Generation first failed because of the guides: they said `?1/0`, and the model wrote `active=1` on a `k=v` line, which reads as a number. The guides now say `k=v (true/false), 1 per line`.
- The sample is small: 22 questions per format and one document for generation. Errors rarer than about 5% would not show up.

### How it works

`benchmark/llm/accuracy.mjs`:
- Reading: 22 questions whose exact answer is computed from the data (lookup by id, filtered count, sum, maximum, boolean, nested orders), over every format, 3 times each (`DION_LLM_REPEATS`).
- Generation: the model converts a JSON (12 users and a nested object) to YAML, TOON and DION. Each format's own parser reads the output, which is compared value by value.
- The data goes in a cached prompt block. The script prints the plan and the estimated cost, and only calls the API with `--run`.

## 3b. Grammar-constrained generation

`DION.toGBNF(model, { as: 'table' | 'struct', name })` (CLI: `dion convert schema.dion --to gbnf`) turns a `@Model` into a GBNF grammar. Local models with constrained generation (llama.cpp `--grammar-file`, vLLM/xgrammar, SGLang) can then only write DION the parser accepts, with the fields in order and the right types.

`tests/gbnf.test.js` samples 7,000 texts from the grammars and checks each one with the parser and `validateModel`.

llama.cpp on CPU, Qwen2.5 1.5B Instruct Q4_K_M, temperature 0.7, 10 seeds per case (`npm run benchmark:gbnf-llama`):

| Case | Valid DION in the `@Model`'s shape |
|---|---|
| Table of 5 users, guide **+ grammar** | **10/10** |
| Table of 5 users, **guide only** | **0/10** |
| Record with a map and lists, guide **+ grammar** | **10/10** |
| Record with a map and lists, **guide only** | **0/10** |

- Without the grammar this small model always got DION wrong: it repeated `@Table[users]` on every line, wrapped the answer in a code block or dropped the type symbols.
- The grammar guarantees shape and types, not content.
- `maxRows` (`--max-rows`) stops a table from growing forever.

Limits: the grammar does not guarantee unique items in `&` or the absence of spaces at the ends of unquoted texts. Closed APIs (Claude, GPT) don't accept a grammar.

## How to run

```bash
npm run benchmark:llm-tokens                 # tokens (OpenAI locally; Claude if there is a credential)
npm run benchmark:llm-tokens -- --json       # + saves to benchmark/llm/results/
npm run benchmark:llm-accuracy               # plan and estimated cost, no API call
npm run benchmark:llm-accuracy -- --run      # runs it (it has a cost)
npm run benchmark:llm-accuracy -- --run --limit=1   # 1 request: checks the key and the model
npm run benchmark:llm-accuracy -- --run --task=read  # only reading (or --task=generation)
```

- Anthropic: `ANTHROPIC_API_KEY` or `ant auth login`. With it, `benchmark:llm-tokens` also uses Claude's free `count_tokens`. Change the model with `DION_LLM_MODEL` and the effort with `DION_LLM_EFFORT`.
- OpenRouter: with `OPENROUTER_API_KEY` the benchmarks go through OpenRouter's Anthropic-format endpoint. A model name with `/` (`openai/gpt-5`) measures other providers. `npm run test:openrouter` checks the key with one request. Claude tokens there need `--claude` (1 call per text).
- Gemini: `--gemini` calls the Google AI Studio API directly, which has a free tier. Key in `GEMINI_API_KEY`; `--models` lists the available models.
- `DION_LLM_PROVIDER=anthropic|openrouter|gemini` picks the provider when more than one key is set. `--shuffle` spreads a round cut short by a rate limit evenly across the formats.

## References

- TOON: [site](https://toonformat.dev), [repository](https://github.com/toon-format/toon); independent evaluation with agents: [arXiv 2605.29676](https://arxiv.org/pdf/2605.29676)
- How the format affects accuracy: [Does Prompt Formatting Have Any Impact on LLM Performance? (arXiv 2411.10541)](https://arxiv.org/html/2411.10541v1)
