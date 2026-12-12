import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient, GitHubAPIError } from '../www/js/services.js';
import { KeyEngine } from '../www/js/key-engine.js';
import { saveConnection, saveModelsRoutingCache, resetSettings } from '../www/js/store.js';
import { SecretVault, decryptVault } from '../www/js/vault.js';
import { readVaultEnvelope } from '../www/js/db.js';
const SHA='a'.repeat(40), NEXT='b'.repeat(40);
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
const ok=()=>new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
async function collect(it){ const out=[]; for await(const event of it)out.push(event); return out; }
function fixture(fetchImpl){
 let data={version:1,keys:[]}; const locks=new Set();
 const vault={uid:'github-test',unlocked:true,read(){assert.ok(this.unlocked);return structuredClone(data);},async update(fn){assert.ok(this.unlocked);const next=structuredClone(data);await fn(next);data=next;},onLock(fn){locks.add(fn);return()=>locks.delete(fn);},lock(){this.unlocked=false;for(const fn of locks)fn();}};
 const calls=[];const client=new GitHubClient({uid:vault.uid,vault,authorize:uid=>assert.equal(uid,vault.uid),fetchImpl:async(url,init)=>{calls.push({url,init});return fetchImpl(url,init,calls.length);}});
 return {client,vault,calls};
}
test('GitHub validates PAT with GET /user before saving, fixed origin, no URL credentials',async()=>{
 const {client,vault,calls}=fixture(()=>json({login:'tester',id:12}));
 assert.equal((await client.connect(' synthetic-pat ')).login,'tester');assert.equal(vault.read().githubToken,'synthetic-pat');
 const {url,init}=calls[0];assert.equal(url,'https://api.github.com/user');assert.equal(init.method,'GET');assert.equal(init.headers.Authorization,'Bearer synthetic-pat');assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');
 await client.disconnect();assert.equal(vault.read().githubToken,undefined);client.dispose();
});
test('invalid PAT is not saved; errors do not reflect server body',async()=>{
 const {client,vault}=fixture(()=>new Response('synthetic-secret',{status:401}));
 await assert.rejects(client.connect('synthetic-pat'),error=>error instanceof GitHubAPIError&&error.status===401&&!error.message.includes('synthetic-secret'));
 assert.equal(vault.read().githubToken,undefined);client.dispose();
});
test('repositories paginate, create defaults private, branches use encoded branch names',async()=>{
 const {client,calls}=fixture((url,init,n)=>n===1?json({login:'tester'}):url.includes('/branches/')?json({name:'feature/test'}):init.method==='POST'?json({name:'new'}):json([{name:'repo'}]));
 await client.connect('synthetic');await client.listRepositories();await client.createRepository({name:'new'});await client.listBranches('owner','repo');await client.getBranch('owner','repo','feature/test');
 assert.ok(calls[1].url.includes('per_page=100&page=1'));assert.equal(JSON.parse(calls[2].init.body).private,true);assert.ok(calls.at(-1).url.endsWith('/branches/feature%2Ftest'));client.dispose();
});
test('recursive pull keeps Unicode text and original SHA, skips binary and does not follow download URLs',async()=>{
 const content='Привет 🌍';const {client,calls}=fixture((url,init,n)=>n===1?json({login:'tester'}):url.includes('/branches/')?json({commit:{sha:SHA,commit:{tree:{sha:SHA}}}}):url.includes('/git/trees/')?json({tree:[{path:'src/a.js',type:'blob',sha:SHA,size:30},{path:'bin',type:'blob',sha:NEXT,size:2}]}):json({encoding:'base64',content:Buffer.from(url.endsWith(NEXT)?'\0x':content).toString('base64')}));
 await client.connect('synthetic');const result=await client.pullTree('owner','repo','main');assert.equal(result.files[0].content,content);assert.equal(result.files[0].sha,SHA);assert.equal(result.files[0].originalContent,content);assert.equal(result.files[0].dirty,false);assert.equal(result.skipped.length,1);assert.ok(calls.every(c=>c.url.startsWith('https://api.github.com/')));client.dispose();
});
test('truncated trees are rejected before partial imports',async()=>{
 const {client}=fixture((url,init,n)=>n===1?json({login:'tester'}):url.includes('/branches/')?json({commit:{commit:{tree:{sha:SHA}}}}):json({truncated:true,tree:[]}));await client.connect('synthetic');await assert.rejects(client.pullTree('o','r','main'),/усечено/);client.dispose();
});
test('push only changed/new files; existing PUT includes SHA; results reset Diff only after success',async()=>{
 const {client,calls}=fixture((url,init,n)=>n===1?json({login:'tester'}):json({content:{sha:NEXT},commit:{sha:SHA}}));await client.connect('synthetic');const committed=[];
 const result=await client.pushFiles('o','r','main',[{path:'same',content:'x',originalContent:'x',sha:SHA},{path:'src/ю.js',content:'новое',originalContent:'old',sha:SHA},{path:'new',content:'new'}],'Commit',{onCommitted:value=>committed.push(value)});
 assert.equal(result.committed.length,2);assert.equal(calls.length,3);const first=JSON.parse(calls[1].init.body),second=JSON.parse(calls[2].init.body);assert.equal(first.sha,SHA);assert.equal(Buffer.from(first.content,'base64').toString(),'новое');assert.equal(first.branch,'main');assert.equal(second.sha,undefined);assert.equal(committed[0].sha,NEXT);assert.equal(committed[0].dirty,false);client.dispose();
});
test('push conflict exposes already committed SHAs without automatic retry',async()=>{
 const {client,calls}=fixture((url,init,n)=>n===1?json({login:'tester'}):n===2?json({content:{sha:NEXT}}):new Response('',{status:409}));await client.connect('synthetic');
 await assert.rejects(client.pushFiles('o','r','main',[{path:'a',content:'a'},{path:'b',content:'b'}],'Commit'),error=>error.status===409&&error.committed.length===1&&error.committed[0].sha===NEXT);assert.equal(calls.length,3);client.dispose();
});
test('unsafe paths rejected before first PUT and transport error is secret-safe',async()=>{
 const {client,calls}=fixture((url,init,n)=>n===1?json({login:'tester'}):Promise.reject(new Error('synthetic-pat')));await client.connect('synthetic-pat');
 await assert.rejects(client.pushFiles('o','r','main',[{path:'safe',content:'x'},{path:'../escape',content:'x'}],'Commit'));assert.equal(calls.length,1);
 await assert.rejects(client.user(),error=>!error.message.includes('synthetic-pat'));client.dispose();
});
test('vault locking aborts in-flight GitHub requests',async()=>{
 const {client,vault}=fixture((url,init,n)=>n===1?json({login:'tester'}):new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')))));
 await client.connect('synthetic');const pending=client.user();await new Promise(resolve=>setTimeout(resolve,10));vault.lock();await assert.rejects(pending,{name:'AbortError'});client.dispose();
});
test('PAT persists inside real encrypted SecretVault, no plaintext token in envelope',async()=>{
 const vault=new SecretVault('github-encrypted');await vault.create('strong-password-123');const client=new GitHubClient({uid:vault.uid,vault,authorize:()=>{},fetchImpl:async()=>json({login:'tester'})});
 await client.connect('synthetic-encrypted-pat');const envelope=await readVaultEnvelope(vault.uid);assert.ok(!JSON.stringify(envelope).includes('synthetic-encrypted-pat'));assert.equal((await decryptVault(vault.uid,envelope,'strong-password-123')).githubToken,'synthetic-encrypted-pat');client.dispose();vault.lock();
});
async function engineFixture(suffix,routing,fetchImpl){const uid='routing-'+suffix;await saveConnection(uid,{baseUrl:'https://example.test/v1',keys:[{id:'one',key:'synthetic-one',enabled:true},{id:'two',key:'synthetic-two',enabled:true}]});await saveModelsRoutingCache(uid,routing);const notices=[];return {uid,notices,engine:new KeyEngine(uid,{retryDelays:[0,0],shared:false,notify:value=>notices.push(value),fetchImpl})};}
test('KeyEngine uses only concrete assigned key even when it is second in pool',async()=>{
 const calls=[];const {uid,engine}=await engineFixture('assigned',{models:{'gpt-6-sol':{enabled:true,keyId:'two'}}},async(url,init)=>{calls.push(init.headers.Authorization);return ok();});await collect(engine.stream({model:'gpt-6-sol',stream:true,messages:[{role:'user',content:'Hi'}]}));assert.deepEqual(calls,['Bearer synthetic-two']);engine.dispose();await resetSettings(uid);
});
test('deleted binding warns and falls back to pool; caller cannot override policy',async()=>{
 const calls=[];const {uid,engine,notices}=await engineFixture('deleted',{models:{'gpt-6-sol':{enabled:true,keyId:'gone'}}},async(url,init)=>{calls.push(init.headers.Authorization);return ok();});await collect(engine.stream({model:'gpt-6-sol',stream:true,messages:[{role:'user',content:'Hi'}]},{keyId:'two'}));assert.deepEqual(calls,['Bearer synthetic-one']);assert.equal(notices.length,1);engine.dispose();await resetSettings(uid);
});
test('disabled model makes zero requests and bound 401 never rotates to other keys',async()=>{
 const calls=[];const {uid,engine}=await engineFixture('blocked',{models:{'gpt-6-sol':{enabled:false,keyId:'two'}}},async(url,init)=>{calls.push(init.headers.Authorization);return new Response('',{status:401});});const payload={model:'gpt-6-sol',stream:true,messages:[{role:'user',content:'Hi'}]};await assert.rejects(collect(engine.stream(payload)),/отключена/);assert.equal(calls.length,0);
 await saveModelsRoutingCache(uid,{models:{'gpt-6-sol':{enabled:true,keyId:'two'}}});await assert.rejects(collect(engine.stream(payload)));await assert.rejects(collect(engine.stream(payload)));assert.deepEqual(calls,['Bearer synthetic-two']);engine.dispose();await resetSettings(uid);
});
test('disabled binding falls back with notice and manual-test option cannot bypass binding',async()=>{
 const calls=[];const {uid,engine,notices}=await engineFixture('disabled-key',{models:{'gpt-6-sol':{enabled:true,keyId:'two'}}},async(url,init)=>{calls.push(init.headers.Authorization);return ok();});
 await engine.setEnabled('two',false);await collect(engine.stream({model:'gpt-6-sol',stream:true,messages:[{role:'user',content:'Hi'}]},{testEntryId:'two'}));assert.deepEqual(calls,['Bearer synthetic-one']);assert.equal(notices.length,1);engine.dispose();await resetSettings(uid);
});
test('manual bound 429 retry bypasses local cooldown and never spills to other keys',async()=>{
 let now=0;const uid='routing-cooldown';await saveConnection(uid,{baseUrl:'https://example.test/v1',keys:[{id:'one',key:'synthetic-one'},{id:'two',key:'synthetic-two'}]});await saveModelsRoutingCache(uid,{models:{'gpt-6-sol':{keyId:'two'}}});const calls=[];
 const engine=new KeyEngine(uid,{retryDelays:[0,0],shared:false,now:()=>now,fetchImpl:async(url,init)=>{calls.push(init.headers.Authorization);return new Response('',{status:429,headers:{'Retry-After':'1'}});}});const payload={model:'gpt-6-sol',stream:true,messages:[{role:'user',content:'Hi'}]};
 await assert.rejects(collect(engine.stream(payload)));now=59000;await assert.rejects(collect(engine.stream(payload)));assert.equal(calls.length,6);now=60001;await assert.rejects(collect(engine.stream(payload)));assert.deepEqual(calls,Array(9).fill('Bearer synthetic-two'));engine.dispose();await resetSettings(uid);
});

