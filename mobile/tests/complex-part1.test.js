import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDB } from 'idb';
import {
  MODELS, PLANS, DEFAULT_MODEL, WEEK_MS, HOUR_MS, SESSION_CACHE_KEY, UI_CACHE_PREFIX,
  normalizePlan, normalizeModel, getPlan, isModelAvailable, modelMultiplier,
  getMainModels, getOtherModels, createUsage, resetExpiredUsage, quotaStatus
} from '../www/js/config.js';
import {
  sanitizeSettings, sanitizeSharedGateway, saveConnection, loadSettings, resetSettings,
  saveSharedGatewayCache, loadSharedGatewayCache, saveUsageCache, loadUsageCache,
  readSessionSnapshot, writeSessionSnapshot, clearSessionSnapshot, readUiSnapshot, writeUiSnapshot
} from '../www/js/store.js';

test('all plans have exactly four primary models, total catalogue contains 36', () => {
  assert.equal(MODELS.length, 36);
  for (const id of ['basic', 'lite', 'pro']) {
    const primary = getMainModels(id), other = getOtherModels(id);
    assert.equal(primary.length, 4); assert.equal(other.length, 32);
    assert.equal(new Set([...primary, ...other].map(model => model.id)).size, 36);
    assert.ok(primary.every(model => !model.locked && isModelAvailable(model.id, id)));
  }
  assert.ok(getMainModels('pro').every(model=>isModelAvailable(model.id,'pro')));
});
test('3333 updated: entitlements, weekly limits, window lengths and multipliers match the specification', async()=>{
 assert.equal(PLANS.none.windowMs,24*HOUR_MS);assert.equal(PLANS.lite.windowMs,12*HOUR_MS);assert.equal(PLANS.basic.windowTokens,3000000);assert.equal(PLANS.pro.weekTokens,1000000000);assert.equal(PLANS.max.weekTokens,Infinity);assert.equal(modelMultiplier('gpt-6.2-astra','pro'),2);assert.equal(modelMultiplier('gpt-6.2-astra','ultra'),1);
});
test('3333 updated: corrupt and unavailable model IDs fall back to the appropriate tier', async()=>{
 for(const plan of ['none','lite','basic','plus','pro','ultra','max']){const fallback=normalizeModel('sk-invalid',plan);assert.ok(isModelAvailable(fallback,plan));assert.equal(normalizeModel('unknown',plan),getMainModels(plan)[0].id);}assert.equal(DEFAULT_MODEL,getMainModels('none')[0].id);assert.equal(normalizePlan('free'),'none');for(const id of ['plus','ultra','max'])assert.equal(normalizePlan(id),id);
});
test('window and week reset independently and keep rolling boundaries', () => {
  const usage = createUsage('none', 1000); usage.windowUsed = 100000; usage.weekUsed = 200000;
  const blocked = quotaStatus(usage, 'none', 1001);
  assert.equal(blocked.blocked, true); assert.equal(blocked.retryInMs, 24 * HOUR_MS - 1);
  const reset = resetExpiredUsage(usage, 'none', 1000 + 24 * HOUR_MS);
  assert.equal(reset.windowUsed, 0); assert.equal(reset.weekUsed, 200000);
  assert.equal(reset.windowStartedAt, 1000 + 24 * HOUR_MS);
  const week = resetExpiredUsage(usage, 'none', 1000 + WEEK_MS);
  assert.equal(week.weekUsed, 0); assert.equal(week.weekStartedAt, 1000 + WEEK_MS);
  assert.equal(usage.windowUsed, 100000);
});
test('both exhausted limits report the later actual reset; plan changes preserve used tokens', () => {
  const usage = createUsage('none', 1000); usage.windowUsed = 100000; usage.weekUsed = 500000;
  assert.equal(quotaStatus(usage, 'none', 1001).nextAllowedAt, 1000 + WEEK_MS);
  const upgraded = resetExpiredUsage(usage, 'lite', 1001);
  assert.equal(upgraded.windowResetAt, 1000 + 12 * HOUR_MS); assert.equal(upgraded.windowUsed, 100000);
  assert.equal(upgraded.weekUsed, 500000);
});
test('shared cache uses AES-GCM and does not overwrite personal keys or expose other UID', async () => {
  const uid = 'complex-shared';
  await saveConnection(uid, { keys: ['synthetic-personal-secret'] });
  await saveSharedGatewayCache(uid, { baseUrl: 'https://example.test/v1/chat/completions/', keys: ['synthetic-shared-secret'], revision: 4, updatedAt: 1000, updatedBy: 'admin' });
  const cached = await loadSharedGatewayCache(uid);
  assert.equal(cached.baseUrl, 'https://example.test/v1'); assert.equal(cached.keys[0].key, 'synthetic-shared-secret');
  assert.equal((await loadSettings(uid)).keys[0].key, 'synthetic-personal-secret');
  assert.equal(await loadSharedGatewayCache('complex-other'), null);
  const db = await openDB('fed-ai-gateway-settings', 2), row = await db.get('settings', uid);
  assert.ok(!new TextDecoder().decode(row.ciphertext).includes('synthetic-shared-secret'));
  db.close(); await resetSettings(uid);
});
test('shared gateway validation rejects invalid keys, IDs, URL credentials and excessive pools', () => {
  assert.throws(() => sanitizeSharedGateway({ keys: ['bad key'] }));
  assert.throws(() => sanitizeSharedGateway({ keys: [{ id: 'bad/id', key: 'synthetic' }] }));
  assert.throws(() => sanitizeSharedGateway({ baseUrl: 'https://user:pass@example.test', keys: [] }));
  assert.throws(() => sanitizeSharedGateway({ keys: Array(65).fill('synthetic') }));
});
test('usage cache accepts only numeric nonnegative counters and preserves encrypted gateway', async () => {
  const uid = 'complex-quota', usage = createUsage('lite', 1000); usage.windowUsed = 200;
  await saveSharedGatewayCache(uid, { keys: ['synthetic'] }); await saveUsageCache(uid, usage);
  assert.deepEqual(await loadUsageCache(uid), usage); assert.equal((await loadSharedGatewayCache(uid)).keys.length, 1);
  await assert.rejects(saveUsageCache(uid, { ...usage, weekUsed: -1 })); await resetSettings(uid);
});
test('session snapshot is synchronous, minimal, non-expiring and separate from per-UID UI cache', () => {
  const data = new Map(); globalThis.localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const source = { uid: 'cached-user', email: 'synthetic@example.test', name: 'Test', role: 'user', plan: 'lite', disabled: false, apiKey: 'must-not-be-cached' };
  assert.equal(writeSessionSnapshot(source), true); assert.equal(readSessionSnapshot().uid, source.uid);
  assert.equal(Object.keys(readSessionSnapshot()).length, 8);
  assert.ok(!data.get(SESSION_CACHE_KEY).includes('must-not-be-cached'));
  data.set(SESSION_CACHE_KEY, JSON.stringify({ ...readSessionSnapshot(), updatedAt: 0 }));
  assert.equal(readSessionSnapshot().uid, source.uid);
  assert.equal(writeUiSnapshot(source.uid, { chatId: 'last-chat', model: 'sk-invalid', theme: 'dark' }, 'lite'), true);
  assert.equal(readUiSnapshot(source.uid, 'lite').model, getMainModels('lite')[0].id);
  assert.equal(readUiSnapshot('other-user'), null); assert.ok(data.has(UI_CACHE_PREFIX + source.uid));
  assert.equal(clearSessionSnapshot('wrong-user'), false); assert.equal(clearSessionSnapshot(source.uid), true);
  assert.equal(readSessionSnapshot(), null); delete globalThis.localStorage;
});
test('corrupt session and unavailable localStorage never crash the boot cache helpers', () => {
  globalThis.localStorage = { getItem: () => '{bad', setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  assert.equal(readSessionSnapshot(), null);
  assert.equal(writeSessionSnapshot({ uid: 'user', email: '', name: '', role: 'user', plan: 'basic', disabled: false }), false);
  assert.equal(clearSessionSnapshot(), false); delete globalThis.localStorage;
  assert.equal(readSessionSnapshot(), null);
});
