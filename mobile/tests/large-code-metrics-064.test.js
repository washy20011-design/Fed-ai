import 'fake-indexeddb/auto';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import { indexCodeBlob, codeChunks, codeRange, codeIndexPage, getCodeIndex, closeCodeIndex } from '../www/js/code-index.js';
import {planCodeAnalysis,runCodeAnalysis,readCodeAnalysis} from '../www/js/code-analysis.js';
import {ensureChatTokenStats,recordChatTokenUsage,backfillChatTokens} from '../www/js/store.js';
import {FileService} from '../www/js/files.js';
import {ChatController} from '../www/js/chat.js';
after(closeCodeIndex);
test('one million lines of ~46 MB index in bounded chunks without losing the last line',async()=>{
 const row='const value = 123456; // source line unchanged\n',blob=new Blob([row.repeat(1000000)]);
 assert.ok(blob.size>40*1024**2&&blob.size<=50*1024**2);
 const result=await indexCodeBlob('million','plain',blob,'large.js');assert.equal(result.totalLines,1000000);assert.equal(result.totalChars,blob.size);assert.equal(result.complete,true);
 let chars=0,maxChunk=0,count=0;for await(const chunk of codeChunks('million','plain')){chars+=chunk.text.length;maxChunk=Math.max(maxChunk,chunk.text.length);count++;}
 assert.equal(chars,blob.size);assert.ok(maxChunk<=65536);assert.ok(count>600);
 const range=await codeRange('million','plain','large.js',999998,1000000);assert.equal(range.text,row.repeat(3));
});
test('CRLF across a chunk boundary has exact line counts and exact range text',async()=>{
 const text='x'.repeat(65535)+'\r\nclass Example {}\r\nfunction run() {}\n';
 const index=await indexCodeBlob('ranges','crlf',new Blob([text]),'source.js');assert.equal(index.totalLines,3);
 assert.equal((await codeRange('ranges','crlf','source.js',2,3)).text,'class Example {}\r\nfunction run() {}\n');
 const page=await codeIndexPage('ranges','crlf');assert.ok(page.rows.some(row=>row.kind==='class'&&row.name==='Example'&&row.line===2));
});
test('final symbol at exact chunk boundary does not replace prior symbols',async()=>{
 const prefix='class First {}\n',body=prefix+'x'.repeat(65536-prefix.length-'\nfunction last() {}'.length)+'\nfunction last() {}';assert.equal(body.length,65536);
 await indexCodeBlob('symbols','last',new Blob([body]),'a.js');const rows=(await codeIndexPage('symbols','last')).rows;assert.ok(rows.some(row=>row.name==='First'));assert.ok(rows.some(row=>row.name==='last'));
});
test('line ceiling and Stop clean incomplete indexes instead of reporting full coverage',async()=>{
 await assert.rejects(indexCodeBlob('limits','lines',new Blob(['\n'.repeat(1000001)]),'many.txt'),/1 000 000/);assert.equal(await getCodeIndex('limits','lines'),undefined);
 const controller=new AbortController();await assert.rejects(indexCodeBlob('limits','stop',new Blob(['x\n'.repeat(100000)]),'s.js',{signal:controller.signal,onProgress:()=>controller.abort()}),error=>error.name==='AbortError');assert.equal(await getCodeIndex('limits','stop'),undefined);
});
test('multi-file ZIP indexes all source lines and does not use the former 2MiB entry/16MiB project cutoff',async()=>{
 const {zipSync}=await import('fflate');const text='// code unchanged\n'.repeat(150000),zip=zipSync({'src/a.js':new TextEncoder().encode(text),'src/b.py':new TextEncoder().encode('class Test:\n    pass\n'),'node_modules/skip.js':new TextEncoder().encode('skip\n')});
 const index=await indexCodeBlob('zip','code',new Blob([zip]),'project.zip');assert.equal(index.files.length,2);assert.equal(index.totalLines,150002);assert.ok(index.skipped.some(row=>row.path==='node_modules/skip.js'));assert.equal((await codeRange('zip','code','src/a.js',150000,150000)).text,'// code unchanged\n');
});
test('a code file >300000 chars fitting the window reaches the resolver whole',async()=>{
 const service=new FileService('whole',{authorize:async()=>{},getRole:async()=> 'admin'}),text='// source\n'.repeat(100000)+'END-OF-FILE';
 const ref=await service.import(new File([text],'whole.js',{type:'text/plain'}));const result=await service.resolve(ref,{maxTextChars:3200000});assert.ok(result[0].text.endsWith('END-OF-FILE'));assert.ok(!result[0].text.includes('Показано'));assert.equal(ref.codeIndex.totalLines,100001);
});
test('paid map-reduce confirms request budget first, covers each character and persists coverage',async()=>{
 await indexCodeBlob('map','file',new Blob(['function f() {}\n'.repeat(12000)]),'map.js');let calls=0,confirmed=false,runId;
 const pool={async *stream(payload,options){assert.ok(confirmed);calls++;options.onAccounting?.({ticketId:'t'+calls,totalTokens:10,usage:{total_tokens:10},source:'api'});yield {type:'text',text:'Exact map facts at map.js:1'};yield {type:'done'};}};
 const result=await runCodeAnalysis('map',[{localId:'file'}],{pool,model:'gpt-6-astra',windowTokens:32000,question:'review',confirm:plan=>{confirmed=true;assert.ok(plan.requests>2);return true;},onProgress:event=>{runId=event.runId;}});
 assert.equal(calls,result.plan.requests-1);assert.equal(result.coveredChars,result.totalChars);assert.ok(result.complete);const run=await readCodeAnalysis('map',runId);assert.ok(run.complete);assert.equal(run.coverage.reduce((n,item)=>n+item.length,0),run.totalChars);
});
test('cancel before map analysis dispatches no paid request',async()=>{
 let calls=0;await assert.rejects(runCodeAnalysis('map',[{localId:'file'}],{pool:{async *stream(){calls++;}},model:'gpt-6-astra',windowTokens:32000,confirm:()=>false}),error=>error.name==='AbortError');assert.equal(calls,0);
});
test('partial failed paid map is never marked completed and is not automatically retried',async()=>{
 let calls=0,id;await assert.rejects(runCodeAnalysis('map',[{localId:'file'}],{pool:{async *stream(){calls++;yield {type:'text',text:'partial'};throw Error('network');}},model:'gpt-6-astra',windowTokens:32000,confirm:()=>true,onProgress:event=>id=event.runId}),/network/);assert.equal(calls,1);const run=await readCodeAnalysis('map',id);assert.equal(run.complete,false);assert.equal(run.coveredChars,0);
});
test('chat ledger is UID/chat scoped, idempotent and not reduced by compaction or message removal',async()=>{
 await ensureChatTokenStats('ledger','chat',{chatTokensSpent:120});const charge={ticketId:'req-1',totalTokens:50,source:'api'};
 assert.equal((await recordChatTokenUsage('ledger','chat',charge)).chatTokensSpent,170);assert.equal((await recordChatTokenUsage('ledger','chat',charge)).chatTokensSpent,170);
 assert.equal((await ensureChatTokenStats('ledger','chat',{chatTokensSpent:0})).chatTokensSpent,170);assert.equal((await ensureChatTokenStats('ledger','new')).chatTokensSpent,0);assert.equal((await ensureChatTokenStats('other','chat')).chatTokensSpent,0);
});
test('historical usage uses prompt+completion; missing usage is visibly estimated',()=>{
 const actual=backfillChatTokens([{role:'user',content:'query'},{role:'assistant',content:'answer',usage:{prompt_tokens:100,completion_tokens:50}}]);assert.equal(actual.chatTokensSpent,150);assert.equal(actual.tokenSpendEstimated,false);
 assert.equal(backfillChatTokens([{role:'user',content:'query'},{role:'assistant',content:'answer'}]).tokenSpendEstimated,true);
});
test('controller persists real chat usage and active context then resets only the new chat',async()=>{
 let saved;const repository={uid:'counter',saveChat:async value=>saved=structuredClone(value),saveMessage:async()=>{}};
 const pool={async *stream(payload,options){yield {type:'text',text:'answer'};options.onAccounting({ticketId:crypto.randomUUID(),totalTokens:123,source:'api',usage:{total_tokens:123,prompt_tokens:100,completion_tokens:23}});yield {type:'done'};}};
 const controller=new ChatController({repository,pool,files:{resolve:async()=>[]},authorize:async()=>{},onChange:()=>{},notify:()=>{}});
 await controller.send({text:'hello',model:'gpt-6-astra'});assert.equal(saved.chatTokensSpent,123);assert.equal(saved.activeContextTokens,123);assert.equal(saved.activeContextEstimated,false);
 await controller.newChat();assert.equal(controller.snapshot().chat.chatTokensSpent,0);assert.equal(controller.snapshot().chat.activeContextTokens,0);controller.dispose();
});
test('model can request exact code lines through a read-only tool, with extra paid call confirmation',async()=>{
 const {streamWithCodeTools}=await import('../www/js/code-tools.js');let calls=0,confirmations=0,reads=0,accountings=0;
 const pool={async *stream(payload,options){calls++;options.onAccounting?.({ticketId:'tool'+calls,totalTokens:50,source:'api'});
  if(calls===1){assert.equal(payload.tools[0].function.name,'read_code_lines');yield {type:'tool_calls',calls:[{index:0,id:'call_1',function:{name:'read_code_lines',arguments:'{"path":"src/a.js","startLine":2,"endLine":3}'}}]};}
  else{assert.match(payload.messages.at(-1).content,/exact source/);yield {type:'text',text:'Final result'};}yield {type:'done'};
 }};
 let output='';for await(const event of streamWithCodeTools(pool,{model:'gpt-6-astra',stream:true,messages:[{role:'user',content:'review'}]},{attachments:[{codeIndex:{}}],files:{codeLines:async()=>{reads++;return {text:'exact source',found:true};}},confirmRead:async()=>{confirmations++;return true;},onAccounting:()=>accountings++})){if(event.type==='text')output+=event.text;}
 assert.equal(output,'Final result');assert.equal(calls,2);assert.equal(reads,1);assert.equal(confirmations,1);assert.equal(accountings,2);
});
test('declining a tool follow-up does not dispatch another paid request',async()=>{
 const {streamWithCodeTools}=await import('../www/js/code-tools.js');let calls=0;
 const pool={async *stream(){calls++;yield {type:'tool_calls',calls:[{index:0,id:'r',function:{name:'read_code_lines',arguments:'{"path":"a","startLine":1,"endLine":1}'}}]};}};
 await assert.rejects(async()=>{for await(const event of streamWithCodeTools(pool,{messages:[]},{attachments:[{codeIndex:{}}],files:{codeLines:()=>assert.fail()},confirmRead:async()=>false})){}},error=>error.name==='AbortError');assert.equal(calls,1);
});
test('ZIP with one million lines / 47MB source is fully indexed beyond former archive caps',async()=>{
 const {zipSync}=await import('fflate'),row='const value = 123456; // source line unchanged\n',bytes=new TextEncoder().encode(row.repeat(1000000));
 const archive=zipSync({'src/million.js':bytes});const index=await indexCodeBlob('zip-million','project',new Blob([archive]),'project.zip');
 assert.equal(index.totalLines,1000000);assert.equal(index.totalChars,47000000);assert.equal(index.files.length,1);assert.equal((await codeRange('zip-million','project','src/million.js',1000000,1000000)).text,row);
});
test('complete short Latin1 ending in an incomplete-looking UTF8 lead byte stays café',async()=>{
 const bytes=Uint8Array.from([78,79,84,69,61,99,97,102,233]);await indexCodeBlob('latin','plain',new Blob([bytes]),'.env');assert.equal((await codeRange('latin','plain','.env',1,1)).text,'NOTE=café');
 const {zipSync}=await import('fflate');await indexCodeBlob('latin','zip',new Blob([zipSync({'.env':bytes})]),'x.zip');assert.equal((await codeRange('latin','zip','.env',1,1)).text,'NOTE=café');
});
test('model can page the complete index before requesting a precise path',async()=>{
 const {streamWithCodeTools}=await import('../www/js/code-tools.js');let calls=0;
 const pool={async *stream(payload){calls++;if(calls===1)yield {type:'tool_calls',calls:[{index:0,id:'list1',function:{name:'list_code_index',arguments:'{"attachmentName":"project.zip","offset":100,"limit":50}'}}]};else{assert.match(payload.messages.at(-1).content,/src\/later.py/);yield {type:'text',text:'indexed'};}}};
 let text='';for await(const event of streamWithCodeTools(pool,{messages:[]},{attachments:[{name:'project.zip',codeIndex:{files:1000}}],files:{codeLines:async()=>({}),codePage:async(ref,options)=>{assert.equal(options.offset,100);return {rows:[{path:'src/later.py',line:550}],next:150};}},confirmRead:async()=>true}))if(event.type==='text')text+=event.text;
 assert.equal(text,'indexed');assert.equal(calls,2);
});
