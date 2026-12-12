import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSettings, sanitizeSharedGateway, saveConnection, loadSettings, saveSharedGatewayCache, loadSharedGatewayCache, saveModelsRoutingCache, resetSettings } from '../www/js/store.js';
import { KeyEngine } from '../www/js/key-engine.js';
import { KeyPool, validateKeyEntry } from '../www/js/key-pool.js';
import { keyChatEndpoint } from '../www/js/llm.js';
const payload={model:'gpt-6-sol',messages:[{role:'user',content:'Hello'}],stream:true};
const ok=()=>new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
async function collect(it){const events=[];for await(const event of it)events.push(event);return events;}
const keys=()=>[{id:'a',name:'Tokify',baseUrl:'https://tokify.sale/v1',apiKey:'synthetic-key-a',enabled:true,addedAt:100},{id:'b',name:'OpenRouter',baseUrl:'https://openrouter.ai/api/v1',apiKey:'synthetic-key-b',enabled:true,addedAt:200}];
test('migration: missing per-key URL inherits global URL or Tokify; IDs/tokens/enabled survive',()=>{
 const gateway=sanitizeSharedGateway({baseUrl:'https://legacy.test/v1/',keys:[{id:'keep',label:'Legacy',key:'synthetic-legacy',enabled:false}]});assert.equal(gateway.keys[0].baseUrl,'https://legacy.test/v1');assert.equal(gateway.keys[0].apiKey,'synthetic-legacy');assert.equal(gateway.keys[0].name,'Legacy');assert.equal(gateway.keys[0].id,'keep');assert.equal(gateway.keys[0].enabled,false);assert.equal(gateway.keys[0].addedAt,0);
 const defaults=sanitizeSharedGateway({keys:[{id:'keep',apiKey:'synthetic-token',name:'New shape'}]});assert.equal(defaults.keys[0].baseUrl,'https://tokify.sale/v1');
});
test('canonical per-key shape and legacy aliases round-trip losslessly',()=>{
 const clean=sanitizeSharedGateway({keys:keys()});assert.deepEqual(clean.keys.map(k=>[k.id,k.name,k.baseUrl,k.apiKey,k.addedAt]),keys().map(k=>[k.id,k.name,k.baseUrl,k.apiKey,k.addedAt]));assert.ok(clean.keys.every(k=>k.key===k.apiKey&&k.label===k.name));assert.deepEqual(sanitizeSharedGateway(clean),clean);
 const entry=validateKeyEntry(keys()[1]);assert.equal(entry.key,'synthetic-key-b');assert.equal(keyChatEndpoint(entry),'https://openrouter.ai/api/v1/chat/completions');
});
test('same token on different providers is retained; same token+URL deduplicates',()=>{
 const values=[{id:'a',key:'synthetic-same',baseUrl:'https://one.test/v1'},{id:'b',key:'synthetic-same',baseUrl:'https://two.test/api/v1'},{id:'c',key:'synthetic-same',baseUrl:'https://one.test/v1/'}];assert.equal(sanitizeSettings({keys:values}).keys.length,2);assert.equal(sanitizeSharedGateway({keys:values}).keys.length,2);
});
test('invalid explicit per-key endpoint rejects rather than silently moving token to fallback provider',()=>{
 for(const url of ['http://insecure.test/v1','https://user:pass@provider.test/v1','https://provider.test/v1?secret=token','javascript:alert(1)']){assert.throws(()=>sanitizeSharedGateway({keys:[{id:'bad',apiKey:'synthetic-token',baseUrl:url}]}));assert.throws(()=>validateKeyEntry({id:'bad',apiKey:'synthetic-token',baseUrl:url}));}
});
test('encrypted device and shared cache preserve independent URLs across unrelated updates/reload',async()=>{
 const uid='per-key-cache';await saveConnection(uid,{baseUrl:'https://legacy.test/v1',keys:keys()});assert.deepEqual((await loadSettings(uid)).keys.map(k=>k.baseUrl),keys().map(k=>k.baseUrl));await saveSharedGatewayCache(uid,{keys:keys()});assert.deepEqual((await loadSharedGatewayCache(uid)).keys.map(k=>k.baseUrl),keys().map(k=>k.baseUrl));assert.deepEqual((await loadSettings(uid)).keys.map(k=>k.addedAt),[100,200]);await resetSettings(uid);
});
test('automatic pool rotates URL+Authorization as one unit, body unchanged',async()=>{
 const uid='per-key-rotation';await saveConnection(uid,{keys:keys()});const calls=[];const engine=new KeyEngine(uid,{retryDelays:[0,0],shared:false,fetchImpl:async(url,init)=>{calls.push({url,auth:init.headers.Authorization,body:init.body});return calls.length<=3?new Response('',{status:429}):ok();}});await collect(engine.stream(payload));assert.deepEqual(calls.map(c=>[c.url,c.auth]),[...Array.from({length:3},()=>['https://tokify.sale/v1/chat/completions','Bearer synthetic-key-a']),['https://openrouter.ai/api/v1/chat/completions','Bearer synthetic-key-b']]);assert.equal(calls[0].body,calls[1].body);engine.dispose();await resetSettings(uid);
});
test('assigned key takes its own provider URL and list never exposes key or apiKey',async()=>{
 const uid='per-key-assigned';await saveConnection(uid,{baseUrl:'https://wrong-global.test/v1',keys:keys()});await saveModelsRoutingCache(uid,{models:{'gpt-6-sol':{keyId:'b'}}});const calls=[];const engine=new KeyEngine(uid,{retryDelays:[0,0],shared:false,fetchImpl:async(url,init)=>{calls.push([url,init.headers.Authorization]);return ok();}});await collect(engine.stream(payload));assert.deepEqual(calls,[['https://openrouter.ai/api/v1/chat/completions','Bearer synthetic-key-b']]);for(const entry of await engine.list()){assert.ok(!Object.hasOwn(entry,'key'));assert.ok(!Object.hasOwn(entry,'apiKey'));assert.ok(entry.maskedKey);assert.ok(entry.baseUrl);}engine.dispose();await resetSettings(uid);
});

test('shared runtime block survives name edit but URL edit resets only edited key fingerprint',async()=>{
 const uid='per-key-shared';let gateway={version:1,revision:1,baseUrl:'https://legacy.test/v1',keys:keys()};await saveSharedGatewayCache(uid,gateway);const calls=[];const services={requireActiveUser(){},session(){return{profile:{role:'admin'}};},watchSharedGateway(){return()=>{};},async requireAdmin(){},async readSharedGateway(){return gateway;}};
 const engine=new KeyEngine(uid,{retryDelays:[0,0],shared:true,services,fetchImpl:async(url,init)=>{calls.push(url);return init.headers.Authorization.endsWith('-a')?new Response('',{status:401}):ok();}});await collect(engine.stream(payload));assert.equal((await engine.list())[0].status,'error');gateway={...gateway,revision:2,keys:keys().map(k=>({...k,name:k.id==='a'?'Renamed':k.name}))};await saveSharedGatewayCache(uid,gateway);await collect(engine.stream(payload));assert.equal(calls.length,3);assert.equal(calls.at(-1),'https://openrouter.ai/api/v1/chat/completions');gateway.keys[0].baseUrl='https://new-provider.test/api/v1';await saveSharedGatewayCache(uid,gateway);assert.equal((await engine.list())[0].status,'active');assert.equal((await engine.list())[1].status,'active');engine.dispose();await resetSettings(uid);
});
test('a usage event recorded during final quota sync triggers a follow-up flush automatically',async()=>{
 const {TokenQuotaTracker}=await import('../www/js/key-engine.js');const {createUsage}=await import('../www/js/config.js');const uid='per-key-flush-race';const applied=[];let release,entered;const syncing=new Promise(resolve=>{entered=resolve;});const barrier=new Promise(resolve=>{release=resolve;});let syncs=0;
 const service={requireActiveUser(){},session(){return{profile:{role:'user',plan:'basic'},profileVerified:true};},async readQuota(){return createUsage('basic',1000);},async applyUsageEvent(owner,event){applied.push(event.id);},async syncQuota(){if(++syncs===1){entered();await barrier;}}};
 const tracker=new TokenQuotaTracker(uid,async()=>service,{now:()=>1000});const ticket=await tracker.begin('gpt-6-luna');const first=tracker.flush();await syncing;await tracker.record(ticket,5);release();await first;for(let i=0;i<30&&!applied.includes(ticket.id);i++)await new Promise(resolve=>setTimeout(resolve,10));assert.deepEqual(applied,[ticket.id]);tracker.dispose();await resetSettings(uid);
});
