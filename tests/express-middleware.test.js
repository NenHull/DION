'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const dionMiddleware = require('../src/transport/middleware/express');
const { HMACVerifier } = require('../src/security/hmac');
const { parse } = require('../src/parser/parser');

function mockReq(contentType = 'application/dion') {
  const req = new EventEmitter();
  req.headers = { 'content-type': contentType };
  req.destroyed = false;
  req.destroy = () => { req.destroyed = true; };
  return req;
}

function mockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.headersSent = false;
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => {
    res.body = body;
    res.headersSent = true;
    res.emit('finish');
    return res;
  };
  return res;
}

/** Runs the middleware and resolves with { res, req, nextCalled, nextErr }. */
function run(mw, req, chunks) {
  return new Promise((resolve) => {
    const res = mockRes();
    let settled = false;
    const done = (extra) => {
      if (settled) return;
      settled = true;
      resolve({ res, req, ...extra });
    };
    const origJson = res.json;
    res.json = (body) => { origJson(body); done({ nextCalled: false }); return res; };
    mw(req, res, (err) => done({ nextCalled: true, nextErr: err }));
    if (chunks) {
      for (const c of chunks) req.emit('data', c);
      req.emit('end');
    }
  });
}

test('middleware: a multibyte character split across chunks is kept', async () => {
  const body = Buffer.from('@Struct[a]\n  $n = João\n', 'utf8');
  const cut = body.indexOf(0xc3) + 1; // in the middle of the "ã"
  const { req, nextCalled } = await run(dionMiddleware(), mockReq(), [
    body.subarray(0, cut),
    body.subarray(cut),
  ]);
  assert.equal(nextCalled, true);
  assert.equal(req.body.a.n, 'João');
});

test('middleware: a body over the limit answers 413 before destroying', async () => {
  const { res, req } = await run(dionMiddleware({ limit: '10b' }), mockReq(), [
    Buffer.from('@Struct[a]\n  $n = far too long\n'),
  ]);
  assert.equal(res.statusCode, 413);
  assert.equal(res.body.error.code, 'LIMIT_DOCUMENT_SIZE');
  assert.equal(res.headers.connection, 'close');
  assert.equal(req.destroyed, true);
});

test('middleware: timeout responde 408', async () => {
  const { res, req } = await run(dionMiddleware({ timeout: 10 }), mockReq());
  assert.equal(res.statusCode, 408);
  assert.equal(res.body.error.code, 'REQUEST_TIMEOUT');
  assert.equal(req.destroyed, true);
});

test('middleware: charset aceita UTF-8/utf8 e rejeita outros', async () => {
  const ok = Buffer.from('@Struct[a]\n  #x = 1\n');
  for (const ct of ['application/dion; charset=UTF-8', 'application/dion;charset=utf8']) {
    const { nextCalled } = await run(dionMiddleware(), mockReq(ct), [ok]);
    assert.equal(nextCalled, true, ct);
  }
  const { res } = await run(dionMiddleware(), mockReq('application/dion; charset=latin1'));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'INVALID_CHARSET');
});

test('middleware: verifySignature without a key fails at configuration (fail-closed)', () => {
  const saved = process.env.DION_SECRET_KEY;
  delete process.env.DION_SECRET_KEY;
  try {
    assert.throws(() => dionMiddleware({ verifySignature: true }), /secretKey/);
  } finally {
    if (saved !== undefined) process.env.DION_SECRET_KEY = saved;
  }
});

test('middleware: a valid signature passes and an invalid one answers 401', async () => {
  const secretKey = 'test-secret';
  const text = '@Struct[a]\n  #x = 1\n';
  const hash = new HMACVerifier({ secretKey }).sign(parse(text));
  const signed = `@Sign[HMAC-SHA256] ${hash}\n${text}`;
  const mw = dionMiddleware({ verifySignature: true, security: { secretKey } });

  const good = await run(mw, mockReq(), [Buffer.from(signed)]);
  assert.equal(good.nextCalled, true, JSON.stringify(good.res.body));
  assert.equal(good.req.body.a.x, 1);

  const bad = await run(mw, mockReq(), [Buffer.from(text)]);
  assert.equal(bad.nextCalled, false);
  assert.equal(bad.res.statusCode, 401);
});

test('middleware: an error thrown by the route reaches the application, not the parse catch', () => {
  const mw = dionMiddleware();
  const req = mockReq();
  const res = mockRes();
  const boom = new Error('route failed');
  mw(req, res, () => { throw boom; });
  req.emit('data', Buffer.from('@Struct[a]\n  #n = 1\n'));
  assert.throws(() => req.emit('end'), (e) => e === boom);
  assert.equal(res.body, undefined);
});

test('middleware: ignores Content-Type subtypes like application/dion+dxb', async () => {
  const mw = dionMiddleware();
  const r = await run(mw, mockReq('application/dion+dxb'), []);
  assert.equal(r.nextCalled, true);
  assert.equal(r.req.body, undefined);
});
