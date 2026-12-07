'use strict';

const path = require('path');
const { parseFastHeader } = require('./dxb/header');

/**
 * Optional Rust accelerator (N-API). DION is JavaScript: the Rust code is in native/,
 * published as the `dion-notation-native` package, and it is only
 * used if installed. Without it, everything runs on the JS parser, which is the
 * reference; with it, @Table and structs with a repeated shape are read
 * faster, and any Rust error is redone in JS.
 */
let nativeBinding = null;

// DION_DISABLE_NATIVE=1 forces JavaScript-only mode (fallback tests and
// diagnostics), even with the accelerator installed.
const nativeDisabled = process.env.DION_DISABLE_NATIVE === '1';

// DION_NATIVE_PATH: folder of an accelerator outside node_modules (e.g. a compiled
// native/), for development and benchmarks. Then, the installed
// package. The accelerator throws when it has no binary for this platform.
const candidates = [process.env.DION_NATIVE_PATH && path.resolve(process.env.DION_NATIVE_PATH), 'dion-notation-native'];
for (const id of nativeDisabled ? [] : candidates.filter(Boolean)) {
  try {
    nativeBinding = require(id);
    if (nativeBinding) break;
  } catch {
    nativeBinding = null; // missing or no binary: try the next one
  }
}

/**
 * JS text with a lone surrogate (for example, an emoji cut in half) has no
 * UTF-8 form: when passed to Rust, it becomes U+FFFD and the result
 * diverges from JS. Such texts stay with the JS parser. `isWellFormed` exists
 * from Node 20 on; before that, any surrogate sends the text to JS.
 */
const ANY_SURROGATE = /[\uD800-\uDFFF]/;
function notUtf8Safe(input) {
  if (typeof input !== 'string') return false;
  return typeof input.isWellFormed === 'function' ? !input.isWellFormed() : ANY_SURROGATE.test(input);
}
const deferError = () => new Error('[DEFER_TO_REFERENCE] Text with a lone surrogate — handled by the reference parser');

/**
 * Returns true if the native Rust addon loaded successfully.
 */
function isNativeAvailable() {
  return nativeBinding !== null;
}

/**
 * Calls the native columnar parser in Rust.
 * Throws if the native addon is not available.
 * @param {string|Buffer} input
 * @returns {object}
 */
function parseTableNative(input) {
  if (!nativeBinding) {
    throw new Error('Native Rust addon (dion-node) is not loaded.');
  }
  if (Buffer.isBuffer(input)) {
    if (!nativeBinding.parseTableNativeBuf) {
      throw new Error('Function parseTableNativeBuf is not available in the addon.');
    }
    return nativeBinding.parseTableNativeBuf(input);
  }
  if (notUtf8Safe(input)) throw deferError();
  if (!nativeBinding.parseTableNative) {
    throw new Error('Function parseTableNative is not available in the addon.');
  }
  return nativeBinding.parseTableNative(input);
}

/**
 * Calls the native full-document parser in Rust.
 * @param {string|Buffer} input
 * @returns {object}
 */
function parseDocumentNative(input) {
  if (!nativeBinding) {
    throw new Error('Native Rust addon (dion-node) is not loaded.');
  }
  if (Buffer.isBuffer(input)) {
    if (!nativeBinding.parseDocumentNativeBuf) {
      throw new Error('Function parseDocumentNativeBuf is not available.');
    }
    return nativeBinding.parseDocumentNativeBuf(input);
  }
  if (notUtf8Safe(input)) throw deferError();
  if (!nativeBinding.parseDocumentNative) {
    throw new Error('Function parseDocumentNative is not available.');
  }
  return nativeBinding.parseDocumentNative(input);
}

/**
 * Calls the native DION validation in Rust.
 * @param {string|Buffer} input
 * @returns {{ valid: boolean, error: string | null }}
 */
function validateNative(input) {
  if (!nativeBinding) {
    throw new Error('Native Rust addon (dion-node) is not loaded.');
  }
  if (Buffer.isBuffer(input)) {
    if (!nativeBinding.validateNativeBuf) {
      throw new Error('Function validateNativeBuf is not available.');
    }
    return nativeBinding.validateNativeBuf(input);
  }
  if (notUtf8Safe(input)) return { valid: false, error: deferError().message };
  if (!nativeBinding.validateNative) {
    throw new Error('Function validateNative is not available.');
  }
  return nativeBinding.validateNative(input);
}

/**
 * Calls the native Fast Header reader in Rust.
 * @param {Buffer} buffer
 * @returns {object}
 */
function parseFastHeaderNative(buffer) {
  if (nativeBinding && nativeBinding.parseFastHeaderNative) {
    return nativeBinding.parseFastHeaderNative(buffer);
  }
  return parseFastHeader(buffer);
}

/**
 * Typed @Table parse in Rust (columns in bulk). Returns `null` when the
 * addon lacks the function or the document is not a simple @Table within the
 * default limits — the caller must take another path.
 * @param {string|Buffer} input
 * @returns {object|null}
 */
function parseTableTypedNative(input, limits) {
  if (!nativeBinding || !nativeBinding.parseTableTypedNative) return null;
  if (notUtf8Safe(input)) return null;
  if (limits) {
    if (!nativeBinding.parseTableTypedNativeLimits) return null;
    return nativeBinding.parseTableTypedNativeLimits(
      input, limits.maxDocumentBytes, limits.maxLineLength, limits.maxTableRows);
  }
  return Buffer.isBuffer(input)
    ? nativeBinding.parseTableTypedNativeBuf(input)
    : nativeBinding.parseTableTypedNative(input);
}

module.exports = {
  isNativeAvailable,
  parseTableTypedNative,
  parseTableNative,
  parseDocumentNative,
  validateNative,
  parseFastHeaderNative,
  getNativeBinding: () => nativeBinding,
};
