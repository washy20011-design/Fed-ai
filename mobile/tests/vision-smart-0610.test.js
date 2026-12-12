import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildChatPayload,estimateTokenUsage} from '../www/js/llm.js';
import {requestHistory} from '../www/js/request-history.js';
import {requestTokenBound,textTokenBound} from '../www/js/api-budget.js';
import {LIGHT_CHAT_SYSTEM,isSimpleQuestion} from '../www/js/smart-context.js';
import {ChatRepository,decodeMessages} from '../www/js/chat.js';
import {pendingJobs,applyRemote,chatRows} from '../www/js/db.js';
import {restoreMessageImages} from '../www/js/store.js';
const model='gpt-6-astra';
const jpeg='data:image/jpeg;base64,'+btoa('\xff\xd8\xff'+'a'.repeat(30000)+'\xff\xd9');
test('current isImage/dataUrl is copied exactly, with default text for an image-only question',async()=>{
 const file={id:'photo',isImage:true,dataUrl:jpeg,name:'15730.jpg'};
 const p=await buildChatPayload({model,optimizeForApi:true,smartChat:true,effort:'medium',messages:[{role:'user',content:'',attachments:[file]}]});
 assert.equal(p.messages.at(-1).content[0].text,'Вот (изучи прикреплённое изображение и ответь по его содержимому)');assert.deepEqual(p.messages.at(-1).content[1],{type:'image_url',image_url:{url:jpeg}});assert.equal(file.dataUrl,jpeg);
 assert.ok(estimateTokenUsage(p).prompt_tokens<1500);assert.ok(requestTokenBound(p)<1600);
});
test('invalid, blank or mislabeled current image fails before API dispatch',async()=>{
 for(const dataUrl of ['', 'data:image/png;base64,'+'a'.repeat(500), 'data:image/jpeg;base64,short',jpeg.slice(0,-10)])await assert.rejects(buildChatPayload({model,optimizeForApi:true,messages:[{role:'user',content:'Photo',attachments:[{isImage:true,name:'15730.jpg',dataUrl}]}]}),/Не удалось прочитать файл изображения/);
});
test('historical inline JPEG is excluded from the request projection but original attachment is unchanged',async()=>{
 const messages=[{role:'user',content:'Photo',attachments:[{isImage:true,kind:'image',dataUrl:jpeg,name:'15730.jpg',sentToModelAt:'yes'}]},{role:'assistant',content:'A photo'},{role:'user',content:'Привет'}];
 const projected=requestHistory(messages,{keepAll:true});assert.ok(!Object.hasOwn(projected[0].attachments[0],'dataUrl'));assert.equal(messages[0].attachments[0].dataUrl,jpeg);
 const p=await buildChatPayload({model,optimizeForApi:true,smartChat:true,messages:projected,effort:'medium',system:LIGHT_CHAT_SYSTEM});assert.ok(!JSON.stringify(p).includes('base64'));assert.equal(p.reasoning_effort,undefined);assert.equal(p.max_tokens,1500);
});
test('simple chat ignores huge memory, retains at most one previous pair and has a small input',async()=>{
 const messages=Array.from({length:20},(_,i)=>({role:i%2?'assistant':'user',content:'Old '+i}));messages.push({role:'user',content:'Почему небо голубое?'});
 const p=await buildChatPayload({model,messages,smartChat:true,optimizeForApi:true,effort:'medium',system:LIGHT_CHAT_SYSTEM,compactedSummary:'huge '.repeat(5000)});
 assert.ok(p.messages.length<=6);assert.equal(p.messages.at(-1).content,'Почему небо голубое?');assert.ok(requestTokenBound(p)<1200);assert.ok(textTokenBound(p.messages[0].content)<=250);assert.equal(p.optimizationReport.contextMode,'simple');assert.equal(p.reasoning_effort,undefined);
});
test('linked chat uses six previous messages, bounded summary and12000 input ceiling; manual high is preserved',async()=>{
 const messages=Array.from({length:22},(_,i)=>({role:i%2?'assistant':'user',content:'data '.repeat(700)}));messages.push({role:'user',content:'Продолжи разбор таблицы выше'});
 const p=await buildChatPayload({model,messages,smartChat:true,optimizeForApi:true,effort:'high',system:LIGHT_CHAT_SYSTEM,compactedSummary:'memory '.repeat(1000)});
 assert.ok(p.messages.length<=9);assert.ok(requestTokenBound(p)<=12000);assert.equal(p.reasoning_effort,undefined);assert.equal(p.optimizationReport.contextMode,'linked');
});
test('references/code/photo questions are never classified as a standalone greeting',()=>{
 for(const content of ['Продолжи','Измени файл выше','Как исправить этот код?','Уточни ответ','Edit the previous table','function f() {}'])assert.equal(isSimpleQuestion({content}),false,content);
 assert.equal(isSimpleQuestion({content:'Привет',attachments:[{}]}),false);assert.equal(isSimpleQuestion({content:'Привет'}),true);
});
test('Claude simple medium turns off hidden thinking for this request without a large output reservation',async()=>{
 const p=await buildChatPayload({model:'opus-5.5',messages:[{role:'user',content:'Привет'}],smartChat:true,optimizeForApi:true,effort:'medium',system:LIGHT_CHAT_SYSTEM});assert.equal(p.thinking,undefined);assert.equal(p.max_tokens,1500);
});
test('message roundtrip keeps entire inline JPEG locally; cloud outbox contains no base64; remote reload rehydrates it',async()=>{
 const uid='vision-persist-'+crypto.randomUUID(),repo=new ChatRepository(uid,{authorize:()=>{}}),message={id:'image-message',chatId:'chat',role:'user',content:'Photo',attachments:[{id:'image-file',localId:'image-file',isImage:true,kind:'image',dataUrl:jpeg,name:'15730.jpg'}],createdAt:new Date().toISOString(),order:1};
 await repo.saveMessage(message);assert.equal((await repo.load('chat')).messages[0].attachments[0].dataUrl,undefined);assert.equal(decodeMessages(await chatRows(uid,'chat')).messages[0].attachments[0].dataUrl,undefined);
 const jobs=await pendingJobs(uid);assert.ok(!JSON.stringify(jobs).includes('data:image/jpeg;base64,'));
 // Simulate remote metadata application; the local image sidecar is authoritative for bytes.
 const remote=jobs.filter(j=>j.operation==='put').map(j=>j.data);assert.ok(remote.length>0);assert.ok(!JSON.stringify(remote).includes('data:image/jpeg;base64,'));
 const decoded=decodeMessages(remote.map((data,i)=>({id:'remote'+i,data}))).messages[0];const hydrated=await restoreMessageImages(uid,decoded);assert.equal(hydrated.attachments[0].dataUrl,undefined);
 const other=await restoreMessageImages('other-user',structuredClone({...message,attachments:[{id:'image-file'}]}));assert.equal(other.attachments[0].dataUrl,undefined);
});
