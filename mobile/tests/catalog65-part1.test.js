import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDB } from 'idb';
import { getPlan as getPlanForTest, MODELS, MODEL_FAMILIES, PLANS, DEFAULT_MODELS_ROUTING, SETTINGS_VERSION, createDefaultModelsRouting, sanitizeModelsRouting, createCustomModel, getModelCatalog, getModel, getModelRouting, getModelKeyId, getEnabledModels, getMainModels, getOtherModels, filterModels, isModelAvailable, isModelEnabled, modelMultiplier, normalizeModel, defaultModelForPlan, isOwnerAdminEmail, isValidAdminCode, createUsage } from '../www/js/config.js';
import { saveModelsRoutingCache, loadModelsRoutingCache, clearModelsRoutingCache, saveConnection, loadSettings, saveUsageCache, resetSettings, updateSettings } from '../www/js/store.js';
const expected = readFileSync(new URL('./fixtures/catalogue-36.tsv', import.meta.url), 'utf8').trim().split('\n').map(line => { const [id, name, family, minPlan, multiplier] = line.split('\t'); return { id, name, family, minPlan, multiplier: Number(multiplier) }; });
test('all 36 exact user-listed IDs/names/families/tiers/weights are present in order', () => {
 assert.equal(expected.length, 36); assert.deepEqual(MODELS.map(({ id, name, family, minPlan, multiplier }) => ({ id, name, family, minPlan, multiplier })), expected);
 assert.equal(new Set(MODELS.map(model => model.id)).size, 36);
 assert.deepEqual(MODEL_FAMILIES.map(family => MODELS.filter(model => model.family === family).length), [7, 7, 7, 2, 4, 3, 4, 2]);
 assert.ok(MODELS.every(model => typeof model.desc === 'string' && model.desc && model.meta === '1M ctx · vision' && model.requiredPlan === model.minPlan && model.vision && model.context === 1000000));
 assert.equal(getModel('gpt-6-reasoning-pro'), null); assert.equal(getModel('opus-5-thinking'), null);
});
test('3333 updated: tier inheritance expands entitlements but preserves exact quotas and tier-specific multipliers', async()=>{
 assert.deepEqual(['none','lite','basic','plus','pro','ultra','max'].map(id=>[getPlanForTest(id).windowMs/3600000,getPlanForTest(id).windowTokens]),[[24,100000],[12,500000],[5,3000000],[5,15000000],[3.5,50000000],[2,500000000],[2,Infinity]]);assert.equal(modelMultiplier('opus-5','basic'),2);assert.equal(modelMultiplier('fable-5.2','pro'),2);assert.equal(modelMultiplier('sonnet-5.5','none'),2);assert.equal(isModelAvailable('gemini-4-hydrogen','none'),true);assert.equal(isModelAvailable('fable-5.1','pro'),false);
});
test('defaults have no keys/secrets, every model enabled and auto-routed, immutable template is isolated', () => {
 const first = createDefaultModelsRouting(), second = createDefaultModelsRouting();
 assert.equal(Object.keys(first.models).length, 36); assert.deepEqual(first.customModels, []); assert.equal(first.updatedAt, 0);
 assert.ok(Object.values(first.models).every(row => row.enabled === true && row.keyId === 'auto'));
 first.models['gemini-4-neon'].enabled = false; assert.equal(second.models['gemini-4-neon'].enabled, true); assert.equal(DEFAULT_MODELS_ROUTING.models['gemini-4-neon'].enabled, true);
 assert.ok(Object.isFrozen(DEFAULT_MODELS_ROUTING.models['gemini-4-neon']));
});
test('sparse routing fills defaults without changing explicit disabled state or key assignment', () => {
 const value = sanitizeModelsRouting({ models: { 'gemini-4-neon': { enabled: false, keyId: 'key_173' } }, updatedAt: 55 });
 assert.equal(Object.keys(value.models).length, 36); assert.deepEqual(value.models['gemini-4-neon'], { enabled: false, keyId: 'key_173' });
 assert.equal(isModelEnabled('gemini-4-neon', value), false); assert.equal(getModelKeyId('gemini-4-neon', value), 'key_173'); assert.equal(value.updatedAt, 55);
 assert.deepEqual(getModelRouting('missing-model', value), { enabled: false, keyId: 'auto' });
 assert.deepEqual(sanitizeModelsRouting(value), value);
});
test('disabling recommendations uses enabled tier-eligible replacements and never resurrects all-off models', () => {
 const routing = createDefaultModelsRouting(); for (const id of PLANS.basic.mainModels) routing.models[id].enabled = false;
 const main = getMainModels('basic', routing); assert.equal(main.length, 4); assert.ok(main.every(model => isModelAvailable(model.id,'basic',routing) && !PLANS.basic.mainModels.includes(model.id)));
 assert.ok(getOtherModels('basic', routing).every(model => !PLANS.basic.mainModels.includes(model.id)));
 assert.equal(normalizeModel('opus-4.8', 'basic', routing), main[0].id);
 for (const row of Object.values(routing.models)) row.enabled = false;
 assert.deepEqual(getMainModels('pro', routing), []); assert.deepEqual(getOtherModels('pro', routing), []); assert.equal(defaultModelForPlan('pro', routing), null); assert.equal(normalizeModel('fable-5.2','pro',routing), null);
});
test('custom models default safely to Pro, do not overwrite built-ins, and inherit enabled/key policy', () => {
 const custom = createCustomModel({ id: 'vendor/new-model', name: ' New Model ' }); assert.equal(custom.minPlan, 'pro'); assert.equal(custom.multiplier, 1); assert.equal(custom.name, 'New Model');
 const routing = sanitizeModelsRouting({ customModels: [custom], models: { 'vendor/new-model': { enabled: true, keyId: 'key_2' } } });
 assert.equal(getModelCatalog(routing).length, 37); assert.equal(getModel('vendor/new-model',routing).context, 1000000); assert.equal(getModelKeyId('vendor/new-model',routing), 'key_2');
 assert.equal(isModelAvailable(custom.id,'basic',routing), false); assert.equal(isModelAvailable(custom.id,'pro',routing), true);
 assert.equal(MODELS.length, 36); assert.throws(() => createCustomModel({ id: MODELS[0].id, name: 'Duplicate' }));
});
test('custom multiplier is applied only below Pro and never grants an unavailable tier', () => {
 const routing = sanitizeModelsRouting({ customModels: [{ id:'claude-local', name:'Local', minPlan:'lite', multiplier:2 }] });
 assert.equal(isModelAvailable('claude-local','none',routing), false); assert.equal(modelMultiplier('claude-local','lite',routing), 2); assert.equal(modelMultiplier('claude-local','ultra',routing), 1);
});
test('family and text filters combine with tier locks and enabled state', () => {
 const routing = createDefaultModelsRouting(); routing.models['gemini-4-neon'].enabled = false;
 assert.equal(filterModels({ family:'gemini', routing }).length, 6); assert.equal(filterModels({ family:'gemini', routing, enabledOnly:false }).length, 7);
 const found = filterModels({ family:'gpt', query:'6.2 Astra', planId:'lite' }); assert.equal(found.length, 1); assert.equal(found[0].locked, true);
 assert.equal(filterModels({ family:'gpt', query:'6.2 Astra', planId:'lite', includeLocked:false }).length, 0);
 assert.equal(filterModels({ family:'claude', query:'FABLE' }).length, 2); assert.throws(() => filterModels({ family:'unknown' }));
});
test('malformed routing and secret-bearing fields are rejected, not interpreted as permissive defaults', () => {
 for (const bad of [null, [], { models:null }, { models:[] }, { customModels:null }, { updatedAt:-1 }, { updatedAt:0.5 }, { apiKey:'synthetic' }, { models:{ 'gemini-4-neon':{ enabled:'false' } } }, { models:{ 'gemini-4-neon':{ keyId:'invalid/id' } } }, { models:{ 'gemini-4-neon':{ key:'synthetic' } } }, { models:{ 'not-in-catalog':{ enabled:true } } }]) assert.throws(() => sanitizeModelsRouting(bad));
 assert.throws(() => sanitizeModelsRouting(JSON.parse('{"models":{"__proto__":{"enabled":true}}}')));
 for (const bad of [{ id:'__proto__',name:'Bad' }, { id:'constructor',name:'Bad' }, { id:'sk-secret',name:'Bad' }, { id:'new',name:'' }, { id:'new',name:'New',family:'other' }, { id:'new',name:'New',minPlan:'invalid' }, { id:'new',name:'New',multiplier:3 }, { id:'new',name:'New',key:'secret' }]) assert.throws(() => createCustomModel(bad));
});
test('bounded custom catalogue rejects duplicate IDs, oversized lists and unsafe timestamps', () => {
 const model = { id:'custom-one',name:'One' }; assert.throws(() => sanitizeModelsRouting({ customModels:[model,model] }));
 assert.throws(() => sanitizeModelsRouting({ customModels:Array.from({ length:129 },(_,index)=>({ id:'custom-'+index,name:'Custom' })) }));
 assert.throws(() => sanitizeModelsRouting({ updatedAt:Number.MAX_SAFE_INTEGER+1 }));
});
test('encrypted per-UID routing cache preserves connection, service settings and usage across updates', async () => {
 const uid = 'catalog65-cache', other = 'catalog65-other', usage = createUsage('basic',1000); usage.windowUsed = 25;
 await saveConnection(uid,{ keys:['synthetic-personal-key'] }); await saveUsageCache(uid,usage);
 await updateSettings(uid,{ services:{ searchKey:'synthetic-search-key' } });
 const value = { models:{ 'gemini-4-neon':{ enabled:false,keyId:'private-key-id' } }, updatedAt:42 };
 await saveModelsRoutingCache(uid,value); assert.equal((await loadModelsRoutingCache(uid)).models['gemini-4-neon'].enabled,false);
 const state = await loadSettings(uid); assert.equal(state.keys[0].key,'synthetic-personal-key'); assert.equal(state.usage.windowUsed,25); assert.equal(state.services.searchKey,'synthetic-search-key');
 assert.equal(await loadModelsRoutingCache(other),null); assert.equal(Object.keys((await loadModelsRoutingCache(other,{ defaults:true })).models).length,36);
 const db = await openDB('fed-ai-gateway-settings',2), row = await db.get('settings',uid); assert.equal(row.version,SETTINGS_VERSION); assert.ok(!new TextDecoder().decode(row.ciphertext).includes('private-key-id')); db.close();
 const returned = await loadModelsRoutingCache(uid); returned.models['gemini-4-neon'].enabled=true; assert.equal((await loadModelsRoutingCache(uid)).models['gemini-4-neon'].enabled,false);
 await assert.rejects(saveModelsRoutingCache(uid,{ models:{ 'gemini-4-neon':{ enabled:'bad' } } })); assert.equal((await loadModelsRoutingCache(uid)).updatedAt,42);
 await clearModelsRoutingCache(uid); assert.equal(await loadModelsRoutingCache(uid),null); assert.equal((await loadSettings(uid)).keys.length,1);
 await resetSettings(uid); await resetSettings(other);
});
test('legacy encrypted settings without routing keep version/AAD and default to no routing cache', async () => {
 const uid='catalog65-legacy'; await saveConnection(uid,{ keys:['synthetic-legacy'] }); assert.equal(await loadModelsRoutingCache(uid),null); assert.equal(SETTINGS_VERSION,1); await resetSettings(uid);
 assert.equal(isOwnerAdminEmail('washy20011@gmail.com'),true); assert.equal(isValidAdminCode(' WA '),true);
});
