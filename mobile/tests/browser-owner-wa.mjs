import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, getDoc, deleteDoc } from 'firebase/firestore';
import assert from 'node:assert/strict';
process.env.VITE_USE_EMULATORS = 'true';
const server = await createServer({ configFile: false, root: new URL('../www', import.meta.url).pathname, logLevel: 'error', server: { host: '0.0.0.0', port: 5192, strictPort: true }, plugins: [{ name: 'owner-wa-emulators', transformIndexHtml(html) { return html.replace("connect-src 'self' https:", "connect-src 'self' https: http://127.0.0.1:9099 http://127.0.0.1:8082 ws://127.0.0.1:5192"); } }] });
let browser, env, page;
async function privileged(operation) { let result; await env.withSecurityRulesDisabled(async context => { result = await operation(context.firestore()); }); return result; }
async function register(page, email, name) {
 await page.goto('http://127.0.0.1:5192'); await page.locator('#auth').waitFor({ state: 'visible' });
 await page.locator('#tabRegister').click(); await page.locator('#aName').fill(name); await page.locator('#aEmail').fill(email);
 await page.locator('#aPassword').fill('Test-' + crypto.randomUUID()); await page.locator('#authSubmit').click();
 await expect(page.locator('#input')).toBeVisible(); await expect(page.locator('#sideName')).toHaveText(name);
 return page.evaluate(async () => (await import('/js/firebase.js')).session().user.uid);
}
async function verifyAdmin(page, uid) {
 await expect.poll(async () => { const p = await privileged(async db => (await getDoc(doc(db, 'users', uid))).data()); return p?.role === 'admin' && p.plan === 'pro' && p.fileLimitBytes === 1073741824 && p.disabled === false; }).toBe(true);
 await page.waitForFunction(async uid => {
  const api = await import('/js/firebase.js'); const snapshot = api.session();
  return snapshot.user?.uid === uid && snapshot.profileVerified && snapshot.profile?.role === 'admin' && snapshot.profile?.plan === 'pro' && snapshot.profile?.fileLimitBytes === 1073741824 && !snapshot.profile?.disabled;
 }, uid);
 const profile = await privileged(async db => (await getDoc(doc(db, 'users', uid))).data());
 assert.equal(profile.role, 'admin'); assert.equal(profile.plan, 'pro'); assert.equal(profile.fileLimitBytes, 1073741824); assert.equal(profile.disabled, false);
 const snapshot = await page.evaluate(() => JSON.parse(localStorage.getItem('fed-ai-session-snapshot-v1')));
 assert.equal(snapshot.role, 'admin'); assert.equal(snapshot.plan, 'pro'); assert.equal(Object.hasOwn(snapshot, 'adminCode'), false);
 await expect(page.locator('#sideAdmin')).not.toHaveClass(/hidden/); await expect(page.locator('#sideAdminCode')).toHaveClass(/hidden/); await expect(page.locator('#settingsAdminCode')).toHaveClass(/hidden/);
 await page.waitForFunction(async () => { try { return (await (await import('/js/firebase.js')).trustedUploadPolicy()).limit === 1073741824; } catch { return false; } });
 const policy = await page.evaluate(async () => (await import('/js/firebase.js')).trustedUploadPolicy()); assert.deepEqual(policy, { role: 'admin', limit: 1073741824 });
}
try {
 const reset = await fetch('http://127.0.0.1:9099/emulator/v1/projects/fed-ai-local-rules-test/accounts', { method: 'DELETE' }); if (!reset.ok) throw new Error('Cannot reset local Auth emulator');
 await server.listen(); browser = await chromium.launch({ headless: true });
 env = await initializeTestEnvironment({ projectId: 'fed-ai-local-rules-test', firestore: { host: '127.0.0.1', port: 8082 } });
 await privileged(db => setDoc(doc(db, 'systemConfig/models_routing'), { models: {}, customModels: [], updatedAt: 0 }));
 await privileged(db => setDoc(doc(db, 'systemConfig/api_gateway'), { version: 1, revision: Date.now(), updatedAt: Date.now(), updatedBy: 'emulator-seed', baseUrl: 'https://owner-wa.test/v1', keys: [{ id: 'one', key: 'synthetic-test-key', enabled: true }] }));
 const errors = []; page = await browser.newPage({ viewport: { width: 390, height: 844 } }); page.on('pageerror', error => errors.push(error.message));
 const uid = await register(page, 'wa-' + crypto.randomUUID() + '@example.test', 'Code User');
 await expect(page.locator('#sideAdminCode')).not.toHaveClass(/hidden/); await expect(page.locator('#sideAdmin')).toHaveClass(/hidden/);
 await page.locator('#btnMenu').click(); await page.getByRole('button', { name: 'Настройки · API-ключи', exact: true }).click();
 await page.locator('#settingsAdminCode').click(); await page.locator('#layerAdminCode [name=adminCode]').fill('wrong'); await page.locator('#layerAdminCode button[type=submit]').click();
 await expect(page.locator('#layerAdminCode [role=status]')).toHaveText('Неверный код админа');
 assert.equal((await privileged(async db => (await getDoc(doc(db, 'users', uid))).data())).role, 'user');
 await page.locator('#layerAdminCode [name=adminCode]').fill(' WA '); await page.locator('#layerAdminCode button[type=submit]').click();
 await expect(page.locator('#admin')).toHaveClass(/open/); await verifyAdmin(page, uid);
 assert.equal((await privileged(async db => (await getDoc(doc(db, 'users', uid))).data())).adminCode, 'WA');
 const gateway = page.locator('#paneAdmin [data-testid=gateway-form]'); await expect(gateway.locator('[name=baseUrl]')).toHaveValue('https://owner-wa.test/v1');
 await gateway.locator('[name=baseUrl]').fill('https://owner-wa.test/v2'); await gateway.getByRole('button', { name: 'Сохранить', exact: true }).click(); await expect(gateway.getByRole('status')).toContainText('Общий шлюз опубликован');
 assert.equal((await privileged(async db => (await getDoc(doc(db, 'systemConfig/api_gateway'))).data())).keys[0].baseUrl, 'https://owner-wa.test/v2');
 await page.locator('#adminClose').click(); await page.locator('#btnModel').click(); await expect(page.locator('#layerModel [data-model-id]')).toHaveCount(65); await expect(page.locator('#layerModel [data-model-id][aria-disabled=true]')).toHaveCount(0); await page.locator('#layerModel .sheet-x').click();
 await page.reload(); await expect(page.locator('#input')).toBeVisible(); await verifyAdmin(page, uid);
 await page.locator('#btnMenu').click(); await page.getByRole('button', { name: 'Админ-панель', exact: true }).click(); await expect(page.locator('#admin')).toHaveClass(/open/); assert.equal(await page.locator('#layerAdminCode').count(), 0); await page.locator('#adminClose').click();
 // The explicitly requested WA branch can reactivate even a disabled own profile.
 await privileged(db => updateDoc(doc(db, 'users', uid), { disabled: true })); await expect(page.locator('#auth')).toBeVisible();
 await page.locator('#adminTokenToggle').click(); await page.locator('#layerAdminCode [name=adminCode]').fill('WA'); await page.locator('#layerAdminCode button[type=submit]').click(); await expect(page.locator('#admin')).toHaveClass(/open/); await verifyAdmin(page, uid); await page.close();
 // A real emulator Auth user for the owner: password is generated for this test only.
 page = await browser.newPage({ viewport: { width: 390, height: 844 } }); page.on('pageerror', error => errors.push(error.message));
 const ownerUid = await register(page, 'washy20011@gmail.com', 'Owner'); await verifyAdmin(page, ownerUid);
 assert.equal(await page.evaluate(async () => (await import('/js/firebase.js')).initializeFirebase().auth.currentUser.emailVerified), false);
 await privileged(db => updateDoc(doc(db, 'users', ownerUid), { role: 'user', plan: 'basic', fileLimitBytes: 26214400, disabled: false }));
 await verifyAdmin(page, ownerUid);
 // Existing owner without a profile is repaired on reload without any WA input.
 await privileged(db => deleteDoc(doc(db, 'users', ownerUid))); await page.reload(); await expect(page.locator('#input')).toBeVisible(); await verifyAdmin(page, ownerUid);
 await page.locator('#btnMenu').click(); await page.locator('#sideAdmin').click(); await expect(page.locator('#admin')).toHaveClass(/open/);
 const ownerGateway = page.locator('#paneAdmin [data-testid=gateway-form]'); await expect(ownerGateway.locator('[name=apiKey]')).toHaveCount(1);
 assert.deepEqual(errors, []);
 console.log('PASS Chromium/Auth/Firestore: wrong code denied; trimmed WA activates real profile/admin panel; Pro/65 models/1GiB; shared gateway publication; cache and reload without code; disabled-profile WA repair; automatic unverified-email owner registration/promotion/missing-profile repair.');
} catch (error) { console.log('UI DEBUG', await page?.locator('body').innerText()); throw error; }
finally { await browser?.close(); await env?.cleanup(); await server.close(); delete process.env.VITE_USE_EMULATORS; }
