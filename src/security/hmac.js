'use strict';

/**
 * DION — revised HMAC module
 *
 * Difference from the previous version:
 *  - Signs the CANONICALIZED payload (not the raw rawPayload)
 *  - Uses canonicalizeForSigning() before any hash operation
 *  - Keeps timingSafeEqual for protection against timing attacks
 */

const crypto = require('crypto');
const { DionSignatureError, ERROR_CODES } = require('../core/errors');
const { canonicalizeForSigning } = require('./canonicalization');
const { createReplayGuard } = require('./replay');

class HMACVerifier {
  /**
   * @param {object} options
   * @param {string} [options.secretKey] - Secret key (or DION_SECRET_KEY in the env)
   * @param {boolean} [options.enabled=true]
   * @param {string} [options.algorithm='sha256']
   * @param {boolean} [options.allowUnsigned=false] - Without a key, accept everything.
   *   Development only: without this option, verifying without a key is an error.
   * @param {boolean|object} [options.replay] - Replay protection: `true`
   *   or the createReplayGuard options ({ maxAgeMs, clockSkewMs, maxEntries }),
   *   or an already created guard (an object with `check(doc)`). Requires `@Nonce`.
   */
  constructor(options = {}) {
    this.secretKey = options.secretKey || process.env.DION_SECRET_KEY || null;
    this.enabled = options.enabled !== false;
    this.algorithm = options.algorithm || 'sha256';
    this.allowUnsigned = options.allowUnsigned === true;
    const replay = options.replay;
    this.replayGuard = !replay ? null
      : typeof replay.check === 'function' ? replay
        : createReplayGuard(replay === true ? {} : replay);
  }

  isConfigured() {
    return this.enabled && this.secretKey !== null;
  }

  /**
   * Generates the HMAC hash of the canonical payload.
   * @param {import('../parser/parser').DionDocument} doc
   * @returns {string|null} hexadecimal hash, or null with `enabled: false`
   */
  sign(doc) {
    if (!this.enabled) return null;
    // It used to return null without a key, and the document went out unsigned.
    if (!this.secretKey) this._notConfigured();

    const canonical = canonicalizeForSigning(doc);
    return crypto
      .createHmac(this.algorithm, this.secretKey)
      .update(canonical, 'utf8')
      .digest('hex');
  }

  /**
   * Verifies the signature of a DionDocument.
   *
   * Without a configured key it throws SIGNATURE_NOT_CONFIGURED (it used to return
   * true: a server without the key accepted any document as
   * signed). To accept everything on purpose: `enabled: false` or
   * `allowUnsigned: true`.
   *
   * With `replay`, after the signature checks out, it requires a `@Nonce` within
   * the window and never seen before (throws DionSignatureError NONCE_*).
   *
   * @param {import('../parser/parser').DionDocument} doc
   * @param {string} reportedHash - Hash from the @Sign directive
   * @returns {boolean}
   */
  verify(doc, reportedHash) {
    if (!this.enabled) return true;
    if (!this.secretKey) {
      if (this.allowUnsigned) return true;
      this._notConfigured();
    }

    if (!reportedHash) {
      throw new DionSignatureError({
        code: ERROR_CODES.SIGNATURE_MISMATCH,
        message: 'The document requires a @Sign signature but none was found',
      });
    }

    try {
      const canonical = canonicalizeForSigning(doc);
      const expectedHash = crypto
        .createHmac(this.algorithm, this.secretKey)
        .update(canonical, 'utf8')
        .digest('hex');

      // Buffer.from(…, 'hex') stops at the first non-hex character and drops
      // an odd last digit, so the string is checked in full first: the same
      // rule as hmac-web.js.
      if (typeof reportedHash !== 'string'
        || reportedHash.length !== expectedHash.length
        || !/^[0-9a-f]+$/i.test(reportedHash)) return false;

      // timingSafeEqual prevents timing attacks
      const expected = Buffer.from(expectedHash, 'hex');
      const reported = Buffer.from(reportedHash, 'hex');

      if (expected.length !== reported.length) return false;
      if (!crypto.timingSafeEqual(expected, reported)) return false;
    } catch {
      return false;
    }
    // Only after the signature: otherwise anyone can fill the id cache.
    if (this.replayGuard) this.replayGuard.check(doc);
    return true;
  }

  _notConfigured() {
    throw new DionSignatureError({
      code: ERROR_CODES.SIGNATURE_NOT_CONFIGURED,
      message: 'HMACVerifier without a key: pass secretKey (or DION_SECRET_KEY). '
        + 'To turn verification off on purpose, use enabled: false or allowUnsigned: true',
    });
  }
}

module.exports = { HMACVerifier };
