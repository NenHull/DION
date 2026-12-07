'use strict';

/**
 * Syntax guide tailored to a DION text that goes into a prompt.
 *
 * No model was trained on DION, so the text goes with a short guide.
 * A fixed guide explains everything the format has (table, struct, lists,
 * nested header...) and costs the same for a simple table. This one looks at
 * the text and explains only what it uses: a table of users takes ~25 tokens,
 * not ~100.
 *
 * It does not check whether the text is valid DION; use `DION.validate` for that.
 */

const PHRASES = {
  pt: {
    intro: 'DION:',
    table: '@Table[t] #a|$b, 1 linha por registro',
    stream: '@Stream[t] #a|$b, 1 linha por registro',
    listCell: '$t[] = lista [a, b] na célula',
    nestedObject: '+o($x|$y) = objeto nas células',
    nestedList: '+l[](#c) = lista nas linhas indentadas abaixo',
    // "1 per line" and true/false: with "k=v;" and "?1/0", models wrote the config
    // on a single line, separated by ";", and "active=1" (read as a number) — Sonnet 5.5, 12/06/2026.
    struct: (untyped, typed) => `@Struct[s]: ${[untyped && 'k=v (true/false)', typed].filter(Boolean).join(' ou ') || 'campos'}, 1 por linha`,
    listValue: '[a, b] = lista',
    object: '+k: objeto (campos indentados)',
    items: '"- " abre um item de lista',
    recordList: '+k[] #a|$b: 1 linha por item',
    map: '%k=a:1, b:2 = mapa',
    blob: '@Blob[t]: linhas "> " = texto',
    quoted: '"..." = texto com escapes',
    types: { $: '$texto', '#': '#número', '?': '?1/0', '*': '*data', '&': '&conjunto [a, b]', '~': '~nulo' },
  },
  en: {
    intro: 'DION:',
    table: '@Table[t] #a|$b, 1 row per record',
    stream: '@Stream[t] #a|$b, 1 row per record',
    listCell: '$t[] = list [a, b] in the cell',
    nestedObject: '+o($x|$y) = object in the cells',
    nestedList: '+l[](#c) = list in the indented lines below',
    struct: (untyped, typed) => `@Struct[s]: ${[untyped && 'k=v (true/false)', typed].filter(Boolean).join(' or ') || 'fields'}, 1 per line`,
    listValue: '[a, b] = list',
    object: '+k: object (indented fields)',
    items: '"- " starts a list item',
    recordList: '+k[] #a|$b: 1 line per item',
    map: '%k=a:1, b:2 = map',
    blob: '@Blob[t]: "> " lines = text',
    quoted: '"..." = text with escapes',
    types: { $: '$text', '#': '#number', '?': '?1/0', '*': '*date', '&': '&set [a, b]', '~': '~null' },
  },
};

const TYPE_ORDER = ['$', '#', '?', '*', '&', '~'];
const NULL_RE = /(^|[|=,[\s])~($|[|,\]\s])/;

/** Symbols and constructs of a column header (`#a|$b[]|+o($x)|+l[](#c)`). */
function readColumns(header, found) {
  for (const raw of header.split('|')) {
    const col = raw.trim().replace(/^\+[^([]*(\[\])?\(/, (m, list) => {
      found[list ? 'nestedList' : 'nestedObject'] = true;
      return '';
    }).replace(/^\(/, '');
    const sym = col[0];
    if (sym in PHRASES.pt.types) found.types.add(sym);
    if (/\[\]\)*$/.test(col) && sym !== '+') found.listCell = true;
  }
}

/** What the text uses, line by line. */
function analyze(text) {
  const found = { types: new Set() };
  let block = '';
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (t === '' || t.startsWith('//') || t === '--') continue;
    if (t[0] === '@') {
      const m = /^@(\w+)\[[^\]]*\]\s*(.*)$/.exec(t);
      block = m ? m[1] : '';
      if (block === 'Table' || block === 'Stream') {
        found[block === 'Table' ? 'table' : 'stream'] = true;
        readColumns(m[2], found);
      } else if (block === 'Struct' || block === 'Route') {
        found.struct = true;
      } else if (block === 'Blob') {
        found.blob = true;
      }
      continue;
    }
    if (block === 'Blob') continue;
    if (NULL_RE.test(t)) found.types.add('~');
    if (block === 'Table' || block === 'Stream') {
      if (/(^|\|)\s*"/.test(t)) found.quoted = true;
      continue;
    }
    // A @Struct line (or an item line, or a +k[] line).
    let f = t;
    if (f.startsWith('- ')) {
      found.items = true;
      f = f.slice(2).trim();
    }
    if (/^\+[^\s:[]+:$/.test(f)) {
      found.object = true;
    } else if (/^\+[^\s[]+\[\]/.test(f)) {
      found.recordList = true;
      readColumns(f.replace(/^\+[^\s[]+\[\]\s*/, ''), found);
    } else if (f[0] === '%') {
      found.map = true;
    } else if (f[0] in PHRASES.pt.types && f[0] !== '~' && /^.[^\s=]+\s*=/.test(f)) {
      found.typed = /^.[^\s=]+ = /.test(f) ? '$k = v' : '$k=v';
      found.types.add(f[0]);
      if (/=\s*"/.test(f)) found.quoted = true;
      if (/=\s*\[/.test(f)) found.listValue = true;
    } else if (/^[^\s=|]+=/.test(f)) {
      found.untyped = true;
      if (/=\s*"/.test(f)) found.quoted = true;
    } else if (f.includes('|')) {
      if (/(^|\|)\s*"/.test(f)) found.quoted = true; // +k[] line or nested-list line
    }
  }
  return found;
}

/**
 * Short guide for the model to read (or write) the given DION text.
 * @param {string} text  the DION that goes into the prompt (preferably `stringify(..., { profile: 'llm' })`)
 * @param {{ lang?: 'en' | 'pt' }} [options] - guide language; default 'en'
 * @returns {string}
 */
function llmGuide(text, options = {}) {
  const lang = options.lang === undefined ? 'en' : options.lang;
  const p = PHRASES[lang];
  if (!p) throw new TypeError(`llmGuide: language "${lang}" not supported (use "en" or "pt")`);
  const f = analyze(text);
  const parts = [];
  const tablePart = [];
  if (f.table) tablePart.push(p.table);
  if (f.stream) tablePart.push(p.stream);
  if (f.listCell) tablePart.push(p.listCell);
  const nested = [];
  if (f.nestedObject) nested.push(p.nestedObject);
  if (f.nestedList) nested.push(p.nestedList);
  if (f.table || f.stream) tablePart.push(...nested);
  if (tablePart.length) parts.push(tablePart.join('; '));
  const structPart = [];
  if (f.struct) structPart.push(p.struct(f.untyped, f.typed));
  if (f.object) structPart.push(p.object);
  if (f.items) structPart.push(p.items);
  if (f.recordList) structPart.push(p.recordList);
  if (!(f.table || f.stream)) structPart.push(...nested);
  if (f.listValue) structPart.push(p.listValue);
  if (f.map) structPart.push(p.map);
  if (structPart.length) parts.push(structPart.join('; '));
  if (f.blob) parts.push(p.blob);
  const legend = TYPE_ORDER.filter((s) => f.types.has(s)).map((s) => p.types[s]);
  if (f.quoted) legend.push(p.quoted);
  if (legend.length) parts.push(legend.join(' '));
  return `${p.intro} ${parts.join('. ')}`.trim();
}

module.exports = { llmGuide };
