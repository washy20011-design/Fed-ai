import './fixtures/canvas-unit-stub.js';
import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gatewayFetch,consumeOpenAIStream,buildChatPayload,createMeteredPool} from '../www/js/llm.js';
import {requestTokenBound,getChatPolicy} from '../www/js/api-budget.js';
import {ChatController} from '../www/js/chat.js';
const endpoint='https://fixture.test/v1/chat/completions',headers={Authorization:'Bearer synthetic-key','Content-Type':'application/json'};
const jpeg='data:image/jpeg;base64,'+btoa('\xff\xd8\xff'+'A'.repeat(500)+'\xff\xd9');
const body={model:'opus-4.8',stream:true,messages:[{role:'user',content:[{type:'text',text:'Вот'},{type:'image_url',image_url:{url:jpeg}}]}]};
const frame=text=>new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n');
async function nativeFixture(fn){const beforeFetch=globalThis.fetch,beforeWindow=globalThis.window;const native=[];globalThis.window={Capacitor:{isNativePlatform:()=>true,Plugins:{CapacitorHttp:{request:async options=>{native.push(options);return{status:200,data:{choices:[{message:{content:'Native fallback'}}],usage:{total_tokens:100}},headers:{'Content-Type':'application/json'}};}}}}};try{await fn(native);}finally{globalThis.fetch=beforeFetch;if(beforeWindow===undefined)delete globalThis.window;else globalThis.window=beforeWindow;}}
test('Chat browser SSE yields first words before response completion, keeps typed image array and native stays unused',async()=>nativeFixture(async native=>{
 let controller,request;globalThis.fetch=async(url,options)=>{request=options;return new Response(new ReadableStream({start(c){controller=c;c.enqueue(frame('First words'));}}),{headers:{'Content-Type':'text/event-stream'}});};
 const response=await gatewayFetch(endpoint,{method:'POST',headers,body:JSON.stringify(body),transportMode:'chat-hybrid'}),iterator=consumeOpenAIStream(response)[Symbol.asyncIterator]();
 const first=await iterator.next();assert.equal(first.value.text,'First words');assert.equal(native.length,0);const sent=JSON.parse(request.body);assert.equal(sent.stream,true);assert.equal(sent.model,'opus-4.8');assert.equal(sent.messages[0].content[1].image_url.url,jpeg);assert.ok(Array.isArray(sent.messages[0].content));
 controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));controller.close();assert.equal((await iterator.next()).value.type,'done');await iterator.return();
}));
test('CORS/network failure falls directly back to native stream:false with identical full photo',async()=>nativeFixture(async native=>{
 globalThis.fetch=async()=>{throw new TypeError('Failed to fetch');};let text='';const response=await gatewayFetch(endpoint,{method:'POST',headers,body:JSON.stringify(body),transportMode:'chat-hybrid'});for await(const e of consumeOpenAIStream(response))if(e.type==='text')text+=e.text;
 assert.equal(text,'Native fallback');assert.equal(native.length,1);assert.equal(native[0].data.stream,false);assert.equal(native[0].data.stream_options,undefined);assert.equal(native[0].data.messages[0].content[1].image_url.url,jpeg);assert.equal(body.stream,true);
}));
test('stream breaks before meaningful token: one native fallback; stream breaks after first token: never replay',async()=>nativeFixture(async native=>{
 globalThis.fetch=async()=>new Response(new ReadableStream({start(c){c.error(new Error('connection lost'));}}),{headers:{'Content-Type':'text/event-stream'}});
 let response=await gatewayFetch(endpoint,{method:'POST',headers,body,transportMode:'chat-hybrid'});for await(const e of consumeOpenAIStream(response)){}assert.equal(native.length,1);
 let controller;globalThis.fetch=async()=>new Response(new ReadableStream({start(c){controller=c;c.enqueue(frame('Committed'));}}),{headers:{'Content-Type':'text/event-stream'}});
 response=await gatewayFetch(endpoint,{method:'POST',headers,body,transportMode:'chat-hybrid'});const iterator=consumeOpenAIStream(response)[Symbol.asyncIterator]();assert.equal((await iterator.next()).value.text,'Committed');controller.error(new Error('connection lost'));await assert.rejects(iterator.next());assert.equal(native.length,1);
}));
test('Stop suppresses fallback and KLEE CODE uses the native stream:false transport',async()=>nativeFixture(async native=>{
 const controller=new AbortController();controller.abort();globalThis.fetch=async()=>{throw new Error('must not run');};await assert.rejects(gatewayFetch(endpoint,{method:'POST',headers,body,signal:controller.signal,transportMode:'chat-hybrid'}),{name:'AbortError'});assert.equal(native.length,0);
 await gatewayFetch(endpoint,{method:'POST',headers,body});assert.equal(native.length,1);assert.equal(native[0].data.stream,false);
}));
test('optimistic user and assistant render and network starts while IndexedDB persistence is blocked',async()=>{
 let release,dispatched;const storage=new Promise(resolve=>release=resolve),started=new Promise(resolve=>dispatched=resolve),snapshots=[];
 const repository={uid:'optimistic-test',saveMessage:async()=>storage,saveChat:async()=>storage};
 const pool={async *stream(){dispatched();yield{type:'text',text:'Fast first word'};yield{type:'done'};}};
 const c=new ChatController({repository,pool,authorize:()=>{},files:{resolve:async()=>[]},notify:()=>{},onChange:s=>snapshots.push(s)});
 const sent=c.send({text:'Привет',model:'gpt-6-astra'});let timeout;try{await Promise.race([started,new Promise((_,reject)=>timeout=setTimeout(()=>reject(new Error('network waited on storage')),1500))]);}finally{clearTimeout(timeout);}
 assert.ok(snapshots.some(s=>s.messages.some(m=>m.role==='user'&&m.content==='Привет')));assert.ok(snapshots.some(s=>s.messages.some(m=>m.role==='assistant'&&m.status==='streaming')));release();await sent;c.dispose();
});
test('ordinary photo prompt, 900/image, 2 history turns/800 units, output+input<=6000 and display is capped without rewriting raw usage',async()=>{
 const p=await buildChatPayload({model:'gpt-6-astra',smartChat:true,optimizeForApi:true,effort:'max',messages:[{role:'user',content:'Old'},{role:'assistant',content:'old answer'},{role:'user',content:'Вот',attachments:[{isImage:true,dataUrl:jpeg}]}]});assert.equal(p.reasoning_effort,undefined);assert.ok(getChatPolicy(p).omitEffort);assert.equal(p.messages.at(-1).content[0].text,'Вот (изучи прикреплённое изображение и ответь по его содержимому)');assert.ok(p.messages.length<=4);assert.ok(requestTokenBound(p)+p.max_tokens<=6000);
 let summary,charged;const metered=createMeteredPool({quota:{begin:async()=>({id:'cap'}),record:async(t,n)=>{charged=n;return{tokens:n};}},async *stream(){yield{type:'text',text:'word '.repeat(10000)};yield{type:'usage',usage:{total_tokens:18820}};yield{type:'done'};}},{onAccounting:s=>summary=s});for await(const e of metered.stream(p)){}assert.equal(summary.displayTotalTokens,18820);assert.equal(summary.displayEstimated,false);assert.equal(charged,18820);assert.equal(summary.usage.total_tokens,18820);
});
