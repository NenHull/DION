'use strict';

/**
 * DION — portable entry point (browser, Deno, Bun, edge workers).
 *
 * Only modules with no Node dependency: text parser and stringify, validation,
 * @Model, streaming over Web Streams and HMAC over Web Crypto. Left out is what
 * needs Node: the native addon, DXB (uses Buffer), `createStreamParser`
 * (node:stream), the synchronous HMACVerifier (node:crypto), the Express middleware and the CLI.
 *
 * Resolved through the `browser` condition of `exports` in package.json; a ready
 * ESM bundle (no bundler needed) is generated at `browser/dion.browser.mjs` by
 * `npm run build:browser`. For parse and stringify only: `dion-notation/core`
 * (src/core.js, `browser/dion.core.mjs`).
 */

const core = require('./core');
const { validateModel } = require('./schema/validate-model');
const { createWebStreamParser } = require('./web-stream');
const { signHMAC, verifyHMAC } = require('./security/hmac-web');
const { createNonce, createReplayGuard } = require('./security/replay');
const { modelFingerprint, checkSchema } = require('./schema/fingerprint');
const { toGBNF } = require('./grammar/gbnf');
const { llmGuide } = require('./llm-guide');

// The core (src/core.js: parse, stringify, validate, errors) plus the rest.
const DION = {
  parse: core.parse,
  parseDocument: core.parseDocument,
  parseValue: core.parseValue,
  parseTable: core.parseTable,
  stringify: core.stringify,
  format: core.format,
  validate: core.validate,
  validateModel,
  modelFingerprint,
  checkSchema,
  toGBNF,
  llmGuide,
  createNonce,
  createReplayGuard,
  createWebStreamParser,
  signHMAC,
  verifyHMAC,
  isNativeAvailable: () => false,
  DionSyntaxError: core.DionSyntaxError,
  DionTypeError: core.DionTypeError,
  DionSchemaError: core.DionSchemaError,
  DionLimitError: core.DionLimitError,
  DionSignatureError: core.DionSignatureError,
  DxbDecodeError: core.DxbDecodeError,
  ERROR_CODES: core.ERROR_CODES,
  version: core.version,
};

// See src/index.js: `.default` makes the types work with both require and import.
Object.defineProperty(DION, 'default', { value: DION, enumerable: false });

module.exports = DION;
