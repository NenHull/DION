'use strict';

/**
 * DION Benchmark Runner
 *
 * Runs every profile and saves the results in benchmark-results/
 *
 * Usage:
 *   node benchmark/runner.js                    (1000 iterations)
 *   node benchmark/runner.js --iterations 500   (quick)
 *   node benchmark/runner.js --warmup 50 --iterations 200
 *   node benchmark/runner.js --profile A        (profile A only)
 *
 * Flags:
 *   --expose-gc   pass it to node for controlled GC
 */

const fs = require('node:fs');
const path = require('node:path');
const { getEnvironment, round } = require('./engine');
const { runProfileA } = require('./profiles/profile-a');
const { runProfileB } = require('./profiles/profile-b');
const { runProfileC } = require('./profiles/profile-c');
const { runProfileHeader } = require('./profiles/profile-header');
const { runProfileSizes } = require('./profiles/profile-sizes');
const { runProfileMarket } = require('./profiles/profile-market');
const { runProfileMatrix } = require('./profiles/profile-matrix');
const { runProfileDxb } = require('./profiles/profile-dxb');

// ── CLI argument parsing ───────────────────────────────────────

function getArg(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx !== -1 ? process.argv[idx + 1] : fallback;
}

const ITERATIONS = parseInt(getArg('--iterations', '1000'), 10);
const WARMUP     = parseInt(getArg('--warmup', '100'), 10);
const PROFILE    = getArg('--profile', 'ALL').toUpperCase();

const runOpts = { iterations: ITERATIONS, warmup: WARMUP };

// ── Output helpers ──────────────────────────────────────────────

const COL_NAME  = 30;
const COL_NUM   = 12;

function pad(str, n) { return String(str).padEnd(n); }
function rpad(str, n) { return String(str).padStart(n); }
function hr(char = '─', n = 90) { return char.repeat(n); }

function printHeader() {
  console.log('\n' + hr('═'));
  console.log('  DION Benchmark Report');
  console.log(`  Warmup: ${WARMUP} iter   Iterations: ${ITERATIONS}   Profile: ${PROFILE}`);
  console.log(hr('═'));
}

function printEnv(env) {
  console.log('\n  Environment:');
  console.log(`    Node.js: ${env.node}   Platform: ${env.platform}/${env.arch}`);
  console.log(`    CPU: ${env.cpus} (×${env.cpuCount})`);
  console.log(`    RAM: ${env.totalMemoryMB} MB   Controlled GC: ${env.gcAvailable ? 'yes' : 'no (use --expose-gc)'}`);
}

function printProfileHeader(profile) {
  console.log('\n' + hr('─'));
  console.log(`  Profile ${profile.profile} — ${profile.description}`);
  if (profile.itemCount > 1) console.log(`  Items: ${profile.itemCount}`);
  console.log(hr('─'));
  console.log(
    pad('Format', COL_NAME) +
    rpad('Median Parse', COL_NUM) +
    rpad('P95 Parse', COL_NUM) +
    rpad('Median Str', COL_NUM) +
    rpad('Raw (B)', COL_NUM) +
    rpad('Gzip (B)', COL_NUM) +
    rpad('Brotli (B)', COL_NUM) +
    rpad('MB/s', COL_NUM)
  );
  console.log(hr('─'));
}

function printCase(c) {
  console.log(
    pad(c.name, COL_NAME) +
    rpad(c.parse.median + 'ms', COL_NUM) +
    rpad(c.parse.p95 + 'ms', COL_NUM) +
    rpad(c.stringify.median + 'ms', COL_NUM) +
    rpad(c.size.rawBytes, COL_NUM) +
    rpad(c.size.gzipBytes, COL_NUM) +
    rpad(c.size.brotliBytes, COL_NUM) +
    rpad(c.throughputMBs, COL_NUM)
  );
}

function printSizeRatios(cases) {
  const base = cases[0]; // first case = reference
  console.log('\n  Size ratios relative to the first format:');
  for (const c of cases) {
    const rawRatio  = round(c.size.rawBytes   / base.size.rawBytes);
    const gzipRatio = round(c.size.gzipBytes  / base.size.gzipBytes);
    const brotliRatio = round(c.size.brotliBytes / base.size.brotliBytes);
    console.log(
      `    ${pad(c.name, COL_NAME)} raw:×${rawRatio}   gzip:×${gzipRatio}   brotli:×${brotliRatio}`
    );
  }
  console.log();
  console.log('  ⚠  Ratios are descriptive. Do not use them as a performance claim without full context.');
}

// ── Save results ─────────────────────────────────────────────────

function saveResults(allProfiles, env) {
  const resultsDir = path.join(__dirname, '..', 'benchmark-results');
  if (!fs.existsSync(resultsDir)) fs.mkdirSync(resultsDir, { recursive: true });

  const date = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
  const filename = path.join(resultsDir, `${date}.json`);

  const report = {
    meta: {
      tool: 'dion-benchmark',
      version: require('../package.json').version,
      timestamp: env.timestamp,
      warmup: WARMUP,
      iterations: ITERATIONS,
      profile: PROFILE,
    },
    environment: env,
    profiles: allProfiles,
    disclaimer: [
      'Benchmarks are indicative. Results vary with hardware, system load and data.',
      'For performance claims, use your real data in your environment.',
      'Size ratios depend on the content and can be very different for other datasets.',
    ],
  };

  fs.writeFileSync(filename, JSON.stringify(report, null, 2), 'utf8');
  return filename;
}

// ── Main ─────────────────────────────────────────────────────────

async function main() {
  const env = getEnvironment();
  printHeader();
  printEnv(env);

  const allProfiles = [];
  const profilesToRun = PROFILE === 'ALL' ? ['A', 'B', 'C', 'HEADER', 'SIZES', 'MARKET', 'MATRIX', 'DXB'] : [PROFILE];

  for (const p of profilesToRun) {
    let result;
    process.stdout.write(`\n  Running Profile ${p}...`);

    try {
      if (p === 'A')      result = runProfileA(runOpts);
      else if (p === 'B') result = runProfileB(runOpts);
      else if (p === 'C') result = runProfileC(runOpts);
      else if (p === 'HEADER') result = runProfileHeader(runOpts);
      else if (p === 'SIZES')  result = runProfileSizes(runOpts);
      else if (p === 'MARKET') result = runProfileMarket(runOpts);
      else if (p === 'MATRIX') result = runProfileMatrix(runOpts);
      else if (p === 'DXB')    result = runProfileDxb(runOpts);
      else {
        console.log(`\n  ⚠ Profile "${p}" not recognized. Use A, B, C, HEADER, SIZES, MARKET, MATRIX, DXB or ALL.`);
        continue;
      }
    } catch (e) {
      console.error(`\n  ✗ Error in Profile ${p}: ${e.message}`);
      continue;
    }

    if (!result) continue;  // the profile skipped itself (e.g. no native addon)
    console.log(' ✓');
    printProfileHeader(result);

    for (const c of result.cases) {
      printCase(c);
    }

    printSizeRatios(result.cases);
    allProfiles.push(result);
  }

  console.log(hr('═'));

  // Save results
  const savedFile = saveResults(allProfiles, env);
  console.log(`\n  ✓ Results saved to: ${path.relative(process.cwd(), savedFile)}`);
  console.log('\n  Legend:');
  console.log('    Median Parse = median parse time (ms)');
  console.log('    P95 Parse    = 95th percentile of parse (ms)');
  console.log('    Median Str   = median stringify time (ms)');
  console.log('    Raw/Gzip/Brotli = payload size (bytes)');
  console.log('    MB/s         = throughput based on the median parse');
  console.log('\n  ⚠  No performance claim should be made without');
  console.log('     reproducing it with your real data in your environment.\n');
}

main().catch(e => {
  console.error('Fatal benchmark error:', e);
  process.exit(2);
});
