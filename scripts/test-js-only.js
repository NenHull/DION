'use strict';

/**
 * Runs the `npm test` suite in JavaScript-only mode (DION_DISABLE_NATIVE=1),
 * even with the addon built — makes sure the fallback without Rust stays
 * correct. Works the same on Windows, Linux and macOS (no shell syntax).
 *
 * Uso: npm run test:js
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const pkg = require('../package.json');

const command = pkg.scripts.test;
const prefix = 'node --test ';
if (!command.startsWith(prefix)) {
  throw new Error(`Expected the "test" script to start with "${prefix}": ${command}`);
}
const files = command.slice(prefix.length).trim().split(/\s+/);

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, DION_DISABLE_NATIVE: '1' },
  stdio: 'inherit',
});
process.exit(result.status === null ? 1 : result.status);
