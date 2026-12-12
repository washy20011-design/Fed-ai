import test from 'node:test';
import assert from 'node:assert/strict';
import {DEPTH_LEVELS,normalizeDepth,depthPolicy} from '../www/js/depth.js';
import {buildChatPayload,createMeteredPool} from '../www/js/llm.js';
import {getChatPolicy,assertRequestBudget} from '../www/js/api-budget.js';
import {encodeMessage,decodeMessages} from '../www/js/chat.js';
for(const depth of DEPTH_LEVELS)test('080 real payload depth '+depth,async()=>{
 const policy=depthPolicy(depth);
 const p=await buildChatPayload({depth,model:'gpt-6-sol',messages:[{role:'user',content:'Объясни устройство атома'}],effort:'medium',rememberChat:true,optimizeForApi:true,smartChat:true});
 assert.equal(p.max_tokens,policy.maxTokens);assert.equal(p.reasoning_effort,policy.effort);assert.equal(getChatPolicy(p).omitEffort,depth==='min');assertRequestBudget(p);
 let sent;const pool=createMeteredPool({quota:{begin:async()=>({id:'x'}),record:async()=>{}},async *stream(payload){sent=payload;yield {type:'done'};}},{getEffort:()=> 'medium'});
 for await(const event of pool.stream(p))void event;
 assert.equal(sent.reasoning_effort,policy.effort);assert.equal(sent.max_tokens,policy.maxTokens);
});
test('080 defaults and persisted assistant depth',()=>{assert.equal(normalizeDepth('bad'),'min');assert.equal(normalizeDepth('ULTRA'),'ultra');const m={id:'a',chatId:'b',role:'assistant',content:'Ответ',depth:'ultra',status:'complete'};assert.equal(decodeMessages(encodeMessage(m)).messages[0].depth,'ultra');});
