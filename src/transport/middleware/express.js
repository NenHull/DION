'use strict';

/**
 * DION — revised Express middleware
 *
 * Improvements over the previous version:
 *  - Configurable body limit (rejects before buffering)
 *  - Strict Content-Type: application/dion only
 *  - Validated charset (utf-8)
 *  - Structured 400 error with code and position
 *  - No exposure of sensitive content in the logs
 *  - The HMAC signature uses prior canonicalization
 *
 * @example
 * app.use(dionMiddleware({ limit: '1mb', mode: 'strict', maxDepth: 64 }))
 */

// The public parseDocument, not the reference parser: requests that repeat a
// shape go through the shape cache, and @Table through the Rust accelerator.
const { parseDocument } = require('../../index');
const { DEFAULT_LIMITS } = require('../../core/limits');
const { HMACVerifier } = require('../../security/hmac');
const { DionSyntaxError, DionLimitError, DionSignatureError } = require('../../core/errors');

/**
 * @param {object} [options]
 * @param {string} [options.limit='1mb']           - Maximum body size
 * @param {'strict'} [options.mode='strict'] - the only mode
 * @param {boolean} [options.verifySignature=false]
 * @param {number} [options.maxDepth=64]
 * @param {number} [options.timeout=5000]          - ms to receive the body
 * @param {object} [options.security]              - HMACVerifier options
 */
function dionMiddleware(options = {}) {
  const maxBytes = parseBytes(options.limit || '1mb');
  const mode = options.mode || 'strict';
  const maxDepth = options.maxDepth || 64;
  const timeout = options.timeout || 5000;
  const parseOptions = mode === 'strict' && maxDepth === DEFAULT_LIMITS.maxDepth
    ? undefined
    : { mode, limits: { maxDepth } };
  const hmac = options.verifySignature
    ? new HMACVerifier(options.security || {})
    : null;

  // Fail-closed: asking for signature verification without a configured key is a
  // configuration error. Before, every request passed without verification.
  if (hmac && !hmac.isConfigured()) {
    throw new Error(
      'dionMiddleware: verifySignature=true requires security.secretKey or DION_SECRET_KEY'
    );
  }

  return function dionExpressMiddleware(req, res, next) {
    const contentType = req.headers['content-type'] || '';

    // Only application/dion requests (exact media type, ignoring parameters like charset)
    const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/dion') {
      return next();
    }

    // Validated charset (case-insensitive; accepts utf-8 and utf8)
    const charset = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
    if (charset && !/^utf-?8$/i.test(charset[1])) {
      return res.status(400).json({
        error: { code: 'INVALID_CHARSET', message: 'DION requires charset=utf-8' },
      });
    }

    // Buffers are accumulated and decoded once at the end: decoding chunk by
    // chunk corrupts multibyte characters split across chunks.
    const chunks = [];
    let bytesRead = 0;
    let finished = false;

    // Ends processing: removes the listeners, sends the response and only then
    // drops the connection (destroying first keeps the client from getting the status).
    function abort(status, body) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      if (typeof res.setHeader === 'function' && !res.headersSent) {
        res.setHeader('Connection', 'close');
      }
      if (typeof res.once === 'function') {
        res.once('finish', () => req.destroy());
      }
      res.status(status).json(body);
      if (typeof res.once !== 'function') req.destroy();
    }

    const timer = setTimeout(() => {
      abort(408, { error: { code: 'REQUEST_TIMEOUT', message: 'Timeout while receiving DION' } });
    }, timeout);

    function onData(chunk) {
      if (finished) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      bytesRead += buf.length;

      if (bytesRead > maxBytes) {
        return abort(413, {
          error: {
            code: 'LIMIT_DOCUMENT_SIZE',
            message: `Body exceeds the limit of ${options.limit || '1mb'}`,
          },
        });
      }

      chunks.push(buf);
    }

    function onEnd() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);

      const rawBody = Buffer.concat(chunks, bytesRead).toString('utf8');

      let doc;
      try {
        // Options only when they change something: any option turns off the
        // @Struct/@Route shape cache.
        doc = parseDocument(rawBody, parseOptions);

        // Signature verification (optional)
        if (hmac) {
          const signHash = doc.metadata.sign?.hash;
          if (!hmac.verify(doc, signHash)) {
            return res.status(401).json({
              error: { code: 'SIGNATURE_MISMATCH', message: 'Invalid DION signature' },
            });
          }
        }
      } catch (err) {
        if (err instanceof DionSyntaxError || err instanceof DionLimitError) {
          return res.status(400).json({
            error: {
              code: err.code,
              message: err.message,
              line: err.line,
              column: err.column,
              hint: err.hint,
            },
          });
        }

        if (err instanceof DionSignatureError) {
          return res.status(401).json({
            error: { code: err.code, message: 'Invalid signature' },
          });
        }

        // Internal error — exposes no details
        console.error('[DION Middleware] Internal error:', err.code || err.name);
        return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal error while parsing DION' } });
      }

      // Outside the try: an error thrown by the next middleware or the route
      // belongs to the application's error handler, not to this one.
      req.dion = doc;
      req.body = doc.data;
      req.dionMeta = doc.metadata;
      next();
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', err => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      next(err);
    });
  };
}

function parseBytes(str) {
  if (typeof str === 'number') return str;
  const units = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };
  const m = str.toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/);
  if (!m) return 1024 * 1024; // 1mb default
  return Math.floor(parseFloat(m[1]) * (units[m[2] || 'b'] || 1));
}

module.exports = dionMiddleware;
