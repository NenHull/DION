'use strict';

/**
 * dion-notation-native: DION's optional Rust accelerator (N-API).
 *
 * Exports the addon compiled for this platform. `dion-notation` loads it when
 * it is installed (src/native.js); without it, only the JavaScript parser, the
 * reference, is used. Throws if there is no binary for this platform: the core
 * treats that as "no accelerator".
 *
 * Looks, in order, for the published prebuild (prebuilds/<platform>-<arch>/)
 * and the local Cargo build (crates/dion-node/target/release/).
 */

const fs = require('fs');
const path = require('path');

const candidates = [
  path.join(__dirname, 'prebuilds', `${process.platform}-${process.arch}`, 'dion_node.node'),
  path.join(__dirname, 'crates/dion-node/target/release/dion_node.node'),
  path.join(__dirname, 'crates/dion-node/target/release/dion_node.dll'),
  path.join(__dirname, 'crates/dion-node/target/release/libdion_node.so'),
  path.join(__dirname, 'crates/dion-node/target/release/libdion_node.dylib'),
];

function load(file) {
  try {
    return require(file);
  } catch {
    // .dll/.so/.dylib lack the .node extension: load through dlopen.
    const mod = { exports: {} };
    process.dlopen(mod, file);
    return mod.exports;
  }
}

let binding = null;
for (const file of candidates) {
  if (!fs.existsSync(file)) continue;
  try {
    binding = load(file);
    if (binding) break;
  } catch {
    // a binary from another version, or corrupted: try the next one
  }
}

if (!binding) {
  throw new Error(`dion-notation-native: no binary for ${process.platform}-${process.arch}. ` +
    'Build it with "npm run build" in the native/ folder (needs Rust).');
}

module.exports = binding;
