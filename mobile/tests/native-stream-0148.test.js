import test from 'node:test';
import assert from 'node:assert/strict';
import {gatewayFetch,consumeOpenAIStream} from '../www/js/llm.js';
const endpoint='https://fixture.test/v1/chat/completions';
const payload={model:'sonnet-5.5',stream:true,stream_options:{include_usage:true},messages:[{role:'user',content:[{type:'text',text:'Реши'},...Array.from({length:6},(_,i)=>({type:'image_url',image_url:{url:'data:image/jpeg;base64,'+Buffer.alloc(256,i).toString('base64'),detail:'high'}}))]}]};
const sse=text=>'data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n';
async function fixture(run,{start}={}){
 const old=globalThis.window,oldFetch=globalThis.fetch;let listener,request,removed=0,cancelled=[];
 const plugin={addListener:async(name,fn)=>{assert.equal(name,'chunk');listener=fn;return{remove:async()=>{removed++;}};},start:async options=>{request=options;return start?start(options):{status:200,headers:{'content-type':'text/event-stream'}};},cancel:async({id})=>{cancelled.push(id);}};
 globalThis.window={Capacitor:{isNativePlatform:()=>true,Plugins:{FedStream:plugin,CapacitorHttp:{request(){throw Error('Buffered HTTP must not be used');}}}}};
 globalThis.fetch=()=>{throw Error('WebView fetch must not be used');};
 const state={get request(){return request;},get cancelled(){return cancelled;},get removed(){return removed;},bytes(bytes,id=request.id){listener({id,data:Buffer.from(bytes).toString('base64')});},chunk(text,id){this.bytes(Buffer.from(text),id);},done(){listener({id:request.id,done:true});},error(code){listener({id:request.id,error:code});}};
 try{await run(state);}finally{globalThis.window=old;globalThis.fetch=oldFetch;}
}
test('Native stream resolves headers before EOF; all six original images and usage option preserved for every plan',async()=>fixture(async state=>{
 const before=structuredClone(payload),response=await gatewayFetch(endpoint,{method:'POST',headers:{Authorization:'Bearer synthetic-key'},body:JSON.stringify(payload)});
 const sent=JSON.parse(state.request.body);assert.equal(sent.stream,true);assert.equal(sent.model,'sonnet-5.5');assert.deepEqual(sent.messages,payload.messages.map(m=>({...m,content:m.content.map(p=>p.type==='image_url'?{type:'image_url',image_url:{url:p.image_url.url}}:p)})));assert.deepEqual(sent.stream_options,{include_usage:true});assert.deepEqual(payload,before);
 const iterator=consumeOpenAIStream(response)[Symbol.asyncIterator](),first=iterator.next();state.chunk(sse('Первые слова'));
 assert.equal((await first).value.text,'Первые слова');assert.equal(state.removed,0);
 state.chunk('data: {"choices":[],"usage":{"total_tokens":123}}\n\ndata: [DONE]\n\n');state.done();const events=[];for await(const event of {[Symbol.asyncIterator]:()=>iterator})events.push(event);
 assert.equal(events.find(e=>e.type==='usage').usage.total_tokens,123);assert.equal(events.at(-1).type,'done');assert.equal(state.removed,1);assert.equal(state.cancelled.length,0);
}));
test('Native bytes split inside Unicode and SSE frame stay intact; events of another chat ignored',async()=>fixture(async state=>{
 const response=await gatewayFetch(endpoint,{method:'POST',body:payload});const iterator=consumeOpenAIStream(response)[Symbol.asyncIterator]();
 state.chunk(sse('Wrong chat'),'other-id');const bytes=Buffer.from(sse('Привет 🌞'));const split=bytes.indexOf(Buffer.from('🌞'))+1;
 state.bytes(bytes.subarray(0,split));state.bytes(bytes.subarray(split));state.chunk('data: [DONE]\n\n');state.done();
 const events=[];for await(const event of {[Symbol.asyncIterator]:()=>iterator})events.push(event);assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join(''),'Привет 🌞');
}));
test('Stop cancels the actual native connection and removes its listener',async()=>fixture(async state=>{
 const signal=new AbortController(),response=await gatewayFetch(endpoint,{method:'POST',body:payload,signal:signal.signal});const reader=response.body.getReader(),pending=reader.read();signal.abort();await assert.rejects(pending,{name:'AbortError'});assert.deepEqual(state.cancelled,[state.request.id]);assert.equal(state.removed,1);
}));
test('Abort while waiting for headers settles immediately, even if plugin ignores the callback',async()=>fixture(async state=>{
 const signal=new AbortController(),pending=gatewayFetch(endpoint,{method:'POST',body:payload,signal:signal.signal});await new Promise(resolve=>setImmediate(resolve));signal.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(state.cancelled.length,1);assert.equal(state.removed,1);
},{start:()=>new Promise(()=>{})}));
test('Native error is classified and never silently replays a generation via another transport',async()=>fixture(async state=>{
 const response=await gatewayFetch(endpoint,{method:'POST',body:payload}),reader=response.body.getReader(),pending=reader.read();state.error('SSLHandshakeException');await assert.rejects(pending,e=>e.code==='native_tls'&&!e.message.includes('synthetic'));assert.equal(state.removed,1);
}));
test('Non-streaming JSON response remains consumable without a second request',async()=>fixture(async state=>{
 const response=await gatewayFetch(endpoint,{method:'POST',body:payload});state.chunk(JSON.stringify({choices:[{message:{content:'JSON answer'}}],usage:{total_tokens:20}}));state.done();const result=[];for await(const event of consumeOpenAIStream(response))result.push(event);assert.equal(result.find(e=>e.type==='text').text,'JSON answer');
},{start:()=>({status:200,headers:{'content-type':'application/json'}})}));
