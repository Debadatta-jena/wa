// Owner-level cloud LLM (OpenAI-compatible) behind the shared llm client.
process.env.LLM_PROVIDER = 'openai';
process.env.LLM_API_KEY = 'sk_test_llm_0123456789';
process.env.LLM_BASE_URL = 'https://llm.mock.test/v1';
process.env.LLM_MODEL = 'mock-cloud-model';
process.env.LLM_TIMEOUT_MS = '5000';

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;

const realFetch = globalThis.fetch;
const calls = [];
let handler = null;

globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (target.startsWith('https://llm.mock.test/')) {
    calls.push({ url: target, init, body: JSON.parse(String(init?.body ?? '{}')) });
    return handler(calls.length, init);
  }
  return realFetch(url, init);
};

const { chat, classify, llmConfigured, llmDescription } = await import('../src/llm.js');

const ok = (content) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

test('calls the cloud API with the owner key and owner model, not the tenant model', async () => {
  calls.length = 0;
  handler = () => ok(' hello from the cloud ');
  const reply = await chat('tenant-ollama-model', [{ role: 'user', content: 'hi' }]);
  assert.equal(reply, 'hello from the cloud');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://llm.mock.test/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk_test_llm_0123456789');
  assert.equal(calls[0].body.model, 'mock-cloud-model');
  assert.equal(calls[0].body.messages[0].content, 'hi');
});

test('JSON mode requests a JSON response and classify parses the intent', async () => {
  calls.length = 0;
  handler = () => ok('{"intent":"book"}');
  assert.equal(await classify('mock-cloud-model', 'I want an appointment tomorrow'), 'book');
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.equal(calls[0].body.temperature, 0);
});

test('a 5xx is retried once, a 4xx is not', async () => {
  calls.length = 0;
  handler = (n) => (n === 1 ? new Response('boom', { status: 500 }) : ok('recovered'));
  assert.equal(await chat('m', [{ role: 'user', content: 'hi' }]), 'recovered');
  assert.equal(calls.length, 2);

  calls.length = 0;
  handler = () => new Response('bad key', { status: 401 });
  await assert.rejects(() => chat('m', [{ role: 'user', content: 'hi' }]), /LLM error 401/);
  await assert.rejects(() => chat('m', [{ role: 'user', content: 'hi' }]), /LLM error 401/);
  // One call per chat() invocation: 401 is never retried.
  assert.equal(calls.length, 2);
});

test('an empty or malformed model answer fails safely', async () => {
  handler = () => ok('   ');
  await assert.rejects(() => chat('m', [{ role: 'user', content: 'hi' }]), /empty response/);

  handler = () => ok('not json at all');
  assert.equal(await classify('m', 'hello'), 'other');
});

test('the provider description never contains the API key', () => {
  assert.equal(llmConfigured(), true);
  const description = llmDescription();
  assert.equal(description.provider, 'openai');
  assert.equal(description.model, 'mock-cloud-model');
  assert.equal(JSON.stringify(description).includes('sk_test'), false);
});
