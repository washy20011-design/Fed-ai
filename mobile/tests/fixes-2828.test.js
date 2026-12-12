import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {getModel,normalizeModel,isModelAvailable,getModelKeyId,createDefaultModelsRouting} from '../www/js/config.js';
import {gatewayModelId,resolveTokenUsage} from '../www/js/llm.js';
import {readKeySpend,recordKeySpend,calibrateKeyBalance,saveProviderMetrics,INITIAL_KEY_REMAINING,INITIAL_KEY_TOTAL,keyMetricRows} from '../www/js/key-metrics.js';
import {KeyPool,validateKeyEntry} from '../www/js/key-pool.js';
const ids=["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash", "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-argon", "gemini-carbon", "gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-astra", "haiku-5.5", "sonnet-5", "sonnet-5.5", "opus-5", "opus-5.5", "fable-5.1", "fable-5.2", "deepseek-flash", "deepseek-v4.1", "deepseek-v4.1-flash-1017", "deepseek-r1", "kimi-k2.7", "kimi-k3", "kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "glm-5.3", "glm-5.3-flash", "glm-5.4", "grok-4.6", "grok-4.7", "qwen-3.7-flash", "qwen-3.8-max"];
test('2828 all 34 requested gateway indices and historical aliases resolve exactly',()=>{
 for(const id of ids){const model=getModel(id);assert.ok(model,id);assert.equal(gatewayModelId(model.id),id);assert.equal(normalizeModel(id,'admin'),model.id);assert.ok(isModelAvailable(id,'admin'));}
 assert.equal(getModel('opus-5.5').id,'opus-5.5');assert.equal(getModel('gemini-carbon').id,'gemini-carbon');assert.equal(gatewayModelId('gemini-carbon'),'gemini-carbon');
 const routing=createDefaultModelsRouting();routing.models['gemini-carbon'].keyId='bound';assert.equal(getModelKeyId('gemini-carbon',routing),'bound');
});
const key={id:'primary',baseUrl:'https://ai.ghostly.su/v1',key:'synthetic-balance-2828',isPrimary:true};
test('2828 one-time baseline, serialized deductions, deduplication, provider rate header isolation, zero floor and durable calibration',async()=>{
 const uid='balance-2828';let value=await readKeySpend(uid,key);assert.equal(value.remainingTokens,INITIAL_KEY_REMAINING);assert.equal(value.balanceTotal,INITIAL_KEY_TOTAL);
 await Promise.all([recordKeySpend(uid,key,100,Date.now(),false,'chat'),recordKeySpend(uid,key,250,Date.now(),false,'code')]);await recordKeySpend(uid,key,100,Date.now(),false,'chat');
 value=await readKeySpend(uid,key);assert.equal(value.remainingTokens,INITIAL_KEY_REMAINING-350);
 await saveProviderMetrics(uid,key,{remainingTokens:10,limitTokens:100});assert.equal((await readKeySpend(uid,key)).remainingTokens,INITIAL_KEY_REMAINING-350);
 await calibrateKeyBalance(uid,key,500);await recordKeySpend(uid,key,75,Date.now(),true,'estimate');assert.equal((await readKeySpend(uid,key)).remainingTokens,425);assert.ok((await readKeySpend(uid,key)).balanceCalibratedAt>0);
 await recordKeySpend(uid,key,1000,Date.now(),false,'large');assert.equal((await readKeySpend(uid,key)).remainingTokens,0);
 assert.equal((await readKeySpend(uid,{...key,id:'secondary',isPrimary:false})).balanceVersion,undefined);
 await assert.rejects(calibrateKeyBalance(uid,key,-1));assert.ok(keyMetricRows(value).some(([name,text])=>name==='Баланс ключа'&&text.includes('%')));
});
const payload={model:'gemini-carbon',messages:[{role:'user',content:'hello'}],stream:true};
const success=(usage)=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'answer'}}],...(usage?{usage}:{})})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
async function collect(it){for await(const event of it){} }
function fixture(uid,keys,fetchImpl){let data={keys:keys.map((e,i)=>validateKeyEntry({id:'k'+i,key:'synthetic-'+uid+i,baseUrl:'https://ai.ghostly.su/v1',...e}))};return new KeyPool({uid,unlocked:true,read:()=>structuredClone(data),update:async fn=>{await fn(data);},onLock:()=>()=>{}},{authorize:()=>{},retryDelays:[0,0],now:()=>1000,fetchImpl});}
test('2828 manual all-paused pool chooses earliest, background respects cooldown and auth stays blocked',async()=>{
 const calls=[];const pool=fixture('paused2828',[{status:'temporary',cooldownUntil:9000},{status:'temporary',cooldownUntil:5000},{status:'error'}],async(url,init)=>{calls.push(init.headers.Authorization);return success({total_tokens:20});});
 await assert.rejects(collect(pool.stream(payload,{manualRequest:false})));assert.equal(calls.length,0);await collect(pool.stream(payload));assert.equal(calls.length,1);assert.ok(calls[0].endsWith('1'));assert.equal((await pool.list())[1].cooldownUntil,0);assert.equal((await pool.list())[2].status,'error');pool.dispose();
});
test('2828 single paused primary completes manual requests and decrements actual gateway total without output multiplier',async()=>{
 const pool=fixture('single2828',[{status:'temporary',cooldownUntil:60000}],()=>success({prompt_tokens:200,completion_tokens:10,total_tokens:215}));await collect(pool.stream(payload));assert.equal((await pool.list())[0].metrics.remainingTokens,INITIAL_KEY_REMAINING-215);pool.dispose();
});
test('2828 missing usage estimates are deducted, split API usage sums exactly',async()=>{
 assert.equal(resolveTokenUsage(payload,'answer',{prompt_tokens:50,completion_tokens:7}).usage.total_tokens,57);
 const pool=fixture('estimated2828',[{}],()=>success());await collect(pool.stream(payload));const value=(await pool.list())[0].metrics;assert.equal(value.remainingTokens,INITIAL_KEY_REMAINING-resolveTokenUsage(payload,'answer').usage.total_tokens);assert.ok(value.totalEstimated);pool.dispose();
});
