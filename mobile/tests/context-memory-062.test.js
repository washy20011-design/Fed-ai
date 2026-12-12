import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeMemoryMessages, buildCompactedMemory, microPrune, memorySystem, estimateContextTokens, isContextLengthError } from '../www/js/context-memory.js';
import { smoothResponse, safeRevealEnd } from '../www/js/smooth-stream.js';
import { normalizeCompactedMemory } from '../www/js/store.js';
import { responseError } from '../www/js/llm.js';
const messages = Array.from({ length:12 }, (_, i) => ({ id:'m'+i, role:i%2?'assistant':'user', content:'message '+i, attachments:[] }));
test('memory boundary retains last four without changing visible history', async () => {
 const original = structuredClone(messages); let payload;
 const memory = await buildCompactedMemory({ messages, model:'test', offline:false, pool:{ async *stream(value) { payload=value; yield { type:'text', text:'1. goal\n2. IDs\n3. files\n4. next' }; } } });
 assert.equal(memory.boundaryId,'m7'); assert.equal(memory.count,8);
 assert.equal(activeMemoryMessages(messages,memory).length,4); assert.deepEqual(messages,original);
 assert.ok(payload.messages[0].content.includes('сигнатуры')); assert.ok(memorySystem('system',memory).includes(memory.summary));
});
test('incremental compaction transfers previous summary and never resends compressed messages',async()=>{
 const previous={summary:'EXACT-ID-001',boundaryId:'m3',count:4}; let input;
 const memory=await buildCompactedMemory({ messages, previous, model:'test',offline:false,pool:{async *stream(value){input=JSON.stringify(value);yield {type:'text',text:'new summary'};}}});
 assert.ok(input.includes('EXACT-ID-001')); assert.ok(!input.includes('message 0')); assert.equal(memory.count,8);
});
test('offline fallback is explicitly lossy; failure never replaces previous memory',async()=>{
 const previous={summary:'old',boundaryId:'m0',count:1};
 const local=await buildCompactedMemory({messages,previous,offline:true}); assert.equal(local.mode,'local-lossy');assert.match(local.summary,/возможны потери/);
 await assert.rejects(buildCompactedMemory({messages,previous,offline:false,model:'x',pool:{async *stream(){throw Error('401');}}}),/401/); assert.equal(previous.summary,'old');
});
test('no compression when four fresh messages remain', async()=>{assert.equal(await buildCompactedMemory({messages:messages.slice(-4),offline:true}),null);});
test('microprune preserves recent code and source objects',()=>{
 const huge='Файл src/a.js:\n```\n'+'x'.repeat(25000), input=messages.map(m=>({...m,content:huge})); const pruned=microPrune(input);
 assert.ok(pruned[0].content.length<6000); assert.equal(pruned.at(-1).content,huge);assert.equal(input[0].content,huge);
});
test('bad boundary safely replays full context; token estimate reserves images',()=>{
 assert.equal(activeMemoryMessages(messages,{boundaryId:'missing'}).length,12);
 assert.ok(estimateContextTokens([{type:'image_url'}])>400);
 assert.throws(()=>normalizeCompactedMemory({summary:'x'.repeat(40001),boundaryId:'m1'}));
});
test('HTTP context error classified without exposing raw provider content',async()=>{
 const error=await responseError(new Response(JSON.stringify({error:{code:'context_length_exceeded',message:'maximum context length PRIVATE'}}),{status:400,headers:{'content-type':'application/json'}}));
 assert.ok(isContextLengthError(error));assert.ok(!error.message.includes('PRIVATE'));assert.equal(error.retryable,false);
});
test('reveal preserves unicode and orders usage after text',async()=>{
 async function* stream(){yield {type:'text',text:'Привет 🌍'};yield {type:'text',text:' emoji 😀'};yield {type:'usage',usage:{total_tokens:42}};}
 let text='',last;
 for await(const event of smoothResponse(stream(),{reducedMotion:true})){if(event.type==='text')text+=event.text;last=event;}
 assert.equal(text,'Привет 🌍 emoji 😀');assert.equal(last.type,'usage');assert.equal(safeRevealEnd('😀',1),0);
});
test('Stop aborts visual reveal without flushing buffered text',async()=>{
 const controller=new AbortController();let visible='';
 async function* stream(){yield {type:'text',text:'x'.repeat(10000)};}
 await assert.rejects(async()=>{for await(const event of smoothResponse(stream(),{signal:controller.signal,reducedMotion:false})){visible+=event.text;controller.abort();}},error=>error.name==='AbortError');
 assert.ok(visible.length>0&&visible.length<10000);
});

test('Chat context rejection compacts once, retries and persists memory without hiding history',async()=>{
 const { ChatController }=await import('../www/js/chat.js'); let saved, calls=0, summaryCalls=0, finalPayload;
 const history=messages.slice(0,8).map((m,i)=>({...m,chatId:'c',order:i,createdAt:new Date().toISOString(),status:'complete'}));
 const repository={uid:'u',get:async()=>({id:'c',title:'test'}),load:async()=>({messages:structuredClone(history),incomplete:[]}),saveChat:async chat=>{saved=structuredClone(chat);},saveMessage:async()=>{}};
 const pool={async *stream(payload){
  if(payload.messages[0].content.includes('Сожми память')){summaryCalls++;yield {type:'text',text:'1 goal 2 exact IDs 3 files 4 next'};return;}
  calls++; if(calls===1){const error=Error('context');error.code='context_length_exceeded';throw error;}
  finalPayload=payload;yield {type:'text',text:'answer'};
 }};
 const controller=new ChatController({repository,pool,files:{resolve:async()=>[]},authorize:async()=>{},notify:()=>{},onChange:()=>{}});
 await controller.open('c');await controller.send({text:'new question',model:'gpt-6-astra'});
 assert.equal(calls,2);assert.equal(summaryCalls,1);assert.equal(controller.snapshot().messages.length,10);assert.ok(saved.memory);
 assert.ok(!JSON.stringify(finalPayload).includes('message 0'));assert.equal(controller.snapshot().messages.at(-1).content,'answer');controller.dispose();
});
test('partial text followed by context error never retries the paid generation',async()=>{
 const { ChatController }=await import('../www/js/chat.js');let calls=0;
 const repository={uid:'u',saveChat:async()=>{},saveMessage:async()=>{}};
 const pool={async *stream(){calls++;yield {type:'text',text:'partial'};const error=Error('context');error.code='context_length_exceeded';throw error;}};
 const controller=new ChatController({repository,pool,files:{resolve:async()=>[]},authorize:async()=>{},notify:()=>{},onChange:()=>{}});
 await controller.send({text:'new question',model:'gpt-6-astra'});
 assert.equal(calls,1);assert.equal(controller.snapshot().messages.at(-1).content,'partial');assert.equal(controller.snapshot().messages.at(-1).status,'error');controller.dispose();
});
test('request micropruning replaces old attachment dumps by paths, keeping last four fresh attachments',async()=>{
 const {pruneRequestHistory}=await import('../www/js/context-memory.js');
 const input=messages.map(m=>({...m,attachments:[{id:'file',name:'code.js',kind:'text'}]}));const result=pruneRequestHistory(input);
 assert.deepEqual(result[0].attachments,[]);assert.match(result[0].content,/code.js/);assert.equal(result.at(-1).attachments.length,1);assert.equal(input[0].attachments.length,1);
});
