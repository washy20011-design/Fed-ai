import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, updateDoc } from 'firebase/firestore';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
process.env.VITE_USE_EMULATORS = 'true';
const server = await createServer({ configFile: false, root: fileURLToPath(new URL('../www', import.meta.url)), appType: 'custom', logLevel: 'error',
  server: { host: '0.0.0.0', port: 5188, strictPort: true }, plugins: [{ name: 'module-harness', configureServer(instance) {
    instance.middlewares.use('/__part2', (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Part 2 integration</title>'); });
  } }] });
let browser, environment;
try {
  await server.listen(); browser = await chromium.launch({ headless: true });
  environment = await initializeTestEnvironment({ projectId: 'fed-ai-local-rules-test', firestore: { host: '127.0.0.1', port: 8082 } });
  const adminContext = await browser.newContext(), userContext = await browser.newContext();
  const admin = await adminContext.newPage(), user = await userContext.newPage();
  const errors = [];
  for (const page of [admin, user]) page.on('pageerror', error => errors.push(error.message));
  await admin.goto('http://127.0.0.1:5188/__part2');
  const adminUid = await admin.evaluate(async () => {
    window.api = await import('/js/firebase.js'); window.api.initializeFirebase();
    return (await window.api.register(`admin-${crypto.randomUUID()}@example.test`, 'Synthetic-Password-123', 'Admin')).uid;
  });
  await environment.withSecurityRulesDisabled(async context => { await updateDoc(doc(context.firestore(), 'users', adminUid), { role: 'admin', plan: 'pro' }); });
  await admin.waitForFunction(() => window.api.session().profile?.role === 'admin' && window.api.session().profileVerified);
  await admin.evaluate(async uid => {
    const { KeyEngine } = await import('/js/key-engine.js');
    window.engine = new KeyEngine(uid, { assertOwner: window.api.requireUser });
    await window.engine.saveConnection({ baseUrl: 'https://shared.test/v1/chat/completions/', keys: [
      { id: 'first', key: 'synthetic-shared-first' }, { id: 'second', key: 'synthetic-shared-second' }
    ] });
  }, adminUid);
  let calls = 0, bodies = [];
  await user.route('https://shared.test/**', route => {
    calls++; bodies.push(route.request().postData());
    return route.fulfill(calls === 1 ? { status: 429, body: '' } : { status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"Shared works"}}]}\n\ndata: {"choices":[],"usage":{"total_tokens":10,"completion_tokens":3,"prompt_tokens":7}}\n\ndata: [DONE]\n\n' });
  });
  await user.goto('http://127.0.0.1:5188/__part2');
  const uid = await user.evaluate(async () => {
    window.api = await import('/js/firebase.js'); window.api.initializeFirebase();
    return (await window.api.register(`user-${crypto.randomUUID()}@example.test`, 'Synthetic-Password-123', 'User')).uid;
  });
  await user.waitForFunction(() => window.api.session().profile?.role === 'user' && window.api.session().profileVerified);
  await user.evaluate(async uid => {
    const { KeyEngine } = await import('/js/key-engine.js');
    window.engine = new KeyEngine(uid, { assertOwner: window.api.requireUser, notify() {} });
    const status = await window.engine.connectionStatus(); if (status.keyCount !== 2) throw new Error('Shared keys missing');
  }, uid);
  assert.equal(await user.evaluate(async () => (await window.engine.list()).every(row => row.maskedKey === 'Скрыто' && !('key' in row))), true);
  assert.equal(await user.evaluate(async () => { try { await window.engine.reveal('first'); return false; } catch { return true; } }), true);
  assert.equal(await user.evaluate(async () => { try { await window.engine.saveConnection({ keys: [] }); return false; } catch { return true; } }), true);
  const result = await user.evaluate(async () => {
    const ticket = await window.engine.quota.begin('claude-opus-4.8');
    const events = [];
    for await (const event of window.engine.stream({ model: 'claude-opus-4.8', stream: true, messages: [{ role: 'user', content: [
      { type: 'text', text: 'Describe' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }
    ] }] })) events.push(event);
    await window.engine.quota.record(ticket, 10); await window.engine.quota.flush();
    await window.engine.quota.record(ticket, 10); await window.engine.quota.flush();
    window.lastTicket = ticket; return { text: events.filter(event => event.type === 'text').map(event => event.text).join(''), quota: await window.api.readQuota(window.api.session().user.uid, { server: true }) };
  });
  assert.equal(result.text, 'Shared works'); assert.equal(calls, 2); assert.equal(bodies[0], bodies[1]);
  assert.equal(result.quota.windowUsed, 20); assert.equal(result.quota.weekUsed, 20);
  await user.evaluate(async () => {
    await window.api.applyUsageEvent(window.api.session().user.uid, { id: window.lastTicket.id, tokens: 20, occurredAt: window.lastTicket.occurredAt, basis: window.lastTicket.basis });
    const snapshot = (await import('/js/store.js')).readSessionSnapshot(); if (!snapshot || snapshot.role !== 'user') throw new Error('Session cache missing');
  });
  assert.equal((await user.evaluate(async () => window.api.readQuota(window.api.session().user.uid, { server: true }))).windowUsed, 20);
  await admin.evaluate(async ({ uid, quota }) => { await window.api.adminSetQuota(window.api.session().user.uid, uid, { ...quota, windowUsed: 100000, weekUsed: 1000000 }); }, { uid, quota: result.quota });
  await expect.poll(() => user.evaluate(async () => (await (await import('/js/store.js')).loadUsageCache(window.api.session().user.uid))?.windowUsed)).toBe(100000);
  assert.equal(await user.evaluate(async () => { try { await window.engine.quota.check('claude-opus-4.8'); return false; } catch (error) { return error.name === 'QuotaExceededError'; } }), true);
  await user.route('http://127.0.0.1:8082/**', route => route.abort());
  await user.route('http://127.0.0.1:9099/**', route => route.abort());
  await user.reload();
  await user.evaluate(async () => { window.api = await import('/js/firebase.js'); window.api.initializeFirebase(); });
  await user.waitForFunction(() => !!window.api.session().user && !!window.api.session().profile);
  assert.equal(await user.evaluate(async () => !!(await import('/js/store.js')).readSessionSnapshot()), true);
  await user.evaluate(async uid => {
    const { KeyEngine } = await import('/js/key-engine.js'); window.engine = new KeyEngine(uid, { assertOwner: window.api.requireUser });
    if (!(await window.engine.connectionStatus()).configured) throw new Error('Offline gateway missing');
  }, uid);
  await user.unroute('http://127.0.0.1:8082/**'); await user.unroute('http://127.0.0.1:9099/**');
  await user.reload(); await user.evaluate(async () => { window.api = await import('/js/firebase.js'); window.api.initializeFirebase(); });
  await user.waitForFunction(() => window.api.session().profileVerified);
  await environment.withSecurityRulesDisabled(async context => { await updateDoc(doc(context.firestore(), 'users', uid), { disabled: true }); });
  await user.waitForFunction(() => window.api.session().profile?.disabled);
  assert.equal(await user.evaluate(async () => (await import('/js/store.js')).readSessionSnapshot()), null);
  await admin.evaluate(async () => { window.engine.dispose(); await window.api.logout(); });
  assert.equal(await admin.evaluate(async () => (await import('/js/store.js')).readSessionSnapshot()), null);
  const revoked = await browser.newPage(); revoked.on('pageerror', error => errors.push(error.message));
  await revoked.goto('http://127.0.0.1:5188/__part2');
  const revokedUid = await revoked.evaluate(async () => {
    window.api = await import('/js/firebase.js'); window.api.initializeFirebase();
    return (await window.api.register('revoke-' + crypto.randomUUID() + '@example.test', 'Synthetic-Password-123', 'Revoke')).uid;
  });
  await revoked.waitForFunction(() => window.api.session().profileVerified);
  await revoked.evaluate(() => window.api.verifyCurrentSession());
  const disable = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/fed-ai-local-rules-test/accounts:update', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ localId: revokedUid, disableUser: true })
  });
  assert.equal(disable.status, 200);
  await revoked.evaluate(() => window.api.verifyCurrentSession());
  await revoked.waitForFunction(() => !window.api.session().user);
  assert.equal(await revoked.evaluate(async () => (await import('/js/store.js')).readSessionSnapshot()), null);
  assert.deepEqual(errors, []);
  console.log('Part 2 Chromium + emulators PASS: shared admin publication/user inference, hidden/reveal permissions, vision/rotation, persistent Auth, offline gateway/profile cache, weighted quota/idempotent receipt, admin reset, server-disabled profile, actual Auth token-refresh revocation and explicit logout.');
} finally { await environment?.cleanup(); await browser?.close(); await server.close(); delete process.env.VITE_USE_EMULATORS; }
