'use strict';

/**
 * Portable JavaScript (PENDING §5): `Uint8Array`/`ArrayBuffer` input,
 * Web Streams, HMAC through Web Crypto, Node's ESM entry point and the browser
 * bundle (`browser/dion.browser.mjs`) running without `Buffer` or `require`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DION = require('../src');
const ROOT = path.join(__dirname, '..');

const TEXT = '@Struct[a]\n  $name = São Paulo\n  #n = 1\n';

test('parseDocument/validate/parseTable aceitam Uint8Array e ArrayBuffer', () => {
  const bytes = new TextEncoder().encode(TEXT);
  const expected = { a: { name: 'São Paulo', n: 1 } };
  assert.deepEqual(JSON.parse(JSON.stringify(DION.parseDocument(bytes).data)), expected);
  assert.deepEqual(JSON.parse(JSON.stringify(DION.parseDocument(bytes.buffer).data)), expected);
  assert.equal(DION.validate(bytes).valid, true);
  const table = DION.parseTable(new TextEncoder().encode('@Table[t] $x | #y\na | 1\n'));
  assert.equal(table.t.length, 1);
  assert.throws(() => DION.parseDocument(42), TypeError);
});

test('the Node stream does not corrupt a multibyte character split across chunks', async () => {
  const bytes = Buffer.from('@Stream[s] $city | #n\nSão Paulo | 1\n', 'utf8');
  const cut = bytes.indexOf(0xc3) + 1; // in the middle of the "ã"
  const parser = DION.createStreamParser();
  const events = [];
  parser.on('data', (e) => events.push(e));
  const done = new Promise((resolve, reject) => { parser.on('end', resolve); parser.on('error', reject); });
  parser.write(bytes.subarray(0, cut));
  parser.end(bytes.subarray(cut));
  await done;
  assert.equal(events[0].data.city, 'São Paulo');
});

test('createWebStreamParser: TransformStream with text and bytes', async () => {
  const enc = new TextEncoder();
  const chunks = ['@Stream[s] $city | #n\nSã', enc.encode('o Paulo | 1\nRio'), ' | 2'];
  const source = new ReadableStream({
    start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); },
  });
  const rows = [];
  for await (const event of source.pipeThrough(DION.createWebStreamParser())) rows.push(event);
  assert.deepEqual(rows.map((r) => ({ ...r.data })), [{ city: 'São Paulo', n: 1 }, { city: 'Rio', n: 2 }]);
  assert.equal(rows[0].stream, 's');
});

test('signHMAC/verifyHMAC (Web Crypto) give the same hash as HMACVerifier', async () => {
  const { HMACVerifier } = require('../src/security/hmac');
  const doc = DION.parseDocument(TEXT);
  const hash = new HMACVerifier({ secretKey: 'segredo' }).sign(doc);
  assert.equal(await DION.signHMAC(doc, 'segredo'), hash);
  assert.equal(await DION.verifyHMAC(doc, 'segredo', hash), true);
  assert.equal(await DION.verifyHMAC(doc, 'other', hash), false);
  assert.equal(await DION.verifyHMAC(doc, 'segredo', ''), false);
});

test('Node ESM entry point (import)', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import DION, { parseDocument, stringify } from 'dion-notation';
    const doc = parseDocument('@Struct[a]\\n  #n = 1\\n');
    console.log(JSON.stringify([typeof DION.parseDocument, doc.data.a.n, stringify(doc)]));
  `], { cwd: ROOT, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), ['function', 1, '@Struct[a]\n  #n = 1\n']);
});

test('browser bundle up to date with src/', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-browser.js'), '--check'], { encoding: 'utf8' });
});

test('browser bundle runs without Buffer and without require', () => {
  const file = path.join(ROOT, 'browser', 'dion.browser.mjs');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    delete globalThis.Buffer;
    if (!globalThis.crypto) globalThis.crypto = (await import('node:crypto')).webcrypto; // Node 18: no global Web Crypto (browsers have one)
    if (typeof require !== 'undefined') throw new Error('require visible');
    const DION = (await import(${JSON.stringify('file:///' + file.replace(/\\/g, '/'))})).default;
    const bytes = new TextEncoder().encode('@Struct[a]\\n  $name = São\\n  port=8080\\n@Table[t] $x | ?y\\nx\\\\|z | 1\\n');
    const doc = DION.parseDocument(bytes);
    const llm = DION.stringify(doc, { profile: 'llm' });
    const back = DION.parseDocument(llm).data;
    const rows = [];
    const src = new ReadableStream({ start(c) { c.enqueue('@Stream[s] #n | $x\\n1 | a\\n'); c.close(); } });
    for await (const e of src.pipeThrough(DION.createWebStreamParser())) rows.push(e.data.n);
    const hash = await DION.signHMAC(doc, 'k');
    console.log(JSON.stringify({
      data: doc.data, same: JSON.stringify(back) === JSON.stringify(doc.data), rows,
      ok: await DION.verifyHMAC(doc, 'k', hash), native: DION.isNativeAvailable(), version: DION.version,
      invalid: DION.validate('@Struct[a]\\n  ^x = 1\\n').errors[0].code,
    }));
  `], { cwd: ROOT, encoding: 'utf8' });
  const r = JSON.parse(out);
  assert.deepEqual(r.data, { a: { name: 'São', port: 8080 }, t: [{ x: 'x|z', y: true }] });
  assert.equal(r.same, true);
  assert.deepEqual(r.rows, [1]);
  assert.equal(r.ok, true);
  assert.equal(r.native, false);
  assert.equal(r.version, DION.version);
  assert.equal(r.invalid, 'UNKNOWN_SYMBOL');
});

test('core/browser parseTable supports { columnar: "typed" }', () => {
  const core = require('../src/core');
  const res = core.parseTable('@Table[t] #id | ?ok | $name\n1 | 1 | Ana\n~ | 0 | ~\n', { columnar: 'typed' });
  assert.ok(res.t.data.id instanceof Float64Array);
  assert.ok(res.t.data.ok instanceof Uint8Array);
  assert.deepEqual([...res.t.validity.id], [1, 0]);
  assert.deepEqual([...res.t.validity.ok], [1, 1]);
  assert.deepEqual(res.t.data.name, ['Ana', null]);
});
