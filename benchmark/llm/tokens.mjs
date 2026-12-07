/**
 * How many tokens the SAME data takes in each format.
 *
 * Usage: npm run benchmark:llm-tokens
 *
 * - OpenAI tokenizers (local, free): o200k_base (GPT-4o/4.1/5) and
 *   cl100k_base (GPT-4/3.5). They do NOT work as a Claude count — Claude's
 *   tokenizer is a different one (Anthropic warns that tiktoken underestimates
 *   Claude tokens by ~15-20%).
 * - Claude: the official count_tokens endpoint (free), used only when there is a
 *   credential (ANTHROPIC_API_KEY or the `ant auth login` profile). The model can be
 *   changed with DION_LLM_MODEL.
 * - Claude through OpenRouter (OPENROUTER_API_KEY): it has no count_tokens, so
 *   each text goes in a call that generates 1 token, and the count comes from `usage`
 *   (the model's own tokenizer). That costs money (cents in total), so it only
 *   runs with `--claude`: npm run benchmark:llm-tokens -- --claude
 */

import Anthropic from '@anthropic-ai/sdk';
import { getEncoding } from 'js-tiktoken';
import { allDatasets } from './datasets.mjs';
import { renderAll, DION_GUIDE, DION_GUIDE_LONG, TOON_GUIDE } from './formats.mjs';
import { IS_OPENROUTER, DEFAULT_MODEL, providerModel, createClient, ensureOpenRouterKey } from './provider.mjs';

const MODEL = providerModel(process.env.DION_LLM_MODEL || DEFAULT_MODEL);
const encoders = { o200k: getEncoding('o200k_base'), cl100k: getEncoding('cl100k_base') };

/** Claude counter, or null if there is no credential. */
async function claudeCounter() {
  if (IS_OPENROUTER && !process.argv.includes('--claude')) {
    console.log('OpenRouter: the Claude count costs money (1 call per text); run with --claude to include it.\n');
    return null;
  }
  let client;
  try {
    await ensureOpenRouterKey();
    client = createClient();
  } catch {
    return null; // no credential configured
  }
  const count = IS_OPENROUTER
    ? async (text) => (await client.messages.create({
      model: MODEL,
      max_tokens: 1,
      messages: [{ role: 'user', content: text }],
    })).usage.input_tokens
    : async (text) => (await client.messages.countTokens({
      model: MODEL,
      messages: [{ role: 'user', content: text }],
    })).input_tokens;
  try {
    // The count includes a fixed message cost; we subtract that of a minimal text.
    const overhead = (await count('.')) - 1;
    return async (text) => (await count(text)) - overhead;
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return null;
    // A typed API error (network, limit, 5xx): it is a real problem, not a missing credential.
    if (err instanceof Anthropic.APIError) throw err;
    // Without a credential the SDK fails before sending the request, with a plain Error.
    return null;
  }
}

const claude = await claudeCounter();
const datasets = allDatasets();
const results = {};

for (const [name, data] of Object.entries(datasets)) {
  results[name] = {};
  for (const [format, r] of Object.entries(renderAll(data))) {
    results[name][format] = {
      chars: r.text.length,
      o200k: encoders.o200k.encode(r.text).length,
      cl100k: encoders.cl100k.encode(r.text).length,
      claude: claude ? await claude(r.text) : null,
      faithful: r.faithful,
      note: r.note,
    };
  }
}

const pct = (x, base) => `${Math.round((x / base) * 100)}%`;
const notes = new Set();
// With --gemini, the "Claude" column holds the Gemini count (countTokens, free).
console.log(`Token count — Claude: ${claude ? MODEL : 'unavailable (no credential)'}\n`);
for (const [name, byFormat] of Object.entries(results)) {
  const base = byFormat['Compact JSON'];
  console.log(`### ${name}\n`);
  console.log('| format | o200k tokens | vs compact JSON | cl100k tokens |' + (claude ? ' Claude tokens | vs JSON |' : ''));
  console.log('|---|---|---|---|' + (claude ? '---|---|' : ''));
  const rows = Object.entries(byFormat).sort((a, b) => a[1].o200k - b[1].o200k);
  for (const [format, m] of rows) {
    const mark = m.note ? ` (${[...notes].length + 1})` : '';
    if (m.note) notes.add(`${format} in ${name}: ${m.note}`);
    const claudeCols = claude ? ` ${m.claude} | ${pct(m.claude, base.claude)} |` : '';
    console.log(`| ${format}${mark} | ${m.o200k} | ${pct(m.o200k, base.o200k)} | ${m.cl100k} |${claudeCols}`);
  }
  console.log('');
}
[...notes].forEach((n, i) => console.log(`(${i + 1}) ${n}`));

// Syntax guides: they go into the prompt together with the data.
console.log('\n### syntax guides\n');
console.log('| guide | o200k tokens | cl100k tokens |' + (claude ? ' Claude tokens |' : ''));
console.log('|---|---|---|' + (claude ? '---|' : ''));
const guides = { 'DION (short)': DION_GUIDE, 'DION (long)': DION_GUIDE_LONG, TOON: TOON_GUIDE };
for (const [name, text] of Object.entries(guides)) {
  const c = claude ? ` ${await claude(text)} |` : '';
  console.log(`| ${name} | ${encoders.o200k.encode(text).length} | ${encoders.cl100k.encode(text).length} |${c}`);
}

// Tailored guide (DION.llmGuide): only what each dataset's text uses.
const { createRequire } = await import('node:module');
const DION = createRequire(import.meta.url)('../../src');
console.log('\n### tailored guide (DION.llmGuide) per dataset\n');
console.log('| dataset | o200k tokens | cl100k tokens |' + (claude ? ' Claude tokens |' : '') + ' guide |');
console.log('|---|---|---|' + (claude ? '---|' : '') + '---|');
for (const [name, data] of Object.entries(datasets)) {
  const text = DION.llmGuide(DION.stringify(data, { profile: 'llm' }));
  const c = claude ? ` ${await claude(text)} |` : '';
  console.log(`| ${name} | ${encoders.o200k.encode(text).length} | ${encoders.cl100k.encode(text).length} |${c} ${text.replace(/\|/g, '\\|')} |`);
}

if (process.argv.includes('--json')) {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
  const file = new URL(`./results/tokens-${new Date().toISOString().slice(0, 10)}.json`, import.meta.url);
  writeFileSync(file, JSON.stringify({ model: claude ? MODEL : null, results }, null, 2));
  console.log(`\nResults saved to ${file.pathname}`);
}
