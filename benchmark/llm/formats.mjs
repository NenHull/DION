/**
 * Converters: the same data in each format that is a candidate for a prompt.
 *
 * Each format returns { text, faithful, note } — `faithful` says whether the text
 * represents the original data without loss (checked by parsing it back when there is
 * a parser), `note` explains transformations (e.g. DION normalizes nested lists
 * into separate tables).
 *
 * The format names are the keys stored in the results.
 */

import { createRequire } from 'node:module';
import { encode as toonEncode, decode as toonDecode } from '@toon-format/toon';
import * as yaml from 'js-yaml';

const require = createRequire(import.meta.url);
const DION = require('../../src');

/** Short syntax guides for formats the model may not know (they count toward the tokens). */
// Short guide: without it the model does not know DION, and below ~400 tokens of
// data the long guide ate the savings. It covers tables, the $t[] list column, the
// nested header (+o(...) and +l[](...)), lists (+k[] and "- " items) and the fields
// without a symbol (k=v) that the llm profile writes.
export const DION_GUIDE = 'DION: @Table[t] #a|$b, 1 row per record; $t[] = list [a, b] in the cell; '
  + '+o($x|$y) = object in the cells, +l[](#c) = list in the indented lines below. @Struct[s]: k=v (true/false), 1 per line; '
  + '+k: object (fields indented below; or a list of "- " items); +k[] #a|$b: 1 line per item. $text #number ?1/0 *date ~null';
/** Long, more explicit guide — to compare accuracy (PENDING §4). It also covers the lists since 2026-11-25. */
export const DION_GUIDE_LONG = 'DION format: `@Table[name] #col|$col|?col|*col` followed by one line per record, '
  + 'with cells separated by `|`. `@Struct[name]` followed by lines `  $field = value` '
  + '(2-space indentation; `+sub:` opens a nested object). A field without a symbol (`field=value`) takes the type '
  + 'of its value: number, `true`/`false` or text. `+list[] #col|$col` followed by one line per item, indented deeper, '
  + 'is a list of records; `+list:` followed by lines that start with `- ` is a list of objects '
  + '(each `- ` opens an item; the item fields line up with the first one). In the header of a table or list, '
  + '`+obj($col|$col)` is an object whose fields take the next cells, in order, and `+list[](#col|$col)` is a '
  + 'list whose items come in the lines right below the record, indented deeper. A `$col[]` column (or `#col[]`, '
  + '`?col[]`, `*col[]`) holds a list of simple values in the cell, `[a, b]`. Types: `$` text, `#` number, '
  + '`?` boolean (1 = true, 0 = false), `*` RFC 3339 date, `~` null.';
export const TOON_GUIDE = 'TOON format: `key: value`; objects by 2-space indentation; uniform arrays '
  + 'as `name[N]{field1,field2}:` followed by N lines `  v1,v2`.';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plain = (v) => JSON.parse(JSON.stringify(v));

/** Orders with nested items → two flat tables (the old form, before decision 3.6). */
export function normalizeForDion(data) {
  if (!data.orders) return { data, note: '' };
  const orders = [];
  const items = [];
  for (const o of data.orders) {
    orders.push({
      id: o.id, date: o.date,
      customer_name: o.customer.name, customer_email: o.customer.email, customer_city: o.customer.city,
      total: o.total, status: o.status,
    });
    for (const it of o.items) items.push({ order_id: o.id, ...it });
  }
  return { data: { orders, items }, note: 'normalized into 2 tables (orders + items); the model has to join on order_id' };
}

/**
 * DION: lists of flat records go out as `+items[] …` (decision 3.2) and
 * those with objects or lists inside, with `- ` items (decision 3.6) — faithful
 * to the data. With `normalize`, it splits the orders into two tables (the form from
 * before 3.6, for comparison).
 */
function dion(data, options, normalize = false) {
  const { data: shaped, note } = normalize ? normalizeForDion(data) : { data, note: '' };
  const text = DION.stringify({ metadata: {}, data: shaped }, options);
  const back = plain(DION.parseDocument(text).data);
  return { text, faithful: same(back, shaped), note };
}

/** Hypothetical: DION without type symbols — only to measure how much they cost. */
function dionUntyped(data) {
  const { text } = dion(data);
  const stripped = text
    .split('\n')
    .map((line) => {
      if (line.startsWith('@Table[')) {
        const close = line.indexOf(']');
        const cols = line.slice(close + 1).split('|').map((c) => c.trim().replace(/^[$#?*%&]/, ''));
        return `${line.slice(0, close + 1)} ${cols.join(' | ')}`;
      }
      return line.replace(/^(\s*)[$#?*%&]/, '$1');
    })
    .join('\n');
  return { text: stripped, faithful: null, note: 'hypothetical — not valid DION; measures the cost of the type symbols' };
}

function csv(data) {
  const keys = Object.keys(data);
  const rows = data[keys[0]];
  const flat = keys.length === 1 && Array.isArray(rows)
    && rows.every((r) => Object.values(r).every((v) => v === null || typeof v !== 'object'));
  if (!flat) return null; // CSV represents neither structs nor nested lists
  const cols = Object.keys(rows[0]);
  const cell = (v) => {
    const s = v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
  return { text, faithful: null, note: 'no types: numbers and booleans become text' };
}

/** Markdown tables (a common format in prompts): one table per record list. */
function markdown(data) {
  const blocks = [];
  for (const [name, rows] of Object.entries(data)) {
    const flat = Array.isArray(rows) && rows.length > 0
      && rows.every((r) => r && typeof r === 'object' && Object.values(r).every((v) => v === null || typeof v !== 'object'));
    if (!flat) return null; // structs and nested lists do not fit in a table
    const cols = Object.keys(rows[0]);
    const cell = (v) => (v === null ? '' : String(v).replace(/\|/g, '\\|'));
    blocks.push([
      `### ${name}`,
      `| ${cols.join(' | ')} |`,
      `|${cols.map(() => '---').join('|')}|`,
      ...rows.map((r) => `| ${cols.map((c) => cell(r[c])).join(' | ')} |`),
    ].join('\n'));
  }
  return { text: blocks.join('\n\n') + '\n', faithful: null, note: 'no types: numbers and booleans become text' };
}

function toon(data) {
  const text = toonEncode(data);
  return { text, faithful: same(toonDecode(text), data), note: '' };
}

function yamlFormat(data) {
  const text = yaml.dump(data, { lineWidth: -1 });
  return { text, faithful: same(plain(yaml.load(text)), data), note: '' };
}

export const FORMATS = {
  'Compact JSON': (d) => ({ text: JSON.stringify(d), faithful: true, note: '' }),
  'Pretty JSON': (d) => ({ text: JSON.stringify(d, null, 2), faithful: true, note: '' }),
  YAML: yamlFormat,
  CSV: csv,
  'Markdown (tables)': (d) => markdown(normalizeForDion(d).data),
  TOON: toon,
  DION: (d) => dion(d),
  'DION (LLM profile)': (d) => dion(d, { profile: 'llm' }),
  'DION (LLM profile, normalized)*': (d) => (d.orders ? { ...dion(d, { profile: 'llm' }, true), note: 'normalized into 2 tables (orders + items); the model has to join on order_id' } : null),
  'DION without types*': dionUntyped,
};

/** Text of each format for a dataset (formats that do not apply are left out). */
export function renderAll(data) {
  const out = {};
  for (const [name, fn] of Object.entries(FORMATS)) {
    const r = fn(data);
    if (r) out[name] = r;
  }
  return out;
}
