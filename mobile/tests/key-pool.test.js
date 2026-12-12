import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { KeyPool, retryAfterMs, validateKeyEntry } from '../www/js/key-pool.js';

const payload = { model: 'gpt-6-astra', stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'Photo?' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,YWJj' } }] }] };
function fixture(entries, options = {}) {
  let data = { version: 1, keys: entries.map((value, index) => validateKeyEntry({ id: 'k' + index, key: 'test-secret-' + index, baseUrl: 'https://example.test/v1', ...value })) };
  const locks = new Set();
  const vault = {
    uid: 'alice', unlocked: true,
    read() { assert.equal(this.unlocked, true); return structuredClone(data); },
    async update(transform) { assert.equal(this.unlocked, true); const next = structuredClone(data); transform(next); data = next; },
    onLock(callback) { locks.add(callback); return () => locks.delete(callback); },
    lock() { this.unlocked = false; for (const callback of locks) callback(); }
  };
  const notices = [];
  const pool = new KeyPool(vault, { retryDelays:[0,0], authorize(uid) { assert.equal(uid, 'alice'); }, notify(message) { notices.push(message); }, ...options });
  return { pool, vault, notices };
}
function success(text = 'OK') {
  return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}
async function collect(iterable) { const values = []; for await (const event of iterable) values.push(event); return values; }

test('all required HTTP statuses rotate with byte-identical multimodal body', async () => {
  for (const status of [401, 402, 403, 429, 500, 502, 503, 504]) {
    const bodies = [];
    const { pool, notices } = fixture([{}, {}], { fetchImpl: async (url, init) => {
      assert.equal(url, 'https://example.test/v1/chat/completions');
      assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit');
      bodies.push(init.body);
      return bodies.length === 1 ? new Response('Never echo test-secret-0', { status }) : success();
    } });
    const events = await collect(pool.stream(payload));
    assert.equal(events.at(-1).type, 'done');
    assert.equal(bodies.length, 2); if(status===502){assert.equal(JSON.parse(bodies[1]).stream,false);assert.deepEqual(JSON.parse(bodies[0]).messages,JSON.parse(bodies[1]).messages);}else assert.equal(bodies[0], bodies[1]);
    assert.ok(!notices.join('\n').includes('test-secret-0'));
    pool.dispose();
  }
});
test('401 stays blocked even after time passes and toggle; manual test restores key', async () => {
  let now = 0, requests = [], allowFirst = false;
  const { pool } = fixture([{}, {}], { now: () => now, fetchImpl: async (url, init) => {
    const key = init.headers.Authorization; requests.push(key);
    return key.endsWith('0') && !allowFirst ? new Response('', { status: 401 }) : init.method === 'GET' ? new Response(JSON.stringify({data:[{id:'gpt-6-astra'}]}),{headers:{'Content-Type':'application/json'}}) : success();
  } });
  await collect(pool.stream(payload));
  assert.equal((await pool.list())[0].status, 'error');
  now = 86400000; requests = [];
  await pool.setEnabled('k0', false); await pool.setEnabled('k0', true);
  await collect(pool.stream(payload));
  assert.deepEqual(requests, ['Bearer test-secret-1']);
  allowFirst = true;
  const tested = await pool.testKey('k0', 'gpt-6-astra');
  assert.equal(tested.billable, false);
  assert.equal((await pool.list())[0].status, 'active');
  requests = []; await collect(pool.stream(payload));
  assert.deepEqual(requests, ['Bearer test-secret-0']);
  pool.dispose();
});
test('429 minimum cooldown is 60 seconds with numeric and date Retry-After', async () => {
  assert.equal(retryAfterMs('1', 0), 60000);
  assert.equal(retryAfterMs('120', 0), 120000);
  assert.equal(retryAfterMs('bad', 0), 60000);
  assert.equal(retryAfterMs('999999', 0), 3600000);
  assert.equal(retryAfterMs(new Date(120000).toUTCString(), 0), 120000);
  let now = 0, attempts = 0;
  const { pool } = fixture([{}, {}], { now: () => now, fetchImpl: async () => ++attempts <= 3 ? new Response('', { status: 429 }) : success() });
  await collect(pool.stream(payload));
  assert.equal((await pool.list())[0].cooldownUntil, 60000);
  now = 59000; await collect(pool.stream(payload));
  assert.equal(attempts, 5);
  now = 60000; await collect(pool.stream(payload));
  assert.equal(attempts, 6);
  pool.dispose();
});
test('timeout rotates even when fetch ignores AbortSignal', async () => {
  let calls = 0;
  const { pool } = fixture([{}, {}], { fetchImpl: async () => ++calls === 1 ? new Promise(() => {}) : success() });
  const result = await collect(pool.stream(payload, { headerTimeoutMs: 10 }));
  assert.equal(result.at(-1).type, 'done'); assert.equal(calls, 2);
  pool.dispose();
});
test('network failure and empty stream rotate before any output', async () => {
  let calls = 0;
  const { pool } = fixture([{}, {}, {}], { fetchImpl: async () => {
    calls++;
    if (calls === 1) throw new TypeError('Network error with test-secret-0');
    if (calls === 2) return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    return success();
  } });
  await collect(pool.stream(payload)); assert.equal(calls, 3);
  pool.dispose();
});
test('partial response never restarts on another key', async () => {
  let calls = 0, text = '';
  const { pool } = fixture([{}, {}], { fetchImpl: async () => {
    calls++; return new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  } });
  await assert.rejects(async () => {
    for await (const event of pool.stream(payload)) if (event.type === 'text') text += event.text;
  }, error => error.name === 'PartialResponseError' && error.partial);
  assert.equal(text, 'partial'); assert.equal(calls, 1);
  pool.dispose();
});
test('user Stop and vault lock abort active request without rotation', async () => {
  for (const lock of [false, true]) {
    let calls = 0, started;
    const ready = new Promise(resolve => { started = resolve; });
    const { pool, vault } = fixture([{}, {}], { fetchImpl: async () => {
      calls++; started(); return new Response(new ReadableStream({ pull() { return new Promise(() => {}); } }), { headers: { 'Content-Type': 'text/event-stream' } });
    } });
    const controller = new AbortController();
    const operation = collect(pool.stream(payload, { signal: controller.signal }));
    await ready;
    if (lock) vault.lock(); else controller.abort();
    await assert.rejects(operation, error => error.name === 'AbortError');
    assert.equal(calls, 1); pool.dispose();
  }
});
test('nonretryable 400 does not rotate; errors never include raw provider data', async () => {
  let calls = 0;
  const { pool } = fixture([{}, {}], { fetchImpl: async () => { calls++; return new Response('test-secret-0', { status: 400 }); } });
  await assert.rejects(collect(pool.stream(payload)), error => error.name === 'KeyPoolError' && !error.message.includes('test-secret-0'));
  assert.equal(calls, 1); pool.dispose();
});
test('disabled/model-incompatible keys are skipped and CRUD keeps masked listing', async () => {
  let calls = 0;
  const { pool } = fixture([{ enabled: false }, { models: ['other'] }, {}], { fetchImpl: async () => { calls++; return success(); } });
  await collect(pool.stream(payload)); assert.equal(calls, 1);
  const id = await pool.save({ key: 'new-private-value', baseUrl: 'https://another.test/api', label: 'new', models: [] });
  assert.equal(await pool.reveal(id), 'new-private-value');
  const listed = await pool.list();
  assert.ok(listed.every(entry => !Object.hasOwn(entry, 'key')));
  assert.ok(!JSON.stringify(listed).includes('new-private-value'));
  await pool.move(id, 0); assert.equal((await pool.list())[0].id, id);
  await pool.remove(id); assert.ok(!(await pool.list()).some(entry => entry.id === id));
  pool.dispose();
});
test('blocked/all-failed keys produce a safe per-key summary', async () => {
  const { pool } = fixture([{ label: 'first' }, { label: 'second' }], { fetchImpl: async () => new Response('', { status: 403 }) });
  await assert.rejects(collect(pool.stream(payload)), error => error.failures.length === 2 && error.message.includes('first: HTTP 403') && error.message.includes('second: HTTP 403'));
  pool.dispose();
});

test('provider error inside SSE retries only before output', async () => {
  let calls = 0;
  const { pool } = fixture([{}, {}], { fetchImpl: async () => ++calls === 1
    ? new Response('data: {"error":{"code":"rate_limit_exceeded","message":"test-secret-0"}}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    : success() });
  await collect(pool.stream(payload));
  assert.equal(calls, 2);
  assert.equal((await pool.list())[0].lastError, '');
  pool.dispose();
});
test('thinking is already committed output and must not be replayed on another key', async () => {
  let calls = 0;
  const { pool } = fixture([{}, {}], { fetchImpl: async () => {
    calls++;
    return new Response('data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  } });
  await assert.rejects(collect(pool.stream(payload)), error => error.partial === true);
  assert.equal(calls, 1); pool.dispose();
});
test('early consumer return cancels upstream without starting a second key', async () => {
  let calls = 0, cancelled = false;
  const bytes = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n');
  const { pool } = fixture([{}, {}], { fetchImpl: async () => {
    calls++; let sent = false;
    return new Response(new ReadableStream({
      pull(controller) { if (!sent) { sent = true; controller.enqueue(bytes); } else return new Promise(() => {}); },
      cancel() { cancelled = true; }
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  } });
  for await (const event of pool.stream(payload)) { assert.equal(event.type, 'text'); break; }
  assert.equal(cancelled, true); assert.equal(calls, 1); pool.dispose();
});

test('failed manual check does not unlock an auth-blocked key', async () => {
  let status = 401;
  const { pool } = fixture([{}], { fetchImpl: async () => new Response('', { status }) });
  await assert.rejects(collect(pool.stream(payload)));
  status = 503;
  await assert.rejects(pool.testKey('k0', 'gpt-6-astra'));
  assert.equal((await pool.list())[0].status, 'error');
  pool.dispose();
});



