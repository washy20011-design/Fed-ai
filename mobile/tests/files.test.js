import 'fake-indexeddb/auto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { FileService, readTextExcerpt, imageHeader, imageSize, isTextFile, blobDataUrl } from '../www/js/files.js';
import { getFile, pendingJobs, closeDatabase, getRecord } from '../www/js/db.js';
after(closeDatabase);
function file(text, name = 'notes.txt', type = 'text/plain') {
  const blob = new Blob([text], { type });
  Object.defineProperty(blob, 'name', { value: name }); return blob;
}
function service(uid = 'alice', options = {}) {
  return new FileService(uid, { authorize(owner) { assert.equal(owner, uid); }, getRole: async () => 'user', ...options });
}
test('file import atomically stores Blob and only small metadata in cloud outbox', async () => {
  const files = service('file-owner');
  const imported = await files.import(file('hello Привет', 'notes.txt'));
  assert.equal(imported.kind, 'file');
  assert.equal((await getFile('file-owner', imported.id)).blob.size, new Blob(['hello Привет']).size);
  const metadata = await getRecord('file-owner', 'files', imported.id);
  assert.equal(metadata.name, 'notes.txt');
  assert.equal(Object.hasOwn(metadata, 'blob'), false);
  const job = (await pendingJobs('file-owner')).find(item => item.id === imported.id);
  assert.equal(job.kind, 'files');
  assert.ok(!JSON.stringify(job).includes('hello Привет'));
  const parts = await files.resolve(imported);
  assert.ok(parts[0].text.includes('hello Привет'));
  await files.remove(imported.id);
  assert.equal(await getFile('file-owner', imported.id), undefined);
  assert.equal((await pendingJobs('file-owner')).find(item => item.id === imported.id).operation, 'delete');
});
test('file content from another UID is not resolved; missing binary extraction is explicit', async () => {
  const alice = service('alice-file'), bob = service('bob-file');
  const imported = await alice.import(file('secret'));
  await assert.rejects(bob.resolve(imported), /отсутствует/);
  const binary = await alice.import(file(new Uint8Array([0,255,1,2]), 'document.bin', 'application/octet-stream'));
  await assert.rejects(alice.resolve(binary), /бинарные/);
});
test('budgeted UTF-8 excerpt marks truncation without replacement characters', async () => {
  const blob = new Blob(['😀'.repeat(100)]);
  const excerpt = await readTextExcerpt(blob, { maxBytes: 7, maxChars: 10 });
  assert.equal(excerpt.text, '😀'); assert.equal(excerpt.truncated, true);
  assert.ok((await readTextExcerpt(new Blob([new Uint8Array([255])]))).text.length > 0);
  assert.equal((await readTextExcerpt(new Blob([new Uint8Array([65, 0, 66, 0])]))).text, 'AB');
  const files = service('excerpt');
  const imported = await files.import(file('a'.repeat(100000)));
  await assert.rejects(files.resolve(imported, { maxTextChars:1024 }),error=>error.code==='code_requires_analysis');
});
test('image policy detects dimensions before decode and rejects decompression-sized photos', () => {
  assert.deepEqual(imageSize(4000, 2000), { width: 1600, height: 800 });
  assert.deepEqual(imageSize(800, 400), { width: 800, height: 400 });
  assert.throws(() => imageSize(100000, 100000));
  const bytes = new Uint8Array(24); bytes.set([137, 80, 78, 71]); bytes.set([73, 72, 68, 82], 12);
  const view = new DataView(bytes.buffer); view.setUint32(16, 4000); view.setUint32(20, 2000);
  assert.deepEqual(imageHeader(bytes), { type: 'image/png', width: 4000, height: 2000 });
  assert.equal(imageHeader(new Uint8Array([1, 2, 3])), null);
  assert.equal(isTextFile('src/app.ts'), true); assert.equal(isTextFile('video.mp4'), false);
});
test('large raw files are rejected before processor; user-controlled role cannot be substituted by input', async () => {
  let called = false;
  const files = service('large', { getRole: async () => ({ role: 'user', limit: 25 * 1024 ** 2 }), imageProcessor: async () => { called = true; throw Error('should not run'); } });
  const oversized = file(new Uint8Array(26 * 1024 * 1024), 'photo.jpg', 'image/jpeg');
  await assert.rejects(files.import(oversized, { role: 'admin' }), /Лимит исходного/);
  assert.equal(called, false);
});
test('inline image conversion is bounded, local-only and cancellation-aware', async () => {
  assert.equal(await blobDataUrl(new Blob(['abc'], { type: 'image/jpeg' })), 'data:image/jpeg;base64,YWJj');
  await assert.rejects(blobDataUrl(new Blob(['x'], { type: 'image/svg+xml' })));
  await assert.rejects(blobDataUrl(new Blob(['12345'], { type: 'image/jpeg' }), { maxBytes: 4 }));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(blobDataUrl(new Blob(['x'], { type: 'image/jpeg' }), { signal: controller.signal }), error => error.name === 'AbortError');
});
test('auth switch during image processing prevents write for stale request', async () => {
  let valid = true;
  const files = new FileService('switch', {
    authorize(uid) { assert.equal(uid, 'switch'); if (!valid) throw Error('account changed'); },
    getRole: async () => 'user',
    imageProcessor: async () => { valid = false; return { blob: new Blob(['jpeg'], { type: 'image/jpeg' }), width: 1, height: 1 }; }
  });
  await assert.rejects(files.import(file('photo', 'p.jpg', 'image/jpeg')), /account changed/);
});

test('protected per-user policy can reduce the role cap', async () => {
  const files = service('custom-policy', { getRole: async () => ({ role: 'user', limit: 10 }) });
  await assert.rejects(files.import(file('12345678901')), /Лимит исходного/);
  const metadata = await files.import(file('12345')); assert.equal(metadata.size, 5);
  await assert.rejects(files.import(file('123456')), /заполнено/);
});
