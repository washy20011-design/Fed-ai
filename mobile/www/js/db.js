import { openDB } from 'idb';

const DATABASE = 'fed-ai-local-v1';
const MiB = 1024 * 1024;
export const FILE_LIMITS = Object.freeze({ user: 1024 * MiB, admin: 1024 * MiB });
export const RECORD_KINDS = Object.freeze(['chats', 'messages', 'projects', 'studio', 'settings', 'files']);
let opening;

function requireUid(uid) {
  if (typeof uid !== 'string' || !uid || uid.includes('/') || uid.length > 128) {
    throw new Error('Нужен корректный UID владельца');
  }
}
function requireId(id) {
  if (typeof id !== 'string' || !id || id.includes('/') || id.length > 1024) {
    throw new Error('Некорректный ID записи');
  }
}
function requireKind(kind) {
  if (!RECORD_KINDS.includes(kind)) throw new Error('Неизвестный раздел локальной базы');
}
const FORBIDDEN_FIELDS = /^(apiKey|githubToken|accessToken|refreshToken|password|masterPassword|authorization)$/i;
function assertRecord(value, seen = new WeakSet()) {
  if (typeof value === 'string' && /^data:[^,]*;base64,/i.test(value)) throw new Error('Data URL должны храниться как Blob, не в истории');
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) throw new Error('Циклическая структура записи');
  if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    throw new Error('Бинарные данные должны храниться в файловом хранилище');
  }
  seen.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.test(key)) throw new Error('Секреты разрешены только в зашифрованном сейфе');
    assertRecord(item, seen);
  }
  seen.delete(value);
}
export function jsonBytes(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
function safeRecord(value) {
  assertRecord(value);
  const serialized = JSON.stringify(value);
  if (typeof serialized !== 'string') throw new Error('Запись должна быть JSON-совместимой');
  if (new TextEncoder().encode(serialized).byteLength > 2 * MiB) {
    throw new Error('Запись больше 2 МБ; большие данные храните отдельными файлами');
  }
  return JSON.parse(serialized);
}
export function database() {
  if (!opening) {
    opening = openDB(DATABASE, 2, {
      upgrade(db, oldVersion, newVersion, transaction) {
        if (oldVersion < 1) {
        const records = db.createObjectStore('records', { keyPath: ['uid', 'kind', 'id'] });
        records.createIndex('byOwnerKind', ['uid', 'kind']);
        const files = db.createObjectStore('files', { keyPath: ['uid', 'id'] });
        files.createIndex('byOwner', 'uid');
        const outbox = db.createObjectStore('outbox', { keyPath: ['uid', 'kind', 'id'] });
        outbox.createIndex('byOwner', 'uid');
        db.createObjectStore('vaults', { keyPath: 'uid' });
        db.createObjectStore('fileUsage', { keyPath: 'uid' });
        }
        if (oldVersion < 2) transaction.objectStore('records').createIndex('byChat', ['uid', 'kind', 'data.chatId']);
      },
      blocking() { void opening?.then(db => db.close()); opening = undefined; },
      terminated() { opening = undefined; }
    }).catch(error => { opening = undefined; throw error; });
  }
  return opening;
}
export async function closeDatabase() {
  if (opening) (await opening).close();
  opening = undefined;
}
export async function getRecord(uid, kind, id) {
  requireUid(uid); requireKind(kind); requireId(id);
  const row = await (await database()).get('records', [uid, kind, id]);
  return row ? structuredClone(row.data) : null;
}
export async function listRecords(uid, kind, { limit = 200, before = Infinity } = {}) {
  requireUid(uid); requireKind(kind);
  const rows = await (await database()).getAllFromIndex('records', 'byOwnerKind', [uid, kind]);
  return rows.filter(row => row.updatedAt < before)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .slice(0, Math.max(1, Math.min(1000, limit)))
    .map(row => ({ id: row.id, ...structuredClone(row.data) }));
}
export async function putRecord(uid, kind, id, value, { cloud = true } = {}) {
  requireUid(uid); requireKind(kind); requireId(id);
  const data = safeRecord(value), revision = crypto.randomUUID(), updatedAt = Date.now();
  if (cloud && jsonBytes(data) >= 50 * 1024) throw new Error('Облачная запись должна быть меньше 50 КБ');
  const tx = (await database()).transaction(['records', 'outbox'], 'readwrite');
  await tx.objectStore('records').put({ uid, kind, id, data, revision, updatedAt });
  if (cloud) await tx.objectStore('outbox').put({ uid, kind, id, data, revision, updatedAt, operation: 'put' });
  await tx.done;
  return { id, revision };
}
export async function removeRecord(uid, kind, id, { cloud = true } = {}) {
  requireUid(uid); requireKind(kind); requireId(id);
  const tx = (await database()).transaction(['records', 'outbox'], 'readwrite');
  await tx.objectStore('records').delete([uid, kind, id]);
  if (cloud) await tx.objectStore('outbox').put({ uid, kind, id, revision: crypto.randomUUID(), updatedAt: Date.now(), operation: 'delete' });
  else await tx.objectStore('outbox').delete([uid, kind, id]);
  await tx.done;
}
// A remote snapshot must never overwrite an unacknowledged local edit.
export async function applyRemote(uid, kind, id, data) {
  requireUid(uid); requireKind(kind); requireId(id);
  const clean = data === null ? null : safeRecord(data);
  const tx = (await database()).transaction(['records', 'outbox'], 'readwrite');
  if (await tx.objectStore('outbox').get([uid, kind, id])) { await tx.done; return false; }
  if (clean === null) await tx.objectStore('records').delete([uid, kind, id]);
  else await tx.objectStore('records').put({ uid, kind, id, data: clean, revision: 'remote', updatedAt: Date.now() });
  await tx.done;
  return true;
}
export async function pendingJobs(uid, limit = 50) {
  requireUid(uid);
  const rows = await (await database()).getAllFromIndex('outbox', 'byOwner', uid);
  return rows.sort((a, b) => a.updatedAt - b.updatedAt).slice(0, Math.max(1, Math.min(200, limit)));
}
export async function acknowledgeJob(job) {
  requireUid(job.uid); requireKind(job.kind); requireId(job.id);
  const tx = (await database()).transaction('outbox', 'readwrite');
  const key = [job.uid, job.kind, job.id], current = await tx.store.get(key);
  if (current?.revision === job.revision) await tx.store.delete(key);
  await tx.done;
}
export function fileLimit(role) { return role === 'admin' ? FILE_LIMITS.admin : FILE_LIMITS.user; }
export async function putFile(uid, blob, { id = crypto.randomUUID(), name = 'file', projectId = null, role = 'user', cloud = false, maxBytes } = {}) {
  requireUid(uid); requireId(id);
  if (!(blob instanceof Blob)) throw new Error('Ожидался файл Blob');
  const limit = maxBytes === undefined ? fileLimit(role) : Math.min(fileLimit(role), maxBytes);
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('Некорректный лимит файлов');
  if (blob.size > limit) throw new Error(`Лимит файла: ${limit / MiB} МБ`);
  const metadata = { name: String(name).slice(0, 1024), size: blob.size, type: blob.type || 'application/octet-stream', projectId, localId: id, createdAt: new Date().toISOString() };
  if (jsonBytes(metadata) >= 50 * 1024) throw new Error('Метаданные файла слишком велики');
  const tx = (await database()).transaction(['files', 'fileUsage', 'records', 'outbox'], 'readwrite');
  const previous = await tx.objectStore('files').get([uid, id]);
  const usage = await tx.objectStore('fileUsage').get(uid);
  const used = Math.max(0, (usage?.bytes || 0) - (previous?.metadata.size || 0)) + blob.size;
  if (used > limit) {
    tx.abort();
    await tx.done.catch(() => {});
    throw new Error(`Локальное хранилище заполнено: лимит ${limit / MiB} МБ`);
  }
  await tx.objectStore('files').put({ uid, id, blob, metadata });
  await tx.objectStore('fileUsage').put({ uid, bytes: used });
  if (cloud) {
    const revision = crypto.randomUUID(), updatedAt = Date.now(), kind = 'files';
    await tx.objectStore('records').put({ uid, kind, id, data: metadata, revision, updatedAt });
    await tx.objectStore('outbox').put({ uid, kind, id, data: metadata, revision, updatedAt, operation: 'put' });
  }
  await tx.done;
  return { id, ...metadata };
}
export async function getFile(uid, id) {
  requireUid(uid); requireId(id);
  return (await database()).get('files', [uid, id]);
}
export async function listFiles(uid) {
  requireUid(uid);
  const tx = (await database()).transaction('files');
  const result = [];
  let cursor = await tx.store.index('byOwner').openCursor(uid);
  while (cursor) { result.push({ id: cursor.value.id, ...cursor.value.metadata }); cursor = await cursor.continue(); }
  await tx.done;
  return result;
}
export async function removeFile(uid, id, { cloud = false } = {}) {
  requireUid(uid); requireId(id);
  const tx = (await database()).transaction(['files', 'fileUsage', 'records', 'outbox'], 'readwrite');
  const row = await tx.objectStore('files').get([uid, id]);
  if (row) {
    const usage = await tx.objectStore('fileUsage').get(uid);
    await tx.objectStore('files').delete([uid, id]);
    await tx.objectStore('fileUsage').put({ uid, bytes: Math.max(0, (usage?.bytes || 0) - row.metadata.size) });
  }
  if (cloud) {
    await tx.objectStore('records').delete([uid, 'files', id]);
    await tx.objectStore('outbox').put({ uid, kind: 'files', id, revision: crypto.randomUUID(), updatedAt: Date.now(), operation: 'delete' });
  }
  await tx.done;
}
export async function storageStatus(uid) {
  requireUid(uid);
  const usage = await (await database()).get('fileUsage', uid);
  const browser = typeof navigator !== 'undefined' ? await navigator.storage?.estimate?.().catch(() => null) : null;
  return { fileBytes: usage?.bytes || 0, browserUsage: browser?.usage ?? null, browserQuota: browser?.quota ?? null };
}
export async function readVaultEnvelope(uid) {
  requireUid(uid);
  return (await (await database()).get('vaults', uid))?.envelope ?? null;
}
export async function writeVaultEnvelope(uid, envelope, { expectedCiphertext } = {}) {
  requireUid(uid);
  if (!envelope || envelope.version !== 2 || envelope.cipher !== 'AES-256-GCM' || typeof envelope.ciphertext !== 'string'
      || Object.keys(envelope).some(key => !['version','kdf','iterations','cipher','salt','iv','ciphertext','updatedAt'].includes(key))) {
    throw new Error('В хранилище сейфа разрешён только шифрованный контейнер');
  }
  const tx = (await database()).transaction('vaults', 'readwrite');
  const current = await tx.store.get(uid);
  if (expectedCiphertext !== undefined && (current?.envelope.ciphertext ?? null) !== expectedCiphertext) {
    tx.abort();
    await tx.done.catch(() => {});
    throw new Error('Сейф изменён в другом окне; заблокируйте и откройте его заново');
  }
  await tx.store.put({ uid, envelope: structuredClone(envelope) });
  await tx.done;
}
export async function deleteVaultEnvelope(uid) {
  requireUid(uid);
  await (await database()).delete('vaults', uid);
}
export async function eraseLocalAccount(uid) {
  requireUid(uid);
  const tx = (await database()).transaction(['records', 'files', 'outbox', 'vaults', 'fileUsage'], 'readwrite');
  for (const storeName of ['records', 'files', 'outbox']) {
    let cursor = await tx.objectStore(storeName).openCursor();
    while (cursor) {
      if (cursor.value.uid === uid) await cursor.delete();
      cursor = await cursor.continue();
    }
  }
  await tx.objectStore('vaults').delete(uid);
  await tx.objectStore('fileUsage').delete(uid);
  await tx.done;
}

export async function chatRows(uid, chatId) {
  requireUid(uid); requireId(chatId);
  return (await (await database()).getAllFromIndex('records', 'byChat', [uid, 'messages', chatId]))
    .map(row => ({ id: row.id, data: row.data }));
}
export async function putRecordsAtomic(uid, kind, rows, { removeIds = [], cloud = true } = {}) {
  requireUid(uid); requireKind(kind);
  const clean = rows.map(row => {
    requireId(row.id);
    const data = safeRecord(row.data);
    if (cloud && jsonBytes(data) >= 50 * 1024) throw new Error('Облачная запись должна быть меньше 50 КБ');
    return { id: row.id, data };
  });
  removeIds.forEach(requireId);
  const revision = crypto.randomUUID(), updatedAt = Date.now();
  const tx = (await database()).transaction(['records', 'outbox'], 'readwrite');
  for (const id of removeIds) {
    await tx.objectStore('records').delete([uid, kind, id]);
    if (cloud) await tx.objectStore('outbox').put({ uid, kind, id, operation: 'delete', revision, updatedAt });
    else await tx.objectStore('outbox').delete([uid, kind, id]);
  }
  for (const row of clean) {
    await tx.objectStore('records').put({ uid, kind, ...row, revision, updatedAt });
    if (cloud) await tx.objectStore('outbox').put({ uid, kind, ...row, operation: 'put', revision, updatedAt });
    else await tx.objectStore('outbox').delete([uid, kind, row.id]);
  }
  await tx.done;
}

// Portable backup is local data only: never settings, credentials, entitlement or vaults.
export async function restorePortableBackup(uid, backup) {
  requireUid(uid);
  if(backup?.format!=='klee-local-backup'||backup.version!==1||!Array.isArray(backup.records)||!Array.isArray(backup.files)||backup.records.length>100000||backup.files.length>5000)throw new Error('Неверный формат резервной копии');
  const seen=new Set(),records=backup.records.map(row=>{
    if(!['chats','messages','projects'].includes(row.kind))throw new Error('Недопустимый тип записи');requireId(row.id);
    const key=row.kind+':'+row.id;if(seen.has(key))throw new Error('Повтор записи');seen.add(key);
    const data=safeRecord(row.data);if(row.kind==='chats')delete data.pendingRequest;return {uid,kind:row.kind,id:row.id,data,revision:crypto.randomUUID(),updatedAt:Date.now()};
  });
  let total=0;const fileIds=new Set(),files=backup.files.map(row=>{requireId(row.id);if(fileIds.has(row.id)||typeof row.base64!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(row.base64)||row.base64.length%4)throw new Error('Некорректный файл');fileIds.add(row.id);const raw=atob(row.base64);total+=raw.length;if(total>512*MiB)throw new Error('Копия превышает 512 МБ');const blob=new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type:String(row.type||'application/octet-stream').slice(0,128)});return {uid,id:row.id,blob,metadata:{name:String(row.name||'file').slice(0,1024),size:blob.size,type:blob.type,localId:row.id,projectId:typeof row.projectId==='string'?row.projectId:null,createdAt:new Date().toISOString()}};});
  const tx=(await database()).transaction(['records','files','fileUsage','outbox'],'readwrite');
  let added=0;for(const f of files){const previous=await tx.objectStore('files').get([uid,f.id]);added+=f.blob.size-(previous?.blob?.size||0);await tx.objectStore('files').put(f);}
  const usage=await tx.objectStore('fileUsage').get(uid),bytes=Math.max(0,(usage?.bytes||0)+added);if(bytes>512*MiB){tx.abort();await tx.done.catch(()=>{});throw new Error('Недостаточно места: лимит импорта 512 МБ');}
  for(const row of records){await tx.objectStore('records').put(row);await tx.objectStore('outbox').delete([uid,row.kind,row.id]);}
  await tx.objectStore('fileUsage').put({uid,bytes});await tx.done;
  return {records:records.length,files:files.length};
}
