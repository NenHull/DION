// Generates docs/img/llm-tokens-accuracy.svg from the saved results:
// Claude tokens per format (tokens-*.json) and reading accuracy
// (accuracy-*.json). Calls no API.
//
//   node benchmark/llm/chart.mjs [tokens.json] [accuracy.json]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const here = (p) => new URL(p, import.meta.url);
const [tokensFile, accFile] = process.argv.slice(2);
if (!tokensFile || !accFile) {
  console.error('Usage: node benchmark/llm/chart.mjs <tokens.json> <accuracy.json>  (files saved by the benchmarks in benchmark/llm/results/)');
  process.exit(1);
}
const tokens = JSON.parse(readFileSync(tokensFile, 'utf8'));
const acc = JSON.parse(readFileSync(accFile, 'utf8'));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const num = (n) => Math.round(n).toLocaleString('en-US');
const W = 760;
const out = [];
const text = (x, y, s, o = '') => out.push(`<text x="${x}" y="${y}" ${o}>${esc(s)}</text>`);

// --- 1. Tokens ---------------------------------------------------------------
// The keys are the format names stored in the results.
const FORMATS = [
  ['Compact JSON', 'JSON', '#9c9c9c'],
  ['YAML', 'YAML', '#c8c8c8'],
  ['TOON', 'TOON', '#f47230'],
  ['DION (LLM profile)', 'DION', '#257de0'],
];
const SETS = [
  ['users', 'Users (table)'],
  ['metrics', 'Metrics (table)'],
  ['orders', 'Orders (nested)'],
];
text(24, 34, 'Claude tokens per dataset (lower is better)', 'class="h"');
FORMATS.forEach(([, label, color], i) => {
  const x = 24 + i * 90;
  out.push(`<rect x="${x}" y="48" width="10" height="10" rx="2" fill="${color}"/>`);
  text(x + 15, 57, label, 'class="s"');
});
const top = 80, h = 220, left = 70, right = W - 24;
const max = Math.ceil(Math.max(...SETS.flatMap(([k]) => FORMATS.map(([f]) => tokens.results[k][f].claude))) / 2000) * 2000;
for (let v = 0; v <= max; v += 2000) {
  const y = top + h - (v / max) * h;
  out.push(`<line x1="${left}" x2="${right}" y1="${y}" y2="${y}" stroke="#e7e7e7"/>`);
  text(left - 8, y + 4, num(v), 'class="s" text-anchor="end"');
}
const groupW = (right - left) / SETS.length, barW = 30, gap = 6;
SETS.forEach(([k, label], gi) => {
  const cx = left + groupW * gi + groupW / 2;
  const x0 = cx - (FORMATS.length * barW + (FORMATS.length - 1) * gap) / 2;
  const json = tokens.results[k]['Compact JSON'].claude;
  FORMATS.forEach(([f, , color], i) => {
    const v = tokens.results[k][f].claude;
    const bh = (v / max) * h, x = x0 + i * (barW + gap), y = top + h - bh;
    out.push(`<rect x="${x}" y="${y}" width="${barW}" height="${bh}" fill="${color}"><title>${esc(f)}: ${num(v)} tokens</title></rect>`);
    text(x + barW / 2, y - 5, num(v), 'class="v" text-anchor="middle"');
  });
  text(cx, top + h + 20, label, 'class="s" text-anchor="middle"');
  const dion = tokens.results[k]['DION (LLM profile)'].claude;
  text(cx, top + h + 38, `DION: ${Math.round((1 - dion / json) * 100)}% fewer than JSON`, 'class="d" text-anchor="middle"');
});
out.push(`<line x1="${left}" x2="${right}" y1="${top + h}" y2="${top + h}" stroke="#c2c2c2"/>`);

// --- 2. Reading accuracy ------------------------------------------------------
const ROWS = [
  ['DION (LLM profile)', 'DION without guide', '#257de0'],
  ['DION (LLM profile) + guide', 'DION + short guide', '#257de0'],
  ['Compact JSON', 'JSON', '#9c9c9c'],
  ['YAML', 'YAML', '#9c9c9c'],
  ['TOON', 'TOON', '#9c9c9c'],
  ['CSV', 'CSV (tables only)', '#9c9c9c'],
  ['Markdown (tables)', 'Markdown', '#9c9c9c'],
];
const score = {};
for (const r of acc.results) {
  if (r.kind !== 'read' || r.error) continue;
  (score[r.format] ||= [0, 0])[1]++;
  if (r.ok) score[r.format][0]++;
}
const t2 = top + h + 90;
text(24, t2, `Reading accuracy, ${acc.model} (higher is better)`, 'class="h"');
const bx = 170, bmax = W - 24 - 90 - bx;
ROWS.forEach(([f, label, color], i) => {
  const [ok, n] = score[f] || [0, 0];
  const y = t2 + 18 + i * 26;
  text(bx - 10, y + 13, label, 'class="s" text-anchor="end"');
  out.push(`<rect x="${bx}" y="${y}" width="${bmax}" height="18" fill="#f1f1f1"/>`);
  if (n) out.push(`<rect x="${bx}" y="${y}" width="${(ok / n) * bmax}" height="18" fill="${color}"/>`);
  text(bx + bmax + 8, y + 13, n ? `${Math.round((ok / n) * 100)}% (${ok}/${n})` : '—', 'class="v"');
});
const H = t2 + 18 + ROWS.length * 26 + 30;
text(24, H - 12, `Source: DION LLM benchmark (2026-12-06). 22 questions per format, 3 times each; tokens from Claude's count_tokens.`, 'class="n"');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">
<style>.h{font-size:15px;font-weight:600;fill:#1a1a1a}.s{font-size:12px;fill:#555}.v{font-size:11px;fill:#1a1a1a}.d{font-size:12px;fill:#185fa5;font-weight:600}.n{font-size:11px;fill:#878787}</style>
<rect width="100%" height="100%" fill="#ffffff"/>
${out.join('\n')}
</svg>
`;
const dest = here('../../docs/img/llm-tokens-accuracy.svg');
mkdirSync(here('../../docs/img/'), { recursive: true });
writeFileSync(dest, svg);
console.log('wrote docs/img/llm-tokens-accuracy.svg');
