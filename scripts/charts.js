#!/usr/bin/env node
'use strict';

// Terminal-style bar charts of the published benchmark results.
//
//   node scripts/charts.js           print the charts (with colors in a terminal)
//   node scripts/charts.js --write   update the charts inside README.md
//
// The numbers are copied from docs/LLM_TOKENS.md §1 (tokens, o200k_base) and the
// README "Performance" table (reading time, measured 2026-11-25 and 2026-12-03).
// This script measures nothing: when those tables change, change DATA here and
// run it with --write. tests/docs.test.js checks that README.md is in sync.

const fs = require('node:fs');
const path = require('node:path');

const DATA = {
  tokens: {
    formats: ['JSON', 'TOON', 'CSV', 'DION'],
    // % of the compact JSON tokens; null = the format cannot write that data
    sets: [
      ['users: table, 100 rows', [100, 73, 69, 72]],
      ['metrics: time series, 200 rows', [100, 73, 67, 67]],
      ['orders: 30 nested orders', [100, 103, null, 67]],
      ['order: 1 order, 25 items', [100, 71, null, 70]],
      ['config: nested struct', [100, 122, null, 103]],
    ],
  },
  // DION reading time ÷ JSON.parse: [low, high]
  speed: [
    ['@Table, 100 to 10,000 rows', 1.0, 1.1],
    ['@Table, 100,000 rows', 1.1, 1.5],
    ['@Table, 1,000 rows, quoted text', 0.82, 0.82],
    ['200 nested orders', 0.76, 0.76],
    ['100 records, list column', 1.0, 1.0],
    ['@Table after a @Struct', 1.1, 1.1],
    ['struct, repeated shape', 1.8, 2.3],
    ['struct, always-different shape', 1.6, 5.0],
  ],
  // LLM_TOKENS.md §3b: llama.cpp + Qwen2.5 1.5B, valid DION out of 20
  gbnf: [
    ['guide + GBNF grammar', 20, 20],
    ['guide only', 0, 20],
  ],
};

const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

function bar(value, max, width) {
  const cells = Math.max(0, Math.min(width, (value / max) * width));
  const full = Math.floor(cells);
  const part = EIGHTHS[Math.round((cells - full) * 8)] || '';
  return '█'.repeat(full) + (part === '' && cells - full >= 0.9375 ? '█' : part);
}

const visible = (s) => [...s].length;
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - visible(s)));

function tokensChart(c) {
  const W = 46, MAX = 115; // 100% = 40 cells
  const out = [c.bold('Tokens per format, % of compact JSON (o200k_base, lower is better)'), ''];
  for (const [label, values] of DATA.tokens.sets) {
    out.push(c.dim(label));
    DATA.tokens.formats.forEach((name, i) => {
      const v = values[i];
      const color = name === 'DION' ? c.blue : name === 'TOON' ? c.orange : c.gray;
      const shown = name === 'DION' ? 'DION llm' : name;
      if (v == null) out.push(`  ${pad(shown, 9)}${c.dim('cannot write nested data')}`);
      else out.push(`  ${pad(shown, 9)}${color(pad(bar(v, MAX, W), W))} ${String(v).padStart(3)}%`);
    });
    out.push('');
  }
  out.pop();
  return out;
}

function speedChart(c) {
  const W = 36, MAX = 3, LW = 33;
  const out = [c.bold('Reading time, DION ÷ JSON.parse (lower is better, 1.0x = same time)'), ''];
  for (const [label, lo, hi] of DATA.speed) {
    const solid = bar(lo, MAX, W);
    const range = hi > lo ? '░'.repeat(Math.max(0, visible(bar(Math.min(hi, MAX), MAX, W)) - visible(solid))) : '';
    const over = hi > MAX ? '▸' : '';
    const fmt = (n) => (Number.isInteger(n * 10) ? n.toFixed(1) : String(n)) + 'x';
    const text = lo === hi ? fmt(lo) : `${fmt(lo)} to ${fmt(hi)}`;
    const color = hi <= 1 ? c.green : c.blue;
    out.push(`${pad(label, LW)}${pad(color(solid) + c.dim(range + over), W + 1)} ${text}`);
  }
  const axis = ' '.repeat(LW) + '0x' + ' '.repeat(W / MAX - 2) + '1x' + ' '.repeat(W / MAX - 2) + '2x' + ' '.repeat(W / MAX - 2) + '3x';
  out.push(c.dim(axis));
  out.push(c.dim(`${' '.repeat(LW)}░ range across sizes   ▸ goes past 3x`));
  return out;
}

function gbnfChart(c) {
  const W = 40;
  const out = [c.bold('Valid DION from Qwen2.5 1.5B on llama.cpp (out of 20)'), ''];
  for (const [label, ok, total] of DATA.gbnf) {
    out.push(`${pad(label, 22)}${c.green(pad(bar(ok, total, W), W))} ${String(ok).padStart(2)}/${total}`);
  }
  return out;
}

const plain = new Proxy({}, { get: () => (s) => s });
const ansi = (code) => (s) => `\x1b[${code}m${s}\x1b[0m`;
const colors = { bold: ansi('1'), dim: ansi('2'), blue: ansi('34'), orange: ansi('33'), gray: ansi('90'), green: ansi('32') };

const CHARTS = { tokens: tokensChart, speed: speedChart, gbnf: gbnfChart };

function render(name, c = plain) {
  return CHARTS[name](c).map((l) => l.replace(/\s+$/, '')).join('\n');
}

// Replaces the text between <!-- chart:NAME --> and <!-- /chart:NAME -->.
function updateReadme(readme) {
  let text = readme;
  for (const name of Object.keys(CHARTS)) {
    const re = new RegExp(`(<!-- chart:${name} -->\\r?\\n)[\\s\\S]*?(<!-- /chart:${name} -->)`);
    if (!re.test(text)) throw new Error(`README.md has no <!-- chart:${name} --> block`);
    text = text.replace(re, (_, open, close) => `${open}\`\`\`text\n${render(name)}\n\`\`\`\n${close}`);
  }
  return text;
}

module.exports = { render, updateReadme, DATA };

if (require.main === module) {
  if (process.argv.includes('--write')) {
    const file = path.join(__dirname, '..', 'README.md');
    const before = fs.readFileSync(file, 'utf8');
    const after = updateReadme(before);
    fs.writeFileSync(file, after);
    console.log(after === before ? 'README.md: charts already up to date' : 'README.md: charts updated');
  } else {
    const c = process.stdout.isTTY && !process.env.NO_COLOR ? colors : plain;
    console.log(Object.keys(CHARTS).map((n) => render(n, c)).join('\n\n\n'));
  }
}
