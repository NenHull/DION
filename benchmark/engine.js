'use strict';

/**
 * DION Benchmark — Measurement engine
 *
 * Rules from Blueprint v2 §11.4:
 *   - Mandatory warmup (at least 100 iterations)
 *   - Multiple runs (at least 1000)
 *   - Median and percentiles (p25, p75, p95, p99)
 *   - Same hardware and runtime version, documented
 *   - GC controlled or documented
 *   - Public, versioned inputs
 *   - Raw results saved
 *   - No percentage claim without reproducible data
 */

const { performance } = require('node:perf_hooks');
const zlib = require('node:zlib');
const os = require('node:os');

// ── Statistics ──────────────────────────────────────────────────

/**
 * Computes statistics for an array of numbers.
 * @param {number[]} samples - amostras em ms
 * @returns {object}
 */
function computeStats(samples) {
  if (samples.length === 0) return {};

  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;

  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;

  const median = n % 2 === 0
    ? (sorted[n / 2 - 1] + sorted[n / 2]) / 2
    : sorted[Math.floor(n / 2)];

  function percentile(p) {
    const idx = Math.ceil((p / 100) * n) - 1;
    return sorted[Math.max(0, Math.min(n - 1, idx))];
  }

  return {
    n,
    mean: round(mean),
    median: round(median),
    min: round(sorted[0]),
    max: round(sorted[n - 1]),
    p25: round(percentile(25)),
    p75: round(percentile(75)),
    p95: round(percentile(95)),
    p99: round(percentile(99)),
    stddev: round(Math.sqrt(sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n)),
  };
}

function round(v) { return Math.round(v * 1000) / 1000; }

// ── Timing ──────────────────────────────────────────────────────

/**
 * Runs a function many times and collects timing samples.
 * @param {Function} fn - function to measure
 * @param {object} opts
 * @param {number} [opts.warmup=100]
 * @param {number} [opts.iterations=1000]
 * @returns {{ stats: object, samplesMs: number[] }}
 */
function measure(fn, opts = {}) {
  const warmup = opts.warmup || 100;
  const iterations = opts.iterations || 1000;

  // Warmup — not collected
  for (let i = 0; i < warmup; i++) { fn(); }

  // GC hint (if available)
  if (global.gc) global.gc();

  // Coleta de amostras
  const samples = new Array(iterations);
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn();
    samples[i] = performance.now() - t0;
  }

  return { stats: computeStats(samples), samplesMs: samples };
}

// ── Tamanho de payload ──────────────────────────────────────────

/**
 * Computes raw, gzip and brotli sizes of a string or Buffer.
 * @param {string|Buffer} data
 * @returns {{ rawBytes: number, gzipBytes: number, brotliBytes: number }}
 */
function measureSize(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const rawBytes = buf.length;

  const gzipBytes = zlib.gzipSync(buf, { level: zlib.constants.Z_DEFAULT_COMPRESSION }).length;
  const brotliBytes = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
  }).length;

  return { rawBytes, gzipBytes, brotliBytes };
}

// ── Environment information ─────────────────────────────────────

function getEnvironment() {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus()[0]?.model || 'unknown',
    cpuCount: os.cpus().length,
    totalMemoryMB: Math.round(os.totalmem() / 1024 / 1024),
    timestamp: new Date().toISOString(),
    gcAvailable: typeof global.gc === 'function',
  };
}

// ── Runner completo por caso ────────────────────────────────────

/**
 * Runs a complete benchmark case (parse + stringify + size).
 *
 * @param {object} opts
 * @param {string} opts.name - Case name
 * @param {Function} opts.parseFn - fn(text) → parsed
 * @param {Function} opts.stringifyFn - fn(obj) → text
 * @param {string} opts.text - Serialized text to parse
 * @param {unknown} opts.parsed - Parsed object to stringify
 * @param {number} [opts.warmup=100]
 * @param {number} [opts.iterations=1000]
 * @returns {object}
 */
function runCase(opts) {
  const { name, parseFn, stringifyFn, text, parsed, warmup = 100, iterations = 1000 } = opts;

  const parseResult = measure(() => parseFn(text), { warmup, iterations });
  const stringifyResult = measure(() => stringifyFn(parsed), { warmup, iterations });
  const sizes = measureSize(text);

  // Throughput: MB/s based on the median parse
  const throughputMBs = sizes.rawBytes / 1024 / 1024 / (parseResult.stats.median / 1000);

  return {
    name,
    parse: parseResult.stats,
    stringify: stringifyResult.stats,
    size: sizes,
    throughputMBs: round(throughputMBs),
  };
}

module.exports = { measure, measureSize, computeStats, getEnvironment, runCase, round };
