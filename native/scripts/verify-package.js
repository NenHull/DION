'use strict';

/**
 * Builds the dion-notation-native tarball (npm pack) and checks what goes to
 * npm: the loader, the README and one binary per requested platform, and no
 * Rust code, tests or experiments. Then it extracts the tarball into a temp
 * folder and loads this platform's binary the way a user would, reading a
 * @Table through the typed path.
 *
 * Usage:
 *   node scripts/verify-package.js                       # this platform only
 *   node scripts/verify-package.js --platforms linux-x64,win32-x64,...
 *
 * The tarball goes to dist/.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const i = args.indexOf('--platforms');
const platforms = i === -1 ? [`${process.platform}-${process.arch}`] : args[i + 1].split(',').filter(Boolean);

/**
 * Extracts an `npm pack` .tgz (ustar) without the system `tar` (Git Bash's GNU
 * tar reads `G:\...` as a remote machine). Regular files only.
 */
function extractTgz(file, dest) {
  const buf = require('zlib').gunzipSync(fs.readFileSync(file));
  const str = (b, s, n) => b.toString('utf8', s, s + n).replace(/\0.*$/s, '');
  for (let off = 0; off + 512 <= buf.length;) {
    const name = str(buf, off, 100);
    if (!name) break;
    const prefix = str(buf, off + 345, 155);
    const size = parseInt(str(buf, off + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(buf[off + 156] || 48);
    const full = path.join(dest, prefix ? `${prefix}/${name}` : name);
    if (!path.resolve(full).startsWith(path.resolve(dest))) fail(`path outside the folder in the tarball: ${name}`);
    if (type === '0' || type === '\0') {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, buf.subarray(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
}

function fail(msg) {
  console.error(`verify-package: ${msg}`);
  process.exit(1);
}

const dist = path.join(ROOT, 'dist');
fs.mkdirSync(dist, { recursive: true });
// The command as a single string: on Windows npm is npm.cmd and needs a shell.
const out = execSync(`npm pack --json --pack-destination "${dist}"`, { cwd: ROOT, encoding: 'utf8' });
const [info] = JSON.parse(out);
const files = info.files.map((f) => f.path.replace(/\\/g, '/'));

for (const required of ['index.js', 'README.md', 'package.json']) {
  if (!files.includes(required)) fail(`${required} is missing from the package`);
}
for (const p of platforms) {
  if (!files.includes(`prebuilds/${p}/dion_node.node`)) fail(`the ${p} binary is missing (prebuilds/${p}/dion_node.node)`);
}
const extra = files.filter((f) => !/^(index\.js|README\.md|package\.json|prebuilds\/[^/]+\/dion_node\.node)$/.test(f));
if (extra.length) fail(`files that should not go to npm: ${extra.join(', ')}`);

// Extract and load as a user would (no DION_NATIVE_PATH, no local build).
const tarball = path.join(dist, info.filename);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dion-native-'));
extractTgz(tarball, tmp);
const here = `${process.platform}-${process.arch}`;
if (platforms.includes(here)) {
  const binding = require(path.join(tmp, 'package'));
  const table = binding.parseTableTypedNative('@Table[t] #id | $name\n1 | Ana\n2 | Bruno\n');
  if (!table || table.name !== 't' || table.rowCount !== 2) fail('the extracted binary did not read the test table');
  console.log(`The ${here} binary loaded from the tarball and checked.`);
}
// On Windows the loaded .node stays locked until the process exits.
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* left in tmp */ }

console.log(`Package ok: dist/${info.filename} (${files.length} files; platforms: ${platforms.join(', ')})`);
