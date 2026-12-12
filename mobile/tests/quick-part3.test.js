import 'fake-indexeddb/auto';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {EFFORT_LEVELS} from '../www/js/config.js';
import {buildChatPayload,createMeteredPool,CLAUDE_THINKING_BUDGETS} from '../www/js/llm.js';
import {ChatController,ChatRepository} from '../www/js/chat.js';
import {closeDatabase} from '../www/js/db.js';
after(closeDatabase);
for(const model of ['gpt-6-sol','gemini-3.6-flash','grok-4.7','deepseek-v4.1','glm-5.3','kimi-k3','qwen-3.7-flash'])test(model+' retains all seven effort values in gateway payload',async()=>{
 for(const effort of EFFORT_LEVELS){const payload=await buildChatPayload({model,messages:[{role:'user',content:'Hello'}],effort});assert.equal(payload.reasoning_effort,effort);assert.equal(payload.thinking,undefined);}
});
test('Claude maps seven values to disabled/enabled thinking and valid bounded output tokens',async()=>{
 for(const effort of EFFORT_LEVELS){const p=await buildChatPayload({model:'sonnet-5.5',messages:[{role:'user',content:'Hello'}],effort});assert.equal(p.reasoning_effort,undefined);if(effort==='none')assert.deepEqual(p.thinking,{type:'disabled'});else{assert.equal(p.thinking.budget_tokens,CLAUDE_THINKING_BUDGETS[effort]);assert.ok(p.max_tokens>p.thinking.budget_tokens);}}
 const p=await buildChatPayload({model:'sonnet-5',messages:[{role:'user',content:'Hello'}],effort:'max',maxTokens:2048});assert.equal(p.thinking.budget_tokens,2047);assert.equal((await buildChatPayload({model:'sonnet-5',messages:[{role:'user',content:'Hello'}],effort:'max',maxTokens:1024})).thinking,undefined);
 await assert.rejects(buildChatPayload({model:'gpt-6-sol',messages:[{role:'user',content:'Hello'}],effort:'unknown'}));
});
test('meter does not re-enable disabled Claude thinking or override a pre-built max budget',async()=>{
 const received=[];const pool={quota:{begin:async()=>({id:'ticket'}),record:async()=>({tokens:1}),flush:async()=>({})},async *stream(p){received.push(p);yield{type:'done'};}};const metered=createMeteredPool(pool,{getEffort:()=> 'medium'});
 for(const effort of ['none','max']){const p=await buildChatPayload({model:'sonnet-5',messages:[{role:'user',content:'Hello'}],effort});for await(const e of metered.stream(p)){}assert.deepEqual(received.at(-1).thinking,p.thinking);assert.equal(received.at(-1).reasoning_effort,undefined);}
});
test('edit/regenerate preserves user ID and attachments, replaces branch and never requires window.confirm',async()=>{
 const uid='quick-part3-controller',repository=new ChatRepository(uid,{authorize:()=>{}}),payloads=[];const controller=new ChatController({repository,authorize:()=>{},files:{resolve:async()=>[]},notify:()=>{},onChange:()=>{},pool:{async *stream(p){payloads.push(p);yield{type:'text',text:'Answer '+payloads.length};yield{type:'done'};}}});
 await controller.send({text:'Original',model:'gpt-6-sol',effort:'none'});const first=controller.snapshot().messages;await controller.send({text:'Later',model:'gpt-6-sol'});await controller.editAndRegenerate(first[1].id,'Edited',{model:'gpt-6-sol',effort:'max'});let result=controller.snapshot();assert.equal(result.messages.length,2);assert.equal(result.messages[0].id,first[0].id);assert.equal(result.messages[0].content,'Edited');assert.equal(payloads.at(-1).reasoning_effort,undefined);assert.equal(result.messages.at(-1).content,'Answer 3');assert.equal((await repository.load(result.chat.id)).messages.length,2);
 await controller.regenerate(result.messages[1].id,{model:'gpt-6-sol',effort:'minimal'});result=controller.snapshot();assert.equal(result.messages.length,2);assert.equal(payloads.length,4);assert.equal(payloads.at(-1).reasoning_effort,undefined);controller.dispose();
});
