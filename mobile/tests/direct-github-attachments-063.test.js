import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient, githubFetch } from '../www/js/github.js';
import { readGitHubConnection, saveGitHubConnection, clearGitHubConnection } from '../www/js/store.js';
import { attachmentTextBudget, fitAttachmentText } from '../www/js/attachment-budget.js';
import { readTextForContext, FileService } from '../www/js/files.js';
import { buildChatPayload } from '../www/js/llm.js';
const local=new Map();globalThis.localStorage={getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
test('direct PAT requires no vault, persists scoped to UID and disconnect clears it',async()=>{
 const calls=[];const client=new GitHubClient({uid:'direct',authorize:uid=>assert.equal(uid,'direct'),fetchImpl:async(url,init)=>{calls.push({url,init});return json({login:'test'});}});
 await client.connect(' synthetic ');assert.equal(readGitHubConnection('direct').token,'synthetic');assert.equal(readGitHubConnection('other').token,'');
 await client.user();assert.equal(calls.at(-1).init.headers.Authorization,'Bearer synthetic');assert.ok(calls.every(call=>!call.url.includes('synthetic')));
 const restored=new GitHubClient({uid:'direct',authorize:()=>{},fetchImpl:async(url,init)=>{assert.equal(init.headers.Authorization,'Bearer synthetic');return json({login:'test'});}});await restored.user();restored.dispose();
 await client.disconnect();assert.equal(readGitHubConnection('direct').token,'');client.dispose();
});
test('invalid direct PAT never replaces saved token, raw error stays private',async()=>{
 saveGitHubConnection('invalid',{token:'old',repository:'owner/repo',branch:'main'});
 const client=new GitHubClient({uid:'invalid',authorize:()=>{},fetchImpl:async()=>new Response('secret-in-body',{status:401})});
 await assert.rejects(client.connect('new'),error=>error.status===401&&!error.message.includes('secret-in-body'));assert.equal(readGitHubConnection('invalid').token,'old');client.dispose();clearGitHubConnection('invalid');
});
test('native GitHub GET and PUT use CapacitorHttp without browser fallback',async()=>{
 const previous=globalThis.Capacitor,calls=[];globalThis.Capacitor={isNativePlatform:()=>true,Plugins:{CapacitorHttp:{request:async opts=>{calls.push(opts);return {status:200,data:'{"ok":true}',headers:{'Content-Type':'application/json'}};}}}};
 try{await githubFetch('https://api.github.com/user',{headers:{Authorization:'Bearer synthetic'}});await githubFetch('https://api.github.com/repos/o/r/contents/a',{method:'PUT',headers:{Authorization:'Bearer synthetic'},body:'{"message":"commit"}'});
 assert.equal(calls[0].method,'GET');assert.equal(calls[1].method,'PUT');assert.equal(calls[1].data.message,'commit');assert.equal(calls[0].disableRedirects,true);
 await assert.rejects(githubFetch('https://evil.test/user',{}));}finally{globalThis.Capacitor=previous;}
});
test('attachment policy supports 1M, 128K, 200K and small models',()=>{
 assert.ok(attachmentTextBudget({contextWindow:1000000})>3000000);assert.ok(attachmentTextBudget({context:128000})>300000);assert.ok(attachmentTextBudget({context:200000})>500000);assert.ok(attachmentTextBudget({context:32000})<128000);assert.ok(attachmentTextBudget({context:128000},{usedChars:300000})<128000);
});
test('plain 300000 character file includes last line and no truncation marker',async()=>{
 const text='x'.repeat(299990)+'\nEND-FILE!';assert.equal(text.length,300000);
 const result=await readTextForContext(new Blob([text]),{maxChars:300000});assert.equal(result.text,text);assert.equal(result.truncated,false);
});
test('UTF8 Cyrillic beyond old byte cap is complete and counted exactly',async()=>{
 const text='Привет\n'.repeat(40000);const result=await readTextForContext(new Blob([text]),{maxChars:300000});assert.equal(result.text,text);assert.equal(result.totalChars,text.length);assert.equal(result.truncated,false);
});
test('850000 chars accurately report 300000 shown and 550000 remaining',async()=>{
 const result=await readTextForContext(new Blob(['x'.repeat(850000)]),{maxChars:300000});assert.equal(result.totalChars,850000);assert.equal(result.shownChars,300000);assert.equal(result.remainingChars,550000);assert.match(result.text,/Показано/);assert.match(result.text,/осталось/);
});
test('unicode reveal boundary never leaves half surrogate',()=>{const result=fitAttachmentText('😀abc',1);assert.equal(result.shownChars,0);assert.equal(result.remainingChars,5);});
test('real resolver sends two complete 300k files within the 600k source budget',async()=>{
 const files=new FileService('large-files',{authorize:async()=>{},getRole:async()=> 'admin'});
 const a=await files.import(new File(['a'.repeat(299996)+'END1'],'index.html',{type:'text/plain'}));const b=await files.import(new File(['b'.repeat(299996)+'END2'],'app.py',{type:'text/plain'}));
 const payload=await buildChatPayload({model:'gpt-6-astra',attachmentTextBudget:600000,messages:[{role:'user',content:'Compare all lines',attachments:[a,b]}]},{resolveAttachment:files.resolve.bind(files)});
 const text=JSON.stringify(payload);assert.ok(text.includes('END1'));assert.ok(text.includes('END2'));assert.ok(!text.includes('Показано'));assert.ok(!text.includes('budgetChars'));assert.ok(!text.includes('synthetic'));
});
test('zero remaining budget still returns an exact omission count, not silent truncation',async()=>{
 const result=await readTextForContext(new Blob(['123456']),{maxChars:0});assert.equal(result.shownChars,0);assert.equal(result.remainingChars,6);assert.match(result.text,/Показано 0 из 6/);
});
test('archive count reports exactly 600000 of 850000 accessible source chars',async()=>{
 const {randomBytes}=await import('node:crypto');const {zipSync}=await import('fflate');const {extractArchive}=await import('../www/js/documents.js');
 const text=n=>randomBytes(Math.ceil(n*.75)).toString('base64').slice(0,n);
 const zip=zipSync({'a.py':new TextEncoder().encode(text(300000)),'b.html':new TextEncoder().encode(text(300000)),'c.css':new TextEncoder().encode(text(250000))});
 const result=await extractArchive(new Blob([zip]),{maxChars:600000});assert.equal(result.totalChars,850000);assert.equal(result.shownChars,600000);assert.equal(result.truncated,true);assert.match(result.text,/Показано 600\s000 из 850\s000/);
});
test('oversize direct payload refuses early truncation and requires confirmed code analysis',async()=>{
 const files=new FileService('three-files',{authorize:async()=>{},getRole:async()=> 'admin'});
 const refs=[];for(let i=0;i<3;i++)refs.push(await files.import(new File(['x'.repeat(300000)],'file'+i+'.txt',{type:'text/plain'})));
 await assert.rejects(buildChatPayload({model:'gpt-6-astra',attachmentTextBudget:600000,messages:[{role:'user',content:'read',attachments:refs}]},{resolveAttachment:files.resolve.bind(files)}),error=>error.code==='code_requires_analysis');
});
