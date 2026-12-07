'use strict';

/**
 * Checks the npm package as a user would receive it:
 *   1. `npm pack` into dist/ and a check of the file list (no tests,
 *      Rust, binaries, experiments or history: the package is JavaScript only);
 *   2. installation of the tarball in a temporary folder, without network;
 *   3. smoke test: API (struct, table, stringify, validate, shape-cache)
 *      without the accelerator, ESM, browser bundle and CLI.
 *
 * The Rust accelerator (dion-notation-native, in native/) has its own
 * verification: native/scripts/verify-package.js.
 *
 * Usage: npm run verify:package
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

/** Runs npm without depending on a shell (the project path has spaces/parentheses). */
function npm(args, cwd) {
  const npmCli = process.env.npm_execpath;
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8' })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function fail(message) {
  console.error(`✖ ${message}`);
  process.exitCode = 1;
}

// 1. Packs and checks the contents.
fs.mkdirSync(DIST, { recursive: true });
const [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', DIST], ROOT));
const tarball = path.join(DIST, packed.filename);
const files = packed.files.map((f) => f.path.replace(/\\/g, '/'));
console.log(`Package: ${packed.filename} — ${files.length} files, ${(packed.size / 1024).toFixed(1)} kB`);

const forbidden = [/^tests\//, /^native\//, /^prebuilds\//, /\.node$/, /^benchmark/, /^scripts\//, /^docs\/history\//, /^node_modules\//, /\.tgz$/, /^types\/(?!.*\.d\.ts$)/];
for (const file of files) {
  if (forbidden.some((re) => re.test(file))) fail(`a file that should not be published: ${file}`);
}
for (const required of ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md', 'src/index.js', 'src/cli/index.js', 'spec/dion-text-format.md', 'types/index.d.ts', 'types/browser.d.ts', 'types/common.d.ts', 'types/api.d.ts', 'types/core.d.ts', 'src/core.js', 'browser/dion.core.mjs']) {
  if (!files.includes(required)) fail(`required file missing: ${required}`);
}

// 2. Installs into a temporary folder (no runtime dependencies → no network).
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'dion-verify-'));
try {
  fs.writeFileSync(path.join(sandbox, 'package.json'), JSON.stringify({ private: true, name: 'dion-verify' }));
  npm(['install', tarball, '--no-audit', '--no-fund', '--no-package-lock', '--offline'], sandbox);

  // 3. Smoke test as a consumer of the package.
  const smoke = `
    const assert = require('node:assert/strict');
    const DION = require('dion-notation');
    assert.equal(DION.version, require('dion-notation/package.json').version);
    assert.equal(DION.isNativeAvailable(), false, 'without dion-notation-native, the package is JavaScript only');

    const struct = '@Struct[cfg]\\n  $host = localhost\\n  #port = 5432\\n  ?ssl = 1\\n  +pool:\\n    #max = 10\\n';
    for (let i = 0; i < 3; i++) {
      const doc = DION.parseDocument(struct.replace('5432', String(5432 + i)));
      assert.equal(doc.data.cfg.port, 5432 + i);
      assert.equal(doc.data.cfg.pool.max, 10);
    }
    const table = DION.parseDocument('@Table[t] #id | $name | ?active\\n1 | Maria | 1\\n2 | João | 0\\n');
    assert.deepEqual(JSON.parse(JSON.stringify(table.data.t)), [{ id: 1, name: 'Maria', active: true }, { id: 2, name: 'João', active: false }]);
    assert.match(DION.stringify(DION.parseDocument(struct)), /@Struct\\[cfg\\]/);
    assert.equal(DION.validate('@Struct[x]\\n  #n = NaN\\n').valid, false);
    assert.throws(() => DION.parseDocument('@Struct[x]\\n  #n = abc\\n'), { code: 'INVALID_NUMBER' });
    console.log('API ok (native: ' + DION.isNativeAvailable() + ')');
  `;
  fs.writeFileSync(path.join(sandbox, 'smoke.js'), smoke);
  const run = spawnSync(process.execPath, ['smoke.js'], { cwd: sandbox, encoding: 'utf8' });
  process.stdout.write(run.stdout);
  if (run.status !== 0) fail(`API smoke test failed:\n${run.stderr}`);

  // Node ESM and browser bundle (without Buffer), from the installed package.
  const esm = `
    import assert from 'node:assert/strict';
    import DION, { parseDocument } from 'dion-notation';
    assert.equal(parseDocument('@Struct[a]\\n  #n = 1\\n').data.a.n, 1);
    assert.equal(typeof DION.createWebStreamParser, 'function');
    delete globalThis.Buffer;
    const web = await import('dion-notation/browser');
    assert.equal(web.isNativeAvailable(), false);
    const got = web.parseDocument(new TextEncoder().encode('@Struct[a]\\n  port=8080\\n')).data;
    assert.deepEqual(JSON.parse(JSON.stringify(got)), { a: { port: 8080 } });
    const core = await import('dion-notation/core');
    assert.equal(core.stringify(core.parse('@Table[t] #a\\n1\\n')), '@Table[t] #a\\n1\\n');
    assert.equal(typeof core.toGBNF, 'undefined');
    console.log('ESM ok; browser bundle ok; core ok');
  `;
  fs.writeFileSync(path.join(sandbox, 'smoke.mjs'), esm);
  const runEsm = spawnSync(process.execPath, ['smoke.mjs'], { cwd: sandbox, encoding: 'utf8' });
  process.stdout.write(runEsm.stdout);
  if (runEsm.status !== 0) fail(`ESM/browser smoke test failed:\n${runEsm.stderr}`);

  const installed = path.join(sandbox, 'node_modules', 'dion-notation');
  const bin = require(path.join(installed, 'package.json')).bin;
  if (!bin || !bin.dion) fail('bin "dion" missing from the installed package.json');
  const sample = path.join(sandbox, 'example.dion');
  fs.writeFileSync(sample, '@Struct[a]\n  $n = ok\n');
  const cli = spawnSync(process.execPath, [path.join(installed, bin.dion), 'validate', sample], { encoding: 'utf8' });
  if (cli.status !== 0) fail(`CLI "dion validate" failed:\n${cli.stdout}${cli.stderr}`);
  else console.log('CLI ok (dion validate)');
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}

if (process.exitCode) {
  console.error('\nPackage verification FAILED.');
} else {
  console.log(`\nPackage verification ok: ${path.relative(ROOT, tarball)}`);
}
