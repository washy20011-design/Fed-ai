import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildChatPayload,estimateTokenUsage} from '../www/js/llm.js';
import {optimizeTextForApi,compactDelimited,cleanDocument,compactCode} from '../www/js/attachment-optimizer.js';
import {requestTokenBound,MAX_REQUEST_TOKENS,assertRequestBudget} from '../www/js/api-budget.js';
import {requestHistory} from '../www/js/request-history.js';
import {ignoredPath} from '../www/js/documents.js';
import {estimateWindowTokens} from '../www/js/token-metrics.js';
const model='gpt-6-astra';
test('every historical attachment is a short reference, including small text and photos',async()=>{
 const messages=[{role:'user',content:'old',attachments:[{name:'tiny.txt',size:5,sentToModelAt:'yes'},{name:'photo.jpg',kind:'image',size:90000,sentToModelAt:'yes'}]},{role:'assistant',content:'ok'},{role:'user',content:'why'}];
 let calls=0;const p=await buildChatPayload({model,messages,optimizeForApi:true},{resolveAttachment:async()=>{calls++;throw Error('must not resolve old file');}});assert.equal(calls,0);assert.match(JSON.stringify(p),/Фото: photo.jpg/);assert.match(JSON.stringify(p),/Файл: tiny.txt/);assert.ok(requestHistory(messages,{keepAll:true})[0].attachments.every(f=>f.referenceOnly));
});
test('current photo is always a standard image_url and costs 1200 regardless of base64 length',async()=>{
 for(const length of [100,100000]){const p=await buildChatPayload({model,optimizeForApi:true,messages:[{role:'user',content:'Что на фото?',attachments:[{name:'a.jpg',kind:'image'}]}]},{resolveAttachment:async()=>[{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+Buffer.from([255,216,255,...Array(length).fill(0),255,217]).toString('base64')}}]});
 assert.equal(p.messages.at(-1).content[1].type,'image_url');const base={messages:[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+Buffer.from([255,216,255,...Array(length).fill(0),255,217]).toString('base64')}}]}]};assert.equal(estimateWindowTokens(base.messages),904);assert.equal(estimateTokenUsage(base).prompt_tokens,900);assert.ok(requestTokenBound(p)<1600);}
});
test('system and memory are bounded, current question intact, old history locally summarized for free',async()=>{
 const question='Текущий вопрос целиком',messages=Array.from({length:28},(_,i)=>({role:i%2?'assistant':'user',content:'Реплика '+i+' '+('очень длинный текст '.repeat(200))}));messages.push({role:'user',content:question});
 const p=await buildChatPayload({model,optimizeForApi:true,messages,system:'policy '.repeat(1000),compactedSummary:'previous '.repeat(1000)});assert.equal(p.messages.at(-1).content,question);assert.ok(p.messages.length<=10);assert.ok(requestTokenBound(p)<=MAX_REQUEST_TOKENS);assert.match(p.optimizationReport.summary,/Локальная выжимка/);assert.ok(!JSON.stringify(p).includes('optimizationReport'));
});
test('oversize current question is refused before dispatch, not silently truncated',async()=>{
 await assert.rejects(buildChatPayload({model,optimizeForApi:true,messages:[{role:'user',content:'x'.repeat(30000)}]}),e=>e.code==='request_budget_exceeded');
 assert.throws(()=>assertRequestBudget({messages:[{role:'user',content:'x'.repeat(30000)}]}),e=>e.code==='request_budget_exceeded');
});
test('document selection contains beginning and end plus an honest partial marker',()=>{
 const r=optimizeTextForApi('START\n'+('middle '.repeat(9000))+'\nEND','book.txt');assert.ok(r.partial);assert.match(r.text,/START/);assert.match(r.text,/END$/);assert.match(r.text,/не полный анализ/);assert.ok(r.tokenBound<20000);
 assert.equal(optimizeTextForApi('START\n'+('middle '.repeat(9000))+'\nEND','book.txt',{fullPass:true}).partial,false);
});
test('safe document/data cleanup and repeated page header removal',()=>{
 assert.equal(cleanDocument('a\t  b\n\n\n\n c\u0000'),'a b\n\nc');
 assert.ok(!cleanDocument('HEADER\na\fHEADER\nb\fHEADER\nc').includes('HEADER'));
 assert.equal(optimizeTextForApi('{ "a": 1, "b": [2,3] }','a.json').text,'{"a":1,"b":[2,3]}');
 assert.equal(compactDelimited('a, ,b\n 1, ,2 \n,,\n'),'a,b\n1,2');
 assert.equal(compactDelimited('a,b\n"x,y","line\nnext"'),'a,b\n"x,y","line\nnext"');
 assert.match(optimizeTextForApi('ERROR\nERROR\nERROR\nok','a.log').text,/ERROR \(повторилось 3 раз\)/);
});
test('code literals and meaningful indentation are not corrupted; opt-out preserves everything',()=>{
 const py='if True:\n    print(1)   \n\n';assert.equal(compactCode(py),'if True:\n    print(1)');assert.equal(compactCode(py,{preserveWhitespace:true}),py);const js='const a = `x\n    y  \n`';assert.equal(compactCode(js),js);
});
test('generated archive paths are excluded from indexing',()=>{
 for(const p of ['node_modules/a.js','.git/config','__pycache__/a.pyc','build/a.js','dist/a.js','.gradle/x','src/a.min.js','src/a.min.css','package-lock.json','yarn.lock'])assert.ok(ignoredPath(p),p);assert.ok(!ignoredPath('src/main.js'));
});
test('explicit full pass can exceed the normal ceiling, unapproved request still cannot',async()=>{
 const p=await buildChatPayload({model,optimizeForApi:true,messages:[{role:'user',content:'Read full',attachments:[{name:'doc.txt',fullPass:true}]}]},{resolveAttachment:async()=>[{type:'text',text:'x'.repeat(30000)}]});assert.ok(requestTokenBound(p)>25000);assert.doesNotThrow(()=>assertRequestBudget(p));
 const {transferFullPass}=await import('../www/js/api-budget.js');assert.doesNotThrow(()=>assertRequestBudget(transferFullPass(p,{...p})));assert.throws(()=>assertRequestBudget({...p}));
});
test('oversize request is rejected before quota.begin or provider dispatch',async()=>{
 const {createMeteredPool}=await import('../www/js/llm.js');let began=0,dispatched=0;
 const pool=createMeteredPool({quota:{begin:async()=>{began++;}},async *stream(){dispatched++;}},{getEffort:()=> 'none'});
 await assert.rejects(async()=>{for await(const event of pool.stream({model,stream:true,messages:[{role:'user',content:'x'.repeat(30000)}]})){}},e=>e.code==='request_budget_exceeded');assert.equal(began,0);assert.equal(dispatched,0);
});
