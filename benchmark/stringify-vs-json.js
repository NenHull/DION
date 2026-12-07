'use strict';

/**
 * Writing: DION.stringify (canonical form and llm profile) × JSON.stringify,
 * through the public API, on the same data.
 *
 * Usage: npm run benchmark:stringify
 *        DION_SRC=<src folder of another version> node benchmark/stringify-vs-json.js
 *        (to compare before × after)
 * Prints medians; DION/JSON > 1 = DION slower.
 */

const path = require('path');
const DION = require(process.env.DION_SRC || path.join(__dirname, '..', 'src'));
const { generateProfileB } = require('./fixtures/generator');

let sink;
function bench(fn, minMs = 400) {
  for (let i = 0; i < 20; i++) sink = fn();
  const t = [];
  const end = Date.now() + minMs;
  while (Date.now() < end || t.length < 30) {
    // Batches: writing a config takes ~µs, below the clock's useful resolution.
    const reps = t.length === 0 ? 1 : Math.max(1, Math.round(0.2 / Math.max(t[0], 1e-4)));
    const s = process.hrtime.bigint();
    for (let r = 0; r < reps; r++) sink = fn();
    t.push(Number(process.hrtime.bigint() - s) / 1e6 / reps);
  }
  t.sort((a, b) => a - b);
  return t[t.length >> 1];
}

const NAMES = ['Maria Silva', 'João Santos', 'Ana Oliveira', 'Pedro Costa', 'Lucia Ferreira'];
const rowsOf = (n) => Array.from({ length: n }, (_, i) => ({
  id: i + 1,
  name: NAMES[i % NAMES.length],
  price: Math.round(i * 137) / 100,
  active: i % 3 !== 0,
  created: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00Z`,
}));

const cases = [['config (profile B)', generateProfileB()]];
for (const n of [100, 1000, 10000, 100000]) cases.push([`table ${n.toLocaleString('en-US')} rows`, { t: rowsOf(n) }]);

const f = (v) => (v < 0.1 ? v.toFixed(4) : v.toFixed(3)) + ' ms';
console.log('| data | JSON.stringify | DION canonical | DION/JSON | DION llm profile | llm/JSON |');
console.log('|---|---|---|---|---|---|');
for (const [name, data] of cases) {
  const doc = { metadata: {}, data };
  // Checks that the output reads back the same data before measuring.
  const back = DION.parseDocument(DION.stringify(doc)).data;
  if (JSON.stringify(back) !== JSON.stringify(data)) throw new Error(`${name}: the output does not read back the same`);
  const tJson = bench(() => JSON.stringify(data));
  const tCanon = bench(() => DION.stringify(doc));
  const tLlm = bench(() => DION.stringify(doc, { profile: 'llm' }));
  console.log(`| ${name} | ${f(tJson)} | ${f(tCanon)} | **${(tCanon / tJson).toFixed(2)}x** | ${f(tLlm)} | **${(tLlm / tJson).toFixed(2)}x** |`);
}
