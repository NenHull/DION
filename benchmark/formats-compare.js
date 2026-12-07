'use strict';

/**
 * Broad format comparison: the same data in JSON, DION, YAML, TOML,
 * XML, CSV, TOON, MessagePack, CBOR and Protobuf.
 *
 * For each format and dataset it measures:
 *   - writing and reading (median, ms; batches for µs timings);
 *   - size in bytes, with gzip, and o200k tokens (text formats);
 *   - fidelity: is what comes back from reading equal to what was written, with
 *     the same types? If not, the 1st difference (e.g. "null disappeared").
 *
 * Usage: npm run benchmark:formats            (prints Markdown tables)
 *        npm run benchmark:formats -- --json  (writes benchmark/results/formats-YYYY-MM-DD.json)
 *
 * Libraries (devDependencies, exact versions): js-yaml, smol-toml,
 * fast-xml-parser, papaparse, @toon-format/toon, @msgpack/msgpack, cbor-x,
 * protobufjs, js-tiktoken. Each one used with its default options, except where
 * noted (CSV with dynamicTyping, XML with declared arrays).
 */

const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const DION = require(path.join(__dirname, '..', 'src'));
const yaml = require('js-yaml');
const TOML = require('smol-toml');
const { XMLParser, XMLBuilder } = require('fast-xml-parser');
const Papa = require('papaparse');
const msgpack = require('@msgpack/msgpack');
const cbor = require('cbor-x');
const protobuf = require('protobufjs');
const { getEncoding } = require('js-tiktoken');
const { generateProfileB } = require('./fixtures/generator');

const enc = getEncoding('o200k_base');

// ── Data ─────────────────────────────────────────────────────

const NAMES = ['Maria Silva', 'João Santos', 'Ana Oliveira', 'Pedro Costa', 'Lucia Ferreira', 'Carlos Souza'];
const CITIES = ['São Paulo', 'Rio de Janeiro', 'Belo Horizonte', 'Curitiba', 'Recife'];
function users(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    name: NAMES[i % NAMES.length],
    email: `user${i + 1}@example.com`,
    city: CITIES[i % CITIES.length],
    age: 18 + (i * 7) % 60,
    balance: Math.round(((i * 7919) % 100000)) / 100,
    active: i % 3 !== 0,
    created: `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}T10:${String(i % 60).padStart(2, '0')}:00Z`,
    nickname: i % 4 === 0 ? null : `u${i}`,
  }));
}
function orders(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: 1000 + i,
    customer: { name: NAMES[i % NAMES.length], city: CITIES[i % CITIES.length] },
    items: Array.from({ length: 1 + (i % 4) }, (_, j) => ({ sku: `SKU-${(i + j) % 9}`, qty: 1 + j, price: 9.9 + j * 10 })),
    paid: i % 2 === 0,
  }));
}

const DATASETS = [
  { key: 'table', title: 'Table: 1,000 flat records (9 fields, with nulls and dates)', root: { users: users(1000) } },
  { key: 'config', title: 'Config: nested object (the runner\'s profile B)', root: generateProfileB() },
  { key: 'nested', title: 'Nested: 200 orders, each with a customer and a list of items', root: { orders: orders(200) } },
  {
    key: 'types',
    title: 'Types: one record with tricky values (fidelity reference)',
    root: {
      values: {
        text: 'Hello, world', empty: '', numberAsText: '007', boolAsText: 'true', nullAsText: 'null',
        multiline: 'line 1\nline 2', edgeSpaces: ' x ', unicode: 'café 日本 🎉',
        integer: 42, decimal: 3.14, negative: -7, large: 9007199254740991, zero: 0,
        boolTrue: true, boolFalse: false, nullValue: null, date: '2026-11-24T10:00:00Z',
        list: [1, 2, 3], textList: ['a', 'b,c'], emptyList: [], emptyObject: {},
      },
    },
  },
];

// ── Protobuf: a schema only for the table (it needs a declared schema) ──

const pbRoot = protobuf.Root.fromJSON({
  nested: {
    User: {
      fields: {
        id: { type: 'int32', id: 1 }, name: { type: 'string', id: 2 }, email: { type: 'string', id: 3 },
        city: { type: 'string', id: 4 }, age: { type: 'int32', id: 5 }, balance: { type: 'double', id: 6 },
        active: { type: 'bool', id: 7 }, created: { type: 'string', id: 8 },
        nickname: { type: 'string', id: 9, options: { proto3_optional: true } },
      },
      oneofs: { _nickname: { oneof: ['nickname'] } },
    },
    Users: { fields: { users: { rule: 'repeated', type: 'User', id: 1 } } },
  },
});
const PbUsers = pbRoot.lookupType('Users');
const PB_TO_OBJECT = { longs: Number, defaults: true, arrays: true, oneofs: false };

// ── Formats ──────────────────────────────────────────────────

const xmlBuilder = new XMLBuilder({ format: false });
const xmlParser = new XMLParser({
  // Without this, a list with 1 item comes back as an object: declares the lists.
  isArray: (name) => ['users', 'orders', 'items', 'cors_origins', 'list', 'textList', 'emptyList'].includes(name),
});

const FORMATS = [
  { name: 'JSON', kind: 'text', encode: (d) => JSON.stringify(d), decode: (t) => JSON.parse(t) },
  { name: 'DION', kind: 'text', encode: (d) => DION.stringify({ metadata: {}, data: d }), decode: (t) => DION.parseDocument(t).data },
  { name: 'DION llm', kind: 'text', encode: (d) => DION.stringify({ metadata: {}, data: d }, { profile: 'llm' }), decode: (t) => DION.parseDocument(t).data },
  { name: 'YAML', kind: 'text', encode: (d) => yaml.dump(d), decode: (t) => yaml.load(t) },
  { name: 'TOML', kind: 'text', encode: (d) => TOML.stringify(d), decode: (t) => TOML.parse(t) },
  { name: 'XML', kind: 'text', encode: (d) => xmlBuilder.build({ root: d }), decode: (t) => xmlParser.parse(t).root },
  {
    name: 'CSV', kind: 'text', only: ['table'],
    encode: (d) => Papa.unparse(d.users),
    decode: (t) => ({ users: Papa.parse(t, { header: true, dynamicTyping: true, skipEmptyLines: true }).data }),
  },
  { name: 'TOON', kind: 'text', encode: (d) => require('@toon-format/toon').encode(d), decode: (t) => require('@toon-format/toon').decode(t) },
  { name: 'MessagePack', kind: 'binary', encode: (d) => msgpack.encode(d), decode: (b) => msgpack.decode(b) },
  { name: 'CBOR', kind: 'binary', encode: (d) => cbor.encode(d), decode: (b) => cbor.decode(b) },
  {
    name: 'Protobuf', kind: 'binary', only: ['table'],
    encode: (d) => PbUsers.encode(PbUsers.fromObject(d)).finish(),
    decode: (b) => PbUsers.toObject(PbUsers.decode(b), PB_TO_OBJECT),
  },
];

// ── Measurement ───────────────────────────────────────────────────

let sink;
function bench(fn, minMs = 300) {
  for (let i = 0; i < 5; i++) sink = fn();
  const t = [];
  const end = Date.now() + minMs;
  while (Date.now() < end || t.length < 15) {
    const reps = t.length === 0 ? 1 : Math.max(1, Math.round(0.5 / Math.max(t[0], 1e-4)));
    const s = process.hrtime.bigint();
    for (let r = 0; r < reps; r++) sink = fn();
    t.push(Number(process.hrtime.bigint() - s) / 1e6 / reps);
  }
  t.sort((a, b) => a - b);
  return t[t.length >> 1];
}

const typeName = (v) => (v === null ? 'null' : v === undefined ? 'missing' : Array.isArray(v) ? 'list'
  : v instanceof Date ? 'Date' : typeof v === 'object' ? 'object' : typeof v === 'number' ? 'number'
    : typeof v === 'string' ? 'text' : typeof v === 'boolean' ? 'boolean' : typeof v);

const show = (v) => (v instanceof Date ? 'Date' : JSON.stringify(v));
/** "text \"007\"", "number 7", "null", "missing", "Date"… */
const describe = (t, v) => (t === 'text' || t === 'number' || t === 'boolean' ? `${t} ${show(v)}` : t);

/** Every difference between the original and what was read (type or value). */
function diffs(a, b, where, out) {
  const ta = typeName(a), tb = typeName(b);
  const at = where || 'root';
  if (ta !== tb) {
    out.push(`${at}: ${describe(ta, a)} became ${describe(tb, b)}`);
  } else if (ta === 'list') {
    if (a.length !== b.length) out.push(`${at}: list of ${a.length} became ${b.length}`);
    else for (let i = 0; i < a.length; i++) diffs(a[i], b[i], `${where}[${i}]`, out);
  } else if (ta === 'object') {
    for (const k of Object.keys(a)) diffs(a[k], b[k], where ? `${where}.${k}` : k, out);
    for (const k of Object.keys(b)) if (!(k in a)) out.push(`${where ? `${where}.` : ''}${k}: extra field`);
  } else if (!Object.is(a, b) && !(a === 0 && b === 0)) {
    out.push(`${at}: ${show(a)} became ${show(b)}`);
  }
  return out;
}

/**
 * "identical" or the differences, grouped: a list index becomes [] and the
 * sample value goes away, so a thousand rows with the same problem give a
 * single entry (e.g. "users[].nickname: null became missing").
 */
function fidelity(orig, back) {
  const all = diffs(orig, back, '', []);
  if (all.length === 0) return { ok: true, text: 'identical', issues: [] };
  const groups = new Map();
  for (const d of all) {
    const g = d.replace(/\[\d+\]/g, '[]');
    const key = g.replace(/ (text|number|Date) .*$/, ' $1');
    if (!groups.has(key)) groups.set(key, g.length > 90 ? g.slice(0, 87) + '…' : g);
  }
  const issues = [...groups.values()];
  return { ok: false, text: issues.slice(0, 3).join('; ') + (issues.length > 3 ? ` (+${issues.length - 3})` : ''), issues };
}

const results = {};
for (const ds of DATASETS) {
  const rows = [];
  for (const f of FORMATS) {
    if (f.only && !f.only.includes(ds.key)) continue;
    let encoded;
    try {
      encoded = f.encode(ds.root);
    } catch (e) {
      rows.push({ format: f.name, kind: f.kind, error: `does not write: ${String(e.message).split('\n')[0].slice(0, 90)}` });
      continue;
    }
    let back;
    try {
      back = f.decode(encoded);
    } catch (e) {
      rows.push({ format: f.name, kind: f.kind, error: `does not read back its own output: ${String(e.message).split('\n')[0].slice(0, 80)}` });
      continue;
    }
    const bytes = typeof encoded === 'string' ? Buffer.byteLength(encoded) : encoded.byteLength;
    rows.push({
      format: f.name,
      kind: f.kind,
      bytes,
      gzip: zlib.gzipSync(typeof encoded === 'string' ? Buffer.from(encoded) : encoded).byteLength,
      tokens: typeof encoded === 'string' ? enc.encode(encoded).length : null,
      encodeMs: bench(() => f.encode(ds.root)),
      decodeMs: bench(() => f.decode(encoded)),
      fidelity: fidelity(ds.root, back),
    });
  }
  results[ds.key] = { title: ds.title, rows };
}

// ── Output ─────────────────────────────────────────────────────

const ms = (v) => (v < 0.1 ? v.toFixed(4) : v < 10 ? v.toFixed(3) : v.toFixed(1));
const nf = (v) => v.toLocaleString('en-US');
console.log(`Node ${process.version} · ${new Date().toISOString().slice(0, 10)}\n`);
for (const [key, { title, rows }] of Object.entries(results)) {
  const json = rows.find((r) => r.format === 'JSON');
  console.log(`### ${title}\n`);
  console.log('| format | write | read | bytes | gzip | o200k tokens | fidelity |');
  console.log('|---|---|---|---|---|---|---|');
  for (const r of rows) {
    if (r.error) { console.log(`| ${r.format} | — | — | — | — | — | ${r.error} |`); continue; }
    const rel = (v, b) => (b ? ` (${Math.round((v / b) * 100)}%)` : '');
    console.log(`| ${r.format} | ${ms(r.encodeMs)} ms | ${ms(r.decodeMs)} ms | ${nf(r.bytes)}${rel(r.bytes, json.bytes)} | ${nf(r.gzip)} | ${r.tokens === null ? '—' : nf(r.tokens) + rel(r.tokens, json.tokens)} | ${r.fidelity.text} |`);
  }
  console.log('');
  void key;
}

if (process.argv.includes('--json')) {
  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `formats-${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(file, JSON.stringify({ node: process.version, results }, null, 2) + '\n');
  console.log(`Results saved to ${path.relative(process.cwd(), file)}`);
}
