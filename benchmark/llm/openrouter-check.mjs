import { OPENROUTER_BASE_URL, ensureOpenRouterKey, providerModel } from './provider.mjs';

const PROVIDER = 'openrouter';
const MODEL = providerModel(process.env.DION_LLM_MODEL || 'claude-opus-5-5', PROVIDER);

async function checkOpenRouter() {
  await ensureOpenRouterKey(PROVIDER);
  console.log(`OpenRouter — testing ${MODEL} on /v1/messages`);

  const response = await fetch(`${OPENROUTER_BASE_URL}/v1/messages`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 32,
      messages: [{ role: 'user', content: 'Reply only with OK.' }],
    }),
  });

  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) {
      throw new Error('HTTP 401. OpenRouter refused the key. Check OPENROUTER_API_KEY');
    }
    throw new Error(`HTTP ${response.status} from OpenRouter`);
  }

  const result = await response.json();
  const answer = Array.isArray(result?.content)
    ? result.content.filter((block) => block?.type === 'text').map((block) => block.text).join('').trim()
    : '';
  if (answer !== 'OK') throw new Error('the API answered, but the model did not return OK');

  console.log('Test passed. The model answered OK.');
}

try {
  await checkOpenRouter();
} catch (error) {
  let message = error.message;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') message = '30-second timeout exceeded';
  if (error instanceof SyntaxError) message = 'OpenRouter returned invalid JSON';
  if (error instanceof TypeError) message = 'connection error with OpenRouter';
  console.error(`Test failed: ${message}.`);
  process.exitCode = 1;
}
