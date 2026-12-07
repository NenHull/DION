/**
 * Does the model understand and generate each format correctly?
 *
 * Usage:
 *   npm run benchmark:llm-accuracy              # only the plan and the cost estimate
 *   npm run benchmark:llm-accuracy -- --run     # runs it (calls the API, costs money)
 *   npm run benchmark:llm-accuracy -- --run --limit=1   # only 1 request: checks key and model
 *
 * Variables: DION_LLM_MODEL (default claude-opus-5-5), DION_LLM_EFFORT
 * (default medium), DION_LLM_CONCURRENCY (default 4), DION_LLM_REPEATS (default 3:
 * each question is asked 3 times — with 1, a difference of 1 or 2 correct answers between
 * formats is noise). DION_LLM_EFFORT=none does not send the effort (for models
 * that do not accept it).
 *
 * Credential: OPENROUTER_API_KEY (calls go to OpenRouter; the model
 * becomes `anthropic/claude-opus-5.5`, and a name with `/`, like `openai/gpt-5`, is
 * used as is) or ANTHROPIC_API_KEY / the `ant auth login` profile. See
 * provider.mjs. Gemini directly (Google AI Studio API, with free usage):
 * GEMINI_API_KEY and --gemini; default model gemini-3.5-flash.
 *
 * Reading: questions with an exact answer computed from the data itself, in each
 * format. DION runs with and without a short syntax guide (no model was
 * trained on it) — the guide counts toward the tokens.
 * Generation: the model converts a JSON to the format and the result is validated
 * by the format's official parser.
 */

import Anthropic from '@anthropic-ai/sdk';
import { PROVIDER, IS_OPENROUTER, IS_GEMINI, DEFAULT_MODEL, providerModel, createClient, openRouterPrice, ensureOpenRouterKey } from './provider.mjs';
import { createRequire } from 'node:module';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { decode as toonDecode } from '@toon-format/toon';
import * as yaml from 'js-yaml';
import { getEncoding } from 'js-tiktoken';
import { allDatasets, users, config } from './datasets.mjs';
import { FORMATS, DION_GUIDE, DION_GUIDE_LONG, TOON_GUIDE } from './formats.mjs';

const require = createRequire(import.meta.url);
const DION = require('../../src');

const BASE_MODEL = process.env.DION_LLM_MODEL || DEFAULT_MODEL;
const MODEL = providerModel(BASE_MODEL);
// --models (with --gemini): lists the models the key can use and exits.
if (IS_GEMINI && process.argv.includes('--models')) {
  const { geminiModels } = await import('./provider.mjs');
  console.log((await geminiModels()).join('\n'));
  process.exit(0);
}
const EFFORT = process.env.DION_LLM_EFFORT || 'medium';
// On free Gemini the limit is per minute: 1 request at a time avoids waits.
const CONCURRENCY = Number(process.env.DION_LLM_CONCURRENCY || (IS_GEMINI ? 1 : 4));
const RUN = process.argv.includes('--run');
const READ_REPEATS = Math.max(1, Number(process.env.DION_LLM_REPEATS || 3));

// Prices per million tokens (input, output, cache read[, cache
// write]) — Anthropic's table in 2026-11; check the current ones before deciding
// based on cost. On OpenRouter, the price comes from the public model list.
const PRICES = {
  'claude-opus-5-5': [4, 20, 0.2],
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
};
// Models with a server-side fallback for refusals (Haiku 5.5 has none).
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);


// ── Reading questions (exact answer computed from the data) ─────────────────

function questions(ds) {
  const U = ds.users.users;
  const M = ds.metrics.metrics;
  const C = ds.config;
  const O = ds.orders.orders;
  const byId = (arr, id) => arr.find((x) => x.id === id);
  const maxBy = (arr, f) => arr.reduce((a, b) => (f(b) > f(a) ? b : a));
  const withMouse = O.find((o) => o.items.some((i) => i.sku === 'SKU-MOUSE'));
  return {
    users: [
      { q: 'What is the email of the user with id 37?', a: byId(U, 37).email, type: 'text' },
      { q: 'Which city does the user with id 82 live in?', a: byId(U, 82).city, type: 'text' },
      { q: 'How many active users live in Curitiba?', a: U.filter((u) => u.active && u.city === 'Curitiba').length, type: 'number' },
      { q: 'How many users are older than 60?', a: U.filter((u) => u.age > 60).length, type: 'number' },
      { q: 'What is the id of the user with the highest balance?', a: maxBy(U, (u) => u.balance).id, type: 'number' },
      { q: 'Is the user with id 15 active? Answer yes or no.', a: byId(U, 15).active, type: 'bool' },
    ],
    metrics: [
      { q: 'What is the latency in ms of the auth service at 2026-11-01T00:06:00Z?', a: M.find((m) => m.ts === '2026-11-01T00:06:00Z').latency_ms, type: 'number' },
      { q: 'How many records of the payments service have more than zero errors?', a: M.filter((m) => m.service === 'payments' && m.errors > 0).length, type: 'number' },
      { q: 'What is the sum of errors of the search service?', a: M.filter((m) => m.service === 'search').reduce((a, m) => a + m.errors, 0), type: 'number' },
      { q: 'At which instant (ts) was the cpu usage highest?', a: maxBy(M, (m) => m.cpu).ts, type: 'text' },
      { q: 'What is the cpu usage at 2026-11-01T01:40:00Z?', a: M.find((m) => m.ts === '2026-11-01T01:40:00Z').cpu, type: 'number' },
    ],
    config: [
      { q: 'What is the maximum size of the database pool (pool.max)?', a: C.database.pool.max, type: 'number' },
      { q: 'What is the antifraud score limit?', a: C.payments.antifraud.score_limit, type: 'number' },
      { q: 'Is the support_chat feature on? Answer yes or no.', a: C.features.support_chat, type: 'bool' },
      { q: 'What is the cache TTL in seconds?', a: C.cache.ttl_s, type: 'number' },
      { q: 'What is the host of the database replica?', a: C.database.replica.host, type: 'text' },
    ],
    orders: [
      { q: 'Which city does the customer of order 1007 live in?', a: byId(O, 1007).customer.city, type: 'text' },
      { q: `How many units of SKU-MOUSE are in order ${withMouse.id}?`, a: withMouse.items.filter((i) => i.sku === 'SKU-MOUSE').reduce((a, i) => a + i.qty, 0), type: 'number' },
      { q: 'How many item lines does order 1012 have?', a: byId(O, 1012).items.length, type: 'number' },
      { q: 'What is the status of order 1020?', a: byId(O, 1020).status, type: 'text' },
      { q: 'How many orders have the status cancelled?', a: O.filter((o) => o.status === 'cancelled').length, type: 'number' },
      { q: 'What is the total of order 1003?', a: byId(O, 1003).total, type: 'number' },
    ],
  };
}

// Formats read by the model (DION with and without a syntax guide).
const READ_FORMATS = [
  { name: 'Compact JSON', render: 'Compact JSON' },
  { name: 'YAML', render: 'YAML' },
  { name: 'CSV', render: 'CSV' },
  { name: 'TOON', render: 'TOON' },
  { name: 'DION (LLM profile)', render: 'DION (LLM profile)' },
  { name: 'DION (LLM profile) + guide', render: 'DION (LLM profile)', guide: DION_GUIDE },
  // Tailored guide (DION.llmGuide): explains only what the text uses.
  { name: 'DION (LLM profile) + tailored guide', render: 'DION (LLM profile)', guide: (text) => DION.llmGuide(text) },
  { name: 'DION (LLM profile) + long guide', render: 'DION (LLM profile)', guide: DION_GUIDE_LONG },
  { name: 'Markdown (tables)', render: 'Markdown (tables)' },
];

// The final answer: the model sometimes shows its working first and ends with the
// value in bold or on a last line ("**10**", "Answer: 10"). Before,
// every number in the text was joined into one, and correct answers were
// counted as errors (Sonnet 5.5 run on 2026-12-06).
function finalAnswer(answer) {
  const bold = [...answer.matchAll(/\*\*([^*\n]+)\*\*/g)];
  const lines = answer.split('\n').map((l) => l.trim()).filter(Boolean);
  const last = bold.length ? bold[bold.length - 1][1] : lines[lines.length - 1] || '';
  return last.replace(/^answer\s*[:=]\s*/i, '');
}

function grade(type, expected, answer) {
  const clean = finalAnswer(answer.trim()).replace(/^["'`]+|["'`.]+$/g, '').trim();
  if (type === 'number') {
    const n = Number(clean.replace(/[^\d.,-]/g, '').replace(',', '.'));
    return Number.isFinite(n) && Math.abs(n - expected) < 0.005;
  }
  if (type === 'bool') {
    const yes = /^(yes|true)\b/i.test(clean);
    const no = /^(no|false)\b/i.test(clean);
    return expected ? yes : no;
  }
  return clean.toLowerCase() === String(expected).toLowerCase();
}

// ── Generation: convert JSON to the format and validate with the official parser ────

const GEN_SOURCE = { users: users(12).map(({ id, name, city, age, active, signup, balance }) => ({ id, name, city, age, active, signup, balance })), payments: config().payments };
const GEN_FORMATS = [
  { name: 'YAML', guide: '', parse: (t) => yaml.load(t) },
  { name: 'TOON', guide: TOON_GUIDE, parse: (t) => toonDecode(t) },
  { name: 'DION', guide: DION_GUIDE, parse: (t) => JSON.parse(JSON.stringify(DION.parseDocument(t).data)) },
  { name: 'DION', label: 'DION + tailored guide', guide: DION.llmGuide(DION.stringify(GEN_SOURCE, { profile: 'llm' })), parse: (t) => JSON.parse(JSON.stringify(DION.parseDocument(t).data)) },
];
const GEN_REPEATS = 3;

// ── Plan and estimate ───────────────────────────────────────────────────────

const ds = allDatasets();
const Q = questions(ds);
const enc = getEncoding('o200k_base');
const jobs = [];
for (const [dsName, qs] of Object.entries(Q)) {
  for (const f of READ_FORMATS) {
    const r = FORMATS[f.render](ds[dsName]);
    if (!r) continue; // the format does not apply (CSV outside flat tables)
    const guide = typeof f.guide === 'function' ? f.guide(r.text) : f.guide;
    const data = (guide ? `${guide}\n\n` : '') + `Data (${f.render.replace(' (LLM profile)', '')}):\n${r.text}`;
    for (const item of qs) {
      for (let rep = 0; rep < READ_REPEATS; rep++) jobs.push({ kind: 'read', dataset: dsName, format: f.name, data, rep, ...item });
    }
  }
}
const genPrompt = (f) => `${f.guide ? f.guide + '\n\n' : ''}Convert the JSON below to the ${f.name} format, without losing or changing any value. `
  + 'Answer only with the result inside a code block.\n\n'
  + (f.name === 'DION' ? 'Use @Table for the `users` list and @Struct for the `payments` object.\n\n' : '')
  + JSON.stringify(GEN_SOURCE, null, 2);
for (const f of GEN_FORMATS) for (let i = 0; i < GEN_REPEATS; i++) jobs.push({ kind: 'generation', format: f.label || f.name, prompt: genPrompt(f), parse: f.parse });

// --limit=N: only the first N requests — to check the credential and the model
// spending cents before the whole run. The result is not a measurement.
const LIMIT = Number((process.argv.find((a) => a.startsWith('--limit=')) || '').slice(8)) || 0;
// --shuffle: shuffles the requests (fixed seed, same order on every run), so
// that an interrupted run — a free model's daily limit, for
// example — covers every format equally, not just the first ones in the list.
if (process.argv.includes('--shuffle')) {
  let seed = 20261205;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  for (let i = jobs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [jobs[i], jobs[j]] = [jobs[j], jobs[i]];
  }
}
// --task=read|generation: only one of the two.
const TASK_ARG = process.argv.find((a) => a.startsWith('--task=')) || '';
const TASK = TASK_ARG.slice(TASK_ARG.indexOf('=') + 1);
if (TASK) {
  const kind = TASK.startsWith('gen') ? 'generation' : 'read';
  for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].kind !== kind) jobs.splice(i, 1);
}
if (LIMIT > 0) jobs.splice(LIMIT);
// --regrade=file.json: grades the reading answers of a
// saved run again (after changing the grading), without calling the API.
const REGRADE_ARG = process.argv.find((a) => a.startsWith('--regrade=')) || '';
const REGRADE = REGRADE_ARG.slice(REGRADE_ARG.indexOf('=') + 1);

// Estimate: OpenAI tokens × 1.2 (Claude's usually gives ~15-20% more) and
// ~600 output tokens per request (reasoning included) — only for the order of magnitude.
const estIn = jobs.reduce((a, j) => a + Math.round(enc.encode(j.data || j.prompt).length * 1.2), 0);
const estOut = jobs.length * 600;
const price = IS_OPENROUTER ? await openRouterPrice(MODEL) : PRICES[MODEL];
console.log(`Plan: ${jobs.length} API requests (${jobs.filter((j) => j.kind === 'read').length} reading, ${jobs.filter((j) => j.kind === 'generation').length} generation)`);
console.log(`Provider: ${PROVIDER}. Model: ${MODEL}, effort ${EFFORT}. Estimated input: ~${(estIn / 1e6).toFixed(2)} M tokens (before cache), output ~${(estOut / 1e6).toFixed(2)} M.`);
if (price) {
  console.log(`Estimated cost without cache: ~US$ ${(estIn / 1e6 * price[0] + estOut / 1e6 * price[1]).toFixed(2)}; `
    + `with data caching (repeated reads of the same block): ~US$ ${(estIn / 1e6 * (0.25 * price[0] + 0.75 * price[2]) + estOut / 1e6 * price[1]).toFixed(2)}.`);
} else if (IS_GEMINI) {
  console.log('Gemini: no cost on the AI Studio free tier (per-minute and per-day limits); with billing enabled, check the model price.');
} else {
  console.log('This model\'s price is not in the script\'s table; check it before running.');
}
if (!RUN && !REGRADE) {
  console.log('\nNothing was sent. To run it: npm run benchmark:llm-accuracy -- --run');
  process.exit(0);
}

// ── Execution ─────────────────────────────────────────────────────────────────

if (RUN) await ensureOpenRouterKey();
const client = RUN ? createClient() : null;
// The server-side fallback is an Anthropic API feature; OpenRouter does not have it.
const useFallbacks = PROVIDER === 'anthropic' && FALLBACK_MODELS.has(MODEL);

async function ask(content, maxTokens) {
  const params = {
    model: MODEL,
    max_tokens: maxTokens,
    ...(EFFORT === 'none' ? {} : { output_config: { effort: EFFORT } }),
    system: 'You answer questions about structured data. Answer only with the value asked for, with no explanation.',
    messages: [{ role: 'user', content }],
  };
  const response = useFallbacks
    ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    : await client.messages.create(params);
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { text, response };
}

async function runJob(job) {
  try {
    if (job.kind === 'read') {
      // Data in a cached block: the following questions about the same data
      // read the prefix from the cache instead of paying for the whole input.
      const { text, response } = await ask([
        { type: 'text', text: job.data, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `Question: ${job.q}` },
      ], 4096);
      return { ...strip(job), answer: text.trim(), ok: response.stop_reason !== 'refusal' && grade(job.type, job.a, text), meta: meta(response) };
    }
    const { text, response } = await ask(job.prompt, 16000);
    const body = (text.match(/```[\w-]*\n([\s\S]*?)```/) || [null, text])[1];
    let ok = false;
    let error = null;
    try {
      ok = JSON.stringify(job.parse(body)) === JSON.stringify(JSON.parse(JSON.stringify(GEN_SOURCE)));
      if (!ok) error = `parse ok, but different values: ${firstDiff(JSON.parse(JSON.stringify(job.parse(body))), JSON.parse(JSON.stringify(GEN_SOURCE)))}`;
    } catch (e) {
      error = `does not parse: ${e.message.slice(0, 120)}`;
    }
    // The generated text stays in the result when it fails, to see what the model wrote.
    return { ...strip(job), ok, error, ...(ok ? {} : { output: body }), meta: meta(response) };
  } catch (err) {
    if (err instanceof Anthropic.APIError) return { ...strip(job), ok: false, error: `API ${err.status}: ${err.message.slice(0, 120)}` };
    // Without a credential the SDK fails before sending, with a plain Error.
    if (/Could not resolve authentication/.test(err.message)) {
      console.error(`\nNo credential for the ${PROVIDER} provider. Set it in the SAME terminal where you run the script:\n`
        + '  $env:OPENROUTER_API_KEY = "your-key"   (OpenRouter)\n'
        + '  $env:ANTHROPIC_API_KEY = "your-key"    (Anthropic)\n'
        + 'The first line of the output should show "Provider: openrouter".');
      process.exit(1);
    }
    throw err;
  }
}

const strip = ({ data, prompt, parse, ...rest }) => rest;

/** First path where the generated data differs from the expected, e.g. "users[0].age: \"34\" ≠ 34". */
function firstDiff(got, want, path = '') {
  if (typeof got !== typeof want || Array.isArray(got) !== Array.isArray(want) || got === null || want === null || typeof want !== 'object') {
    return JSON.stringify(got) === JSON.stringify(want) ? null : `${path || '(root)'}: ${JSON.stringify(got)?.slice(0, 40)} ≠ ${JSON.stringify(want)?.slice(0, 40)}`;
  }
  const keys = new Set([...Object.keys(got), ...Object.keys(want)]);
  for (const k of keys) {
    const d = firstDiff(got[k], want[k], Array.isArray(want) ? `${path}[${k}]` : path ? `${path}.${k}` : k);
    if (d) return d;
  }
  return null;
}
const meta = (r) => ({
  model: r.model, stop: r.stop_reason, in: r.usage.input_tokens,
  cacheRead: r.usage.cache_read_input_tokens || 0, cacheWrite: r.usage.cache_creation_input_tokens || 0, out: r.usage.output_tokens,
  ...(r.usage.cost != null ? { cost: r.usage.cost } : {}),
});

let results = [];
let next = 0;
if (REGRADE) {
  const saved = JSON.parse(readFileSync(REGRADE, 'utf8')).results;
  results = saved.map((r) => (r.kind === 'read' && !r.error ? { ...r, ok: r.meta?.stop !== 'refusal' && grade(r.type, r.a, r.answer) } : r));
  next = jobs.length; // nothing to run
  console.log(`Regrading ${REGRADE} (${results.length} answers, without calling the API)`);
}
// Each answer also goes to a partial file (one JSON line per request),
// so an interrupted run does not lose what was already answered.
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
const partialFile = REGRADE ? null : new URL(`./results/accuracy-partial-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`, import.meta.url);
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < jobs.length) {
    const job = jobs[next++];
    const result = await runJob(job);
    results.push(result);
    appendFileSync(partialFile, `${JSON.stringify({ provider: PROVIDER, model: MODEL, ...result })}\n`);
    process.stdout.write(`\r${results.length}/${jobs.length}`);
  }
}));
console.log('\n');

// ── Report ────────────────────────────────────────────────────────────────

const servedBy = new Set(results.filter((r) => r.meta).map((r) => r.meta.model));
// Requests that failed at the API (limit, network, key) say nothing about the
// format: they stay out of the table and are counted separately.
const apiErrors = results.filter((r) => r.error?.startsWith('API '));
const answered = results.filter((r) => !r.error?.startsWith('API '));
const summary = {};
for (const r of answered) {
  const key = `${r.kind}|${r.format}`;
  summary[key] ??= { kind: r.kind, format: r.format, ok: 0, n: 0 };
  summary[key].n++;
  if (r.ok) summary[key].ok++;
}
if (apiErrors.length) {
  console.log(`⚠ ${apiErrors.length} of ${results.length} requests failed at the API and were left out of the table. First: ${apiErrors[0].error}`);
  if (apiErrors.some((r) => r.error.startsWith('API 401'))) console.log('  401: invalid or missing key (OPENROUTER_API_KEY / ANTHROPIC_API_KEY).');
}
console.log(`Models that answered: ${[...servedBy].join(', ')}${servedBy.size > 1 ? '  ⚠ there was a fallback — see meta.model per answer' : ''}\n`);
// Consistency: reading questions the format got right on every repetition.
const perQuestion = new Map();
for (const r of answered.filter((x) => x.kind === 'read')) {
  const k = `${r.format}|${r.dataset}|${r.q}`;
  const e = perQuestion.get(k) || { format: r.format, ok: 0, n: 0 };
  e.n++; if (r.ok) e.ok++;
  perQuestion.set(k, e);
}
const always = {};
for (const e of perQuestion.values()) {
  always[e.format] ??= { all: 0, q: 0 };
  always[e.format].q++;
  if (e.ok === e.n) always[e.format].all++;
}
console.log(`| task | format | correct | accuracy | questions always right (${READ_REPEATS}x) |`);
console.log('|---|---|---|---|---|');
for (const s of Object.values(summary).sort((a, b) => a.kind.localeCompare(b.kind) || b.ok / b.n - a.ok / a.n)) {
  const al = s.kind === 'read' && always[s.format] ? `${always[s.format].all}/${always[s.format].q}` : '—';
  console.log(`| ${s.kind} | ${s.format} | ${s.ok}/${s.n} | ${Math.round((s.ok / s.n) * 100)}% | ${al} |`);
}
const cost = results.filter((r) => r.meta).reduce((a, r) => a + (price
  ? (r.meta.in * price[0] + r.meta.cacheWrite * (price[3] ?? 1.25 * price[0]) + r.meta.cacheRead * price[2] + r.meta.out * price[1]) / 1e6 : 0), 0);
if (price) console.log(`\nActual cost (from the ${IS_OPENROUTER ? 'OpenRouter' : 'script\'s'} price table): ~US$ ${cost.toFixed(2)}`);
const billed = results.filter((r) => r.meta?.cost != null);
if (billed.length) console.log(`Cost reported by OpenRouter: ${billed.reduce((a, r) => a + r.meta.cost, 0).toFixed(4)} credits (${billed.length} answers)`);

mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
const file = new URL(`./results/accuracy-${REGRADE ? 'regraded-' : ''}${new Date().toISOString().replace(/[:.]/g, '-')}.json`, import.meta.url);
writeFileSync(file, JSON.stringify({ provider: PROVIDER, model: MODEL, effort: EFFORT, repeats: READ_REPEATS, guide: DION_GUIDE, results }, null, 2));
console.log(`Full answers in ${file.pathname}`);
// The run finished: the complete file replaces the partial one.
if (partialFile) rmSync(partialFile, { force: true });
