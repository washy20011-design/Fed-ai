import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const html = fs.readFileSync(new URL('../www/index.html', import.meta.url), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
const server = await createServer({ configFile: false, root: new URL('../www', import.meta.url).pathname, appType: 'custom', logLevel: 'error', server: { host: '0.0.0.0', port: 5189, strictPort: true }, plugins: [{ name: 'ui-harness', configureServer(instance) {
  instance.middlewares.use('/__part3', (_, res) => { res.setHeader('Content-Type', 'text/html'); res.end(html); });
} }] });
let browser;
try {
 await server.listen(); browser = await chromium.launch({ headless: true });
 const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
 const errors = []; page.on('pageerror', error => errors.push(error.message));
 await page.goto('http://127.0.0.1:5189/__part3');
 await page.evaluate(async () => {
  window.uiModule = await import('/js/ui.js'); window.controls = uiModule.createUI();
  window.plan = 'basic'; window.choice = null; window.effort = 'medium'; window.locked = null; window.quotaPolls = 0;
  window.mountPicker = () => uiModule.renderModelPicker({ selected: choice, getPlan: () => plan, getEffort: () => effort,
    onSelect: async id => { choice = id; }, onLocked: model => { locked = model.id; }, onEffortChange: value => { effort = value; },
    getQuota: async () => { quotaPolls++; return { windowRemaining: 12345, weekRemaining: 123456, windowResetInMs: 3723000, weekResetInMs: 86400000 }; }
  });
  mountPicker(); controls.setModelPane(0); controls.openLayer('layerModel');
 });
 await expect(page.locator('#paneQuick [data-model-id]')).toHaveCount(4);
 await expect(page.locator('#paneQuick .model-cost-badge')).toHaveCount(1);
 await expect(page.locator('[data-quota-note]')).toContainText('01:02:03');
 await expect(page.locator('#paneQuick')).toContainText('vision');
 await page.locator('[data-other-models]').click();
 await expect(page.locator('#modelTitle')).toHaveText('Другие модели');
 await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(61);
 const lockedId = await page.locator('#paneOther [aria-disabled=true]').first().getAttribute('data-model-id');
 await page.locator('#paneOther [aria-disabled=true]').first().click({ force: true });
 assert.equal(await page.evaluate(() => locked), lockedId);
 assert.equal(await page.evaluate(() => choice), null);
 await page.locator('#modelBack').click();
 await page.locator('[data-effort-card]').click();
 await page.locator('[data-effort=high]').click();
 assert.equal(await page.evaluate(() => effort), 'high');
 await expect(page.locator('[data-effort-card]')).toContainText('Высокий');
 await page.evaluate(() => { plan = 'lite'; mountPicker(); controls.setModelPane(0); });
 await expect(page.locator('#paneQuick [data-model-id]')).toHaveCount(4);
 await expect(page.locator('#paneQuick')).toContainText('Astra');
 await page.evaluate(() => { plan = 'pro'; mountPicker(); controls.setModelPane(2); });
 await expect(page.locator('#paneOther [aria-disabled=true]')).toHaveCount(0);
 await page.evaluate(() => controls.closeLayer('layerModel', true));
 const polls = await page.evaluate(() => quotaPolls); await page.waitForTimeout(1150);
 assert.equal(await page.evaluate(() => quotaPolls), polls);
 // Existing main.js signature still saves effort using its original handlers.
 await page.evaluate(() => {
  uiModule.renderModelPicker({ selected: choice, plan: 'basic', onSelect: async () => {}, onEffort: () => controls.setModelPane(1), getQuota: async () => null });
  document.querySelector('#paneEffort').replaceChildren();
  for (const [value, text] of Object.entries({ low: 'Низкое', medium: 'Среднее', high: 'Высокое' })) {
   document.querySelector('#paneEffort').append(uiModule.button(text, () => { window.legacyEffort = value; controls.setModelPane(0); }));
  }
  controls.setModelPane(0); controls.openLayer('layerModel');
 });
 await page.locator('[data-effort-card]').click();
 await page.locator('[data-effort=low]').click();
 assert.equal(await page.evaluate(() => legacyEffort), 'low');
 await page.evaluate(() => controls.closeLayer('layerModel', true));
 const result = await page.evaluate(async () => {
  const { mountConnectionForm } = await import('/js/key-pool-ui.js');
  const host = document.createElement('div'); document.body.append(host);
  let reads = 0;
  const statusEngine = { connectionStatus: async () => ({ shared: true, configured: true, keyCount: 2 }), list: async () => { reads++; throw new Error('Must not read keys'); } };
  const ordinary = mountConnectionForm({ container: host, uid: 'test-user', engine: statusEngine, getSession: () => ({ user: { uid: 'test-user' }, profile: { role: 'user', plan: 'basic' } }) });
  await ordinary.refresh();
  const statusOnly = host.querySelectorAll('input, form').length === 0 && reads === 0 && host.textContent.includes('Общий шлюз подключён');
  ordinary.dispose();
  const admin = mountConnectionForm({ container: host, uid: 'test-admin', engine: { ...statusEngine, list: async () => [] }, getSession: () => ({ user: { uid: 'test-admin' }, profile: { role: 'admin', plan: 'pro' } }) });
  await admin.refresh();
  const adminEditor = host.querySelectorAll('input[name=apiKey]').length === 1;
  const secret = host.querySelector('input[name=apiKey]'); secret.value = 'synthetic-only'; admin.clear();
  const cleared = !host.querySelector('input[name=apiKey]') && secret.value === '';
  admin.dispose(); controls.dispose(); return { statusOnly, adminEditor, cleared };
 });
 assert.deepEqual(result, { statusOnly: true, adminEditor: true, cleared: true });
 assert.deepEqual(errors, []);
 console.log('PASS: Basic/Lite/Pro catalogue, 4 primary models, locks, effort persistence callback, navigation, quota timer cleanup, mobile viewport, status-only user, admin editor and secret cleanup');
} finally { await browser?.close(); await server.close(); }
