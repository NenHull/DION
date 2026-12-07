'use strict';

/**
 * The accelerator's tests compare Rust with DION in JavaScript, the reference,
 * which lives at the root of this repository. This module points at it and makes
 * DION load THIS accelerator (DION_NATIVE_PATH) before anything is required.
 *
 * - DION_JS_PATH: the DION (JavaScript) folder. Default: the repository root.
 * - DION_NATIVE_PATH: this accelerator's folder. Default: native/.
 */

const fs = require('fs');
const path = require('path');

const JS_DIR = process.env.DION_JS_PATH
  ? path.resolve(process.env.DION_JS_PATH)
  : path.resolve(__dirname, '../../..');

if (!fs.existsSync(path.join(JS_DIR, 'src', 'index.js'))) {
  throw new Error(`DION (JavaScript) not found in ${JS_DIR}. Set DION_JS_PATH to its folder.`);
}

if (!process.env.DION_NATIVE_PATH) process.env.DION_NATIVE_PATH = path.resolve(__dirname, '../..');

/** require of a file from the JS project, by its path relative to the root. */
function requireJs(rel) {
  return require(path.join(JS_DIR, rel));
}

module.exports = { JS_DIR, requireJs };
