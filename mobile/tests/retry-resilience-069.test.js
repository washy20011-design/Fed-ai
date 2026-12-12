import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {KeyPool,validateKeyEntry} from '../www/js/key-pool.js';
import {requestHistory} from '../www/js/request-history.js';
import {buildChatPayload} from '../www/js/llm.js';
const payload={model:'gpt-6-astra',stream:true,messages:[{role:'user',content:[{type:'text',text:'Question'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,YWJj'}}]}]};
const ok=()=>new Response('data: {"choices":[{"delta":{"content":"Done"}}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
function fixture(fetchImpl,options={}){let keys=[0,1].map(i=>validateKeyEntry({id:'retry'+i,key:'private-'+i,baseUrl:'https://retry'+i+'.test/v1'}));const locks=[];const vault={uid:'retry-test-'+crypto.randomUUID(),unlocked:true,read:()=>({keys:structuredClone(keys)}),update:async fn=>{const data={keys};await fn(data);keys=data.keys;},onLock:fn=>{locks.push(fn);return()=>{};}};return new KeyPool(vault,{authorize:()=>{},fetchImpl,notify:()=>{},retryDelays:[0,0],...options});}
async function collect(stream){const events=[];for await(const e of stream)events.push(e);return events;}
test('502/503/504/429 retry twice on the same key before failover, with unchanged Vision body',async()=>{
 for(const status of [502,503,504,429]){const calls=[];const pool=fixture(async(url,init)=>{calls.push({url,...init});return url.includes('retry0')?new Response('',{status}):ok();});try{const events=await collect(pool.stream(payload));assert.equal(calls.length,4);assert.ok(calls.slice(0,3).every(c=>c.url.includes('retry0')));assert.ok(calls[3].url.includes('retry1'));assert.equal(new Set(calls.map(c=>c.body)).size,status===502?2:1);if(status===502){assert.equal(JSON.parse(calls[0].body).stream,true);assert.ok(calls.slice(1).every(c=>JSON.parse(c.body).stream===false));}assert.equal(events.filter(e=>e.type==='retry').length,2);}finally{pool.dispose();}}
});
test('400 and 502 rejected reasoning_effort is removed on retry, not from caller data',async()=>{
 for(const status of [400,502]){const calls=[];const request={...payload,reasoning_effort:'high'};const pool=fixture(async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return calls.length===1?new Response('',{status}):ok();});try{await collect(pool.stream(request));assert.equal(calls.length,2);assert.equal(calls[0].body.reasoning_effort,'high');assert.ok(!Object.hasOwn(calls[1].body,'reasoning_effort'));assert.equal(calls[0].url,calls[1].url);assert.deepEqual(calls[0].body.messages,calls[1].body.messages);assert.equal(request.reasoning_effort,'high');}finally{pool.dispose();}}
});
test('default backoff waits 1.2 and 2.5 seconds, not an immediate retry loop',async()=>{
 const times=[];const pool=fixture(async()=>{times.push(performance.now());return times.length<3?new Response('',{status:503}):ok();},{retryDelays:[1200,2500]});try{await collect(pool.stream(payload));assert.equal(times.length,3);assert.ok(times[1]-times[0]>=1100);assert.ok(times[2]-times[1]>=2400);}finally{pool.dispose();}
});
test('Stop during backoff cancels sleep and does not dispatch again',async()=>{
 let calls=0;const abort=new AbortController();const pool=fixture(async()=>{calls++;return new Response('',{status:503});},{retryDelays:[1200,2500]});try{await assert.rejects(async()=>{for await(const e of pool.stream(payload,{signal:abort.signal}))if(e.type==='retry')abort.abort();},e=>e.name==='AbortError');assert.equal(calls,1);}finally{pool.dispose();}
});
test('network errors retry at most six dispatches for two keys, with no leaked provider error',async()=>{
 let calls=0;const pool=fixture(async()=>{calls++;throw Error('private-0 internal secret');});try{await assert.rejects(collect(pool.stream(payload)),e=>e.name==='KeyPoolError'&&!e.message.includes('private-'));assert.equal(calls,6);}finally{pool.dispose();}
});
test('error-only assistant records never enter API history; partial content remains without error metadata',async()=>{
 const messages=[{role:'user',content:'Hi'},{role:'assistant',content:'',status:'error',error:'No key worked'},{role:'assistant',content:'Partial answer',status:'error',error:'network secret'},{role:'user',content:'Next'}];const projected=requestHistory(messages,{keepAll:true});assert.equal(projected.length,3);const p=await buildChatPayload({model:payload.model,messages:projected,optimizeForApi:true});assert.ok(JSON.stringify(p).includes('Partial answer'));assert.ok(!JSON.stringify(p).includes('No key worked'));assert.ok(!JSON.stringify(p).includes('network secret'));
});
test('manual retry resets transient pauses but never authentication errors',async()=>{
 for(const status of [503,429,401]){let succeed=false,calls=0;const pool=fixture(async()=>{calls++;return succeed?ok():new Response('',{status});});try{await assert.rejects(collect(pool.stream(payload)));succeed=true;await pool.retryTemporary();const before=calls;if(status===401){await assert.rejects(collect(pool.stream(payload)));assert.equal(calls,before);}else{await collect(pool.stream(payload));assert.equal(calls,before+1);}}finally{pool.dispose();}}
});
test('safe code indentation compaction keeps nested Python blocks and skips multiline data',async()=>{
 const {optimizeTextForApi}=await import('../www/js/attachment-optimizer.js');
 assert.equal(optimizeTextForApi('if a:\n    if b:\n        run()\n','a.py').text,'if a:\n  if b:\n    run()');
 assert.equal(optimizeTextForApi('function f(){\n        run();\n}','a.js').text,'function f(){\n  run();\n}');
 const raw='const a = `hello\n    world\n`';assert.equal(optimizeTextForApi(raw,'a.js').text,raw);
 const cpp='auto text=R"(a\n\n  b)";';assert.equal(optimizeTextForApi(cpp,'a.cpp').text,cpp);
});
test('080 xhigh unsupported gateway retries high before omitting effort, same photo and caller untouched',async()=>{
 const calls=[];const request={...payload,reasoning_effort:'xhigh'};
 const pool=fixture(async(url,init)=>{calls.push(JSON.parse(init.body));return calls.length===1?new Response('',{status:400}):ok();});
 try{const events=await collect(pool.stream(request));assert.equal(calls.length,2);assert.equal(calls[1].reasoning_effort,'high');assert.deepEqual(calls[1].messages,request.messages);assert.equal(request.reasoning_effort,'xhigh');assert.equal(events.find(e=>e.type==='retry').fallbackReasoningEffort,'high');}finally{pool.dispose();}
});
