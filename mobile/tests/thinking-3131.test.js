import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {startThinking,finishThinking,thinkingElapsed,thinkingIsActive,durableThinking,thinkingSeconds} from '../www/js/thinking-time.js';
import {ChatController,ChatRepository,encodeMessage,decodeMessages} from '../www/js/chat.js';
test('3131 monotonic timing is idempotent and live tenths do not mutate the message',()=>{
 const message={status:'streaming'};startThinking(message,100);assert.ok(thinkingIsActive(message));assert.equal(thinkingElapsed(message,1521),1421);assert.equal(thinkingSeconds(1499,{live:true}),'1.4');assert.equal(thinkingSeconds(1421),'1.4');assert.equal(message.thinkingDurationMs,undefined);finishThinking(message,4300);assert.equal(message.thinkingDurationMs,4200);finishThinking(message,9900);assert.equal(message.thinkingDurationMs,4200);assert.equal(thinkingElapsed(message,10000),4200);assert.equal(message.thinkingStartedAtMono,undefined);
});
test('3131 checkpoints persist elapsed duration, never a performance origin or active flag',()=>{
 const message={id:'m3131',chatId:'c3131',role:'assistant',content:'',thinking:'r',status:'streaming',createdAt:new Date().toISOString()};startThinking(message,100);const checkpoint=durableThinking(message,1400);assert.equal(checkpoint.thinkingDurationMs,1300);assert.equal(checkpoint.thinkingTimerActive,undefined);assert.ok(thinkingIsActive(message));const decoded=decodeMessages(encodeMessage({...checkpoint,status:'complete'})).messages[0];assert.equal(decoded.thinkingDurationMs,1300);assert.equal(decoded.thinkingStartedAtMono,undefined);
});
async function withClock(run){const old=Object.getOwnPropertyDescriptor(globalThis,'performance');let now=1000;Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}});try{await run(value=>now=value);}finally{Object.defineProperty(globalThis,'performance',old);}}
async function controllerCase(uid,stream,check){
 const repository=new ChatRepository(uid,{authorize:()=>{}}),snapshots=[];const controller=new ChatController({repository,authorize:()=>{},files:{resolve:async()=>[]},pool:{stream},notify:()=>{},onChange:snapshot=>snapshots.push(snapshot)});
 try{await controller.send({text:'Привет',model:'gpt-6-astra',effort:'none'});const snapshot=controller.snapshot(),message=snapshot.messages.at(-1),stored=(await repository.load(snapshot.chat.id)).messages.at(-1);await check({message,stored,snapshots,controller,repository,snapshot});}finally{controller.dispose();}
}
test('3131 controller freezes on first raw text before reveal/tail work and restores history duration',async()=>{
 await withClock(async set=>{await controllerCase('reasoning3131',async function*(){set(1400);yield{type:'thinking',text:'r'};set(5200);yield{type:'text',text:'answer'};set(9900);yield{type:'done'};},async({message,stored,snapshots,controller,snapshot})=>{assert.equal(message.thinkingDurationMs,3800);assert.equal(stored.thinkingDurationMs,3800);assert.equal(stored.thinkingStartedAtMono,undefined);assert.equal(stored.thinkingTimerActive,undefined);assert.ok(snapshots.some(s=>s.messages.at(-1)?.thinkingTimerActive));await controller.open(snapshot.chat.id);assert.equal(controller.snapshot().messages.at(-1).thinkingDurationMs,3800);});});
});
test('3131 waiting without provider reasoning is not timed, empty text does not freeze the clock',async()=>{
 await withClock(async set=>{await controllerCase('waiting3131',async function*(){set(1100);yield{type:'text',text:''};set(2350);yield{type:'text',text:'ok'};set(9000);yield{type:'done'};},({message,stored})=>{assert.equal(message.thinking,'');assert.equal(message.thinkingDurationMs,undefined);assert.equal(stored.thinkingDurationMs,undefined);});});
});
test('3131 reasoning-only completion and early errors freeze instead of leaving a live timer',async()=>{
 await withClock(async set=>{await controllerCase('only-thinking3131',async function*(){set(2500);yield{type:'thinking',text:'r'};set(3400);yield{type:'done'};},({message})=>{assert.equal(message.thinkingDurationMs,900);assert.equal(message.thinkingTimerActive,undefined);});});
 await withClock(async set=>{await controllerCase('error3131',async function*(){set(2800);throw new Error('synthetic network');},({message,stored})=>{assert.equal(message.status,'error');assert.equal(message.thinkingDurationMs,undefined);assert.equal(stored.thinkingDurationMs,undefined);});});
});
test('3131 explicit Stop records the elapsed wait and removes transient timing state',async()=>{
 await withClock(async set=>{let ready;const started=new Promise(resolve=>ready=resolve),repository=new ChatRepository('stop3131',{authorize:()=>{}});const controller=new ChatController({repository,authorize:()=>{},files:{resolve:async()=>[]},notify:()=>{},onChange:()=>{},pool:{async *stream(payload,{signal}){ready();await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(new DOMException('Stopped','AbortError')),{once:true});});}}});try{const pending=controller.send({text:'Привет',model:'gpt-6-astra'});await started;set(5600);controller.stop();await pending;const message=controller.snapshot().messages.at(-1);assert.equal(message.status,'stopped');assert.equal(message.thinkingDurationMs,undefined);assert.equal(message.thinkingTimerActive,undefined);assert.equal((await repository.load(message.chatId)).messages.at(-1).thinkingDurationMs,undefined);}finally{controller.dispose();}});
});
