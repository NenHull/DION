'use strict';

// Real test of the GBNF grammar (DION.toGBNF) on a local llama-server.
// Asks for the same task with and without the grammar and checks each output with the parser
// and with validateModel. Results from 2026-11-23 in docs/LLM_TOKENS.md §3b.
//
//   llama-server -m qwen2.5-1.5b-instruct-q4_k_m.gguf --port 8089
//   node benchmark/llm/gbnf-llama.js [port=8089] [seeds=10]
//
// The prompt uses the Qwen2.5 chat template (ChatML); for another model,
// adjust chat().

const PORT = process.argv[2] || '8089';
const SEEDS = Number(process.argv[3] || 10);
const DION = require('../../src');

const USER = DION.parseDocument('@Model[User]\n  $name\n  #age\n  ?active\n  *created\n').data.__model__User;
const PROFILE = DION.parseDocument('@Model[Profile]\n  $name\n  #rating\n  ?active\n  *created\n  %attrs\n  &tags\n  $nicknames[]\n').data.__model__Profile;

const chat = (user) => `<|im_start|>system\nYou generate data in the requested format, with no explanations.<|im_end|>\n<|im_start|>user\n${user}<|im_end|>\n<|im_start|>assistant\n`;

const GUIDE_TABLE = 'DION format. Table: the first line is `@Table[users] $name|#age|?active|*created`; '
  + 'then one line per record with the values separated by |, in column order. '
  + '$ text, # number, ? boolean 1 or 0, * RFC 3339 date and time with an offset (e.g. 2026-11-23T10:00:00Z), ~ null. '
  + 'Sample line: `Ana Souza|31|1|2025-03-10T09:00:00Z`. Answer only with the DION.';
const GUIDE_STRUCT = 'DION format. Record: first line `@Struct[profile]`; then one field per line, `symbol+name=value`, '
  + 'in this order: $name (text), #rating (number), ?active (1 or 0), *created (RFC 3339 date and time with an offset), '
  + '%attrs (map `key:value, key:value`), &tags (list `[a, b]`), $nicknames (list `[a, b]`). Answer only with the DION.';
const ASK_TABLE = 'List 5 fictional Brazilian users with full name, age, whether they are active and signup date.';
const ASK_STRUCT = 'Create the fictional profile of a volleyball player: name, rating from 0 to 10, whether she is active, signup date, attributes (position and team), tags and nicknames.';

async function complete(prompt, grammar, seed) {
  const t0 = Date.now();
  const res = await fetch(`http://127.0.0.1:${PORT}/completion`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, grammar, n_predict: 400, temperature: 0.7, seed, cache_prompt: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 400)}`);
  return { text: body.content, ms: Date.now() - t0, tokens: body.tokens_predicted, stop: body.stop_type || (body.truncated ? 'limit' : 'eos') };
}

function check(text, model, key, isTable) {
  try {
    const doc = DION.parseDocument(text);
    const recs = isTable ? doc.data[key] : [doc.data[key]];
    if (!recs || recs.length === 0 || recs.some((r) => !r)) return { ok: false, why: `no record in ${key}` };
    const errs = recs.flatMap((r) => DION.validateModel(r, model).errors);
    return { ok: errs.length === 0, why: errs.length ? JSON.stringify(errs).slice(0, 200) : '', n: recs.length };
  } catch (e) {
    return { ok: false, why: `${e.code}: ${e.message}`.slice(0, 200) };
  }
}

async function series(label, prompt, grammar, model, key, isTable) {
  const runs = [];
  for (let s = 1; s <= SEEDS; s++) {
    const r = await complete(prompt, grammar, s);
    const c = check(r.text, model, key, isTable);
    runs.push({ ...r, ...c });
    if (s === 1 || !c.ok) {
      console.log(`\n--- ${label} | seed ${s} | ${c.ok ? 'VALID' : 'INVALID'}${c.n ? ` (${c.n} records)` : ''} | ${r.tokens} tokens, ${(r.ms / 1000).toFixed(1)} s, stop ${r.stop}`);
      if (!c.ok) console.log(`reason: ${c.why}`);
      console.log(r.text.trimEnd());
    }
  }
  const ok = runs.filter((r) => r.ok).length;
  const tps = runs.reduce((a, r) => a + r.tokens, 0) / (runs.reduce((a, r) => a + r.ms, 0) / 1000);
  return { label, valid: `${ok}/${runs.length}`, tokPerSec: +tps.toFixed(1) };
}

(async () => {
  const gTable = DION.toGBNF(USER, { name: 'users', maxRows: 5 });
  const gStruct = DION.toGBNF(PROFILE, { as: 'struct', name: 'profile' });
  const out = [];
  out.push(await series('A. Table, guide + grammar', chat(`${GUIDE_TABLE}\n\n${ASK_TABLE}`), gTable, USER, 'users', true));
  out.push(await series('B. Table, guide only (no grammar)', chat(`${GUIDE_TABLE}\n\n${ASK_TABLE}`), undefined, USER, 'users', true));
  out.push(await series('C. Struct, guide + grammar', chat(`${GUIDE_STRUCT}\n\n${ASK_STRUCT}`), gStruct, PROFILE, 'profile', false));
  out.push(await series('D. Struct, guide only (no grammar)', chat(`${GUIDE_STRUCT}\n\n${ASK_STRUCT}`), undefined, PROFILE, 'profile', false));
  console.log('\nSUMMARY');
  for (const r of out) console.log(`${r.label}: ${r.valid} valid, ${r.tokPerSec} tok/s`);
})().catch((e) => { console.error(e); process.exit(1); });
