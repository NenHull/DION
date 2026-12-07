'use strict';

/**
 * DION @Struct (configs / request bodies) vs JSON.parse, through the public API.
 * Usage: npm run benchmark:struct
 *        DION_DISABLE_NATIVE=1 npm run benchmark:struct   (JavaScript-only mode)
 *
 * Scenarios:
 * - "repeated shape": the same skeleton with values that change on every call
 *   (the request body of a single route) — the case the shape-cache
 *   exists for;
 * - "always different": each document has new keys (the cache's worst case).
 * Prints a Markdown table of medians; DION/JSON < 1 = DION faster.
 */

const DION = require('..');

let sink;

function median(fn, inputs, minMs = 600) {
  let i = 0;
  const next = () => inputs[i++ % inputs.length];
  for (let w = 0; w < 3000; w++) sink = fn(next());
  const samples = [];
  const end = Date.now() + minMs;
  while (Date.now() < end || samples.length < 40) {
    const t = process.hrtime.bigint();
    for (let k = 0; k < 10; k++) sink = fn(next());
    samples.push(Number(process.hrtime.bigint() - t) / 10 / 1e3);
  }
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
}

function makeConfig(sections, fields, seed, keyTag = '') {
  const o = {};
  for (let s = 0; s < sections; s++) {
    const sec = {};
    for (let f = 0; f < fields; f++) {
      const m = f % 4;
      const key = `field_${f}${keyTag}`;
      sec[key] = m === 0 ? (f * 7 + seed) % 1000
        : m === 1 ? `value ${s}-${f}-${seed}`
        : m === 2 ? ((f + seed) % 3 === 0)
        : { host: `h${f}.example.com`, port: 5000 + ((f + seed) % 100), active: true };
    }
    o[`section_${s}`] = sec;
  }
  return o;
}

function toDion(obj) {
  let out = '';
  const field = (k, v, ind) => {
    if (typeof v === 'number') return `${ind}#${k} = ${v}\n`;
    if (typeof v === 'boolean') return `${ind}?${k} = ${v ? 1 : 0}\n`;
    if (typeof v === 'string') return `${ind}$${k} = ${v}\n`;
    let s = `${ind}+${k}:\n`;
    for (const [kk, vv] of Object.entries(v)) s += field(kk, vv, ind + '  ');
    return s;
  };
  for (const [name, body] of Object.entries(obj)) {
    out += `@Struct[${name}]\n`;
    for (const [k, v] of Object.entries(body)) out += field(k, v, '  ');
  }
  return out;
}

const flat = (s) => Buffer.from(s).toString(); // as it arrives from the network

// The path from before the shape-cache, to prove there was no regression.
const { parse: parseReference } = require('../src/parser/parser');
const before = DION.isNativeAvailable()
  ? (s) => DION.parseDocumentNative(s)
  : (s) => parseReference(s);

console.log(`Mode: ${DION.isNativeAvailable() ? 'native' : 'JavaScript only'}\n`);
console.log('| size | scenario | JSON.parse | DION before | DION now | now/JSON | DION/JSON bytes |');
console.log('|---|---|---|---|---|---|---|');
for (const [label, sections, fields] of [['small', 3, 8], ['medium', 10, 20], ['large', 50, 40]]) {
  for (const scenario of ['repeated shape', 'always different']) {
    const n = scenario === 'repeated shape' ? 64 : 4096;
    const objs = Array.from({ length: n }, (_, i) =>
      makeConfig(sections, fields, i, scenario === 'always different' ? `_${i}` : ''));
    const jsons = objs.map((o) => flat(JSON.stringify(o)));
    const dions = objs.map((o) => flat(toDion(o)));
    const tj = median((s) => JSON.parse(s), jsons);
    const tb = median(before, dions);
    const td = median((s) => DION.parseDocument(s), dions);
    const bytes = dions[0].length / jsons[0].length;
    console.log(`| ${label} | ${scenario} | ${tj.toFixed(2)} µs | ${tb.toFixed(2)} µs | ${td.toFixed(2)} µs | **${(td / tj).toFixed(2)}x** | ${(bytes * 100).toFixed(0)}% |`);
  }
}
