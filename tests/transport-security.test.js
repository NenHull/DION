'use strict';

// HMACVerifier without a key, @Nonce against replay and @Schema (fingerprint
// of the @Model).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const DION = require('../src');
const { HMACVerifier } = require('../src/security/hmac');
const { sha256Hex } = require('../src/core/sha256');
const dionMiddleware = require('../src/transport/middleware/express');

const KEY = 'test-secret';
const T0 = Date.parse('2026-11-23T10:00:00Z');

/** No DION_SECRET_KEY in the environment during the test. */
function withoutEnvKey(fn) {
  const saved = process.env.DION_SECRET_KEY;
  delete process.env.DION_SECRET_KEY;
  try { return fn(); } finally { if (saved !== undefined) process.env.DION_SECRET_KEY = saved; }
}

/** A signed document, already as text, with @Nonce. */
function signedText(data, nonce, verifier = new HMACVerifier({ secretKey: KEY })) {
  const doc = { metadata: { nonce }, data };
  doc.metadata.sign = { algo: 'HMAC-SHA256', hash: verifier.sign(doc) };
  return DION.stringify(doc);
}

// ── 1. HMACVerifier without a key ───────────────────────────────

test('HMACVerifier: verifying without a key is an error (before, it accepted everything)', () => {
  withoutEnvKey(() => {
    const doc = DION.parseDocument('@Struct[a]\n  #x = 1\n');
    assert.throws(() => new HMACVerifier().verify(doc, 'ab'), (e) => e.code === 'SIGNATURE_NOT_CONFIGURED');
    assert.throws(() => new HMACVerifier().sign(doc), (e) => e.code === 'SIGNATURE_NOT_CONFIGURED');
    // Turning it off on purpose is still possible
    assert.equal(new HMACVerifier({ allowUnsigned: true }).verify(doc, 'ab'), true);
    assert.equal(new HMACVerifier({ enabled: false }).verify(doc, 'ab'), true);
    assert.equal(new HMACVerifier({ enabled: false }).sign(doc), null);
  });
});

// ── 2. @Nonce ───────────────────────────────────────────────

test('@Nonce: read, written and covered by the signature', () => {
  const nonce = { time: '2026-11-23T10:00:00Z', id: 'req-1' };
  const text = signedText({ a: { x: 1 } }, nonce);
  assert.match(text, /^@Nonce\[2026-11-23T10:00:00Z\] req-1$/m);
  const doc = DION.parseDocument(text);
  assert.deepEqual({ ...doc.metadata.nonce }, nonce);
  const v = new HMACVerifier({ secretKey: KEY });
  assert.equal(v.verify(doc, doc.metadata.sign.hash), true);
  // Changing the time or the id breaks the signature
  for (const changed of [text.replace('10:00:00Z', '10:05:00Z'), text.replace('req-1', 'req-2')]) {
    const d = DION.parseDocument(changed);
    assert.equal(v.verify(d, d.metadata.sign.hash), false);
  }
});

test('@Nonce: invalid forms are refused by the parser', () => {
  for (const line of [
    '@Nonce[2026-11-23T10:00:00] a',        // no timezone
    '@Nonce[2026-11-23] a',                 // no time
    '@Nonce[2026-11-23T10:00:00Z]',         // no id
    '@Nonce[2026-11-23T10:00:00Z] a b',     // id with a space
    `@Nonce[2026-11-23T10:00:00Z] ${'a'.repeat(129)}`,
  ]) {
    assert.throws(() => DION.parseDocument(`${line}\n@Struct[a]\n  #b = 1\n`), (e) => e.code === 'INVALID_NONCE', line);
  }
  assert.throws(() => DION.stringify({ metadata: { nonce: { time: 'ontem', id: 'x' } }, data: {} }), /metadata\.nonce/);
});

test('createNonce: current UTC time and a random id accepted by the parser', () => {
  const n = DION.createNonce(T0);
  assert.equal(n.time, '2026-11-23T10:00:00Z');
  assert.notEqual(DION.createNonce().id, DION.createNonce().id);
  const doc = DION.parseDocument(DION.stringify({ metadata: { nonce: n }, data: { a: { x: 1 } } }));
  assert.equal(doc.metadata.nonce.id, n.id);
});

test('replay: the same document twice is refused; so is one without @Nonce, old or in the future', () => {
  let now = T0;
  const v = new HMACVerifier({ secretKey: KEY, replay: { maxAgeMs: 60000, clockSkewMs: 5000, now: () => now } });
  const verify = (text) => { const d = DION.parseDocument(text); return v.verify(d, d.metadata.sign.hash); };
  const code = (fn) => { try { fn(); return 'ok'; } catch (e) { return e.code; } };

  const first = signedText({ a: { x: 1 } }, { time: '2026-11-23T10:00:00Z', id: 'n1' });
  assert.equal(verify(first), true);
  assert.equal(code(() => verify(first)), 'NONCE_REPLAYED');

  const noNonce = DION.stringify({
    metadata: { sign: { algo: 'HMAC-SHA256', hash: new HMACVerifier({ secretKey: KEY }).sign({ metadata: {}, data: { a: { x: 1 } } }) } },
    data: { a: { x: 1 } },
  });
  assert.equal(code(() => verify(noNonce)), 'NONCE_MISSING');
  assert.equal(code(() => verify(signedText({ a: { x: 1 } }, { time: '2026-11-23T09:58:59Z', id: 'n2' }))), 'NONCE_EXPIRED');
  assert.equal(code(() => verify(signedText({ a: { x: 1 } }, { time: '2026-11-23T10:00:06Z', id: 'n3' }))), 'NONCE_FUTURE');

  // Wrong signature: the guard is not even consulted (the id is not recorded)
  const forged = DION.parseDocument(signedText({ a: { x: 1 } }, { time: '2026-11-23T10:00:00Z', id: 'n4' }, new HMACVerifier({ secretKey: 'other' })));
  assert.equal(v.verify(forged, forged.metadata.sign.hash), false);
  assert.equal(verify(signedText({ a: { x: 1 } }, { time: '2026-11-23T10:00:00Z', id: 'n4' })), true);

  // After the window the id leaves the cache — and the old document hits NONCE_EXPIRED
  now = T0 + 61000;
  assert.equal(code(() => verify(first)), 'NONCE_EXPIRED');
  assert.equal(v.replayGuard.size, 0);
});

test('replay: maxEntries limits memory without dropping a live id', () => {
  const guard = DION.createReplayGuard({ maxEntries: 2, now: () => T0 });
  const doc = (id) => ({ metadata: { nonce: { time: '2026-11-23T10:00:00Z', id } } });
  for (const id of ['a', 'b']) guard.check(doc(id));
  // Full of ids still inside the window: a new one is refused, and 'a' stays refused.
  assert.throws(() => guard.check(doc('c')), (e) => e.code === 'NONCE_REPLAYED');
  assert.throws(() => guard.check(doc('a')), (e) => e.code === 'NONCE_REPLAYED');
  assert.equal(guard.size, 2);
  assert.throws(() => DION.createReplayGuard({ maxEntries: 0 }), TypeError);
});

test('replay: an instant ahead of the clock does not keep expired ids, nor gets dropped', () => {
  let t = Date.parse('2026-11-23T10:00:00Z');
  const guard = DION.createReplayGuard({ maxAgeMs: 1000, clockSkewMs: 500, maxEntries: 3, now: () => t });
  const doc = (ms, id) => ({ metadata: { nonce: { time: new Date(Date.parse('2026-11-23T10:00:00Z') + ms).toISOString(), id } } });
  guard.check(doc(500, 'ahead'));
  guard.check(doc(0, 'a'));
  guard.check(doc(0, 'b'));
  t += 1100; // a and b expired, behind the id that is still live
  guard.check(doc(1100, 'c'));
  assert.throws(() => guard.check(doc(500, 'ahead')), (e) => e.code === 'NONCE_REPLAYED');
});

test('replay: the same instant is refused at the very end of the window', () => {
  let t = Date.parse('2026-11-23T10:00:00Z');
  const guard = DION.createReplayGuard({ maxAgeMs: 1000, now: () => t });
  const doc = { metadata: { nonce: { time: '2026-11-23T10:00:00Z', id: 'edge' } } };
  guard.check(doc);
  t += 1000;
  assert.throws(() => guard.check(doc), (e) => e.code === 'NONCE_EXPIRED');
});

test('replay with Web Crypto: verifyHMAC + guard.check', async () => {
  const guard = DION.createReplayGuard({ now: () => T0 });
  const doc = { metadata: { nonce: { time: '2026-11-23T10:00:00Z', id: 'w1' } }, data: { a: { x: 1 } } };
  const hash = await DION.signHMAC(doc, KEY);
  const parsed = DION.parseDocument(DION.stringify({ ...doc, metadata: { ...doc.metadata, sign: { algo: 'HMAC-SHA256', hash } } }));
  assert.equal(await DION.verifyHMAC(parsed, KEY, parsed.metadata.sign.hash), true);
  assert.equal(guard.check(parsed), true);
  assert.throws(() => guard.check(parsed), (e) => e.code === 'NONCE_REPLAYED');
});

test('middleware: with security.replay, the 2nd delivery of the same request answers 401 NONCE_REPLAYED', async () => {
  const body = Buffer.from(signedText({ a: { x: 1 } }, DION.createNonce()));
  const mw = dionMiddleware({ verifySignature: true, security: { secretKey: KEY, replay: true } });
  const send = () => new Promise((resolve) => {
    const req = new EventEmitter();
    req.headers = { 'content-type': 'application/dion' };
    req.destroy = () => {};
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; resolve({ res: this, next: false }); return this; } };
    mw(req, res, () => resolve({ res, next: true }));
    req.emit('data', body);
    req.emit('end');
  });
  assert.equal((await send()).next, true);
  const second = await send();
  assert.equal(second.res.statusCode, 401);
  assert.equal(second.res.body.error.code, 'NONCE_REPLAYED');
});

// ── 3. @Schema and fingerprint ──────────────────────────

const MODEL_V1 = '@Model[User]\n  $name\n  #age\n  $tags[]\n';

test('sha256Hex (pure JS) matches node:crypto', () => {
  for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'ação 🎉'.repeat(40)]) {
    assert.equal(sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
  }
});

test('modelFingerprint: changes with symbol, name, order and [] — not with the model name', () => {
  const fp = (text, name = 'User') => DION.modelFingerprint(DION.parseDocument(text).data[`__model__${name}`]);
  const base = fp(MODEL_V1);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(fp(MODEL_V1.replace('User', 'Person'), 'Person'), base);
  for (const changed of [
    MODEL_V1.replace('#age', '$age'),
    MODEL_V1.replace('#age', '#years'),
    MODEL_V1.replace('$tags[]', '$tags'),
    '@Model[User]\n  #age\n  $name\n  $tags[]\n',
    `${MODEL_V1}  ?active\n`,
  ]) assert.notEqual(fp(changed), base, changed);
  // Fixed value: protects the canonical form against accidental change
  assert.equal(base, sha256Hex('DION-MODEL-1\n$name\n#age\n$tags[]\n'));
});

test('checkSchema: checks @Schema against the receiver\'s @Model', () => {
  const models = DION.parseDocument(MODEL_V1);
  const fp = DION.modelFingerprint(models.data.__model__User);
  const doc = DION.parseDocument(`@Schema[User] ${fp}\n@Struct[u]\n  $name = Ana\n`);
  assert.equal(doc.metadata.schema.User, fp);
  assert.equal(DION.checkSchema(doc, models), true);
  assert.equal(DION.checkSchema(doc, { User: models.data.__model__User }), true);

  const v2 = DION.parseDocument(`${MODEL_V1}  ?active\n`);
  assert.throws(() => DION.checkSchema(doc, v2), (e) => e instanceof DION.DionSchemaError && e.code === 'SCHEMA_MISMATCH');
  assert.throws(() => DION.checkSchema(doc, {}), (e) => e.code === 'SCHEMA_UNKNOWN_MODEL');
  // Without `models`: uses the document's own @Models
  assert.equal(DION.checkSchema(DION.parseDocument(`@Schema[User] ${fp}\n${MODEL_V1}`)), true);
});

test('@Schema: round trip through stringify (sorted by name) and invalid forms', () => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const text = DION.stringify({ metadata: { schema: { Zeta: b, Alpha: a } }, data: { x: { y: 1 } } });
  assert.ok(text.indexOf('@Schema[Alpha]') < text.indexOf('@Schema[Zeta]'));
  assert.deepEqual({ ...DION.parseDocument(text).metadata.schema }, { Zeta: b, Alpha: a });
  for (const line of [`@Schema[User] ${a.slice(1)}`, `@Schema[User] ${a.toUpperCase()}`, `@Schema[1x] ${a}`, `@Schema[__proto__] ${a}`]) {
    assert.throws(() => DION.parseDocument(`${line}\n`), (e) => e.code === 'INVALID_SCHEMA_REF', line);
  }
});

test('HMACVerifier rejects a hash with trailing characters, as hmac-web does', () => {
  const verifier = new HMACVerifier({ secretKey: KEY });
  const doc = DION.parseDocument('@Struct[a]\n#n = 1');
  const hash = verifier.sign(doc);
  assert.equal(verifier.verify(doc, hash), true);
  for (const bad of [hash + 'z', hash + ' ', hash + 'a', hash.slice(0, -1)]) {
    assert.equal(verifier.verify(doc, bad), false, JSON.stringify(bad));
  }
});
