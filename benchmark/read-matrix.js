'use strict';

/**
 * Read matrix: each DION data shape against JSON.parse, with the
 * same data. It is a baseline: run it before and after each
 * optimization and compare.
 *
 * For each case: the DION text (written by DION.stringify, which is what a
 * user receives), the JSON of the same data, the median read time of both and
 * which path DION read it through (@Table mirror, shape-cache or reference
 * parser).
 *
 * Each case runs in its own process: the shape-cache has a brake (it stops
 * learning after many documents it cannot specialize), and one
 * case must not contaminate the next.
 *
 * Usage: npm run benchmark:read
 *        npm run benchmark:read -- --json          (writes benchmark/results/read-matrix-YYYY-MM-DD.json)
 *        npm run benchmark:read -- --one-process   (every case in the same process, in order:
 *                                                   shows whether one case hurts the next)
 *
 * The generated data (names, keys, values) stays in Portuguese, as in the saved results.
 */

const fs = require('fs');
const { spawnSync } = require('child_process');
const path = require('path');
const DION = require(path.join(__dirname, '..', 'src'));
const { tryTableMirror, readTableBody } = require(path.join(__dirname, '..', 'src', 'table-mirror'));
const { generateProfileA, generateProfileB } = require('./fixtures/generator');

// ── Data (deterministic) ───────────────────────────────────

let seed = 2026;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const NAMES = ['Maria Silva', 'João Santos', 'Ana Oliveira', 'Pedro Costa', 'Lucia Ferreira', 'Carlos Souza'];
const CITIES = ['São Paulo', 'Rio de Janeiro', 'Recife', 'Curitiba', 'Salvador'];

function users(n, unique) {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    name: unique ? `User ${i} ${Math.floor(rnd() * 1e6)}` : NAMES[i % NAMES.length],
    email: `u${i}@example.com`,
    age: 18 + (i % 60),
    active: i % 3 !== 0,
    balance: Math.round(rnd() * 1e6) / 100,
    city: CITIES[i % CITIES.length],
  }));
}
function withNullsAndDates(n) {
  return users(n, false).map((u, i) => ({
    ...u,
    nickname: i % 4 === 0 ? null : `nick${i % 7}`,
    created: `2026-0${1 + (i % 9)}-1${i % 10}T10:00:00Z`,
  }));
}
function withQuotes(n) {
  return users(n, false).map((u, i) => ({ ...u, obs: ['a, b', 'x: y', 'price $5', '50% off', 'a|b'][i % 5] }));
}
function orders(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: 1000 + i,
    date: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T00:00:00Z`,
    customer: { name: NAMES[i % NAMES.length], city: CITIES[i % CITIES.length] },
    items: Array.from({ length: 1 + (i % 4) }, (_, k) => ({ sku: `SKU-${k}`, qty: 1 + (k % 3), price: 10 + k * 2.5 })),
    total: 100 + i,
    status: ['paid', 'shipped', 'delivered'][i % 3],
  }));
}
function irregular(n) {
  // A different shape per item: only "- " items can represent it.
  return Array.from({ length: n }, (_, i) => (i % 2 === 0
    ? { id: i, customer: { name: NAMES[i % 6] }, items: [{ sku: 'A', qty: 1 }] }
    : { id: i, customer: null, note: 'no customer' }));
}
function bigStruct(seedN, tag) {
  const o = {};
  for (let s = 0; s < 50; s++) {
    const sec = {};
    for (let f = 0; f < 40; f++) {
      const m = f % 4, k = `field_${f}${tag}`;
      sec[k] = m === 0 ? (f * 7 + seedN) % 1000 : m === 1 ? `value ${s}-${f}-${seedN}` : m === 2 ? ((f + seedN) % 3 === 0)
        : { host: `h${f}.example.com`, port: 5000 + ((f + seedN) % 100), active: true };
    }
    o[`section_${s}`] = sec;
  }
  return o;
}

// ── Measurement ───────────────────────────────────────────────────

/** Median (ms) of fn over the texts, in batches of at least ~5 ms. */
function median(fn, inputs, rounds = 25) {
  let k = 0;
  for (let i = 0; i < 30; i++) fn(inputs[k++ % inputs.length]);
  let batch = 1;
  for (;;) {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < batch; i++) fn(inputs[k++ % inputs.length]);
    if (Number(process.hrtime.bigint() - t0) / 1e6 > 5 || batch > 1e6) break;
    batch *= 2;
  }
  const times = [];
  for (let r = 0; r < rounds; r++) {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < batch; i++) fn(inputs[k++ % inputs.length]);
    times.push(Number(process.hrtime.bigint() - t0) / 1e6 / batch);
  }
  times.sort((a, b) => a - b);
  return times[times.length >> 1];
}

function readPath(text) {
  if (tryTableMirror(text)) return 'mirror';
  // A document with other blocks: each @Table the mirror reads comes ready from the lexer.
  const re = /^[ ]*@Table\[[^\]\n]*\]([^\n]*)\n/gm;
  for (let m; (m = re.exec(text));) {
    if (readTableBody(text, m.index + m[0].length, m[1].trim())) return 'reference + mirror';
  }
  if (/^[ \t]*@(?:Table|Blob|Stream|Model|Sign|Nonce|Schema)\[/m.test(text)) return 'reference';
  return 'shape-cache / reference';
}

const plain = (v) => JSON.parse(JSON.stringify(v));

/**
 * One case: a list of documents (data) → equivalent DION and JSON texts.
 * `repeat`: the same shape read several times (the shape-cache learns).
 */
function runCase(name, docs, opts = {}) {
  const profile = opts.profile || 'canonical';
  const dions = docs.map((d) => DION.stringify({ metadata: {}, data: d }, { profile }));
  const jsons = docs.map((d) => JSON.stringify(d));
  for (let i = 0; i < Math.min(docs.length, 3); i++) {
    const got = plain(DION.parse(dions[i]).data);
    if (JSON.stringify(got) !== JSON.stringify(plain(docs[i]))) throw new Error(`${name}: DION did not read the same`);
  }
  const tj = median((s) => JSON.parse(s), jsons);
  const td = median((s) => DION.parse(s), dions);
  return {
    case: name, profile, path: readPath(dions[0]),
    jsonMs: tj, dionMs: td, ratio: td / tj,
    bytes: dions[0].length / jsons[0].length,
  };
}

const cases = [
  ['Table 100 rows', [{ t: users(100, false) }]],
  ['Table 1,000 rows', [{ t: users(1000, false) }]],
  ['Table 1,000 rows (llm profile)', [{ t: users(1000, false) }], { profile: 'llm' }],
  ['Table 100,000 rows, unique strings', [{ t: users(100000, true) }]],
  ['Table 1,000 with nulls and dates', [{ t: withNullsAndDates(1000) }]],
  ['Table 1,000 with strings that need quotes', [{ t: withQuotes(1000) }]],
  ['Table 1,000 inside a document with another block', [{ cfg: { version: 1 }, t: users(1000, false) }]],
  ['Nested orders (200, nested header)', [{ orders: orders(200) }]],
  ['List column (profile A: 100 with tags and object)', [generateProfileA(100)]],
  ['"- " items (200, different shapes)', [{ l: irregular(200) }]],
  ['Small config, repeated shape', [generateProfileB()]],
  ['Small config, repeated shape (llm profile)', [generateProfileB()], { profile: 'llm' }],
  ['Large struct, repeated shape', Array.from({ length: 8 }, (_, i) => bigStruct(i, ''))],
  ['Large struct, always a different shape', Array.from({ length: 400 }, (_, i) => bigStruct(i, `_${i}`))],
];

const only = process.argv.indexOf('--case');
if (only !== -1) {
  const [name, docs, opts] = cases[Number(process.argv[only + 1])];
  process.stdout.write(JSON.stringify(runCase(name, docs, opts)));
  process.exit(0);
}

const oneProcess = process.argv.includes('--one-process');
const results = [];
for (let i = 0; i < cases.length; i++) {
  if (oneProcess) {
    const [name, docs, opts] = cases[i];
    results.push(runCase(name, docs, opts));
  } else {
    const run = spawnSync(process.execPath, [__filename, '--case', String(i)], { encoding: 'utf8', env: process.env });
    if (run.status !== 0) throw new Error(`case ${cases[i][0]} failed:\n${run.stderr}`);
    results.push(JSON.parse(run.stdout));
  }
  process.stderr.write('.');
}
process.stderr.write('\n');

const fmt = (ms) => (ms >= 1 ? `${ms.toFixed(2)} ms` : ms >= 0.01 ? `${ms.toFixed(3)} ms` : `${(ms * 1000).toFixed(1)} µs`);
console.log(`Mode: ${DION.isNativeAvailable() ? 'with the Rust accelerator' : 'JavaScript only'} · Node ${process.version}`
  + `${oneProcess ? ' · every case in a single process' : ''}\n`);
console.log('| case | path | JSON.parse | DION | DION ÷ JSON | DION ÷ JSON bytes |');
console.log('|---|---|---|---|---|---|');
for (const r of results) {
  console.log(`| ${r.case} | ${r.path} | ${fmt(r.jsonMs)} | ${fmt(r.dionMs)} | **${r.ratio.toFixed(2)}x** | ${Math.round(r.bytes * 100)}% |`);
}

if (process.argv.includes('--json') && !oneProcess) {
  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `read-matrix-${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(file, JSON.stringify({ node: process.version, native: DION.isNativeAvailable(), results }, null, 2) + '\n');
  console.log(`\nWritten to ${path.relative(path.join(__dirname, '..'), file)}`);
}
