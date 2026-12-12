import 'fake-indexeddb/auto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import {
  putRecord, getRecord, removeRecord, listRecords, applyRemote, pendingJobs, acknowledgeJob,
  putFile, getFile, listFiles, removeFile, fileLimit, storageStatus, closeDatabase, eraseLocalAccount
} from '../www/js/db.js';
after(closeDatabase);

test('records and blobs are isolated by UID', async () => {
  await putRecord('alice', 'chats', 'isolation', { title: 'private' });
  assert.equal(await getRecord('bob', 'chats', 'isolation'), null);
  await putFile('alice', new Blob(['hello']), { id: 'a', name: 'hello.txt' });
  assert.equal(await getFile('bob', 'a'), undefined);
  assert.equal((await getFile('alice', 'a')).blob.size, 5);
});
test('stable outbox keys retain edits made during acknowledgement', async () => {
  await putRecord('alice', 'projects', 'outbox', { title: 'first' });
  const job = (await pendingJobs('alice')).find(row => row.id === 'outbox');
  await putRecord('alice', 'projects', 'outbox', { title: 'second' });
  await acknowledgeJob(job);
  const current = (await pendingJobs('alice')).find(row => row.id === 'outbox');
  assert.ok(current);
  assert.equal(current.data.title, 'second');
  await acknowledgeJob(current);
  assert.ok(!(await pendingJobs('alice')).some(row => row.id === 'outbox'));
});
test('remote snapshot never replaces pending local edit', async () => {
  await putRecord('alice', 'chats', 'pending', { title: 'local' });
  assert.equal(await applyRemote('alice', 'chats', 'pending', { title: 'remote' }), false);
  assert.equal((await getRecord('alice', 'chats', 'pending')).title, 'local');
  const job = (await pendingJobs('alice')).find(row => row.id === 'pending');
  await acknowledgeJob(job);
  assert.equal(await applyRemote('alice', 'chats', 'pending', { title: 'remote' }), true);
  assert.equal((await getRecord('alice', 'chats', 'pending')).title, 'remote');
});
test('remove coalesces put into a retryable deletion', async () => {
  await putRecord('alice', 'studio', 'remove', { title: 'local' });
  await removeRecord('alice', 'studio', 'remove');
  assert.equal(await getRecord('alice', 'studio', 'remove'), null);
  assert.equal((await pendingJobs('alice')).find(row => row.id === 'remove').operation, 'delete');
});
test('secrets, binary records, malformed IDs and oversized cloud JSON are rejected', async () => {
  await assert.rejects(putRecord('alice', 'settings', 'secrets', { nested: { githubToken: 'no' } }));
  await assert.rejects(putRecord('alice', 'chats', 'binary', { file: new Blob(['x']) }));
  await assert.rejects(putRecord('alice', 'chats', 'path/escape', {}));
  await assert.rejects(putRecord('alice', 'chats', 'huge', { text: 'я'.repeat(26000) }));
  await assert.rejects(putRecord('alice', 'unknown', 'x', {}));
});
test('file policy: 1024 MiB for every local account, not plan/email', () => {
  assert.equal(fileLimit('user'), 1024 * 1024 ** 2);
  assert.equal(fileLimit('admin'), 1024 * 1024 ** 2);
  assert.equal(fileLimit('ultra'), fileLimit('user'));
  assert.equal(fileLimit('moderator'), fileLimit('user'));
});
test('file usage is atomic and reclaimable; over-limit writes leave no data', async () => {
  const uid = 'quota';
  const bytes = new Uint8Array(13 * 1024 * 1024);
  await putFile(uid, new Blob([bytes]), { id: 'one', maxBytes: 25 * 1024 ** 2 });
  await assert.rejects(putFile(uid, new Blob([bytes]), { id: 'two', maxBytes: 25 * 1024 ** 2 }), /заполнено/);
  assert.equal(await getFile(uid, 'two'), undefined);
  assert.equal((await storageStatus(uid)).fileBytes, bytes.byteLength);
  await putFile(uid, new Blob(['a']), { id: 'one' });
  assert.equal((await storageStatus(uid)).fileBytes, 1);
  await removeFile(uid, 'one');
  assert.equal((await storageStatus(uid)).fileBytes, 0);
});
test('account erasure affects only selected UID', async () => {
  await putRecord('erase-a', 'chats', 'x', { title: 'a' });
  await putRecord('erase-b', 'chats', 'x', { title: 'b' });
  await putFile('erase-a', new Blob(['x']), { id: 'f' });
  await eraseLocalAccount('erase-a');
  assert.deepEqual(await listRecords('erase-a', 'chats'), []);
  assert.deepEqual(await pendingJobs('erase-a'), []);
  assert.deepEqual(await listFiles('erase-a'), []);
  assert.equal((await getRecord('erase-b', 'chats', 'x')).title, 'b');
});

test('portable backup restores exact bytes into current account and rejects credentials',async()=>{
 const {restorePortableBackup}=await import('../www/js/db.js');
 const backup={format:'klee-local-backup',version:1,records:[{kind:'chats',id:'portable',data:{title:'копия',pendingRequest:{model:'paid'}}}],files:[{id:'portable-file',name:'original.bin',type:'application/octet-stream',base64:'AAH+/w=='}]};
 await restorePortableBackup('portable-owner',backup);assert.equal((await getRecord('portable-owner','chats','portable')).title,'копия');assert.equal((await getRecord('portable-owner','chats','portable')).pendingRequest,undefined);assert.deepEqual([...new Uint8Array(await (await getFile('portable-owner','portable-file')).blob.arrayBuffer())],[0,1,254,255]);assert.equal(await getRecord('other-owner','chats','portable'),null);
 await assert.rejects(restorePortableBackup('portable-owner',{...backup,records:[{kind:'settings',id:'admin',data:{role:'admin'}}]}));await assert.rejects(restorePortableBackup('portable-owner',{...backup,records:[{kind:'chats',id:'unsafe',data:{apiKey:'secret'}}]}));assert.equal(await getRecord('portable-owner','chats','unsafe'),null);
});
