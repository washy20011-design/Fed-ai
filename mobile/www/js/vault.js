import {migrateFailoverPool} from './config.js';
import { readVaultEnvelope, writeVaultEnvelope } from './db.js';

const ITERATIONS = 310000;
const MAX_BYTES = 600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
function aad(uid) { return encoder.encode('fed-ai-local:vault:v2:' + uid); }
function base64(bytes) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(text);
}
function unbase64(text, max) {
  if (typeof text !== 'string' || text.length > Math.ceil(max / 3) * 4) throw new Error('Повреждён контейнер сейфа');
  let binary;
  try { binary = atob(text); } catch { throw new Error('Повреждён base64 сейфа'); }
  if (binary.length > max) throw new Error('Сейф превышает допустимый размер');
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
function validateUid(uid) {
  if (typeof uid !== 'string' || !uid || uid.includes('/') || uid.length > 128) throw new Error('Некорректный UID сейфа');
}
export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 1024) {
    throw new Error('Мастер-пароль должен содержать от 10 до 1024 символов');
  }
}
export function validateEnvelope(envelope) {
  if (!envelope || envelope.version !== 2 || envelope.kdf !== 'PBKDF2-SHA256' || envelope.cipher !== 'AES-256-GCM'
      || !Number.isInteger(envelope.iterations) || envelope.iterations < ITERATIONS || envelope.iterations > 1000000) {
    throw new Error('Неизвестный формат шифрованного сейфа');
  }
  const salt = unbase64(envelope.salt, 16), iv = unbase64(envelope.iv, 12);
  const ciphertext = unbase64(envelope.ciphertext, MAX_BYTES + 16);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) throw new Error('Повреждён контейнер сейфа');
  return { salt, iv, ciphertext };
}
function upgradePoolData(data){const result=migrateFailoverPool(data.keys,data.poolMigration2929||0);return result.version===(data.poolMigration2929||0)&&!result.added?data:{...data,keys:result.keys,poolMigration2929:result.version};}
function validateData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 1 || !Array.isArray(data.keys)) {
    throw new Error('Некорректное содержимое сейфа');
  }
  if (data.githubToken !== undefined && typeof data.githubToken !== 'string') throw new Error('Некорректный GitHub-токен');
  const ids = new Set();
  for (const entry of data.keys) {
    if (!entry || typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) || typeof entry.key !== 'string') {
      throw new Error('Некорректная запись ключа в сейфе');
    }
    ids.add(entry.id);
  }
  return JSON.parse(JSON.stringify(data));
}
async function derive(password, salt, iterations) {
  validatePassword(password);
  const bytes = encoder.encode(password);
  try {
    const material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } finally { bytes.fill(0); }
}
async function seal(uid, data, key, salt, iterations) {
  const plain = encoder.encode(JSON.stringify(validateData(data)));
  if (plain.byteLength > MAX_BYTES) throw new Error('Зашифрованный сейф ограничен 600 КБ');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  try {
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(uid) }, key, plain);
    return { version: 2, kdf: 'PBKDF2-SHA256', iterations, cipher: 'AES-256-GCM', salt: base64(salt), iv: base64(iv), ciphertext: base64(new Uint8Array(encrypted)), updatedAt: new Date().toISOString() };
  } finally { plain.fill(0); }
}
async function open(uid, envelope, password) {
  validateUid(uid);
  const { salt, iv, ciphertext } = validateEnvelope(envelope);
  const key = await derive(password, salt, envelope.iterations);
  let buffer;
  try {
    buffer = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(uid) }, key, ciphertext));
    return { key, salt, iterations: envelope.iterations, ciphertext: envelope.ciphertext, data: validateData(JSON.parse(decoder.decode(buffer))) };
  } catch { throw new Error('Неверный пароль, другой владелец или повреждённый сейф'); }
  finally { buffer?.fill(0); }
}
export async function encryptVault(uid, data, password) {
  validateUid(uid);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(password, salt, ITERATIONS);
  return seal(uid, data, key, salt, ITERATIONS);
}
export async function decryptVault(uid, envelope, password) {
  return (await open(uid, envelope, password)).data;
}

export class SecretVault {
  #uid;
  #session = null;
  #generation = 0;
  #timer = null;
  #queue = Promise.resolve();
  #idleMs;
  #lockListeners = new Set();
  constructor(uid, { idleMs = 5 * 60 * 1000 } = {}) {
    validateUid(uid);
    this.#uid = uid;
    this.#idleMs = Math.max(1000, idleMs);
  }
  get uid() { return this.#uid; }
  get unlocked() { return this.#session !== null; }
  #touch() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.lock(), this.#idleMs);
    this.#timer.unref?.();
  }
  #require() {
    if (!this.#session) throw new Error('Сначала разблокируйте сейф');
    this.#touch();
    return this.#session;
  }
  #serial(operation) {
    const generation = this.#generation;
    const result = this.#queue.catch(() => {}).then(() => {
      if (generation !== this.#generation) throw new Error('Операция сейфа отменена блокировкой');
      return operation(generation);
    });
    this.#queue = result;
    return result;
  }
  #same(generation) {
    if (generation !== this.#generation) throw new Error('Операция сейфа отменена блокировкой');
  }
  async exists() { return !!(await readVaultEnvelope(this.#uid)); }
  create(password) {
    return this.#serial(async generation => {
      if (await this.exists()) throw new Error('Сейф уже существует; введите его пароль');
      const envelope = await encryptVault(this.#uid, { version: 1, keys: [], githubToken: '' }, password);
      const session = await open(this.#uid, envelope, password);
      this.#same(generation);
      await writeVaultEnvelope(this.#uid, envelope, { expectedCiphertext: null });
      this.#same(generation);
      this.#session = session;
      this.#touch();
    });
  }
  unlock(password) {
    return this.#serial(async generation => {
      const envelope = await readVaultEnvelope(this.#uid);
      if (!envelope) throw new Error('Сейф ещё не создан');
      const session = await open(this.#uid, envelope, password);
      const next=upgradePoolData(session.data);
      if(JSON.stringify(next)!==JSON.stringify(session.data)){
        const migrated=await seal(this.#uid,next,session.key,session.salt,session.iterations);this.#same(generation);
        await writeVaultEnvelope(this.#uid,migrated,{expectedCiphertext:session.ciphertext});this.#same(generation);
        session.data=next;session.ciphertext=migrated.ciphertext;
      }
      this.#same(generation);
      this.#session = session;
      this.#touch();
    });
  }
  onLock(callback) {
    if (typeof callback !== 'function') throw new TypeError('Нужен обработчик блокировки сейфа');
    this.#lockListeners.add(callback);
    return () => this.#lockListeners.delete(callback);
  }
  lock() {
    this.#generation++;
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#session = null;
    for (const callback of this.#lockListeners) {
      try { callback(); } catch (error) { console.error('Fed AI vault lock observer failed:', error.name); }
    }
  }
  read() { return structuredClone(this.#require().data); }
  update(transform) {
    return this.#serial(async generation => {
      const session = this.#require(), candidate = structuredClone(session.data);
      const result = transform(candidate);
      if (result && typeof result.then === 'function') throw new Error('Изменение сейфа должно быть синхронным');
      const next = validateData(upgradePoolData(result ?? candidate));
      const envelope = await seal(this.#uid, next, session.key, session.salt, session.iterations);
      this.#same(generation);
      await writeVaultEnvelope(this.#uid, envelope, { expectedCiphertext: session.ciphertext });
      this.#same(generation);
      session.ciphertext = envelope.ciphertext;
      session.data = next;
      this.#touch();
      return structuredClone(next);
    });
  }
  changePassword(password) {
    return this.#serial(async generation => {
      const session = this.#require();
      const envelope = await encryptVault(this.#uid, session.data, password);
      const next = await open(this.#uid, envelope, password);
      this.#same(generation);
      await writeVaultEnvelope(this.#uid, envelope, { expectedCiphertext: session.ciphertext });
      this.#same(generation);
      this.#session = next;
      this.#touch();
    });
  }
  async exportEncrypted() {
    this.#require();
    return readVaultEnvelope(this.#uid);
  }
  importEncrypted(envelope, password, { replace = false } = {}) {
    return this.#serial(async generation => {
      const previous = await readVaultEnvelope(this.#uid);
      if (previous && !replace) throw new Error('Для замены локального сейфа нужно явное подтверждение');
      const session = await open(this.#uid, envelope, password);
      this.#same(generation);
      session.data=upgradePoolData(session.data);
      const normalized = await seal(this.#uid, session.data, session.key, session.salt, session.iterations);
      this.#same(generation);
      await writeVaultEnvelope(this.#uid, normalized, { expectedCiphertext: previous?.ciphertext ?? null });
      this.#same(generation);
      session.ciphertext = normalized.ciphertext;
      this.#session = session;
      this.#touch();
    });
  }
}
