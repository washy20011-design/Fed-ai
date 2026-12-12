import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDB } from 'idb';
import { MODELS, DEFAULT_MODEL, normalizeModel, normalizeBaseUrl, chatEndpoint } from '../www/js/config.js';
import { sanitizeSettings, saveConnection, loadSettings, updateSettings, resetSettings } from '../www/js/store.js';

test('fixed catalogue has exactly all 86 requested IDs and metadata', () => {
  assert.deepEqual(MODELS.map(item => item.id), ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash", "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-argon", "gemini-carbon", "gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-astra", "haiku-5.5", "sonnet-5", "sonnet-5.5", "opus-5", "opus-5.5", "fable-5.1", "fable-5.2", "deepseek-flash", "deepseek-v4.1", "deepseek-v4.1-flash-1017", "deepseek-r1", "kimi-k2.7", "kimi-k3", "kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "glm-5.3", "glm-5.3-flash", "glm-5.4", "grok-4.6", "grok-4.7", "qwen-3.7-flash", "qwen-3.8-max"]);
  assert.ok(MODELS.every(item => item.vision && item.context === 1000000 && Object.isFrozen(item)));
  assert.ok(Object.isFrozen(MODELS));
});
test('corrupt model never enters catalogue and URL suffix is normalized once', () => {
  for (const value of ['sk-invalid', 'unknown', '', null, 42]) assert.equal(normalizeModel(value), DEFAULT_MODEL);
  assert.equal(chatEndpoint(' https://example.com/v1/chat/completions/ '), 'https://example.com/v1/chat/completions');
  for (const value of ['http://example.com', 'https://user:pass@example.com', 'https://example.com?api_key=x']) assert.throws(() => normalizeBaseUrl(value));
});
test('sanitizer discards invalid keys and deduplicates secrets/IDs', () => {
  const data = sanitizeSettings({ model: 'sk-bad', keys: [null, '', 'bad key', { id: 'a', key: 'test-one' }, { id: 'a', key: 'test-two' }, 'test-one'] });
  assert.equal(data.keys.length, 2); assert.equal(new Set(data.keys.map(item => item.id)).size, 2);
  assert.equal(data.model, DEFAULT_MODEL);
});
test('automatic encryption uses nonexportable key and fresh IV, isolated by UID', async () => {
  const uid = 'store-at-rest';
  await saveConnection(uid, { keys: ['synthetic-private-secret'] });
  const db = await openDB('fed-ai-gateway-settings', 2);
  const first = await db.get('settings', uid), key = await db.get('deviceKeys', uid);
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', key));
  assert.ok(!new TextDecoder().decode(first.ciphertext).includes('synthetic-private-secret'));
  await updateSettings(uid, { theme: 'dark' });
  const second = await db.get('settings', uid);
  assert.notDeepEqual(first.iv, second.iv);
  assert.equal((await loadSettings(uid)).keys[0].key, 'synthetic-private-secret');
  assert.equal((await loadSettings('store-other-owner')).keys.length, 0);
  db.close(); await resetSettings(uid);
});
test('concurrent updates serialize without dropping settings', async () => {
  const uid = 'store-concurrent';
  await Promise.all([updateSettings(uid, { model: 'opus-5' }), updateSettings(uid, { theme: 'dark' }), saveConnection(uid, { keys: ['synthetic-key'] })]);
  const settings = await loadSettings(uid);
  assert.equal(settings.model, 'opus-5'); assert.equal(settings.theme, 'dark'); assert.equal(settings.keys.length, 1);
  await resetSettings(uid);
});
test('missing device key does not silently overwrite existing ciphertext', async () => {
  const uid = 'store-lost-key'; await saveConnection(uid, { keys: ['synthetic-key'] });
  const db = await openDB('fed-ai-gateway-settings', 2), before = await db.get('settings', uid);
  await db.delete('deviceKeys', uid);
  await assert.rejects(loadSettings(uid), /Ключ устройства утрачен/);
  await assert.rejects(updateSettings(uid, { theme: 'dark' }));
  assert.deepEqual(await db.get('settings', uid), before);
  db.close(); await resetSettings(uid);
});
test('corrupted ciphertext is detected and not replaced', async () => {
  const uid = 'store-corrupt'; await saveConnection(uid, { keys: ['synthetic-key'] });
  const db = await openDB('fed-ai-gateway-settings', 2), row = await db.get('settings', uid);
  const bytes = new Uint8Array(row.ciphertext); bytes[0] ^= 1; row.ciphertext = bytes.buffer;
  await db.put('settings', row, uid);
  await assert.rejects(loadSettings(uid), /расшифровать/);
  await assert.rejects(updateSettings(uid, { theme: 'dark' }));
  assert.deepEqual(await db.get('settings', uid), row);
  db.close(); await resetSettings(uid);
});
test('external service secrets use the same encrypted storage without password', async () => {
  const uid = 'store-services';
  await updateSettings(uid, { services: { imageModel: 'image-test', searchUrl: 'https://search.test/search', searchKey: 'synthetic-search-secret' } });
  await saveConnection(uid, { keys: ['synthetic-chat-secret'] });
  const settings = await loadSettings(uid);
  assert.equal(settings.services.searchKey, 'synthetic-search-secret'); assert.equal(settings.keys.length, 1);
  await resetSettings(uid);
});
