'use strict';

/**
 * HMAC of the canonical payload with Web Crypto (`crypto.subtle`): runs in
 * the browser, Deno, Bun, edge and Node 18+. Asynchronous, like
 * `crypto.subtle` itself. Produces the same hexadecimal hash as `HMACVerifier`
 * (src/security/hmac.js), which remains the synchronous option on Node.
 *
 *   const hash = await DION.signHMAC(doc, secret);
 *   const ok = await DION.verifyHMAC(doc, secret, hash);
 */

const { canonicalizeForSigning } = require('./canonicalization');
const { getWebCrypto } = require('./webcrypto');

const ALGORITHMS = { sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };

function subtle() {
  const c = getWebCrypto();
  if (c && c.subtle) return c.subtle;
  throw new TypeError('DION.signHMAC: Web Crypto (crypto.subtle) is not available in this environment');
}

function toHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

async function hmacHex(doc, secretKey, algorithm) {
  const hash = ALGORITHMS[String(algorithm).toLowerCase()];
  if (!hash) throw new TypeError(`DION.signHMAC: unsupported algorithm: ${algorithm}. Use sha256, sha384 or sha512`);
  if (typeof secretKey !== 'string' || secretKey === '') {
    throw new TypeError('DION.signHMAC: secretKey must be a non-empty string');
  }
  const enc = new TextEncoder();
  const key = await subtle().importKey('raw', enc.encode(secretKey), { name: 'HMAC', hash }, false, ['sign']);
  const sig = await subtle().sign('HMAC', key, enc.encode(canonicalizeForSigning(doc)));
  return toHex(sig);
}

/**
 * @param {{ metadata?: object, data: object }} doc
 * @param {string} secretKey
 * @param {'sha256'|'sha384'|'sha512'} [algorithm='sha256']
 * @returns {Promise<string>} hexadecimal hash of the canonical payload
 */
function signHMAC(doc, secretKey, algorithm = 'sha256') {
  return hmacHex(doc, secretKey, algorithm);
}

/**
 * Compares in constant time (over the hash length) with the expected hash.
 * @returns {Promise<boolean>}
 */
async function verifyHMAC(doc, secretKey, reportedHash, algorithm = 'sha256') {
  if (typeof reportedHash !== 'string' || reportedHash === '') return false;
  const expected = await hmacHex(doc, secretKey, algorithm);
  const reported = reportedHash.toLowerCase();
  if (expected.length !== reported.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ reported.charCodeAt(i);
  return diff === 0;
}

module.exports = { signHMAC, verifyHMAC };
