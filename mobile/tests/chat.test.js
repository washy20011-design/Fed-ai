import 'fake-indexeddb/auto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { encodeMessage, decodeMessages, ChatRepository, ChatController } from '../www/js/chat.js';
import { chatRows, closeDatabase, pendingJobs } from '../www/js/db.js';
after(closeDatabase);
const authorize = uid => { assert.equal(uid, 'chat-user'); };
function message(content = 'hello') { return { id: 'message', chatId: 'chat', role: 'assistant', content, thinking: 'reason', attachments: [], createdAt: new Date().toISOString(), order: 1, status: 'complete' }; }

test('long Cyrillic/emoji messages roundtrip in cloud-safe chunks without truncation', () => {
  const original = message('Привет 🌍'.repeat(20000)), encoded = encodeMessage(original);
  assert.ok(encoded.length > 5); assert.ok(encoded.every(row => new TextEncoder().encode(JSON.stringify(row.data)).length < 50 * 1024));
  assert.deepEqual(decodeMessages(encoded).messages, [original]);
  assert.equal(decodeMessages(encoded.slice(1)).messages.length, 0);
  const interrupted = encodeMessage({ ...message(), status: 'streaming' }); assert.equal(decodeMessages(interrupted).messages[0].status, 'interrupted');
});
test('repository updates atomically remove obsolete parts and deletes cascade locally/outbox', async () => {
  const repository = new ChatRepository('chat-user', { authorize });
  await repository.saveChat({ id: 'chat', title: 'test', updatedAt: new Date().toISOString() });
  await repository.saveMessage(message('x'.repeat(60000))); assert.ok((await chatRows('chat-user', 'chat')).length > 1);
  await repository.saveMessage(message('short')); assert.equal((await chatRows('chat-user', 'chat')).length, 1);
  assert.equal((await repository.load('chat')).messages[0].content, 'short');
  await repository.remove('chat'); assert.equal((await chatRows('chat-user', 'chat')).length, 0);
  assert.ok((await pendingJobs('chat-user', 200)).some(job => job.kind === 'messages' && job.operation === 'delete'));
});
test('legacy text messages remain readable and chunk migration deduplicates IDs', () => {
  const legacy = { id: 'chat::message', data: { role: 'assistant', chatId: 'chat', content: 'legacy', createdAt: '2020-01-01' } };
  assert.equal(decodeMessages([legacy]).messages[0].content, 'legacy');
  assert.equal(decodeMessages([legacy, ...encodeMessage(message('new'))]).messages.length, 1);
  assert.equal(decodeMessages([legacy, ...encodeMessage(message('new'))]).messages[0].content, 'new');
});
test('controller releases Stop and saves partial content after failure', async () => {
  const repository = new ChatRepository('chat-user', { authorize }); let latest;
  const controller = new ChatController({ repository, authorize, files: { resolve: async () => [{ type: 'text', text: 'file' }] }, pool: { async *stream() { yield { type: 'text', text: 'partial' }; throw Error('network interrupted'); } }, notify(value) { assert.ok(value); }, onChange(value) { latest = value; } });
  await controller.send({ text: 'question', model: 'gpt-6-astra' });
  assert.equal(latest.streaming, false); assert.equal(latest.messages.at(-1).status, 'error'); assert.equal(latest.messages.at(-1).content, 'partial');
  assert.equal((await repository.load(latest.chat.id)).messages.at(-1).content, 'partial'); controller.dispose();
});
test('temporary chat writes neither history nor messages', async () => {
  const repository = new ChatRepository('chat-user', { authorize });
  const controller = new ChatController({ repository, authorize, files: { resolve: async () => [] }, pool: { async *stream() { yield { type: 'text', text: 'answer' }; yield { type: 'done' }; } }, notify(value) { assert.ok(value); }, onChange(value) { assert.equal(typeof value.streaming, 'boolean'); } });
  await controller.newChat({ temporary: true }); await controller.send({ text: 'private', model: 'gpt-6-astra' });
  assert.equal(await repository.get(controller.snapshot().chat.id), null); assert.deepEqual((await repository.load(controller.snapshot().chat.id)).messages, []); controller.dispose();
});

test('rapid double-send does not duplicate the user message, and Stop always releases state', async () => {
  const repository = new ChatRepository('chat-user', { authorize }); let started;
  const ready = new Promise(resolve => { started = resolve; });
  const controller = new ChatController({ repository, authorize, files: { resolve: async () => [] }, pool: { async *stream(payload, { signal }) { started(); yield { type: 'text', text: 'start' }; await new Promise((resolve, reject) => { const abort = () => reject(new DOMException('Stopped', 'AbortError')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); }); } }, notify(value) { assert.ok(value); }, onChange(value) { assert.equal(typeof value.streaming, 'boolean'); } });
  const first = controller.send({ text: 'single message', model: 'gpt-6-astra' });
  await controller.send({ text: 'duplicate', model: 'gpt-6-astra' }); await ready; controller.stop(); await first;
  const snapshot = controller.snapshot(); assert.equal(snapshot.messages.filter(message => message.role === 'user').length, 1); assert.equal(snapshot.streaming, false); assert.equal(snapshot.messages.at(-1).status, 'stopped'); controller.dispose();
});

test('continuation keeps the same answer ID and partial prefix; branching is independent',async()=>{
 const repository=new ChatRepository('chat-user',{authorize});let calls=0;const prefix='Сохранённый фрагмент ответа. '.repeat(3);
 const controller=new ChatController({repository,authorize,files:{resolve:async()=>[]},pool:{async *stream(){calls++;yield {type:'text',text:calls===1?prefix:'Продолжение.'};if(calls===1)throw Error('network interrupted');yield {type:'done'};}},notify(){},onChange(){}});
 await controller.send({text:'вопрос',model:'gpt-6-astra'});const before=controller.snapshot(),answer=before.messages.at(-1);assert.equal(answer.status,'error');await controller.continueAnswer(answer.id,{model:'gpt-6-astra'});const after=controller.snapshot();assert.equal(after.messages.at(-1).id,answer.id);assert.equal(after.messages.at(-1).content,prefix+'Продолжение.');assert.equal(after.messages.length,2);const branch=await controller.branch(answer.id);assert.notEqual(branch,after.chat.id);const rows=await repository.load(branch);assert.equal(rows.messages.length,2);assert.notEqual(rows.messages.at(-1).id,answer.id);controller.dispose();
});

test('offline send is persisted before transport and dispatched once when online',async()=>{
 const oldNavigator=globalThis.navigator,oldWindow=globalThis.window;Object.defineProperty(globalThis,'navigator',{value:{onLine:false},configurable:true});globalThis.window=new EventTarget();let calls=0;
 const repository=new ChatRepository('chat-user',{authorize}),controller=new ChatController({repository,authorize,files:{resolve:async()=>[]},pool:{async *stream(){calls++;yield {type:'text',text:'Онлайн'};yield {type:'done'};}},notify(){},onChange(){}});
 try{const operation=controller.send({text:'offline persisted',model:'gpt-6-astra'});for(let i=0;i<100&&controller.snapshot().messages.at(-1)?.phase!=='queued';i++)await new Promise(r=>setTimeout(r,5));const snapshot=controller.snapshot();assert.equal(calls,0);assert.equal(snapshot.messages.at(-1).progressText,'Ожидает сеть');assert.equal((await repository.get(snapshot.chat.id)).pendingRequest.model,'gpt-6-astra');assert.equal((await repository.load(snapshot.chat.id)).messages.find(m=>m.role==='user').status,'queued');navigator.onLine=true;window.dispatchEvent(new Event('online'));await operation;assert.equal(calls,1);assert.equal(controller.snapshot().messages.at(-1).content,'Онлайн');assert.equal((await repository.get(snapshot.chat.id)).pendingRequest,undefined);}finally{controller.dispose();Object.defineProperty(globalThis,'navigator',{value:oldNavigator,configurable:true});globalThis.window=oldWindow;}
});
