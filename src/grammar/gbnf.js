'use strict';

/**
 * DION — GBNF grammar from a @Model, for constrained generation.
 *
 * With the grammar, llama.cpp (and anything that accepts GBNF: vLLM/xgrammar, SGLang,
 * llguidance through conversion) only lets the model pick tokens that keep the
 * text valid. The result is always DION the parser reads, with the @Model's
 * fields, in order, and the right types. Same idea as llama.cpp's JSON Schema →
 * grammar conversion.
 *
 *   const g = DION.toGBNF(doc.data.__model__User, { as: 'table', name: 'users' });
 *   // llama-cli --grammar-file users.gbnf …
 *
 * Two forms:
 *  - `as: 'table'` (default): `@Table[name] $col|#col…` and one line per
 *    record — the cheapest form in tokens. Simple fields only ($ # ? *).
 *  - `as: 'struct'`: one record, `@Struct[name]` and one field per line
 *    (`$name=…`, no spaces, column 0 as in the llm profile). Also accepts
 *    `%` (map), `&` (set) and `$field[]` (list of strings).
 *
 * The grammar guarantees the text is read without errors and with each field's type
 * (the test tests/gbnf.test.js samples texts from the grammar and checks them against the
 * parser and validateModel). It does not guarantee what the type does not say: uniqueness
 * in `&`, and spaces around unquoted texts (the parser trims them).
 */

const SYMBOLS = new Set(['$', '#', '?', '*', '%', '&']);
const BLOCK_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** GBNF literal: "…" with \ " and control characters escaped (the rest goes as UTF-8). */
function lit(s) {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === '"' || ch === '\\') out += `\\${ch}`;
    else if (ch === '\n') out += '\\n';
    else if (c < 0x20 || c === 0x7f) out += `\\x${c.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

// Common rules. The valid escapes are those of processEscapes
// (src/parser/value-parser.js): \\ \n \r \t \| \, \: \[ \] \"
const COMMON = {
  null: '"~"',
  // Up to 16 digits and a 2-digit exponent: at most ~1e115, far from Infinity
  // (the parser refuses NUMBER_INFINITY).
  number: '"-"? ("0" | [1-9] [0-9]{0,15}) ("." [0-9]{1,15})? ([eE] [-+]? [0-9]{1,2})?',
  boolean: '[01]',
  // Month 01-12, day 01-31, hour 00-23: outside that the JS parser refuses.
  datetime: '[0-9]{4} "-" ("0" [1-9] | "1" [0-2]) "-" ("0" [1-9] | [12] [0-9] | "3" [01]) "T" '
    + '([01] [0-9] | "2" [0-3]) ":" [0-5] [0-9] ":" [0-5] [0-9] ("." [0-9]{1,9})? '
    + '("Z" | [-+] ([01] [0-9] | "2" [0-3]) ":" [0-5] [0-9])',
  esc: '"\\\\" [\\\\nrt|,:\\[\\]"]',
};

// @Struct text: unquoted it cannot start with " [ ~ or a space (it would become
// quoted text, a list, null, or lose the space); in quotes, anything goes.
const STRUCT_TEXT = {
  text: 'quoted | raw-text | ""',
  'raw-text': '([^"\\[~ \\t\\\\\\n\\r] | esc) ([^\\\\\\n\\r] | esc)*',
  quoted: '"\\"" ([^"\\\\\\n\\r] | esc)* "\\""',
};

// Table cell: no bare "|"; "" is empty text (an empty cell is null).
const CELL_TEXT = {
  'cell-text': '"\\"\\"" | quoted-cell | raw-cell',
  'raw-cell': '([^"~ |\\t\\\\\\n\\r] | esc) ([^|\\\\\\n\\r] | esc)*',
  'quoted-cell': '"\\"" ([^"|\\\\\\n\\r] | esc)+ "\\""',
  // 1st column: the line cannot start like a directive, field, object,
  // blob, "--" or "//" (a comment: the line would vanish without an error).
  'first-cell-text': '"\\"\\"" | quoted-cell | first-raw-cell',
  'first-raw-cell': '([^"~ |\\t\\\\\\n\\r$#?*%&+>@/-] | esc) ([^|\\\\\\n\\r] | esc)*',
};

/**
 * A map key that is not __proto__, constructor or prototype (the parser
 * refuses them with PROTOTYPE_POLLUTION). A prefix tree: at each point the
 * key may end (if it has not formed a forbidden word), continue with a
 * character outside the tree (and then anything after it) or continue along the tree.
 * After a whole forbidden word, the next character cannot be a
 * space: the parser trims the ends and "__proto__ " would become "__proto__".
 */
function mapKeyRules() {
  const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
  const BASE = ',:\\\\\\n\\r'; // outside the class: , : \ \n \r
  const cls = (extra) => `[^${BASE}${extra}]`;
  const rules = {};
  let n = 0;
  const build = (prefix, isStart) => {
    const name = isStart ? 'map-key' : `mk${++n}`;
    const next = [...new Set(FORBIDDEN.filter((w) => w.startsWith(prefix) && w.length > prefix.length)
      .map((w) => w[prefix.length]))];
    const complete = FORBIDDEN.includes(prefix);
    const alts = [];
    if (!isStart && !complete) alts.push('""');
    // A character outside the tree (at the start, it cannot be a space either).
    const avoid = next.join('').replace(/[\]\\^-]/g, (c) => `\\${c}`) + (isStart || complete ? ' \\t' : '');
    alts.push(`(${cls(avoid)} | esc) map-key-rest`);
    for (const ch of next) alts.push(`${lit(ch)} ${build(prefix + ch, false)}`);
    rules[name] = alts.join(' | ');
    return name;
  };
  build('', true);
  // Length limit: in the test with llama.cpp + Qwen2.5 1.5B, the model
  // wrote "position=volleyball;team=…" without ":" and the key grew until the
  // token limit. With a cap, the grammar forces the pair to close.
  rules['map-key-rest'] = `(${cls('')} | esc){0,63}`;
  return rules;
}

const MAP_AND_LIST = {
  map: '(map-entry (", " map-entry){0,63})?',
  'map-entry': 'map-key ":" map-val',
  ...mapKeyRules(),
  'map-val': '([^,:\\\\\\n\\r] | esc){0,255}',
  list: '"[" (list-item (", " list-item){0,255})? "]"',
  'list-item': '([^,\\] \\t\\\\\\n\\r] | esc) ([^,\\]\\\\\\n\\r] | esc)*',
};

/** Item rule of each typed list. */
const TYPED_LIST = { '#': 'number', '?': 'boolean', '*': 'datetime' };

function checkModel(model) {
  if (!model || !Array.isArray(model.fields) || model.fields.length === 0) {
    throw new TypeError('DION.toGBNF: expected a parsed @Model with fields, for example '
      + 'DION.parseDocument(text).data.__model__User');
  }
  for (const f of model.fields) {
    if (!f || typeof f.name !== 'string' || !/^[^\s=|\[\]:]+$/.test(f.name) || !SYMBOLS.has(f.symbol)) {
      throw new TypeError(`DION.toGBNF: field cannot be represented: ${JSON.stringify(f)}`);
    }
  }
}

/**
 * @param {{ name?: string, fields: Array<{ name: string, symbol: string, isArray?: boolean }> }} model
 * @param {object} [options]
 * @param {'table'|'struct'} [options.as='table']
 * @param {string} [options.name] - block name (default: the model name)
 * @param {boolean} [options.nulls=true] - accept `~` (the @Model accepts null in any field)
 * @param {number} [options.maxRows] - table: at most N rows. Without a limit,
 *   a small model may not stop and get cut off in the middle of a row
 *   (seen in the test with llama.cpp + Qwen2.5 1.5B).
 * @returns {string} GBNF grammar (start rule: root)
 */
function toGBNF(model, options = {}) {
  checkModel(model);
  const as = options.as || 'table';
  if (as !== 'table' && as !== 'struct') throw new TypeError(`DION.toGBNF: as must be "table" or "struct", not "${as}"`);
  const name = options.name || model.name;
  if (typeof name !== 'string' || !BLOCK_NAME.test(name)) {
    throw new TypeError(`DION.toGBNF: invalid block name: ${JSON.stringify(name)} (use options.name)`);
  }
  const nulls = options.nulls !== false;
  const orNull = (rule) => (nulls ? `null | ${rule}` : rule);

  const rules = [];
  const used = new Set(['esc']);
  const need = (...names) => names.forEach((n) => used.add(n));

  if (as === 'table') {
    const bad = model.fields.find((f) => f.isArray || f.symbol === '%' || f.symbol === '&');
    if (bad) {
      throw new TypeError(`DION.toGBNF: the field "${bad.symbol}${bad.name}${bad.isArray ? '[]' : ''}" does not fit in a `
        + '@Table cell (only $ # ? *); use { as: "struct" } (in the CLI: --as struct)');
    }
    const header = model.fields.map((f) => `${f.symbol}${f.name}`).join('|');
    const { maxRows } = options;
    if (maxRows !== undefined && !(Number.isInteger(maxRows) && maxRows >= 1 && maxRows <= 10000)) {
      throw new TypeError('DION.toGBNF: maxRows must be an integer from 1 to 10000');
    }
    rules.push(['root', `${lit(`@Table[${name}] ${header}\n`)} ${maxRows ? `row{0,${maxRows}}` : 'row*'}`]);
    rules.push(['row', `${model.fields.map((_, i) => `c${i + 1}`).join(' "|" ')} "\\n"`]);
    model.fields.forEach((f, i) => {
      let rule;
      if (f.symbol === '$') { rule = i === 0 ? 'first-cell-text' : 'cell-text'; need(rule, 'quoted-cell', i === 0 ? 'first-raw-cell' : 'raw-cell'); }
      else if (f.symbol === '#') { rule = 'number'; need(rule); }
      else if (f.symbol === '?') { rule = 'boolean'; need(rule); }
      else { rule = 'datetime'; need(rule); }
      if (nulls) need('null');
      rules.push([`c${i + 1}`, `${orNull(rule)}  # ${f.symbol}${f.name}`]);
    });
  } else {
    rules.push(['root', `${lit(`@Struct[${name}]\n`)} ${model.fields.map((_, i) => `f${i + 1}`).join(' ')}`]);
    model.fields.forEach((f, i) => {
      let symbol = f.symbol;
      let rule;
      if (f.isArray) {
        if (f.symbol === '$') { rule = 'list'; need('list', 'list-item'); }
        else if (TYPED_LIST[f.symbol]) {
          // Typed list (Data Model §8): items of the symbol's scalar, ~ is null.
          const item = TYPED_LIST[f.symbol];
          rule = `${item}-list`;
          need(item);
          if (nulls) need('null');
          const it = nulls ? `(null | ${item})` : item;
          if (!rules.some(([n]) => n === rule)) rules.push([rule, `"[" (${it} (", " ${it}){0,255})? "]"`]);
        } else {
          throw new TypeError(`DION.toGBNF: "${f.symbol}${f.name}[]" has no text form; `
            + 'lists are $field[], #field[], ?field[] or *field[] (or a separate @Table)');
        }
      } else if (f.symbol === '$') { rule = 'text'; need('text', 'raw-text', 'quoted'); }
      else if (f.symbol === '#') { rule = 'number'; need(rule); }
      else if (f.symbol === '?') { rule = 'boolean'; need(rule); }
      else if (f.symbol === '*') { rule = 'datetime'; need(rule); }
      else if (f.symbol === '%') {
        rule = 'map';
        need('map', 'map-entry', 'map-val', ...Object.keys(MAP_AND_LIST).filter((k) => k === 'map-key' || k.startsWith('mk') || k === 'map-key-rest'));
      }
      else { rule = 'list'; need('list', 'list-item'); symbol = '&'; }
      if (nulls) need('null');
      rules.push([`f${i + 1}`, `${lit(`${symbol}${f.name}=`)} (${orNull(rule)}) "\\n"`]);
    });
  }

  const all = { ...COMMON, ...STRUCT_TEXT, ...CELL_TEXT, ...MAP_AND_LIST };
  for (const [n, body] of Object.entries(all)) if (used.has(n)) rules.push([n, body]);

  const title = `# DION — @Model[${model.name || name}] as ${as === 'table' ? '@Table' : '@Struct'}[${name}]. `
    + 'Generated by DION.toGBNF; start rule: root.';
  return `${title}\n${rules.map(([n, b]) => `${n} ::= ${b}`).join('\n')}\n`;
}

module.exports = { toGBNF };
