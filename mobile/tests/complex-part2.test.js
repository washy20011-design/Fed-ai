import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyEngine, TokenQuotaTracker, QuotaExceededError } from '../www/js/key-engine.js';
import { createUsage, resetExpiredUsage } from '../www/js/config.js';
import { saveSharedGatewayCache, loadSharedGatewayCache, saveUsageCache, loadUsageCache, resetSettings } from '../www/js/store.js';

function fixture(uid, profile = { role: 'user', plan: 'basic', disabled: false }) {
  const listeners = new Set(), receipts = new Set(); let remote, online = true;
  const service = {
    session: () => ({ profile, profileVerified: online }),
    requireActiveUser: owner => { assert.equal(owner, uid); if (profile.disabled) throw new Error('disabled'); },
    async requireAdmin() { if (!online || profile.role !== 'admin' || profile.disabled) throw new Error('admin required'); },
    watchSharedGateway(_owner, callback) { listeners.add(callback); return () => listeners.delete(callback); },
    async readSharedGateway() { return loadSharedGatewayCache(uid); },
    async publishSharedGateway(_owner, value) { await service.requireAdmin(); await saveSharedGatewayCache(uid, value); for (const callback of listeners) callback(value); },
    async readQuota() { return (await loadUsageCache(uid)) || createUsage(profile.plan, 1000); },
    async applyUsageEvent(_owner, event) {
      if (!online) throw new Error('offline');
      remote = resetExpiredUsage(remote || { ...event.basis, windowUsed: 0, weekUsed: 0 }, profile.plan, 2000);
      if (!receipts.has(event.id)) { remote.windowUsed += event.tokens; remote.weekUsed += event.tokens; receipts.add(event.id); }
      await saveUsageCache(uid, remote); return remote;
    }
  };
  return { service, profile, setOnline(value) { online = value; }, receipts };
}
const payload = { model: 'opus-5', stream: true, messages: [{ role: 'user', content: 'test' }] };
function response() { return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }); }
async function consume(engine) { const result = []; for await (const event of engine.stream(payload)) result.push(event); return result; }

test('shared gateway hides secret metadata from users and denies reveal/publication', async () => {
  const uid = 'complex2-permissions', { service } = fixture(uid);
  await saveSharedGatewayCache(uid, { keys: [{ id: 'k1', key: 'synthetic-private-value', label: 'Private provider label' }] });
  const engine = new KeyEngine(uid, { services: service, shared: true });
  const rows = await engine.list(); assert.equal(rows[0].maskedKey, 'Скрыто');
  assert.ok(!JSON.stringify(rows).includes('private-value')); assert.ok(!JSON.stringify(rows).includes('Private provider label'));
  await assert.rejects(engine.reveal('k1')); await assert.rejects(engine.saveConnection({ keys: [] }));
  engine.dispose(); await resetSettings(uid);
});
test('401 status of a shared key survives engine restart, changed credentials reset identity', async () => {
  const uid = 'complex2-runtime', { service } = fixture(uid); let calls = [];
  const gateway = { baseUrl: 'https://example.test/v1', keys: [{ id: 'first', key: 'synthetic-first' }, { id: 'second', key: 'synthetic-second' }] };
  await saveSharedGatewayCache(uid, gateway);
  const transport = async (_url, options) => { calls.push(options.headers.Authorization); return options.headers.Authorization.endsWith('first') ? new Response('', { status: 401 }) : response(); };
  let engine = new KeyEngine(uid, { services: service, shared: true, fetchImpl: transport, notify() {} });
  await consume(engine); assert.equal(calls.length, 2); engine.dispose(); calls = [];
  engine = new KeyEngine(uid, { services: service, shared: true, fetchImpl: transport, notify() {} });
  await consume(engine); assert.deepEqual(calls, ['Bearer synthetic-second']);
  gateway.keys[0].key = 'synthetic-edited'; await saveSharedGatewayCache(uid, gateway); calls = [];
  await consume(engine); assert.deepEqual(calls, ['Bearer synthetic-edited']);
  engine.dispose(); await resetSettings(uid);
});
test('admin can publish/reveal while SDK profile, not cosmetic snapshot, grants access', async () => {
  const uid = 'complex2-admin', { service, profile } = fixture(uid, { role: 'admin', plan: 'basic', disabled: false });
  await saveSharedGatewayCache(uid, { keys: [{ id: 'key', key: 'synthetic-old' }] });
  const engine = new KeyEngine(uid, { services: service, shared: true });
  await engine.saveConnection({ keys: [{ id: 'key', key: 'synthetic-new' }] });
  assert.equal(await engine.reveal('key'), 'synthetic-new');
  profile.role = 'user'; await assert.rejects(engine.reveal('key')); engine.dispose(); await resetSettings(uid);
});
test('quota charges both counters with multiplier and flushes an idempotent event', async () => {
  const uid = 'complex2-charge', f = fixture(uid); await saveUsageCache(uid, createUsage('basic', 1000));
  const quota = new TokenQuotaTracker(uid, async () => f.service, { now: () => 2000 });
  const ticket = await quota.begin('opus-5');
  const result = await quota.record(ticket, 30, {prompt_tokens:0,completion_tokens:30}); assert.equal(result.tokens, 60);
  await quota.flush(); await quota.record(ticket, 30, {prompt_tokens:0,completion_tokens:30}); await quota.flush();
  const usage = await loadUsageCache(uid); assert.equal(usage.windowUsed, 60); assert.equal(usage.weekUsed, 60); assert.equal(f.receipts.size, 1);
  quota.dispose(); await resetSettings(uid);
});
test('offline quota outbox reduces local remaining tokens and resumes without duplicate charge', async () => {
  const uid = 'complex2-offline', f = fixture(uid); f.setOnline(false);
  await saveUsageCache(uid, createUsage('basic', 1000));
  const quota = new TokenQuotaTracker(uid, async () => f.service, { now: () => 2000 });
  await quota.record(await quota.begin('opus-5'), 50, {prompt_tokens:0,completion_tokens:50}); await quota.flush();
  assert.equal((await quota.status()).windowRemaining, 2999900); assert.equal((await quota.status()).pending, 1);
  f.setOnline(true); await quota.flush();
  assert.equal((await quota.status()).windowRemaining, 2999900); assert.equal((await quota.status()).pending, 0);
  quota.dispose(); await resetSettings(uid);
});
test('quota blocks exhausted windows and inaccessible models; admin preview is not a stored privilege', async () => {
  const uid = 'complex2-block', f = fixture(uid);
  const usage = createUsage('basic', 1000); usage.windowUsed = 3000000; usage.weekUsed = 30000000; await saveUsageCache(uid, usage);
  const quota = new TokenQuotaTracker(uid, async () => f.service, { now: () => 2000 });
  await assert.rejects(quota.check('opus-5'), QuotaExceededError);
  await assert.rejects(quota.check('gpt-6-astra'), /недоступна/);
  await assert.rejects(quota.setAdminOptions({ bypass: true }));
  f.profile.role = 'admin'; await quota.setAdminOptions({ bypass: true, previewPlan: 'lite' });
  assert.equal((await quota.check('gpt-6-astra')).bypass, true);
  f.profile.role = 'user'; assert.equal((await quota.status()).bypass, false);
  quota.dispose(); await resetSettings(uid);
});
