/**
 * Where the model's answers come from in the LLM benchmarks.
 *
 * - With OPENROUTER_API_KEY set, calls go to OpenRouter through the
 *   endpoint in the Anthropic Messages API format
 *   (https://openrouter.ai/api/v1/messages), with the same SDK. The key goes in the
 *   `Authorization: Bearer` header.
 * - Without it, to the Anthropic API (ANTHROPIC_API_KEY or the `ant auth login` profile).
 *
 * DION_LLM_PROVIDER=anthropic|openrouter forces one of the two.
 *
 * Model names: on OpenRouter, `claude-opus-5-5` becomes `anthropic/claude-opus-5.5`.
 * A name with `/` (e.g. `openai/gpt-5`) is used as is, which allows running the
 * benchmark on models from other vendors.
 */

import Anthropic from '@anthropic-ai/sdk';
import { get } from 'node:https';

// https.get without connection reuse: with fetch, the process.exit right afterwards
// crashes Node on Windows (a libuv assertion in async.c) because of the
// keep-alive socket that is still open.
function getJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    get(url, { agent: false, headers }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api';

const wanted = (process.env.DION_LLM_PROVIDER || '').toLowerCase();
if (wanted && !['anthropic', 'openrouter', 'gemini'].includes(wanted)) {
  throw new Error(`DION_LLM_PROVIDER must be "anthropic", "openrouter" or "gemini", not "${wanted}"`);
}
export const PROVIDER = wanted
  || (process.argv.includes('--gemini') ? 'gemini'
    : process.argv.includes('--openrouter') || process.env.OPENROUTER_API_KEY ? 'openrouter' : 'anthropic');
export const IS_OPENROUTER = PROVIDER === 'openrouter';
export const IS_GEMINI = PROVIDER === 'gemini';

/** Default model of each provider (DION_LLM_MODEL changes it). */
export const DEFAULT_MODEL = IS_GEMINI ? 'gemini-3.5-flash' : 'claude-opus-5-5';

/**
 * On OpenRouter without OPENROUTER_API_KEY, asks for the key in the terminal (the pasted
 * text does not show on screen). It stays only in this process's memory: it does not go
 * to a file, the PowerShell history or the output.
 */
export async function ensureOpenRouterKey(provider = PROVIDER) {
  if (provider !== 'openrouter' || process.env.OPENROUTER_API_KEY) return;
  if (!process.stdin.isTTY) throw new Error('OPENROUTER_API_KEY is not set');
  const { createInterface } = await import('node:readline');
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let asked = false;
  rl._writeToOutput = (s) => { if (!asked) process.stdout.write(s); };
  const key = await new Promise((resolve) => {
    rl.question('Paste the OpenRouter key (it does not show on screen) and press Enter: ', resolve);
    asked = true;
  });
  rl.close();
  process.stdout.write('\n');
  // Only the part that is the key: the pasted text may bring quotes, spaces or the
  // ":" of a PowerShell error message.
  const match = key.match(/sk-or-v\d+-[0-9a-f]{64}/) || key.match(/sk-or-[A-Za-z0-9_-]+/);
  if (!match) throw new Error('this does not look like an OpenRouter key (it must start with sk-or-)');
  process.env.OPENROUTER_API_KEY = match[0];
}

/** The model name as the provider knows it. */
export function providerModel(model, provider = PROVIDER) {
  if (provider !== 'openrouter' || model.includes('/')) return model;
  // claude-opus-5-5 → anthropic/claude-opus-5.5 ; claude-opus-5 → anthropic/claude-opus-5
  return `anthropic/${model.replace(/-(\d+)-(\d+)$/, '-$1.$2')}`;
}

/** SDK client pointed at the provider. Throws if the OpenRouter or Gemini key is missing. */
export function createClient() {
  if (IS_GEMINI) return geminiClient();
  if (!IS_OPENROUTER) return new Anthropic();
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('DION_LLM_PROVIDER=openrouter, but OPENROUTER_API_KEY is not set');
  return new Anthropic({ baseURL: OPENROUTER_BASE_URL, authToken: key });
}

// ── Gemini (Google AI Studio API) ─────────────────────────────────────────
//
// A direct call to generativelanguage.googleapis.com, which has free usage
// (with per-minute and per-day limits). The client mimics the part of the
// Anthropic SDK the benchmarks use — messages.create and messages.countTokens —,
// so the rest of the code does not change. Credential: GEMINI_API_KEY (or
// GOOGLE_API_KEY), sent in the x-goog-api-key header.
//
// - The effort (output_config.effort) is not passed on: Gemini uses the model's
//   default reasoning.
// - cache_control is ignored: Gemini implicitly caches the repeated prefix.
// - 429 and 503: waits the time the API asks for (RetryInfo) and tries again, up to 6
//   times. An exhausted daily limit keeps failing and shows up as an API error.

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

function geminiKey() {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY is not set (create the key at https://aistudio.google.com/apikey)');
  return key;
}

const textOf = (content) => (typeof content === 'string'
  ? content
  : content.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n'));

function toGeminiBody({ system, messages, max_tokens: maxTokens }) {
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: textOf(m.content) }] })),
    ...(maxTokens ? { generationConfig: { maxOutputTokens: maxTokens } } : {}),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function geminiPost(model, method, body) {
  const url = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:${method}`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
      headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey() },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON body */ }
    if (res.ok) return json;
    // A per-day limit does not come back after waiting seconds: gives up right away.
    if ((res.status === 429 || res.status === 503) && attempt < 6 && !/PerDay/i.test(text)) {
      // RetryInfo: { "@type": "...RetryInfo", "retryDelay": "17s" }
      const info = json?.error?.details?.find((d) => d.retryDelay);
      const wait = info ? parseFloat(info.retryDelay) * 1000 : 2 ** attempt * 5000;
      await sleep(Math.min(wait, 120_000) + 500);
      continue;
    }
    const message = json?.error?.message || text.slice(0, 300);
    throw new Anthropic.APIError(res.status, json?.error, `Gemini: ${message}`, new Headers());
  }
}

function geminiClient() {
  geminiKey(); // fails early, with a clear message
  return {
    messages: {
      async create(params) {
        const r = await geminiPost(params.model, 'generateContent', toGeminiBody(params));
        const cand = r.candidates?.[0];
        const text = (cand?.content?.parts || []).filter((p) => !p.thought && p.text).map((p) => p.text).join('');
        const finish = cand?.finishReason || r.promptFeedback?.blockReason || 'UNKNOWN';
        const u = r.usageMetadata || {};
        return {
          model: r.modelVersion || params.model,
          stop_reason: finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT' || r.promptFeedback?.blockReason ? 'refusal'
            : finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn',
          content: [{ type: 'text', text }],
          usage: {
            input_tokens: (u.promptTokenCount || 0) - (u.cachedContentTokenCount || 0),
            cache_read_input_tokens: u.cachedContentTokenCount || 0,
            cache_creation_input_tokens: 0,
            // Reasoning tokens are billed as output.
            output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
          },
        };
      },
      async countTokens(params) {
        const r = await geminiPost(params.model, 'countTokens', { contents: toGeminiBody(params).contents });
        return { input_tokens: r.totalTokens };
      },
    },
  };
}

/** Models the Gemini key can use to generate text (names without "models/"). */
export async function geminiModels() {
  // getJson (https without keep-alive), not fetch: the caller exits with process.exit.
  const data = await getJson(`${GEMINI_BASE_URL}/models?pageSize=1000`, { 'x-goog-api-key': geminiKey() })
    .catch((e) => { throw new Error(`Gemini: ${e.message} while listing models`); });
  return data.models
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => m.name.replace(/^models\//, ''));
}

/**
 * The model's price on OpenRouter, per million tokens: [input, output,
 * cache read, cache write]. Read from the public model list
 * (https://openrouter.ai/api/v1/models, no key). null if not found.
 */
export async function openRouterPrice(model) {
  try {
    const entry = (await getJson('https://openrouter.ai/api/v1/models')).data.find((m) => m.id === model);
    if (!entry) return null;
    const p = entry.pricing;
    const perM = (v) => (v == null ? null : Number(v) * 1e6);
    const input = perM(p.prompt);
    return [input, perM(p.completion), perM(p.input_cache_read) ?? input, perM(p.input_cache_write) ?? input];
  } catch {
    return null;
  }
}
