'use strict';

/**
 * Copies the N-API addon built by Cargo into prebuilds/, the layout published
 * in the dion-notation-native package. Each binary is specific to a platform
 * and architecture.
 *
 * Usage:
 *   npm run build             # cargo build --release, then this copy
 *   node scripts/package-native.js --dry-run
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
// Cross-compiling (CARGO_BUILD_TARGET=aarch64-apple-darwin): Cargo writes to
// target/<triple>/release and DION_NATIVE_PLATFORM names the prebuild (darwin-arm64).
const rustTarget = process.env.CARGO_BUILD_TARGET || '';
const targetDir = path.join(ROOT, 'crates', 'dion-node', 'target', rustTarget, 'release');
const targetName = process.env.DION_NATIVE_PLATFORM || `${process.platform}-${process.arch}`;
const sourceByPlatform = {
  win32: 'dion_node.dll',
  linux: 'libdion_node.so',
  darwin: 'libdion_node.dylib',
};
const sourceName = sourceByPlatform[targetName.split('-')[0]];

if (!sourceName) {
  throw new Error(`Platform not supported for native packaging: ${targetName}`);
}

const source = path.join(targetDir, sourceName);
const destination = path.join(ROOT, 'prebuilds', targetName, 'dion_node.node');
const dryRun = process.argv.includes('--dry-run');

if (!fs.existsSync(source)) {
  throw new Error(
    `Native addon not found in ${source}. Run "npm run build" before packaging.`
  );
}

if (dryRun) {
  console.log(`OK: ${source} will be published as prebuilds/${targetName}/dion_node.node`);
  process.exit(0);
}

fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.copyFileSync(source, destination);
console.log(`Addon packaged: prebuilds/${targetName}/dion_node.node`);
