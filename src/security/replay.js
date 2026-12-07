'use strict';

/**
 * DION — replay protection for signed documents.
 *
 * `@Sign` guarantees the content has not changed, but a valid signed document
 * can be captured and sent again. The `@Nonce[instant] id` directive
 * goes into the signed text (the HMAC covers all the metadata except the
 * `@Sign` itself), and the verifier refuses:
 *   - a document without `@Nonce`                  → NONCE_MISSING
 *   - an instant older than `maxAgeMs`             → NONCE_EXPIRED
 *   - an instant in the future beyond `clockSkewMs` → NONCE_FUTURE
 *   - an `id` already seen within the window       → NONCE_REPLAYED
 *
 * Same idea as the `stNum`/`sqNum` of IEC 61850 GOOSE and the time window of
 * signed webhooks.
 *
 * The guard must only be consulted AFTER the signature is validated: otherwise
 * anyone can fill the cache with fake ids. `HMACVerifier` already does it in that order.
 *
 * No Node dependencies: it also runs in the browser and on the edge.
 */

const { DionSignatureError, ERROR_CODES } = require('../core/errors');
const { getWebCrypto } = require('./webcrypto');

/**
 * @param {object} [options]
 * @param {number} [options.maxAgeMs=300000]   - maximum age of the instant (5 min)
 * @param {number} [options.clockSkewMs=30000] - tolerance for a clock running ahead
 * @param {number} [options.maxEntries=100000] - ids kept (at least 1). When the cache is
 *   full of ids still inside the window, a new document is refused (NONCE_REPLAYED)
 *   rather than dropping one: a dropped id could be replayed.
 * @param {() => number} [options.now=Date.now]
 */
function createReplayGuard(options = {}) {
  const maxAgeMs = options.maxAgeMs ?? 300000;
  const clockSkewMs = options.clockSkewMs ?? 30000;
  const maxEntries = options.maxEntries ?? 100000;
  const now = options.now || Date.now;
  for (const [k, v] of Object.entries({ maxAgeMs, clockSkewMs, maxEntries })) {
    if (typeof v !== 'number' || !(v >= 0)) throw new TypeError(`createReplayGuard: ${k} must be a number >= 0`);
  }
  // 0 dropped every id right after recording it: the guard accepted everything.
  if (!(maxEntries >= 1)) throw new TypeError('createReplayGuard: maxEntries must be >= 1');

  // id → instant (ms) when it stops being valid.
  const seen = new Map();

  // Drops the ids whose window is over. The Map is in insertion order, not in
  // expiration order (an instant ahead of the clock goes in with a later
  // expiration), so the quick pass stops at the first live id and, when the
  // cache is full, a full pass looks behind it.
  function purge(t, full) {
    for (const [id, expires] of seen) {
      if (expires > t) {
        if (!full) break;
        continue;
      }
      seen.delete(id);
    }
  }

  function fail(code, message) {
    throw new DionSignatureError({ code, message });
  }

  /**
   * Checks the `@Nonce` of an already authenticated document and records the id.
   * @param {{ metadata?: { nonce?: { time: string, id: string } } }} doc
   * @returns {true}
   */
  function check(doc) {
    const t = now();
    purge(t);
    const nonce = doc && doc.metadata && doc.metadata.nonce;
    if (!nonce || typeof nonce.time !== 'string' || typeof nonce.id !== 'string') {
      fail(ERROR_CODES.NONCE_MISSING, 'Document without @Nonce: there is no way to guarantee it is not a replay');
    }
    const at = Date.parse(nonce.time);
    if (Number.isNaN(at)) fail(ERROR_CODES.NONCE_EXPIRED, `@Nonce with an invalid instant: ${nonce.time}`);
    // `<=`: at at + maxAgeMs purge() has already dropped the id, so the same
    // instant has to be refused here as expired.
    if (at <= t - maxAgeMs) fail(ERROR_CODES.NONCE_EXPIRED, `Expired @Nonce: ${nonce.time}`);
    if (at > t + clockSkewMs) fail(ERROR_CODES.NONCE_FUTURE, `@Nonce in the future: ${nonce.time}`);

    if (seen.has(nonce.id)) fail(ERROR_CODES.NONCE_REPLAYED, `Repeated @Nonce: ${nonce.id}`);
    // Kept until the instant leaves the window; after that NONCE_EXPIRED already
    // refuses the same document. The ids stay in expiration order as long as
    // the instants arrive in order; out of order, purge() only delays the
    // cleanup, it never frees an id too early.
    if (seen.size >= maxEntries) {
      purge(t, true);
      if (seen.size >= maxEntries) {
        fail(ERROR_CODES.NONCE_REPLAYED, `Replay cache full (${maxEntries} ids still inside the window): try again later`);
      }
    }
    seen.set(nonce.id, Math.max(at + maxAgeMs, t));
    return true;
  }

  return { check, get size() { return seen.size; } };
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Creates `{ time, id }` for `doc.metadata.nonce`: the current instant in UTC (no
 * milliseconds) and a random 128-bit id.
 * @param {number} [nowMs=Date.now()]
 */
function createNonce(nowMs = Date.now()) {
  const c = getWebCrypto();
  let id;
  if (c && typeof c.randomUUID === 'function') {
    id = c.randomUUID();
  } else if (c && typeof c.getRandomValues === 'function') {
    const bytes = c.getRandomValues(new Uint8Array(25));
    id = Array.from(bytes, (b) => ID_CHARS[b % 36]).join('');
  } else {
    throw new TypeError('DION.createNonce: secure random generator (crypto) is not available in this environment');
  }
  const time = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { time, id };
}

module.exports = { createReplayGuard, createNonce };
