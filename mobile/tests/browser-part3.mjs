import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const server = await createServer({
  configFile: false, root: fileURLToPath(new URL('../www', import.meta.url)),
  logLevel: 'error', server: { host: '0.0.0.0', port: 5186, strictPort: true }
});
let browser;
try {
  await server.listen(); browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/js/main.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  let calls = 0;
  await page.route('https://gateway.test/**', route => {
    calls++;
    if (route.request().headers().authorization === 'Bearer synthetic-first') return route.fulfill({ status: 401, body: '' });
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n' });
  });
  await page.goto('http://127.0.0.1:5186');
  await page.evaluate(async () => {
    const { KeyEngine } = await import('/js/key-engine.js');
    const { mountConnectionForm } = await import('/js/key-pool-ui.js');
    const { createUI, renderModelPicker } = await import('/js/ui.js');
    document.querySelector('#auth').style.display = 'none';
    window.testEngine = new KeyEngine('browser-part3', { notify() {} });
    window.testUI = createUI();
    const panel = window.testUI.createLayer('layerPart3', 'Проверка подключения');
    window.testForm = mountConnectionForm({ container: panel.body, uid: 'browser-part3', engine: window.testEngine, getModel: () => 'gpt-6-astra' });
    await window.testForm.refresh(); window.testUI.openLayer('layerPart3');
    window.drawModels = selected => renderModelPicker({ selected, onSelect: id => { window.selectedModel = id; } });
  });
  const panel = page.locator('#layerPart3');
  await expect(panel.locator('[name=baseUrl]')).toBeEnabled();
  assert.equal(await panel.locator('[name=master]').count(), 0);
  await panel.locator('[name=baseUrl]').fill('https://gateway.test/v1/chat/completions/');
  await panel.locator('[name=apiKey]').fill('synthetic-first');
  await panel.getByRole('button', { name: '+ Добавить ключ', exact: true }).click();
  await panel.locator('[name=apiKey]').nth(1).fill('synthetic-second');
  await panel.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Подключение сохранено на устройстве');
  await expect(panel.locator('[name=baseUrl]')).toHaveValue('https://gateway.test/v1');
  assert.equal(await panel.locator('[name=apiKey]').count(), 2);
  await expect(panel.locator('[name=apiKey]').first()).toHaveValue('');
  assert.equal(await page.evaluate(async () => (await window.testEngine.list()).length), 2);
  page.on('dialog', dialog => dialog.accept());
  await panel.getByRole('button', { name: 'Проверить ключи', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Проверка завершена: 1 из 2 успешны');
  assert.equal(calls, 2);
  await expect(panel.locator('[data-key-status]').first()).toContainText('Нужна проверка');
  await panel.getByRole('button', { name: 'Удалить', exact: true }).first().click();
  await panel.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Подключение сохранено на устройстве');
  assert.equal(await page.evaluate(async () => (await window.testEngine.list()).length), 1);
  await page.evaluate(() => { window.testForm.dispose(); window.testUI.closeLayer('layerPart3', true); window.drawModels('sk-invalid'); window.testUI.openLayer('layerModel'); });
  const rows = page.locator('#layerModel [data-model-id]');
  await expect(rows).toHaveCount(15);
  assert.equal(await page.locator('#paneOther [data-model-id]').count(), 0);
  assert.equal(await rows.filter({ hasText: '1M ctx · vision' }).count(), 15);
  await expect(rows.first()).toHaveAttribute('aria-pressed', 'true');
  await rows.last().click();
  assert.equal(await page.evaluate(() => window.selectedModel), 'gpt-6.2-astra');
  const ids = await rows.evaluateAll(items => items.map(item => item.dataset.modelId));
  assert.equal(new Set(ids).size, 15);
  assert.ok(ids.every(id => !id.startsWith('sk-')));
  await page.evaluate(async () => {
    window.testUI.closeLayer('layerModel', true);
    const { mountSettings } = await import('/js/settings-ui.js');
    const preferences = { model: 'sk-corrupt', theme: 'system' };
    const vault = { uid: 'browser-part3', unlocked: false, async exists() { return false; }, onLock() { return () => {}; } };
    window.testSettings = mountSettings({ ui: window.testUI, vault, engine: window.testEngine, preferences,
      onPreferences: async next => { Object.assign(preferences, next); window.savedPreferences = next; }, onModelsChanged: async () => {} });
    await window.testSettings.open();
  });
  const settings = page.locator('#layerSettings');
  await expect(settings.locator('[data-testid=gateway-form] [name=baseUrl]')).toBeEnabled();
  await expect(settings.locator('select[name=model] option')).toHaveCount(15);
  assert.equal(await settings.locator('input[name=model]').count(), 0);
  await expect(settings.locator('[name=master]')).not.toBeVisible();
  await settings.locator('select[name=model]').selectOption('claude-fable-5.2');
  await settings.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.savedPreferences?.model)).toBe('claude-fable-5.2');
  await page.evaluate(() => window.testSettings.dispose());
  assert.deepEqual(errors, []);
  await page.evaluate(() => { window.testEngine.dispose(); window.testUI.dispose(); });
  console.log('Part 3 Chromium: accessible connection, encrypted save/reload, key checks/status, removal, 15-model picker PASS');
} finally { await browser?.close(); await server.close(); }
