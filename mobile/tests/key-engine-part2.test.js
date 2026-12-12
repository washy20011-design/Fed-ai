import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyEngine } from '../www/js/key-engine.js';
import { saveConnection, loadSettings, resetSettings } from '../www/js/store.js';
import { buildChatPayload } from '../www/js/llm.js';
const model = 'gpt-6-astra';
const payload = () => ({ model, stream: true, messages: [{ role: 'user', content: 'Hello' }] });
function sse(text = 'OK', done = true) {
  const data = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\r\n\r\n` + (done ? 'data: [DONE]\r\n\r\n' : '');
  const bytes = new TextEncoder().encode(data);
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
}
async function collect(engine, body = payload(), options) {
  const events = [];
  for await (const event of engine.stream(body, options)) events.push(event);
  return events;
}
for (const status of [401, 402, 403, 429]) test(`automatic storage and rotation HTTP ${status}`, async () => {
  const uid = `part2-${status}`, calls = [];
  await saveConnection(uid, { baseUrl: 'https://example.com/v1/chat/completions/', keys: ['test-first', 'test-second'] });
  const engine = new KeyEngine(uid, {retryDelays:[0,0], notify() {}, fetchImpl: async (url, options) => {
    calls.push({ url, ...options });
    return calls.length === 1 ? new Response('', { status }) : sse('Привет 🌟');
  } });
  const events = await collect(engine);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body, calls[1].body);
  assert.equal(calls[0].url, 'https://example.com/v1/chat/completions');
  assert.equal(events.filter(x => x.type === 'text').map(x => x.text).join(''), 'Привет 🌟');
  assert.equal(events.at(-1).type, 'done');
  const state = await loadSettings(uid);
  assert.equal(state.keys[0].status, status === 429 ? 'active' : 'error');
  if (status === 429) assert.equal(state.keys[0].cooldownUntil,0);
  assert.ok((await engine.list()).every(entry => !('key' in entry)));
  engine.dispose(); await resetSettings(uid);
});
test('quota JSON HTTP400 rotates without surfacing provider body', async () => {
  const uid = 'part2-quota'; let calls = 0;
  await saveConnection(uid, { keys: ['test-one', 'test-two'] });
  const engine = new KeyEngine(uid, {retryDelays:[0,0], notify() {}, fetchImpl: async () => ++calls === 1
    ? new Response(JSON.stringify({ error: { code: 'insufficient_quota', message: 'private' } }), { status: 400, headers: { 'content-type': 'application/json' } }) : sse() });
  await collect(engine); assert.equal(calls, 2);
  engine.dispose(); await resetSettings(uid);
});
test('vision body remains identical during failover', async () => {
  const uid = 'part2-vision', bodies = [];
  await saveConnection(uid, { keys: ['test-one', 'test-two'] });
  const engine = new KeyEngine(uid, {retryDelays:[0,0], notify() {}, fetchImpl: async (_, options) => {
    bodies.push(options.body); return bodies.length === 1 ? new Response('', { status: 429 }) : sse();
  } });
  const body = await buildChatPayload({ model, messages: [{ role: 'user', content: [
    { type: 'text', text: 'Describe' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }
  ] }] });
  await collect(engine, body); assert.equal(bodies[0], bodies[1]);
  assert.equal(JSON.parse(bodies[1]).messages[0].content[1].type, 'image_url');
  engine.dispose(); await resetSettings(uid);
});
test('partial stream never retries a second billable generation', async () => {
  const uid = 'part2-partial'; let calls = 0;
  await saveConnection(uid, { keys: ['test-one', 'test-two'] });
  const engine = new KeyEngine(uid, {retryDelays:[0,0], notify() {}, fetchImpl: async () => { calls++; return sse('partial', false); } });
  await assert.rejects(collect(engine), error => error.partial === true);
  assert.equal(calls, 1); engine.dispose(); await resetSettings(uid);
});
test('unknown model and pre-aborted request never reach gateway', async () => {
  const uid = 'part2-abort'; let calls = 0;
  await saveConnection(uid, { keys: ['test-one'] });
  const engine = new KeyEngine(uid, {retryDelays:[0,0], notify() {}, fetchImpl: async () => { calls++; return sse(); } });
  await assert.rejects(collect(engine, { ...payload(), model: 'sk-invalid-model' }));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(collect(engine, payload(), { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 0); engine.dispose(); await resetSettings(uid);
});
test('header timeout advances to next key', async () => {
  const uid = 'part2-timeout'; let calls = 0;
  await saveConnection(uid, { keys: ['test-one', 'test-two'] });
  const engine = new KeyEngine(uid, {retryDelays:[0,0], notify() {}, fetchImpl: async () => ++calls === 1 ? new Promise(() => {}) : sse() });
  await collect(engine, payload(), { headerTimeoutMs: 15 });
  assert.equal(calls, 2); engine.dispose(); await resetSettings(uid);
});
