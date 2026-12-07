'use strict';

/**
 * Test HTTP server for DION transfers (runs in the container).
 *
 * GET  /health                       -> ok
 * GET  /data?n=1000&format=json      -> the same table in json, dion or dxb
 *                                       (gzip if the client asks for it)
 * POST /echo                         -> application/dion body through the DION
 *                                       middleware (50mb limit) or application/json
 * POST /echo-small                   -> middleware with a 1kb limit (tests the 413)
 * POST /signed                       -> middleware with verifySignature (HMAC)
 * POST /measure?format=json|dion|dion-table|dxb
 *                                    -> measures only the parse on the server
 *                                       (dion-table: DION.parseTable, columnar,
 *                                       the path that uses the Rust accelerator)
 *
 * Uses only Node and DION (no Express): res.status().json() is an adapter.
 */

const http = require('http');
const zlib = require('zlib');
const path = require('path');

const DION = require(path.resolve(__dirname, '../../src'));
const dionMiddleware = require(path.resolve(__dirname, '../../src/transport/middleware/express'));
const { generateCustomers } = require('./data');

const PORT = Number(process.env.PORT || 8787);
const TYPES = {
  json: 'application/json; charset=utf-8',
  dion: 'application/dion; charset=utf-8',
  dxb: 'application/vnd.dion.dxb',
};

const mwLarge = dionMiddleware({ limit: '50mb', timeout: 30000 });
const mwSmall = dionMiddleware({ limit: '1kb' });
const mwSigned = dionMiddleware({
  limit: '1mb',
  verifySignature: true,
  security: { secretKey: process.env.DION_SECRET_KEY },
});

// Payloads ready by n and format, like an API with a response cache.
const cache = new Map();
function payload(n, format) {
  const key = `${n}:${format}`;
  if (!cache.has(key)) {
    const rows = generateCustomers(n);
    let body;
    if (format === 'json') body = Buffer.from(JSON.stringify({ customers: rows }));
    else if (format === 'dion') body = Buffer.from(DION.stringify({ customers: rows }));
    else body = DION.dxb.encodeV3(rows, { name: 'customers' });
    cache.set(key, { body, gzip: zlib.gzipSync(body) });
  }
  return cache.get(key);
}

function adapt(res) {
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (obj) => {
    if (!res.headersSent) res.setHeader('Content-Type', TYPES.json);
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function summary(rows) {
  let idSum = 0;
  for (const r of rows) idSum += r.id;
  return { rows: rows.length, idSum };
}

const server = http.createServer(async (req, res) => {
  adapt(res);
  const url = new URL(req.url, 'http://x');
  const type = (req.headers['content-type'] || '').toLowerCase();
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      return res.json({ ok: true, node: process.version, dion: DION.version, native: DION.isNativeAvailable() });
    }

    if (req.method === 'GET' && url.pathname === '/data') {
      const n = Math.min(Number(url.searchParams.get('n') || 1000), 1_000_000);
      const format = url.searchParams.get('format') || 'json';
      if (!TYPES[format]) return res.status(400).json({ error: 'format: json, dion or dxb' });
      const p = payload(n, format);
      const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      res.setHeader('Content-Type', TYPES[format]);
      res.setHeader('X-Rows', String(n));
      if (gz) res.setHeader('Content-Encoding', 'gzip');
      return res.end(gz ? p.gzip : p.body);
    }

    if (req.method === 'POST' && (url.pathname === '/echo' || url.pathname === '/echo-small' || url.pathname === '/signed')) {
      if (type.startsWith('application/json') && url.pathname === '/echo') {
        const body = JSON.parse((await readBody(req)).toString('utf8'));
        return res.json({ format: 'json', ...summary(body.customers) });
      }
      if (!type.startsWith('application/dion')) {
        return res.status(415).json({ error: 'use application/dion' });
      }
      const mw = url.pathname === '/echo' ? mwLarge : url.pathname === '/echo-small' ? mwSmall : mwSigned;
      return mw(req, res, (err) => {
        if (err) return res.status(500).json({ error: String(err.message || err) });
        const data = req.body;
        const first = Object.keys(data)[0];
        const value = data[first];
        return res.json({
          format: 'dion',
          block: first,
          signed: Boolean(req.dionMeta && req.dionMeta.sign),
          ...(Array.isArray(value) ? summary(value) : { value }),
        });
      });
    }

    if (req.method === 'POST' && url.pathname === '/measure') {
      const format = url.searchParams.get('format');
      const body = await readBody(req);
      const t0 = process.hrtime.bigint();
      let rows;
      if (format === 'json') rows = JSON.parse(body.toString('utf8')).customers;
      else if (format === 'dion') rows = DION.parse(body.toString('utf8')).data.customers;
      else if (format === 'dxb') rows = DION.dxb.decode(body).rows;
      // parseTable: columnar, and the path that uses the Rust accelerator.
      else if (format === 'dion-table') rows = DION.parseTable(body).customers;
      else return res.status(400).json({ error: 'format: json, dion, dion-table or dxb' });
      const parseMs = Number(process.hrtime.bigint() - t0) / 1e6;
      const r = Array.isArray(rows)
        ? summary(rows)
        : { rows: rows.data.id.length, idSum: rows.data.id.reduce((a, b) => a + b, 0) };
      return res.json({ format, bytes: body.length, parseMs, ...r });
    }

    res.status(404).json({ error: 'route does not exist' });
  } catch (err) {
    res.status(400).json({ error: err.code || err.name, message: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`DION ${DION.version} listening on port ${PORT} (Node ${process.version}, accelerator: ${DION.isNativeAvailable()})`);
});
