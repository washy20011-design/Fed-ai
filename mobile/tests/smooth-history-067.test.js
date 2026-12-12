import {test} from 'node:test';
import assert from 'node:assert/strict';
import {requestHistory} from '../www/js/request-history.js';
import {SmoothTextRevealer,smoothResponse} from '../www/js/smooth-stream.js';
import {buildChatPayload} from '../www/js/llm.js';
test('large historical sources become compact references without deleting originals',async()=>{
 const file={name:'app.py',localId:'source',size:180000,sentToModelAt:'2026-12-03'},messages=[{id:'1',role:'user',content:'Review',attachments:[file]},{id:'2',role:'assistant',content:'Findings'},{id:'3',role:'user',content:'Why?'}];
 const projected=requestHistory(messages);assert.equal(projected[0].attachments[0].referenceOnly,true);assert.equal(file.referenceOnly,undefined);
 let calls=0;const payload=await buildChatPayload({model:'gpt-6-astra',messages:projected},{resolveAttachment:async()=>{calls++;return [{type:'text',text:'SECRET FULL FILE'}];}});
 assert.equal(calls,0);assert.match(JSON.stringify(payload),/передан выше/);assert.doesNotMatch(JSON.stringify(payload),/SECRET FULL FILE/);
});
test('a newly attached or explicitly resent source is sent fully once',async()=>{
 const file={name:'app.py',size:10000},messages=[{id:'old',role:'user',content:'old',attachments:[file]},{id:'answer',role:'assistant',content:'ok'},{id:'new',role:'user',content:'resend',attachments:[{...file,forceResend:true}]}];
 let calls=0;await buildChatPayload({model:'gpt-6-astra',messages:requestHistory(messages)},{resolveAttachment:async()=>{calls++;return [{type:'text',text:'whole source'}];}});assert.equal(calls,1);
});
test('history is limited to ten messages and conservative 24000-token text budget',()=>{
 const messages=Array.from({length:40},(_,i)=>({id:String(i),role:i%2?'assistant':'user',content:'word '.repeat(10000)}));
 const selected=requestHistory(messages);assert.ok(selected.length<=10);assert.ok(selected.reduce((n,m)=>n+m.content.length+40,0)<=72000);assert.equal(messages[0].content.length,50000);
});
test('buffered reveal uses many frames, does not split surrogate pairs and prefers words',()=>{
 const r=new SmoothTextRevealer();r.append('hello world '.repeat(20));let text='',steps=0;
 for(let now=0;r.pending&&steps<300;now+=16.67){const part=r.next(now);text+=part;steps++;if(r.pending)assert.match(part,/\s$/);}
 assert.equal(text,'hello world '.repeat(20));assert.ok(steps>10);
 const emoji=new SmoothTextRevealer();emoji.append('😀'.repeat(100));let result='';for(let now=0;emoji.pending;now+=16.67){const part=emoji.next(now);assert.doesNotMatch(part,/[\uD800-\uDBFF]$/);result+=part;}assert.equal(result,'😀'.repeat(100));
});
test('SSE arrival during active reveal is not lost when queued event text is drained',async()=>{
 async function* source(){yield {type:'text',text:'A'.repeat(100)};await new Promise(r=>setTimeout(r,30));yield {type:'text',text:'B'.repeat(100)};yield {type:'usage',usage:{total_tokens:80}};}
 let text='',usage;for await(const e of smoothResponse(source())){if(e.type==='text')text+=e.text;if(e.type==='usage')usage=e.usage;}
 assert.equal(text,'A'.repeat(100)+'B'.repeat(100));assert.equal(usage.total_tokens,80);
});
test('conservative UTF8 history budget also bounds Cyrillic and emoji payloads',()=>{
 const selected=requestHistory(Array.from({length:20},(_,i)=>({id:String(i),role:i%2?'assistant':'user',content:'Текст 😀 '.repeat(9000)})));
 assert.ok(selected.reduce((n,m)=>n+new TextEncoder().encode(m.content).length+64,0)<=24000);
});
