import test from 'node:test';
import assert from 'node:assert/strict';
import { setRuntimeModelsRouting, clearRuntimeModelsRouting, validatePayload, buildChatPayload, createRoutingQuota, createMeteredPool } from '../www/js/llm.js';
import { sanitizeModelsRouting, createDefaultModelsRouting, createUsage } from '../www/js/config.js';
const payload=model=>({model,messages:[{role:'user',content:'Hello'}],stream:true});
test('runtime catalogue permits only registered enabled custom IDs; no unknown or secret-like IDs',async()=>{
 const routing=sanitizeModelsRouting({customModels:[{id:'vendor/custom',name:'Custom'}],models:{'gpt-6-luna':{enabled:false}}});setRuntimeModelsRouting('registry-test',routing);
 assert.ok(validatePayload(payload('vendor/custom')));assert.throws(()=>validatePayload(payload('vendor/unknown')));assert.throws(()=>validatePayload(payload('sk-invalid')));assert.throws(()=>validatePayload(payload('gpt-6-luna')));
 const built=await buildChatPayload({modelId:'vendor/custom',messages:[{role:'user',content:'Hello'}]});assert.equal(built.model,'vendor/custom');assert.ok(!Object.hasOwn(built,'keyId'));
 clearRuntimeModelsRouting('registry-test');assert.throws(()=>validatePayload(payload('vendor/custom')));
});
test('older UID cleanup cannot clear newer runtime catalogue',()=>{
 const routing=sanitizeModelsRouting({customModels:[{id:'vendor/second',name:'Second'}]});setRuntimeModelsRouting('new-uid',routing);clearRuntimeModelsRouting('old-uid');assert.ok(validatePayload(payload('vendor/second')));clearRuntimeModelsRouting('new-uid');
});
function fixture(plan='lite',weight=2){
 let routing=sanitizeModelsRouting({customModels:[{id:'vendor/custom',name:'Custom',minPlan:'lite',multiplier:weight}]}),status={plan,bypass:false,blocked:false},recorded=[];
 const base={async status(){return status;},async check(){if(status.blocked)throw new Error('Quota');return status;},async begin(model){return{id:'ticket-'+crypto.randomUUID(),model,plan:status.plan,basis:createUsage(status.plan,100),occurredAt:100,bypass:status.bypass};},async record(ticket,tokens,usage,charge){tokens=charge?.userChargedTokens??tokens;recorded.push({ticket,tokens});return {tokens:ticket.bypass?0:tokens,bypass:ticket.bypass};},flush:()=>({pending:0}),setAdminOptions:()=>{},dispose:()=>{}};
 return{quota:createRoutingQuota(base,()=>routing),recorded,status,setRouting:value=>{routing=value;}};
}
test('custom Lite multiplier ×2 produces one durable charge and billing ticket preserves model ID',async()=>{
 const {quota,recorded}=fixture();const ticket=await quota.begin('vendor/custom');assert.equal(ticket.model,'vendor/custom');assert.equal(ticket.billingModel,'gpt-6-luna');assert.equal(ticket.customModel.name,'Custom');const result=await quota.record(ticket,17,{prompt_tokens:7,completion_tokens:10});assert.equal(result.tokens,27);assert.equal(recorded.length,1);assert.equal(recorded[0].ticket.model,'gpt-6-luna');
});
test('custom Pro charge is ×1; snapshot ticket still charges after model deletion',async()=>{
 const {quota,recorded,setRouting}=fixture('pro');const ticket=await quota.begin('vendor/custom');setRouting(createDefaultModelsRouting());await quota.record(ticket,11);assert.equal(recorded[0].tokens,11);await assert.rejects(quota.begin('vendor/custom'),/отключена/);
});
test('custom tier locks, disabled routing and quota blocks prevent begin',async()=>{
 const f=fixture('none');await assert.rejects(f.quota.begin('vendor/custom'),/недоступна/);f.status.plan='lite';f.status.blocked=true;await assert.rejects(f.quota.begin('vendor/custom'),/Quota/);f.status.blocked=false;f.setRouting(sanitizeModelsRouting({customModels:[{id:'vendor/custom',name:'Custom'}],models:{'vendor/custom':{enabled:false}}}));await assert.rejects(f.quota.begin('vendor/custom'),/отключена/);
});
test('malformed custom tickets are rejected and builtin accounting remains delegated',async()=>{
 const {quota,recorded}=fixture();const ticket=await quota.begin('vendor/custom');await assert.rejects(quota.record({...ticket,billingModel:'opus-4.8'},10));await assert.rejects(quota.record({...ticket,model:'different'},10));await assert.rejects(quota.record(ticket,-1));assert.equal(recorded.length,0);const builtin=await quota.begin('gpt-6-luna');assert.equal(builtin.customModel,undefined);await quota.record(builtin,7);assert.equal(recorded[0].tokens,7);
});
test('metered custom request uses original provider ID and charges through routing adapter once',async()=>{
 const f=fixture();setRuntimeModelsRouting('metered-custom',sanitizeModelsRouting({customModels:[{id:'vendor/custom',name:'Custom',minPlan:'lite',multiplier:2}]}));let sent;
 const base={quota:f.quota,async *stream(value){sent=value;yield{type:'text',text:'OK',keyId:'assigned'};yield{type:'usage',usage:{total_tokens:10,prompt_tokens:7,completion_tokens:3},keyId:'assigned'};yield{type:'done',keyId:'assigned'};}};const summaries=[];const pool=createMeteredPool(base,{onAccounting:value=>summaries.push(value)});for await(const event of pool.stream(payload('vendor/custom'))){}assert.equal(sent.model,'vendor/custom');assert.equal(f.recorded.length,1);assert.equal(f.recorded[0].tokens,summaries[0].userChargedTokens);assert.equal(summaries[0].chargedTokens,summaries[0].userChargedTokens);clearRuntimeModelsRouting('metered-custom');
});
