'use strict';

/**
 * Test client: downloads and uploads the same table in JSON, DION and DXB to the
 * container's server and checks that the data arrives identical.
 *
 *   node examples/docker-server/client.js [http://localhost:8787]
 *
 * The same DION bytes are read in two ways: DION.parse (rows) and
 * DION.parseTable (columnar, the one that uses the Rust accelerator), called dion-table.
 *
 * Measures, per format: bytes on the wire (with and without gzip), download time,
 * parse on the client and parse on the server (POST /measure). Then it tests the
 * middleware's error cases: invalid DION, wrong charset, body too large and HMAC.
 */

const http = require('http');
const zlib = require('zlib');
const path = require('path');
const assert = require('assert/strict');

const DION = require(path.resolve(__dirname, '../../src'));
const { HMACVerifier } = require(path.resolve(__dirname, '../../src/security/hmac'));
const { generateCustomers } = require('./data');

const BASE = process.argv[2] || 'http://localhost:8787';
const SIZES = [100, 10_000, 100_000];
const FORMATS = ['json', 'dion', 'dion-table', 'dxb'];
const REPETITIONS = 7;
const SECRET = process.env.DION_SECRET_KEY || 'local-test-secret';
const agent = new http.Agent({ keepAlive: true });

function request(method, route, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = process.hrtime.bigint();
    const req = http.request(BASE + route, { method, headers, agent }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(parts),
        ms: Number(process.hrtime.bigint() - t0) / 1e6,
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const kb = (b) => (b / 1024).toFixed(1).padStart(9);
const ms = (x) => x.toFixed(2).padStart(8);

// dion-table: the same bytes as dion, read by DION.parseTable (columnar,
// the path that uses the Rust accelerator).
function readRows(format, buf) {
  if (format === 'json') return JSON.parse(buf.toString('utf8')).customers;
  if (format === 'dion') return DION.parse(buf.toString('utf8')).data.customers;
  if (format === 'dion-table') return DION.parseTable(buf).customers;
  return DION.dxb.decode(buf).rows;
}

/** Turns parseTable's columnar table into rows, outside the measurement. */
function asRows(read) {
  if (Array.isArray(read)) return read;
  const { columns, data } = read;
  return data[columns[0]].map((_, i) => Object.fromEntries(columns.map((c) => [c, data[c][i]])));
}

const onWire = (format) => (format === 'dion-table' ? 'dion' : format);

async function download() {
  console.log('\n## Download (GET /data): server in the container -> client');
  console.log('  rows  format       bytes(KB)  gzip(KB)  download ms  gzip ms  client parse ms');
  for (const n of SIZES) {
    const expected = generateCustomers(n);
    for (const format of FORMATS) {
      const route = `/data?n=${n}&format=${onWire(format)}`;
      const raw = [], comp = [], parse = [];
      let bytes = 0, bytesGz = 0, body;
      for (let i = 0; i < REPETITIONS; i++) {
        const r = await request('GET', route);
        assert.equal(r.status, 200);
        raw.push(r.ms); bytes = r.body.length; body = r.body;
        const g = await request('GET', route, { headers: { 'accept-encoding': 'gzip' } });
        assert.equal(g.headers['content-encoding'], 'gzip');
        comp.push(g.ms); bytesGz = g.body.length;
        assert.deepEqual(zlib.gunzipSync(g.body), r.body);
        const t0 = process.hrtime.bigint();
        const rows = readRows(format, body);
        parse.push(Number(process.hrtime.bigint() - t0) / 1e6);
        if (i === 0) assert.deepEqual(asRows(rows), expected, `${format} n=${n}: different data`);
      }
      console.log(`${String(n).padStart(6)}  ${format.padEnd(11)}${kb(bytes)} ${kb(bytesGz)}   ${ms(median(raw))}   ${ms(median(comp))}     ${ms(median(parse))}`);
    }
  }
}

async function upload() {
  console.log('\n## Upload (POST /measure): client -> server, parse measured in the container');
  console.log('  rows  format       bytes(KB)  round trip ms  server parse ms');
  for (const n of SIZES.slice(1)) {
    const rows = generateCustomers(n);
    const bodies = {
      json: Buffer.from(JSON.stringify({ customers: rows })),
      dion: Buffer.from(DION.stringify({ customers: rows })),
      dxb: DION.dxb.encodeV3(rows, { name: 'customers' }),
    };
    const idSum = (n * (n + 1)) / 2;
    for (const format of FORMATS) {
      const total = [], parse = [];
      for (let i = 0; i < REPETITIONS; i++) {
        const r = await request('POST', `/measure?format=${format}`, {
          body: bodies[onWire(format)], headers: { 'content-type': 'application/octet-stream' },
        });
        const j = JSON.parse(r.body);
        assert.equal(r.status, 200, r.body.toString());
        assert.equal(j.rows, n); assert.equal(j.idSum, idSum);
        total.push(r.ms); parse.push(j.parseMs);
      }
      console.log(`${String(n).padStart(6)}  ${format.padEnd(11)}${kb(bodies[onWire(format)].length)}        ${ms(median(total))}         ${ms(median(parse))}`);
    }
  }
}

async function cases() {
  console.log('\n## DION middleware (POST /echo, /echo-small, /signed)');
  const dion = 'application/dion; charset=utf-8';
  const rows = generateCustomers(1000);
  const text = DION.stringify({ customers: rows });
  const sign = (t) => `@Sign[HMAC-SHA256] ${new HMACVerifier({ secretKey: SECRET }).sign(DION.parse(t))}\n${t}`;
  const small = '@Struct[order]\n  #id = 42\n  $customer = "João"\n  ?paid = 1\n';

  const tests = [
    ['valid DION (1,000 rows)', '/echo', text, dion, 200, (j) => j.rows === 1000 && j.idSum === 500500],
    ['valid JSON (1,000 rows)', '/echo', JSON.stringify({ customers: rows }), 'application/json', 200, (j) => j.rows === 1000],
    ['invalid DION: boolean "maybe"', '/echo', '@Struct[a]\n  ?ok = maybe\n', dion, 400, (j) => j.error && j.error.line === 2],
    ['charset latin1', '/echo', small, 'application/dion; charset=latin1', 400, (j) => j.error.code === 'INVALID_CHARSET'],
    ['body over the limit (1kb)', '/echo-small', text, dion, 413, (j) => j.error.code === 'LIMIT_DOCUMENT_SIZE'],
    ['wrong Content-Type', '/echo-small', small, 'text/plain', 415, () => true],
    ['valid HMAC signature', '/signed', sign(small), dion, 200, (j) => j.signed && j.value.customer === 'João'],
    ['signature of another document', '/signed', sign(small).replace('#id = 42', '#id = 43'), dion, 401, () => true],
    ['no signature', '/signed', small, dion, 401, () => true],
  ];

  let failures = 0;
  for (const [name, route, body, type, expectedStatus, check] of tests) {
    const r = await request('POST', route, { body: Buffer.from(body), headers: { 'content-type': type } });
    let j = {};
    try { j = JSON.parse(r.body); } catch { /* empty body */ }
    const ok = r.status === expectedStatus && check(j);
    if (!ok) failures++;
    const detail = j.error && typeof j.error === 'object'
      ? `${j.error.code}${j.error.line ? ` line ${j.error.line}` : ''}`
      : (j.error || (j.rows ? `${j.rows} rows` : j.signed ? 'signature checked' : ''));
    console.log(`${ok ? 'ok    ' : 'FAILED'}  ${String(r.status).padEnd(4)} ${name.padEnd(36)} ${detail}`);
  }
  return failures;
}

(async () => {
  const health = await request('GET', '/health');
  const info = JSON.parse(health.body);
  console.log(`Server: ${BASE} — DION ${info.dion}, Node ${info.node} in the container, accelerator on the server: ${info.native}`);
  console.log(`Client: Node ${process.version}, accelerator on the client: ${DION.isNativeAvailable()}; median of ${REPETITIONS} repetitions`);
  await download();
  await upload();
  const failures = await cases();
  agent.destroy();
  console.log(failures ? `\n${failures} case(s) failed` : '\nAll the data arrived identical and every middleware case passed.');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
