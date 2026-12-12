import './fixtures/canvas-unit-stub.js';
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeteredPool, buildChatPayload, estimateTokenUsage, resolveTokenUsage } from '../www/js/llm.js';
import { TokenQuotaTracker, QuotaExceededError } from '../www/js/key-engine.js';
import { createUsage } from '../www/js/config.js';
import { saveUsageCache, resetSettings } from '../www/js/store.js';
const payload = { model: 'opus-5.5', stream: true, messages: [{ role: 'system', content: 'abcd' }, { role: 'user', content: [{ type: 'text', text: '1234567' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] }] };
async function collect(iterator) { const events = []; for await (const event of iterator) events.push(event); return events; }
function fixture(events, { blocked = false, failRecord = false } = {}) {
 const records = [], tickets = [], summaries = [], durable = new Map(); let received, calls = 0;
 const pool = {
  quota: { async begin(model) { if (blocked) throw new QuotaExceededError({ retryInMs: 1 }); const ticket = { id: 'ticket', model }; tickets.push(ticket); return ticket; }, async record(ticket, count) { if (failRecord) throw Error('offline auth'); records.push({ ticket, count }); return { tokens: count * 2, bypass: false }; } },
  async *stream(value, options) { received = value; calls++; yield* events(options); }
 };
 const metered = createMeteredPool(pool, { getEffort: () => 'high', persistCharge: async value => { durable.set(value.ticket.id, value); }, completeCharge: async id => { durable.delete(id); }, onAccounting: value => summaries.push(value) });
 return { metered, records, tickets, summaries, durable, get received() { return received; }, get calls() { return calls; } };
}
test('payload requests include_usage and fallback counts text+thinking and 1200 per photo, never base64 bytes', async () => {
 const built = await buildChatPayload({ model: 'opus-5.5', messages: [{ role: 'user', content: 'hello' }], effort: 'low' });
 assert.equal(built.stream_options.include_usage, true); assert.deepEqual(built.thinking, {type:'enabled',budget_tokens:2048});
 assert.equal(estimateTokenUsage(payload, 'abcdef').total_tokens, Math.ceil(17 / 3.5) + 900);
 const huge = structuredClone(payload); huge.messages[1].content[1].image_url.url = 'data:image/png;base64,' + 'a'.repeat(100000);
 assert.deepEqual(estimateTokenUsage(payload), estimateTokenUsage(huge));
});
test('only valid API total_tokens overrides fallback; fractions, negative, unsafe, missing totals do not', () => {
 assert.deepEqual(resolveTokenUsage(payload, '', { total_tokens: 0 }), { source: 'api', usage: { total_tokens: 0 } });
 for (const value of [{}, { total_tokens: -1 }, { total_tokens: 2.5 }, { total_tokens: Infinity }, { prompt_tokens: 100 }, { total_tokens: Number.MAX_SAFE_INTEGER + 1 }]) assert.equal(resolveTokenUsage(payload, '', value).source, 'estimate');
});
test('meter wraps logical stream once, merges final API usage and preserves immutable vision body', async () => {
 const before = structuredClone(payload);
 const f = fixture(async function* () { yield { type: 'text', text: 'answer', keyId: 'second-after-429' }; yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }; yield { type: 'done' }; });
 let messageSummary; await collect(f.metered.stream(payload, { onAccounting: value => { messageSummary = value; } }));
 assert.equal(f.calls, 1); assert.equal(f.records.length, 1); assert.equal(f.records[0].count, 12);
 assert.equal(f.received.stream_options.include_usage, true); assert.deepEqual(f.received.thinking, {type:'enabled',budget_tokens:8192});
 assert.deepEqual(payload, before); assert.equal(messageSummary.chargedTokens, 24); assert.equal(f.durable.size, 0);
});
test('missing usage falls back after complete response and stores estimated summary', async () => {
 const f = fixture(async function* () { yield { type: 'thinking', text: 'abcd' }; yield { type: 'text', text: 'reply' }; yield { type: 'done' }; });
 await collect(f.metered.stream(payload)); assert.equal(f.summaries[0].source, 'estimate');
 assert.equal(f.records[0].count, estimateTokenUsage(payload, 'abcdreply').total_tokens);
});
test('partial error and consumer break charge received content once and release busy state', async () => {
 const f = fixture(async function* () { yield { type: 'text', text: 'partial' }; throw Error('cut'); });
 await assert.rejects(collect(f.metered.stream(payload)), /cut/);
 assert.equal(f.records.length, 1); assert.equal(f.metered.meteringBusy, false);
 const g = fixture(async function* () { yield { type: 'text', text: 'first' }; yield { type: 'text', text: 'second' }; });
 for await (const event of g.metered.stream(payload)) { assert.equal(event.text, 'first'); break; }
 assert.equal(g.records[0].count, estimateTokenUsage(payload, 'first').total_tokens);
});
test('no fabricated charge for HTTP/pre-stream failure, exhausted quota, or pre-aborted request', async () => {
 const f = fixture(async function* () { throw Error('HTTP 401'); });
 await assert.rejects(collect(f.metered.stream(payload)), /401/); assert.equal(f.records.length, 0);
 const blocked = fixture(async function* () {}, { blocked: true });
 await assert.rejects(collect(blocked.metered.stream(payload)), QuotaExceededError); assert.equal(blocked.calls, 0);
 const stop = new AbortController(); stop.abort();
 await assert.rejects(collect(f.metered.stream(payload, { signal: stop.signal })), error => error.name === 'AbortError');
 assert.equal(f.metered.meteringBusy, false);
});
test('failed accounting retains durable ticket without prompts/secrets for same-UID recovery', async () => {
 const f = fixture(async function* () { yield { type: 'text', text: 'answer' }; }, { failRecord: true });
 await collect(f.metered.stream(payload)); assert.equal(f.durable.size, 1); assert.equal(f.summaries[0].pending, true);
 const row = f.durable.get('ticket'); assert.equal(Object.hasOwn(row, 'messages'), false); assert.equal(row.totalTokens, estimateTokenUsage(payload, 'answer').total_tokens);
});
test('meter allows concurrent per-chat requests and preserves private receivers', async () => {
 let release; const ready = new Promise(resolve => { release = resolve; });
 const f = fixture(async function* () { yield { type: 'text', text: 'x' }; await ready; });
 const first = f.metered.stream(payload); await first.next();
 const second=f.metered.stream(payload);await second.next();assert.equal(f.metered.meteringBusy,true);release();await first.return();assert.equal(f.metered.meteringBusy,true);await second.return();assert.equal(f.metered.meteringBusy,false);
 class PrivatePool { #value = 7; quota = f.metered.quota; getValue() { return this.#value; } async *stream() {} }
 assert.equal(createMeteredPool(new PrivatePool()).getValue(), 7);
});
test('real tracker receives actual tokens, weights both limits, local idempotence and hard block work', async () => {
 const uid = 'complex4-meter'; const usage = createUsage('basic'); await saveUsageCache(uid, usage);
 const service = { session: () => ({ profile: { role: 'user', plan: 'basic' } }), requireActiveUser() {}, async applyUsageEvent() { throw Error('offline'); } };
 const quota = new TokenQuotaTracker(uid, async () => service);
 const pool = createMeteredPool({ quota, async *stream() { yield { type: 'text', text: 'okay' }; yield { type: 'usage', usage: { total_tokens: 500000, prompt_tokens:0, completion_tokens:500000 } }; } });
 await collect(pool.stream({...payload,model:'opus-5'})); const status = await quota.status();
 assert.equal(status.usage.windowUsed, 50014); assert.equal(status.usage.weekUsed, 50014); assert.equal(status.pending, 1);
 await saveUsageCache(uid,{...usage,windowUsed:3000000});
 await assert.rejects(collect(pool.stream({...payload,model:'opus-5'})), QuotaExceededError);
 quota.dispose(); await resetSettings(uid);
});

test('usage from a charged-but-empty attempt and final rotated key is accumulated in one event', async () => {
 const f = fixture(async function* () {
  yield { type: 'usage', keyId: 'empty-first', usage: { total_tokens: 10 } };
  yield { type: 'text', keyId: 'second', text: 'okay' };
  yield { type: 'usage', keyId: 'second', usage: { total_tokens: 20 } };
  yield { type: 'done', keyId: 'second' };
 });
 await collect(f.metered.stream(payload)); assert.equal(f.records.length, 1); assert.equal(f.records[0].count, 30); assert.equal(f.summaries[0].attempts, 2);
});
test('confirmed bypass records zero without creating a recovery charge that could be billed after logout', async () => {
 let persisted = false, recorded = false, summary;
 const pool = createMeteredPool({ quota: { async begin() { return { id: 'bypass', bypass: true }; }, async record() { recorded = true; throw Error('revoked'); } }, async *stream() { yield { type: 'text', text: 'bypass' }; } }, { persistCharge: async () => { persisted = true; }, onAccounting: value => { summary = value; } });
 await collect(pool.stream(payload)); assert.equal(persisted, false); assert.equal(recorded, false); assert.equal(summary.chargedTokens, 0); assert.equal(summary.bypass, true);
});
test('abort after first delta charges partial content and releases the metering lock', async () => {
 const controller = new AbortController();
 const f = fixture(async function* ({ signal }) { yield { type: 'text', text: 'partial' }; if (signal.aborted) throw new DOMException('Stopped', 'AbortError'); });
 const iterator = f.metered.stream(payload, { signal: controller.signal }); await iterator.next(); controller.abort();
 await assert.rejects(iterator.next(), error => error.name === 'AbortError'); assert.equal(f.records.length, 1); assert.equal(f.metered.meteringBusy, false);
});
test('real Pro tracker uses multiplier one and a week-only exhausted quota blocks before transport', async () => {
 const uid = 'complex4-pro'; const usage = createUsage('pro'); await saveUsageCache(uid, usage); let calls = 0;
 const service = { session: () => ({ profile: { role: 'user', plan: 'pro' } }), requireActiveUser() {}, async applyUsageEvent() { throw Error('offline'); } };
 const quota = new TokenQuotaTracker(uid, async () => service);
 const pool = createMeteredPool({ quota, async *stream() { calls++; yield { type: 'usage', usage: { total_tokens: 30 } }; yield { type: 'text', text: 'okay' }; } });
 await collect(pool.stream(payload)); const status = await quota.status(); assert.equal(status.usage.windowUsed, 25007); assert.equal(status.usage.weekUsed, 25007);
 await saveUsageCache(uid, { ...usage, weekUsed: 1000000000 }); await assert.rejects(collect(pool.stream(payload)), QuotaExceededError); assert.equal(calls, 1);
 quota.dispose(); await resetSettings(uid);
});
