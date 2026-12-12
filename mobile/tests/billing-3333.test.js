import './fixtures/canvas-unit-stub.js';
import 'fake-indexeddb/auto';
import test from 'node:test';import assert from 'node:assert/strict';
import {MODELS,PACKAGE_IDS,getPlan,getModel,isModelAvailable,modelMultiplier,normalizePlan,createUsage,quotaStatus,resetExpiredUsage,createCustomModel,sanitizeModelsRouting} from '../www/js/config.js';
import {calculateUserCharge,classifyTask,userChargeInput} from '../www/js/token-metrics.js';
import {validateUserCharge,TokenQuotaTracker} from '../www/js/quota-tracker.js';
import {createMeteredPool,buildChatPayload} from '../www/js/llm.js';
import {getRecord,putRecord} from '../www/js/db.js';
import {recordChatTokenUsage} from '../www/js/store.js';
const collect=async s=>{for await(const e of s)void e;};
test('3333 seven exact packages, free alias, finite rolling reset periods and genuine Max infinity',()=>{
 assert.deepEqual(PACKAGE_IDS,['none','lite','basic','plus','pro','ultra','max']);assert.equal(normalizePlan('free'),'none');
 const expected=[[0,24,100000,500000],[50,12,500000,5000000],[200,5,3000000,30000000],[800,5,15000000,250000000],[2500,3.5,50000000,1000000000],[10000,2,500000000,10000000000],[25000,2,Infinity,Infinity]];
 PACKAGE_IDS.forEach((id,i)=>{const p=getPlan(id);assert.deepEqual([p.priceRub,p.windowMs/3600000,p.windowTokens,p.weekTokens],expected[i]);const u=createUsage(id,1000);u.windowUsed=123;u.weekUsed=456;const changed=resetExpiredUsage(u,id,u.windowResetAt);assert.equal(changed.windowUsed,0);assert.equal(changed.weekUsed,456);assert.equal(quotaStatus(u,id,1000).blocked,false);});
 assert.equal(quotaStatus(createUsage('max',0),'max',0).unlimited,true);
});
test('3333 all catalog entries classified and access / multipliers implement package matrix',()=>{
 for(const m of MODELS){assert.ok(['light','medium','heavy'].includes(m.tierClass));assert.equal(isModelAvailable(m.id,'none'),m.tierClass==='light');assert.equal(isModelAvailable(m.id,'lite'),m.tierClass==='light');assert.equal(isModelAvailable(m.id,'plus'),m.tierClass!=='heavy');assert.ok(isModelAvailable(m.id,'ultra'));assert.ok(isModelAvailable(m.id,'max'));assert.equal(modelMultiplier(m.id,'ultra'),1);}
 for(const id of ['gpt-6-luna','gpt-6-luna','haiku-5.5','sonnet-5.5','gemini-4-hydrogen','qwen-3.7-flash','glm-5.3-flash','grok-4.6','kimi-k2.7','kimi-k3'])assert.equal(getModel(id).tierClass,'light');
 for(const id of ['opus-5','qwen-3.8-max','glm-5.4','kimi-k3.1-pro','deepseek-v4.1','grok-4.7']){assert.ok(isModelAvailable(id,'basic'));assert.equal(modelMultiplier(id,'basic'),2);}
 assert.equal(isModelAvailable('opus-5.5','basic'),false);assert.equal(isModelAvailable('gpt-6.2-sol','basic'),false);
 for(const id of ['gpt-6-astra','gpt-6.2-astra','fable-5.2','gemini-carbon']){assert.ok(isModelAvailable(id,'pro'));assert.equal(modelMultiplier(id,'pro'),2);}
 for(const id of ['fable-5.1','gemini-4-argon']){assert.equal(isModelAvailable(id,'pro'),false);assert.ok(isModelAvailable(id,'ultra'));}
 assert.equal(modelMultiplier('sonnet-5.5','none'),2);assert.equal(modelMultiplier('gemini-4-hydrogen','none'),2);assert.equal(modelMultiplier('sonnet-5.5','lite'),1);
});
test('3333 every simple/reasoning range endpoints are deterministic; photo term is exactly 15000 before multiplier',()=>{
 for(const tierClass of ['light','medium','heavy'])for(const effort of ['none','high']){const a=calculateUserCharge({tierClass,text:'Привет',effort}),b=calculateUserCharge({tierClass,text:'Привет',effort,output:'a'.repeat(12000)});assert.equal(validateUserCharge(a),a.userChargedTokens);assert.ok(b.taskTokens>a.taskTokens);assert.deepEqual(calculateUserCharge({tierClass,text:'Привет',effort}),a);const photos=calculateUserCharge({tierClass,text:'Реши',effort,photoCount:3,planMultiplier:2});assert.equal(photos.photoTokens,45000);assert.equal(photos.userChargedTokens,(45000+photos.taskTokens)*2);assert.equal(validateUserCharge(photos),photos.userChargedTokens);}
 assert.equal(classifyTask({text:'Привет'}),'simple');for(const text of ['Реши пример','Докажи теорему','Подумай','Проанализируй'])assert.equal(classifyTask({text}),'reasoning');assert.equal(classifyTask({text:'Привет',thinking:true}),'reasoning');assert.equal(classifyTask({text:'Привет',attachments:1}),'reasoning');assert.equal(classifyTask({text:'a'.repeat(91)}),'reasoning');
});
test('3333 coding is uncapped and triggered by Studio, repo, coding prompt and long code output',()=>{
 for(const arg of [{mode:'code'},{mode:'studio'},{text:'Напиши код'},{text:'работа с репозиторием'},{output:'```js\n'+'a'.repeat(2501)+'\n```'}])assert.equal(calculateUserCharge(arg).taskLevel,'coding');assert.equal(calculateUserCharge({mode:'code'}).taskTokens,50000);assert.ok(calculateUserCharge({mode:'code',output:'x'.repeat(30000),contextChars:1000}).taskTokens>250000);
});
test('3333 current photos only, never Base64 or historical images in user pricing',()=>{
 const payload=n=>({messages:[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/jpeg;base64,AAAA'}}]},{role:'assistant',content:'old'},{role:'user',content:[{type:'text',text:'Реши'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+'A'.repeat(n)}}]}]});
 const a=userChargeInput(payload(4)),b=userChargeInput(payload(240000));assert.equal(a.photoCount,1);assert.deepEqual(a,b);assert.deepEqual(calculateUserCharge(a),calculateUserCharge(b));
});
function fixture(uid,plan='plus'){const profile={plan,role:'user'},services=async()=>({requireActiveUser(){},session:()=>({profile,profileVerified:true}),readQuota:async()=>createUsage(plan,1000),submitUsageEvent:async()=>{throw Error('offline');}});return {quota:new TokenQuotaTracker(uid,services,{now:()=>1000}),profile};}
test('3333 durable tracker records custom amount once, keeps raw amount separate, rejects forged amounts, replays after restart',async()=>{
 const uid='v3-durable',{quota}=fixture(uid),ticket=await quota.begin('gpt-6-sol'),charge=calculateUserCharge({tierClass:'medium',effort:'high',text:'Реши',photoCount:2,output:'answer'});await quota.record(ticket,300020,{prompt_tokens:300000,completion_tokens:20},charge);await quota.record(ticket,300020,{},charge);const queue=await getRecord(uid,'settings','quotaOutbox');assert.equal(queue.events.length,1);assert.equal(queue.events[0].tokens,charge.userChargedTokens);await assert.rejects(quota.record({...ticket,id:'forged'},1,{}, {...charge,userChargedTokens:1}));const next=fixture(uid).quota;assert.equal((await next.status()).usage.windowUsed,charge.userChargedTokens);next.dispose();quota.dispose();
});
test('3333 metered request preserves 300020 raw API tokens, persists v3 user bill and chat display, one logical retry bill',async()=>{
 let summary,durable,physical;const {quota}=fixture('v3-meter');const pool=createMeteredPool({quota,async *stream(p,o){await o.beforeAttempt();await o.beforeAttempt();yield{type:'thinking',text:'r'};yield{type:'text',text:'Answer'};physical=300020;yield{type:'usage',usage:{total_tokens:physical,prompt_tokens:300000,completion_tokens:20}};}},{getEffort:()=> 'none',persistCharge:async row=>durable=row,onAccounting:row=>summary=row});await collect(pool.stream({model:'gpt-6-sol',stream:true,max_tokens:100,messages:[{role:'user',content:[{type:'text',text:'Реши'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,AAAA'}}]}]}));assert.equal(summary.totalTokens,300020);assert.equal(summary.billingUsage.total_tokens,300020);assert.equal(durable.totalTokens,300020);assert.equal(durable.billingVersion,3);assert.equal(durable.userCharge.photoTokens,15000);assert.equal(summary.chargedTokens,summary.userChargedTokens);assert.notEqual(summary.userChargedTokens,physical);const stats=await recordChatTokenUsage('v3-stats','chat',summary);assert.equal(stats.rawChatTokensSpent,physical);assert.equal(stats.chatTokensSpent,summary.userChargedTokens);quota.dispose();
});
test('3333 no-evidence HTTP failures create no fabricated user charge',async()=>{
 let count=0;const pool=createMeteredPool({quota:{status:async()=>({plan:'max'}),begin:async()=>({id:'empty',plan:'max'}),record:async()=>count++},async *stream(){throw Error('401');}});await assert.rejects(collect(pool.stream({model:'gpt-6-sol',stream:true,max_tokens:100,messages:[{role:'user',content:'hi'}]})));assert.equal(count,0);
});
test('3333 max and verified Admin bypass are unblocked; custom models roundtrip class safely',async()=>{
 const {quota}=fixture('v3-max','max');assert.equal((await quota.status()).unlimited,true);assert.ok(await quota.begin('gemini-4-argon'));quota.dispose();const m=createCustomModel({id:'local/custom',name:'Custom',tierClass:'heavy'});assert.equal(sanitizeModelsRouting({customModels:[m]}).customModels[0].tierClass,'heavy');
});
test('3333 pre-v3 pending receipts retain legacy output weighting even when the new package locks that model',async()=>{const {quota}=fixture('legacy-replay3333','basic'),ticket={id:'old-v2-ticket',model:'opus-4.8',plan:'basic',basis:createUsage('basic',1000),occurredAt:1000,legacyBillingVersion:2};assert.equal((await quota.record(ticket,20,{prompt_tokens:5,completion_tokens:15,total_tokens:20})).tokens,35);quota.dispose();});
test('3333 Studio billing metadata survives local payload copies, never leaks onto the API wire',async()=>{const {getChatPolicy,transferFullPass}=await import('../www/js/api-budget.js');const p=await buildChatPayload({model:'gpt-6-luna',studio:true,messages:[{role:'user',content:'Привет'}],effort:'none'});assert.equal(getChatPolicy(p).userBilling.mode,'code');const copy=transferFullPass(p,{...p});assert.equal(calculateUserCharge(userChargeInput(copy,getChatPolicy(copy).userBilling)).taskLevel,'coding');assert.ok(!JSON.stringify(copy).includes('userBilling'));});
