import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_FAILOVER_KEY,FAILOVER_POOL_VERSION,TARGET_GATEWAY_MODELS,MODELS,getModel,canonicalModelId,isTargetGateway,migrateFailoverPool} from '../www/js/config.js';
import {gatewayModelId,gatewayFetch} from '../www/js/llm.js';
import {saveConnection,loadSettings,ensurePoolFailover,saveSharedGatewayCache,loadSharedGatewayCache,rememberSharedFailoverEdit} from '../www/js/store.js';
import {KeyEngine} from '../www/js/key-engine.js';
import {KeyPool,validateKeyEntry} from '../www/js/key-pool.js';
import {SecretVault,encryptVault} from '../www/js/vault.js';
import {writeVaultEnvelope} from '../www/js/db.js';
const primary={id:'main',name:'Основной ключ',key:'synthetic-ghost-primary',baseUrl:'https://ai.ghostly.su/v1',enabled:true};
const configuredBackup={...DEFAULT_FAILOVER_KEY,key:'synthetic-target',apiKey:'synthetic-target'};
const target='https://api.target-app.shop/v1';
const ok=(usage=31)=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'Ответ'}}],usage:{total_tokens:usage}})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
const payload={model:'opus-5.5',stream:true,messages:[{role:'user',content:[{type:'text',text:'Сравни фото'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,YWJj'}}]}]};
async function collect(it){const out=[];for await(const event of it)out.push(event);return out;}
test('2929 target exact indices are bidirectional, idempotent and do not affect hostile/lookalike URLs',()=>{
 assert.equal(MODELS.length,36);assert.ok(getModel('grok-code-1'));assert.equal(Object.keys(TARGET_GATEWAY_MODELS).length,36);
 for(const [id,wire]of Object.entries(TARGET_GATEWAY_MODELS)){
  assert.ok(getModel(id),id);assert.equal(gatewayModelId(id,target),wire);assert.equal(getModel(wire).id,id);assert.equal(gatewayModelId(wire,target),wire);assert.equal(gatewayModelId(wire,'https://ai.ghostly.su/v1'),gatewayModelId(id,'https://ai.ghostly.su/v1'));
 }
 assert.equal(gatewayModelId('opus-5.5',target),'claude-opus-5-5');assert.equal(gatewayModelId('opus-5.5'),'opus-5.5');assert.equal(gatewayModelId('gemini-carbon',target),'gemini-4-carbon');assert.equal(gatewayModelId('gemini-carbon'),'gemini-carbon');
 assert.equal(gatewayModelId('vendor/custom.2',target),'vendor/custom-2');assert.equal(isTargetGateway('https://api.target-app.shop.evil.test/v1'),false);assert.equal(isTargetGateway('not a URL'),false);assert.equal(gatewayModelId('opus-5.5','https://evil.test/target-app.shop'),'opus-5.5');
});
test('2929 encrypted settings migration is atomic, preserves main, and never resurrects deleted or modified backup',async()=>{
 const uid='migration2929';await saveConnection(uid,{keys:[primary,configuredBackup],baseUrl:primary.baseUrl});const before=(await loadSettings(uid)).keys[0];await Promise.all([ensurePoolFailover(uid),ensurePoolFailover(uid)]);let state=await loadSettings(uid);assert.deepEqual(state.keys[0],before);assert.equal(state.keys.length,2);assert.equal(state.keys[1].role,'failover');assert.equal(state.poolMigration2929.device,2929);
 await saveConnection(uid,{keys:[{...state.keys[0]},{...state.keys[1],key:'synthetic-edited',apiKey:'synthetic-edited',enabled:false,baseUrl:'https://edited.test/v1'}]});await ensurePoolFailover(uid);state=await loadSettings(uid);assert.equal(state.keys[1].key,'synthetic-edited');assert.equal(state.keys[1].enabled,false);
 await saveConnection(uid,{keys:[state.keys[0]]});await ensurePoolFailover(uid);assert.equal((await loadSettings(uid)).keys.length,1);
 const existing=migrateFailoverPool([primary,{id:'custom-target',key:'synthetic-existing',baseUrl:target,enabled:false}]);assert.equal(existing.added,false);assert.equal(existing.version,2929);assert.equal(existing.keys[1].key,'synthetic-existing');
 assert.equal(migrateFailoverPool([{...primary,baseUrl:'https://other.test/v1'}]).added,false);
});
test('3737 backup is explicitly configured locally; no embedded credential or silent provisioning',async()=>{
 assert.equal(DEFAULT_FAILOVER_KEY.key,'');assert.equal(migrateFailoverPool([primary]).added,false);
 const uid='shared3737',gateway={version:1,baseUrl:primary.baseUrl,keys:[primary,configuredBackup],revision:1};
 await saveSharedGatewayCache(uid,gateway);await ensurePoolFailover(uid,true);assert.equal((await loadSharedGatewayCache(uid)).keys.length,2);
 await saveSharedGatewayCache(uid,{...gateway,keys:[primary],revision:2});assert.equal((await loadSharedGatewayCache(uid)).keys.length,1);
});
test('2929 SecretVault migrates encrypted legacy pool once and retains deletion after relock',async()=>{
 const uid='vault2929',password='synthetic-test-password-2929';const legacy={version:1,keys:[primary,configuredBackup],githubToken:'synthetic-github'};await writeVaultEnvelope(uid,await encryptVault(uid,legacy,password),{expectedCiphertext:null});const vault=new SecretVault(uid);await vault.unlock(password);assert.deepEqual(vault.read().keys[0],primary);assert.equal(vault.read().keys.length,2);assert.equal(vault.read().poolMigration2929,2929);await vault.update(data=>{data.keys=data.keys.filter(x=>x.id!==DEFAULT_FAILOVER_KEY.id);});vault.lock();await vault.unlock(password);assert.equal(vault.read().keys.length,1);assert.equal(vault.read().githubToken,'synthetic-github');vault.lock();
});
test('2929 KeyEngine auto-migration and bound failover map IDs per selected base and bill only the answering key',async()=>{
 const uid='engine2929';await saveConnection(uid,{baseUrl:primary.baseUrl,keys:[primary,configuredBackup]});const calls=[];const engine=new KeyEngine(uid,{shared:false,retryDelays:[0,0],fetchImpl:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return url.startsWith(target)?ok():new Response('',{status:429});}});
 await collect(engine.stream(payload));assert.equal(calls.length,4);assert.equal(calls[0].body.model,'opus-5.5');assert.equal(calls[3].body.model,'claude-opus-5-5');assert.deepEqual(calls[0].body.messages,calls[3].body.messages);assert.equal(payload.model,'opus-5.5');const entries=await engine.list();assert.equal(entries[0].metrics.totalTokens,0);assert.equal(entries[0].metrics.remainingTokens,1021028687);assert.equal(entries[1].metrics.totalTokens,31);assert.equal(entries[1].metrics.balanceVersion,undefined);await engine.remove(DEFAULT_FAILOVER_KEY.id);assert.equal((await engine.list()).length,1);engine.dispose();
});
test('2929 pool handles 502/network, honors failover enablement and binding, no rotation after partial output',async()=>{
 for(const status of [502,0]){
  let data={keys:[primary,{...DEFAULT_FAILOVER_KEY,key:'synthetic-target',apiKey:'synthetic-target'},{id:'unrelated',key:'synthetic-unrelated',baseUrl:'https://unrelated.test/v1'}].map(validateKeyEntry)};const calls=[];const pool=new KeyPool({uid:'pool2929-'+status,unlocked:true,read:()=>structuredClone(data),update:async fn=>fn(data),onLock:()=>()=>{}},{authorize:()=>{},retryDelays:[0,0],fetchImpl:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});if(url.startsWith(target))return ok();if(!status)throw new TypeError('network');return new Response('',{status});}});
  await collect(pool.stream(payload,{keyId:'main'}));assert.equal(calls.at(-1).body.model,'claude-opus-5-5');assert.ok(calls.every(x=>!x.url.includes('unrelated')));assert.ok(calls.every(x=>JSON.stringify(x.body.messages)===JSON.stringify(payload.messages)));pool.dispose();
 }
 let calls=0;const keys=[primary,{...DEFAULT_FAILOVER_KEY,key:'synthetic-target',apiKey:'synthetic-target'}].map(validateKeyEntry),data={keys};const pool=new KeyPool({uid:'partial2929',unlocked:true,read:()=>structuredClone(data),update:async fn=>fn(data),onLock:()=>()=>{}},{authorize:()=>{},retryDelays:[0,0],fetchImpl:async()=>{calls++;return new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: {broken}\n\n',{headers:{'Content-Type':'text/event-stream'}});}});await assert.rejects(collect(pool.stream(payload)));assert.equal(calls,1);pool.dispose();
});
test('2929 browser gateway transport uses URL-aware mapping even without KeyPool',async()=>{
 const old=globalThis.fetch,win=globalThis.window;globalThis.window={Capacitor:{isNativePlatform:()=>false}};const models=[];globalThis.fetch=async(url,init)=>{models.push(JSON.parse(init.body).model);return ok();};try{await gatewayFetch(target+'/chat/completions',{method:'POST',headers:{},body:JSON.stringify(payload),transportMode:'chat-hybrid'});await gatewayFetch(primary.baseUrl+'/chat/completions',{method:'POST',headers:{},body:JSON.stringify(payload),transportMode:'chat-hybrid'});assert.deepEqual(models,['claude-opus-5-5','opus-5.5']);}finally{globalThis.fetch=old;globalThis.window=win;}
});

test('2929 failover stays last even when reordered; disabled or auth-blocked reserves are not used',async()=>{
 for(const variant of ['reordered','disabled','error']){
  const backup=validateKeyEntry({...DEFAULT_FAILOVER_KEY,key:'synthetic-reserve',apiKey:'synthetic-reserve',enabled:variant!=='disabled',status:variant==='error'?'error':'active'});
  const main=validateKeyEntry({...primary,status:variant==='reordered'?'active':'error'}),data={keys:[backup,main]},calls=[];
  const pool=new KeyPool({uid:'eligibility2929-'+variant,unlocked:true,read:()=>structuredClone(data),update:async fn=>fn(data),onLock:()=>()=>{}},{authorize:()=>{},retryDelays:[0,0],fetchImpl:async(url)=>{calls.push(url);return ok();}});
  if(variant==='reordered'){await collect(pool.stream(payload));assert.equal(calls.length,1);assert.ok(calls[0].startsWith(primary.baseUrl));}else{await assert.rejects(collect(pool.stream(payload)));assert.equal(calls.length,0);}pool.dispose();
 }
});
