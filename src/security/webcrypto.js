'use strict';

/**
 * Where the Web Crypto API comes from. Browsers, Deno, Bun, edge runtimes and
 * Node 19+ expose it as `globalThis.crypto`. Node 18 only has it as the
 * `webcrypto` export of node:crypto, so the Node entry point (src/index.js)
 * registers that object here. This module stays portable: it imports nothing.
 */

let fallback = null;

/** Called by the Node entry point with the `webcrypto` export of node:crypto. */
function setWebCryptoFallback(webcrypto) {
  fallback = webcrypto || null;
}

/** `globalThis.crypto` when it exists, else the registered fallback, else null. */
function getWebCrypto() {
  const c = globalThis.crypto;
  if (c && (c.subtle || typeof c.getRandomValues === 'function')) return c;
  return fallback;
}

module.exports = { getWebCrypto, setWebCryptoFallback };
