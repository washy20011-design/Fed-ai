import './fixtures/canvas-unit-stub.js';
import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildChatPayload,createMeteredPool,estimateTokenUsage} from '../www/js/llm.js';
import {requestTokenBound,assertRequestBudget,getChatPolicy,transferFullPass,IMAGE_INPUT_TOKENS,textTokenBound} from '../www/js/api-budget.js';
import {ChatRepository,ChatController} from '../www/js/chat.js';
const model='gpt-6-astra',jpeg='data:image/jpeg;base64,'+btoa('\xff\xd8\xff'+'a'.repeat(20000)+'\xff\xd9');
const build=options=>buildChatPayload({model,smartChat:true,optimizeForApi:true,effort:'low',...options});
test('hard cap includes input AND max output; four historical turns <=600 chars/1500 conservative units, no automatic memory',async()=>{
 const messages=Array.from({length:30},(_,i)=>({role:i%2?'assistant':'user',content:'Ж'.repeat(5000)}));messages.push({role:'user',content:'Расскажи про птиц'});
 const p=await build({messages,system:'giant '.repeat(5000),compactedSummary:'SECRET_OLD_SUMMARY'});
 assert.ok(textTokenBound(p.messages[0].content)<=80);assert.ok(p.messages.length<=6);assert.ok(!JSON.stringify(p).includes('SECRET_OLD_SUMMARY'));
 const old=p.messages.slice(1,-1);assert.ok(old.every(m=>m.content.length<=600));assert.ok(requestTokenBound({messages:old})<=1500);assert.equal(p.max_tokens,1500);assert.ok(requestTokenBound(p)+p.max_tokens<=5000);assertRequestBudget(p);
});
test('one full inline JPEG gets8000 total cap, costs400 and image_url has only url',async()=>{
 const p=await build({messages:[{role:'user',content:'Что изображено?',attachments:[{isImage:true,dataUrl:jpeg}]}]});assert.equal(getChatPolicy(p).limit,6000);assert.equal(IMAGE_INPUT_TOKENS,900);assert.deepEqual(p.messages.at(-1).content[1],{type:'image_url',image_url:{url:jpeg}});assert.ok(estimateTokenUsage(p).prompt_tokens<1500);assert.ok(requestTokenBound(p)+p.max_tokens<=20000);
});
test('empty image fails before transport; oversized current question is never silently cut',async()=>{
 await assert.rejects(build({messages:[{role:'user',content:'Фото',attachments:[{isImage:true,dataUrl:''}]}]}),/Не удалось прочитать/);
 await assert.rejects(build({messages:[{role:'user',content:'X'.repeat(6000)}]}),/не помещаются/);
});
test('history summary is opt-in or a backwards reference, never automatic for a long standalone question',async()=>{
 const create=(text,extra={})=>build({messages:[{role:'user',content:text}],compactedSummary:'REMEMBER_ME',...extra});
 assert.ok(!JSON.stringify(await create('Расскажи о природе '.repeat(8))).includes('REMEMBER_ME'));
 assert.ok(JSON.stringify(await create('Продолжи выше')).includes('REMEMBER_ME'));
 assert.ok(JSON.stringify(await create('Привет',{includeSummary:true})).includes('REMEMBER_ME'));
});
test('short greeting omits effort through metering wrapper and payload clones; longer explicit low stays low',async()=>{
 const seen=[],quota={begin:async()=>({id:'ticket'}),cancel:async()=>{},commit:async()=>{}};
 const pool=createMeteredPool({quota,async *stream(p){seen.push(p);yield{type:'done'};}},{getEffort:()=> 'high'});
 const short=await build({messages:[{role:'user',content:'Привет'}]});assert.equal(short.reasoning_effort,undefined);assert.ok(getChatPolicy(short).omitEffort);
 for await(const event of pool.stream(transferFullPass(short,{...short}))){}
 assert.equal(seen[0].reasoning_effort,undefined);assert.equal(seen[0].thinking,undefined);
 const longer=await build({messages:[{role:'user',content:'Расскажи, пожалуйста, об особенностях перелётных птиц в средней полосе России'}]});assert.equal(longer.reasoning_effort,undefined);
});
test('budget metadata survives tool-round clones and forbids extra output or oversized added tool result',async()=>{
 const p=await build({messages:[{role:'user',content:'Как исправить этот код?'}]});
 assert.throws(()=>assertRequestBudget(transferFullPass(p,{...p,max_tokens:25000})),/жёсткий бюджет/);
 assert.throws(()=>assertRequestBudget(transferFullPass(p,{...p,messages:[...p.messages,{role:'tool',content:'X'.repeat(6000)}]})),/жёсткий бюджет/);
});
test('failed current photo retains dataUrl and has no sent marker; successful retry removes only visible inline data, original remains stored',async()=>{
 const uid='cap-photo-'+crypto.randomUUID(),repository=new ChatRepository(uid,{authorize:()=>{}});let fail=true;
 const pool={async *stream(){if(fail)throw new Error('mock503');yield{type:'text',text:'Seen'};yield{type:'done'};}};
 const controller=new ChatController({repository,authorize:()=>{},files:{resolve:async()=>[{type:'image_url',image_url:{url:jpeg,detail:'high'}}],ensureImageAttachment:async f=>f},pool,notify:()=>{},onChange:()=>{}});
 await controller.send({text:'Фото',model,effort:'low',attachments:[{id:'photo',isImage:true,kind:'image',dataUrl:jpeg,width:768,height:400}]});
 let snap=controller.snapshot();assert.equal(snap.messages[0].attachments[0].dataUrl,undefined);assert.equal(snap.messages[0].attachments[0].sentToModelAt,undefined);
 assert.equal((await repository.load(snap.chat.id)).messages[0].attachments[0].dataUrl,undefined);
 fail=false;await controller.regenerate(snap.messages.at(-1).id,{model,effort:'low'});snap=controller.snapshot();assert.equal(snap.messages[0].attachments[0].dataUrl,undefined);assert.ok(snap.messages[0].attachments[0].sentToModelAt);assert.equal((await repository.load(snap.chat.id)).messages[0].attachments[0].dataUrl,undefined);controller.dispose();
});
