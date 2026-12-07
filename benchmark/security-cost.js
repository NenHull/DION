'use strict';

/**
 * How much it costs to sign and verify a document (HMAC-SHA256 over the canonical
 * form), compared with just reading the document.
 *
 * Usage: npm run benchmark:security
 * Prints medians in ms. "verify" includes canonicalization and the constant-time
 * comparison; it does not include the parse (the receiver has already read the document).
 */

const path = require('path');
const DION = require(path.join(__dirname, '..', 'src'));
const { HMACVerifier } = require(path.join(__dirname, '..', 'src', 'security', 'hmac'));

let sink;
function bench(fn, minMs = 400) {
  for (let i = 0; i < 10; i++) sink = fn();
  const t = [];
  const end = Date.now() + minMs;
  while (Date.now() < end || t.length < 20) {
    const s = process.hrtime.bigint();
    sink = fn();
    t.push(Number(process.hrtime.bigint() - s) / 1e6);
  }
  t.sort((a, b) => a - b);
  return t[t.length >> 1];
}

const NAMES = ['Maria Silva', 'João Santos', 'Ana Oliveira', 'Pedro Costa', 'Lucia Ferreira'];
function tableText(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push(`${i + 1}|${NAMES[i % NAMES.length]}|${(i * 1.37 % 1000).toFixed(2)}|${i % 3 ? 1 : 0}|2026-11-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00Z`);
  }
  return `@Table[t] #id|$name|#price|?active|*created\n${rows.join('\n')}\n`;
}
const CONFIG = '@Struct[app]\n  $name = api\n  #port = 8080\n  ?debug = 0\n  *start = 2026-11-24T10:00:00Z\n  &hosts = [a.local, b.local]\n  %limits = req:100, burst:20\n';

const verifier = new HMACVerifier({ secretKey: 'benchmark-key-not-secret' });
const ms = (v) => v < 0.1 ? v.toFixed(4) : v.toFixed(3);

console.log(`Mode: ${DION.isNativeAvailable && DION.isNativeAvailable() ? 'native' : 'JavaScript only'}\n`);
console.log('| document | read (parseDocument) | sign | verify | verify ÷ read |');
console.log('|---|---|---|---|---|');
for (const [name, text] of [['config (struct)', CONFIG], ['table 100 rows', tableText(100)], ['table 1,000 rows', tableText(1000)], ['table 10,000 rows', tableText(10000)]]) {
  const doc = DION.parseDocument(text);
  const hash = verifier.sign(doc);
  if (!verifier.verify(doc, hash)) throw new Error('the signature should match');
  const tParse = bench(() => DION.parseDocument(text));
  const tSign = bench(() => verifier.sign(doc));
  const tVerify = bench(() => verifier.verify(doc, hash));
  console.log(`| ${name} | ${ms(tParse)} ms | ${ms(tSign)} ms | ${ms(tVerify)} ms | **${(tVerify / tParse).toFixed(2)}x** |`);
}
