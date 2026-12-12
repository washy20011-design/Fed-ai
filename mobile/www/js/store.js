import {initializeWeeklyUsage} from './usage-repair.js';
export {savedAccounts,removeSavedAccount} from './auth.js';
import {clearObsoleteModelCache,CATALOG_VERSION,migrateCatalogSettings,migrateSlots} from './catalog-migration.js';
import {sanitizeChatPolicy} from './chat-policy.js';
import {normalizeDepth} from './depth.js';
import {DEFAULT_SEARCH_QUERY_PROMPT} from './search-query-policy.js';
import {requireJpegDataUrl,jpegDataBlob,imageDataBlob,isImageAttachment,imageTokenCost,safeTokenText,validJpegDataUrl} from './vision-data.js';
export { MAX_REQUEST_TOKENS, IMAGE_INPUT_TOKENS } from './api-budget.js';
export { requestHistory, attachmentReference, attachmentCharacters } from './request-history.js';
import { normalizeGitHubToken, normalizeGitHubRepository } from './github-fields.js';
import { openDB } from 'idb';
import {
  DEFAULT_FAILOVER_KEY,FAILOVER_POOL_VERSION,migrateFailoverPool,DEFAULT_BASE_URL, SETTINGS_VERSION, SESSION_CACHE_KEY, UI_CACHE_PREFIX, GATEWAY_MAX_KEYS,
  PROFILE_PLANS, normalizePlan, normalizeEffort, normalizeQuickModels, getModelCatalog, resolveQuickModels, normalizeBaseUrl, normalizeModel, normalizeUsage, sanitizeModelsRouting, createDefaultModelsRouting
} from './config.js';

const DB_NAME = 'fed-ai-gateway-settings';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const errors = new Set(['', 'auth', 'credit', 'forbidden', 'rate_limit', 'timeout', 'network', 'server', 'protocol', 'request']);
const queues = new Map();
let opening;

function ownerId(uid) {
  if (typeof uid !== 'string' || !uid || uid.length > 128 || /[/\u0000-\u001f]/.test(uid)) {
    throw new Error('Нужен UID владельца настроек');
  }
  return uid;
}
function database() {
  if (!opening) opening = openDB(DB_NAME,2,{
    upgrade(db,oldVersion,newVersion,tx){
      if(oldVersion<1){db.createObjectStore('deviceKeys');db.createObjectStore('settings');}
      // Replace legacy large JSON/base64 sidecars with lossless Blob storage, in-place.
      if(oldVersion<2){const request=tx.objectStore('settings').openCursor();request.then(async function migrate(cursor){while(cursor){if(typeof cursor.key==='string'&&cursor.key.startsWith('vision-message:')&&Array.isArray(cursor.value)){const images=cursor.value.map(item=>{const copy={...item};if(copy.dataUrl){try{copy.blob=jpegDataBlob(copy.dataUrl);}catch{copy.legacyUnreadableBlob=new Blob([copy.dataUrl],{type:'text/plain'});}delete copy.dataUrl;}return copy;});await cursor.update(images);}cursor=await cursor.continue();}});}
    },
    blocking() { void opening?.then(db => db.close()); opening = undefined; },
    terminated() { opening = undefined; }
  }).catch(error => { opening = undefined; throw error; });
  return opening;
}
function serial(uid, operation) {
  const previous = queues.get(uid) || Promise.resolve();
  const result = previous.catch(() => {}).then(operation);
  queues.set(uid, result);
  const cleanup = () => { if (queues.get(uid) === result) queues.delete(uid); };
  result.then(cleanup, cleanup);
  return result;
}
function exclusive(uid, operation) {
  ownerId(uid);
  return serial(uid, () => globalThis.navigator?.locks?.request
    ? navigator.locks.request(`${DB_NAME}:${uid}`, operation)
    : operation());
}
function finite(value, fallback = 0) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}
function keyEntry(raw, legacyBaseUrl = DEFAULT_BASE_URL) {
  const item = typeof raw === 'string' ? { key: raw } : raw;
  if (!item || typeof (item.key ?? item.apiKey) !== 'string') return null;
  const key = (item.key ?? item.apiKey).trim();
  if (!key || key.length > 8192 || /\s/.test(key)) return null;
  const baseUrl = normalizeBaseUrl(item.baseUrl ?? legacyBaseUrl);
  const title = item.label ?? item.name;
  const name = typeof title === 'string' && !/sk-|[\r\n]/i.test(title) && !title.includes(key) ? title.slice(0, 100) : 'API-ключ';
  return {
    id: typeof item.id === 'string' && /^[\w-]{1,128}$/.test(item.id) ? item.id : crypto.randomUUID(),
    manualTokenLimit: normalizeManualTokenLimit(item.manualTokenLimit), role:item.role==='failover'?'failover':'primary',
    label: name, name, baseUrl, key, apiKey: key, addedAt: Number.isSafeInteger(item.addedAt) && item.addedAt >= 0 ? item.addedAt : 0,
    enabled: item.enabled !== false,
    status: ['active', 'error', 'temporary'].includes(item.status) ? item.status : 'active',
    cooldownUntil: finite(item.cooldownUntil),
    lastError: errors.has(item.lastError) ? item.lastError : '',
    successes: Math.floor(finite(item.successes)),
    latencyMs: Number.isFinite(item.latencyMs) && item.latencyMs >= 0 ? Math.round(item.latencyMs) : null
  };
}
function savedQuickModels(value, routing) {
  try { return normalizeQuickModels(value, { nullable: true, catalog: getModelCatalog(routing) }); }
  catch { return null; }
}
function cachedGateway(value) {
  if (!value) return null;
  try { return sanitizeSharedGateway(value); } catch { return null; }
}
export function sanitizeSettings(raw = {}) {
  const input = migrateCatalogSettings(raw && typeof raw === 'object' ? raw : {});
  let baseUrl;
  try { baseUrl = normalizeBaseUrl(input.baseUrl); } catch { baseUrl = DEFAULT_BASE_URL; }
  const keys = [], seenKeys = new Set(), seenIds = new Set();
  for (const rawKey of Array.isArray(input.keys) ? input.keys : []) {
    const entry = keyEntry(rawKey, baseUrl);
    if (!entry || seenKeys.has(entry.baseUrl + '\n' + entry.key)) continue;
    if (seenIds.has(entry.id)) entry.id = crypto.randomUUID();
    seenKeys.add(entry.baseUrl + '\n' + entry.key); seenIds.add(entry.id); keys.push(entry);
  }
  return {
    catalogVersion: input.catalogVersion,
    poolMigration2929:{device:finite(input.poolMigration2929?.device),shared:finite(input.poolMigration2929?.shared)},
    sharedFailoverPublished2929:input.sharedFailoverPublished2929===true,
    ...(Object.hasOwn(input,'sharedFailoverOverride2929')?{sharedFailoverOverride2929:input.sharedFailoverOverride2929?keyEntry(input.sharedFailoverOverride2929):null}:{}),
    version: SETTINGS_VERSION, baseUrl, model: normalizeModel(input.model, input.plan),
    theme: ['system', 'auto', 'light', 'dark'].includes(input.theme) ? input.theme : 'auto',
    services: {
      autoSearch: input.services?.autoSearch !== false,
      searchRewrite: input.services?.searchRewrite !== false,
      searchQueryInstruction: typeof input.services?.searchQueryInstruction==='string'&&input.services.searchQueryInstruction.trim()?input.services.searchQueryInstruction.trim().slice(0,1600):DEFAULT_SEARCH_QUERY_PROMPT,
      searchProvider: ['auto','ddg','tavily'].includes(input.services?.searchProvider) ? input.services.searchProvider : 'auto',
      tavilyKey: typeof input.services?.tavilyKey === 'string' ? input.services.tavilyKey.trim().slice(0,8192) : (typeof input.services?.searchKey === 'string' && input.services.searchKey.startsWith('tvly-') ? input.services.searchKey.trim().slice(0,8192) : ''),
      searchUrl: typeof input.services?.searchUrl === 'string' ? input.services.searchUrl.trim().slice(0, 2048) : '',
      searchKey: typeof input.services?.searchKey === 'string' ? input.services.searchKey.trim().slice(0, 8192) : ''
    },
    sharedGateway: cachedGateway(input.sharedGateway),
    modelsRouting: input.modelsRouting == null ? null : sanitizeModelsRouting(input.modelsRouting),
    quickModels: savedQuickModels(input.quickModels, input.modelsRouting),
    effort: normalizeEffort(input.effort),
    depth: normalizeDepth(input.depth),
    chatPolicy: (()=>{try{return input.chatPolicy?sanitizeChatPolicy(input.chatPolicy):null;}catch{return null;}})(),
    usage: input.usage?initializeWeeklyUsage(input.usage,input.plan):null,
    keys, updatedAt: finite(input.updatedAt)
  };
}
async function deviceKey(db, uid, create) {
  const existing = await db.get('deviceKeys', uid);
  if (existing) return existing;
  if (!create) throw new Error('Ключ устройства утрачен. Введите API-ключи заново; данные не перезаписаны.');
  const candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const tx = db.transaction('deviceKeys', 'readwrite');
  const winner = await tx.store.get(uid);
  if (!winner) await tx.store.put(candidate, uid);
  await tx.done;
  return winner || candidate;
}
function aad(uid) { return encoder.encode(`${DB_NAME}:${SETTINGS_VERSION}:${uid}`); }
async function read(uid) {
  clearObsoleteModelCache();
  const db = await database(), row = await db.get('settings', uid);
  if (!row) return sanitizeSettings();
  if (row.version !== SETTINGS_VERSION) throw new Error('Неподдерживаемая версия настроек');
  const key = await deviceKey(db, uid, false);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv, additionalData: aad(uid) }, key, row.ciphertext);
  } catch { throw new Error('Не удалось расшифровать настройки. Автоматическая перезапись отключена.'); }
  const original=JSON.parse(decoder.decode(plain));
  const result=sanitizeSettings(original);
  if(!(original.catalogVersion>=CATALOG_VERSION))return write(uid,result);
  return result;
}
async function write(uid, value) {
  if (value.sharedGateway !== undefined && value.sharedGateway !== null) sanitizeSharedGateway(value.sharedGateway);
  const data = sanitizeSettings(value);
  // При сохранении ошибки ввода URL не маскируются значением по умолчанию.
  data.baseUrl = normalizeBaseUrl(value.baseUrl);
  data.updatedAt = Date.now();
  const db = await database();
  const exists = await db.get('settings', uid);
  const key = await deviceKey(db, uid, !exists);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(uid) }, key, encoder.encode(JSON.stringify(data))
  );
  await db.put('settings', { version: SETTINGS_VERSION, iv, ciphertext }, uid);
  return structuredClone(data);
}
export function loadSettings(uid) {
  return exclusive(uid, () => read(uid));
}
export function updateSettings(uid, change) {
  return exclusive(uid, async () => {
    const current = await read(uid);
    const patch = typeof change === 'function' ? await change(structuredClone(current)) : change;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Нужен объект настроек');
    return write(uid, { ...current, ...patch });
  });
}
export function saveConnection(uid, { baseUrl, keys }) {
  if (!Array.isArray(keys)) throw new TypeError('keys должен быть массивом');
  return updateSettings(uid, current => {
    const fallback = normalizeBaseUrl(baseUrl ?? current.baseUrl);
    const normalized = keys.map(value => keyEntry(value, fallback));
    if (normalized.some(entry => !entry)) throw new Error('Удалите пустые/некорректные ключи перед сохранением');
    return { baseUrl: fallback, keys: normalized };
  });
}
export function resetSettings(uid) {
  return exclusive(uid, async () => {
    const db = await database();
    const tx = db.transaction(['settings', 'deviceKeys'], 'readwrite');
    await tx.objectStore('settings').delete(uid);
    await tx.objectStore('deviceKeys').delete(uid);
    await tx.done;
  });
}

// This is a cache of a deliberately shared document, not a secret-distribution mechanism.
export function sanitizeSharedGateway(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('Нужен объект общего шлюза');
  if (raw.version !== undefined && raw.version !== 1) throw new Error('Неподдерживаемая версия общего шлюза');
  if (!Array.isArray(raw.keys) || raw.keys.length > GATEWAY_MAX_KEYS) {
    throw new Error(`В общем пуле допускается до ${GATEWAY_MAX_KEYS} ключей`);
  }
  const keys = [], secrets = new Set(), ids = new Set();
  for (const [index, value] of raw.keys.entries()) {
    const input = typeof value === 'string' ? { key: value } : value;
    if (input?.id !== undefined && (typeof input.id !== 'string' || !/^[\w-]{1,128}$/.test(input.id))) throw new Error('Некорректный ID общего ключа');
    const entry = keyEntry(input && { ...input, id: input.id || `shared-key-${index + 1}` }, normalizeBaseUrl(raw.baseUrl));
    if (!entry) throw new Error('Общий пул содержит некорректный ключ');
    if (secrets.has(entry.baseUrl + '\n' + entry.key)) continue;
    if (ids.has(entry.id)) throw new Error('ID общих ключей должны быть уникальными');
    secrets.add(entry.baseUrl + '\n' + entry.key); ids.add(entry.id);
    keys.push({ role:entry.role, manualTokenLimit: entry.manualTokenLimit, id: entry.id, name: entry.name, label: entry.label, baseUrl: entry.baseUrl, apiKey: entry.key, key: entry.key, enabled: entry.enabled, addedAt: entry.addedAt });
  }
  const revision = raw.revision === undefined ? 0 : raw.revision;
  const updatedAt = raw.updatedAt === undefined ? 0 : raw.updatedAt;
  if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(updatedAt) || updatedAt < 0) {
    throw new Error('Некорректная ревизия или время общего шлюза');
  }
  const updatedBy = raw.updatedBy === undefined || raw.updatedBy === '' ? '' : ownerId(raw.updatedBy);
  return { version: 1, baseUrl: normalizeBaseUrl(raw.baseUrl), keys, revision, updatedAt, updatedBy };
}
export async function saveSharedGatewayCache(uid, value) {
  const gateway = sanitizeSharedGateway(value);
  const saved=await updateSettings(uid,current=>{
    if(Object.hasOwn(current,'sharedFailoverOverride2929')){
      const incoming=gateway.keys.find(entry=>entry.id===DEFAULT_FAILOVER_KEY.id);
      if(incoming||current.sharedFailoverPublished2929){
        const state={...current,sharedFailoverOverride2929:incoming||null};
        return {sharedFailoverOverride2929:incoming||null,sharedFailoverPublished2929:true,sharedGateway:applySharedFailover(state,gateway)};
      }
    }
    return {sharedGateway:applySharedFailover(current,gateway)};
  });
  return structuredClone(saved.sharedGateway);
}
export async function loadSharedGatewayCache(uid) {
  return structuredClone((await loadSettings(uid)).sharedGateway);
}
export async function clearSharedGatewayCache(uid) {
  await updateSettings(uid, { sharedGateway: null });
}
// Encrypted, per-UID cache. Preserve envelope/AAD version 1 and all existing keys.
// These helpers do not publish to Firestore or grant authorization.
export async function saveModelsRoutingCache(uid, value) {
  const modelsRouting = sanitizeModelsRouting(value);
  await updateSettings(uid, { modelsRouting });
  return structuredClone(modelsRouting);
}
export async function loadModelsRoutingCache(uid, { defaults = false } = {}) {
  const cached = (await loadSettings(uid)).modelsRouting;
  return cached ? structuredClone(cached) : defaults ? createDefaultModelsRouting() : null;
}
export async function clearModelsRoutingCache(uid) {
  await updateSettings(uid, { modelsRouting: null });
}

export async function saveUsageCache(uid, value) {
  const usage = normalizeUsage(value);
  if (!usage) throw new Error('Некорректные счётчики или интервалы учёта токенов');
  await updateSettings(uid, { usage });
  return structuredClone(usage);
}
export async function loadUsageCache(uid) { return structuredClone((await loadSettings(uid)).usage); }

function sessionSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try { ownerId(raw.uid); } catch { return null; }
  if (typeof raw.email !== 'string' || raw.email.length > 320 || typeof raw.name !== 'string' || raw.name.length > 120) return null;
  if (!['user', 'moderator', 'admin', 'owner'].includes(raw.role) || (!PROFILE_PLANS.includes(raw.plan)&&raw.plan!=='free')) return null;
  if (typeof raw.disabled !== 'boolean' || !Number.isSafeInteger(raw.updatedAt) || raw.updatedAt < 0) return null;
  return { uid: raw.uid, email: raw.email, name: raw.name, role: raw.role, plan: normalizePlan(raw.plan),
    isAdmin: raw.isAdmin === true, disabled: raw.disabled, updatedAt: raw.updatedAt };
}
// Synchronous, cosmetic only. Never use this snapshot as Firebase authorization.
// A cache does not expire merely because the user is offline.
export function readSessionSnapshot() {
  try { return sessionSnapshot(JSON.parse(globalThis.localStorage.getItem(SESSION_CACHE_KEY) || 'null')); }
  catch { return null; }
}
export function writeSessionSnapshot(value) {
  const snapshot = sessionSnapshot({ ...value, updatedAt: Date.now() });
  if (!snapshot) throw new Error('Некорректный снимок сеанса');
  try { globalThis.localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(snapshot)); return true; }
  catch { return false; }
}
export function clearSessionSnapshot(expectedUid) {
  try {
    const current = readSessionSnapshot();
    if (expectedUid !== undefined && current && current.uid !== expectedUid) return false;
    globalThis.localStorage.removeItem(SESSION_CACHE_KEY); return true;
  } catch { return false; }
}
function uiSnapshot(value, planId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const chatId = value.chatId === null || value.chatId === undefined ? null : value.chatId;
  if (chatId !== null && (typeof chatId !== 'string' || !chatId || chatId.length > 256 || /[/\u0000-\u001f]/.test(chatId))) return null;
  return { chatId, model: normalizeModel(value.model, planId), effort: normalizeEffort(value.effort),
    quickModels: savedQuickModels(value.quickModels, value.modelsRouting),
    theme: ['system', 'auto', 'light', 'dark'].includes(value.theme) ? value.theme : 'system' };
}
export function readUiSnapshot(uid, planId) {
  ownerId(uid);
  try { return uiSnapshot(JSON.parse(globalThis.localStorage.getItem(UI_CACHE_PREFIX + uid) || 'null'), planId); }
  catch { return null; }
}
export function writeUiSnapshot(uid, value, planId) {
  ownerId(uid); const snapshot = uiSnapshot(value, planId);
  if (!snapshot) throw new Error('Некорректный снимок интерфейса');
  try { globalThis.localStorage.setItem(UI_CACHE_PREFIX + uid, JSON.stringify(snapshot)); return true; }
  catch { return false; }
}
export function clearUiSnapshot(uid) {
  ownerId(uid);
  try { globalThis.localStorage.removeItem(UI_CACHE_PREFIX + uid); return true; }
  catch { return false; }
}

// Per-UID encrypted persistence survives restarts and APK updates without changing AAD or DB names.
export function readQuickModelsSnapshot(uid, routing) {
  ownerId(uid);
  try {
    const key=UI_CACHE_PREFIX+'quick-models:'+uid, marker=key+':catalog-version';
    let value=JSON.parse(globalThis.localStorage.getItem(key)||'null');
    if(Number(globalThis.localStorage.getItem(marker))<CATALOG_VERSION){
      value=migrateSlots(value);
      if(value!==null)globalThis.localStorage.setItem(key,JSON.stringify(value));
      globalThis.localStorage.setItem(marker,String(CATALOG_VERSION));
    }
    return normalizeQuickModels(value, {
      nullable: true, catalog: getModelCatalog(routing)
    });
  } catch { return null; }
}
function writeQuickModelsSnapshot(uid, slots) {
  ownerId(uid);
  try {
    const key = UI_CACHE_PREFIX + 'quick-models:' + uid;
    globalThis.localStorage.setItem(key+':catalog-version',String(CATALOG_VERSION));
    if (slots === null) globalThis.localStorage.removeItem(key);
    else globalThis.localStorage.setItem(key, JSON.stringify(slots));
    return true;
  } catch { return false; }
}
export async function saveQuickModels(uid, slots, routing) {
  const settings = await updateSettings(uid, current => ({ quickModels: normalizeQuickModels(slots, {
    nullable: true, catalog: getModelCatalog(routing ?? current.modelsRouting)
  }) }));
  writeQuickModelsSnapshot(uid, settings.quickModels);
  return settings;
}
export async function loadQuickModels(uid, routing) {
  const settings = await loadSettings(uid), config = routing ?? settings.modelsRouting;
  return resolveQuickModels(settings.quickModels ?? readQuickModelsSnapshot(uid, config), config);
}
export async function resetQuickModels(uid) { return saveQuickModels(uid, null); }
export async function saveEffort(uid, value) { return updateSettings(uid, { effort: normalizeEffort(value) }); }
export async function loadEffort(uid) { return (await loadSettings(uid)).effort; }

// A cached document is display data, not proof of role or authorization.
export function isFreshSnapshot(snapshot) {
  return !!snapshot && snapshot.metadata?.fromCache === false && snapshot.metadata?.hasPendingWrites === false;
}

// Cosmetic local token ledger. No credentials are stored here, only opaque key identities.
export const KEY_SPEND_PREFIX = 'klee:key-spend:v1:';
export function keySpendStorageKey(uid, identity) {
  ownerId(uid);
  if (!/^key-metrics-[a-f0-9]{64}$/.test(identity)) throw new Error('Некорректный ID счётчика');
  return KEY_SPEND_PREFIX + encodeURIComponent(uid) + ':' + identity;
}
export function readLocalKeySpend(uid, identity) {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(keySpendStorageKey(uid, identity)) || 'null');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value;
  } catch { return null; }
}
export function writeLocalKeySpend(uid, identity, value) {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(keySpendStorageKey(uid, identity), JSON.stringify(value));
    return true;
  } catch { return false; }
}
export function normalizeManualTokenLimit(value) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).replace(/\s/g, '');
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error('Ручной лимит: введите целое неотрицательное число токенов');
  return Number(text);
}

// Context memory lives in the chat/workspace record, not in the weekly spend ledger.
// Kept separate so editing/resetting the active window cannot erase metered usage.
export function normalizeCompactedMemory(memory) {
  if (memory == null) return null;
  if (typeof memory.summary !== 'string' || memory.summary.length > 40000 || typeof memory.boundaryId !== 'string' || !memory.boundaryId || memory.boundaryId.length > 128) throw new Error('Некорректная память контекста');
  return {
    summary: memory.summary, boundaryId: memory.boundaryId,
    count: Math.max(0, Math.floor(Number(memory.count) || 0)),
    freedTokens: Math.max(0, Math.floor(Number(memory.freedTokens) || 0)),
    mode: memory.mode === 'local-lossy' ? 'local-lossy' : 'model',
    updatedAt: typeof memory.updatedAt === 'string' ? memory.updatedAt : new Date().toISOString()
  };
}

// User-requested direct PAT storage. Never sync this record or include it in AI payloads.
const GITHUB_LOCAL_PREFIX = 'klee-github-direct-v1:';
export function readGitHubConnection(uid) {
  ownerId(uid);
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(GITHUB_LOCAL_PREFIX + uid) || '{}');
    return { token:typeof value.token === 'string' ? value.token : '', repository:typeof value.repository === 'string' ? value.repository : '', branch:typeof value.branch === 'string' && value.branch ? value.branch : 'main', login:typeof value.login === 'string' ? value.login : '' };
  } catch { return { token:'', repository:'', branch:'main', login:'' }; }
}
export function saveGitHubConnection(uid, value) {
  ownerId(uid);
  const token=normalizeGitHubToken(value?.token),repository=value?.repository?normalizeGitHubRepository(value.repository):'';
  if (!globalThis.localStorage) throw new Error('Локальное хранилище недоступно');
  const data = { token, repository, branch:String(value.branch||'').trim() || 'main', login:value.login || '' };
  globalThis.localStorage.setItem(GITHUB_LOCAL_PREFIX + uid, JSON.stringify(data));
  return { ...data };
}
export function clearGitHubConnection(uid) { ownerId(uid); globalThis.localStorage?.removeItem(GITHUB_LOCAL_PREFIX + uid); }

export function backfillChatTokens(messages = []) {
  let tokens=0,rawTokens=0,adjustment=0,estimated=false;const previous=[];let current=null;
  for(const message of messages){
    if(message.role==='user')current=message;
    const history=previous.slice(-4).reduce((n,m)=>n+Math.ceil(safeTokenText(m.content).slice(0,600).length/3.5)+4,0);
    const photos=(current?.attachments||[]).filter(file=>file.isImage||file.kind==='image').length;
    const cumulative=80+history+Math.ceil(safeTokenText(current?.content).length/3.5)+(current?.attachments||[]).filter(isImageAttachment).reduce((n,file)=>n+imageTokenCost(file),0)+Math.ceil((safeTokenText(message.content).length+safeTokenText(message.thinking).length)/3.5);
    previous.push(message);
    if(message.role!=='assistant')continue;
    const usage=message.accounting?.usage||message.usage||{};
    const total=Number.isSafeInteger(usage.total_tokens)?usage.total_tokens:Number.isSafeInteger(usage.prompt_tokens)&&Number.isSafeInteger(usage.completion_tokens)?usage.prompt_tokens+usage.completion_tokens:null;
    if(total!==null&&message.accounting?.source!=='estimate'){rawTokens+=total;tokens+=Number.isSafeInteger(message.accounting?.userChargedTokens)?message.accounting.userChargedTokens:total;}else estimated=true;
  }
  return {chatTokensSpent:tokens,rawChatTokensSpent:rawTokens,photoDisplayAdjustment:adjustment,tokenSpendEstimated:estimated,hasImages:messages.some(m=>m.attachments?.some(isImageAttachment))};
}
export async function ensureChatTokenStats(uid,chatId,seed={}) {
  return exclusive(uid,async()=>{
    const db=await database(),key='chat-stats:'+uid+':'+chatId,old=await db.get('settings',key);
    const next={...old,counterVersion:3,chatTokensSpent:Math.max(old?.counterVersion===3?old.chatTokensSpent||0:old?.rawChatTokensSpent||0,seed.chatTokensSpent||0),rawChatTokensSpent:Math.max(old?.rawChatTokensSpent||0,seed.rawChatTokensSpent||0),tokenSpendEstimated:!!(old?.tokenSpendEstimated||seed.tokenSpendEstimated)};
    await db.put('settings',next,key);return next;
  });
}
export async function recordChatTokenUsage(uid,chatId,summary) {
  const rawTokens=summary?.source==='api'?(summary?.totalTokens??summary?.usage?.total_tokens):0,tokens=Number.isSafeInteger(summary?.userChargedTokens)?summary.userChargedTokens:rawTokens;
  if(!Number.isSafeInteger(tokens)||tokens<0||!Number.isSafeInteger(rawTokens)||rawTokens<0)throw new Error('Некорректный usage чата');
  return exclusive(uid,async()=>{
    const db=await database(),key='chat-stats:'+uid+':'+chatId,id='chat-charge:'+uid+':'+chatId+':'+(summary.ticketId||summary.requestId||'');
    if(!summary.ticketId&&!summary.requestId)throw new Error('Нет идентификатора запроса для учёта');
    const tx=db.transaction('settings','readwrite'),old=await tx.store.get(key)||{chatTokensSpent:0,tokenSpendEstimated:false};
    if(!await tx.store.get(id)){old.rawChatTokensSpent=(old.rawChatTokensSpent??old.chatTokensSpent)+rawTokens;old.chatTokensSpent+=tokens;old.counterVersion=3;old.tokenSpendEstimated ||= summary.source!=='api';await tx.store.put({tokens,rawTokens,displayEstimated:!!summary.displayEstimated},id);await tx.store.put(old,key);}
    await tx.done;return old;
  });
}

// Full images persist only as Blobs; history contains numeric costs and small previews.
export async function cacheMessageImages(uid,message){
 ownerId(uid);const files=(message.attachments||[]).filter(isImageAttachment);if(!files.length)return;
 const db=await database(),key='vision-message:'+uid+':'+message.chatId+':'+message.id,old=await db.get('settings',key)||[];
 const images=files.map(file=>{const previous=old.find(item=>(item.id||item.name)===(file.localId||file.id||file.name))||{};return {id:file.localId||file.id,name:file.name,blob:file.dataUrl?imageDataBlob(file.dataUrl):previous.blob,previewDataUrl:validJpegDataUrl(file.previewDataUrl)&&file.previewDataUrl.length<=16*1024?file.previewDataUrl:previous.previewDataUrl||'',tokenCost:imageTokenCost(file)};});
 await db.put('settings',images,key);
}
export async function restoreMessageImages(uid,message){
 ownerId(uid);const db=await database(),images=await db.get('settings','vision-message:'+uid+':'+message.chatId+':'+message.id)||[];
 for(const file of message.attachments||[]){const cached=images.find(item=>item.id?item.id===(file.localId||file.id):item.name===file.name);if(isImageAttachment(file)||cached){delete file.dataUrl;file.isImage=true;file.kind='image';file.tokenCost=imageTokenCost(file);if(cached?.previewDataUrl&&cached.previewDataUrl.length<=16*1024)file.previewDataUrl=cached.previewDataUrl;}}
 return message;
}
export async function getCachedImageBlob(uid,file){
 ownerId(uid);const db=await database(),prefix='vision-message:'+uid+':';let cursor=await db.transaction('settings').store.openCursor();
 while(cursor){if(typeof cursor.key==='string'&&cursor.key.startsWith(prefix)&&Array.isArray(cursor.value)){const found=cursor.value.find(item=>item.id?item.id===(file.localId||file.id):item.name===file.name);if(found?.blob instanceof Blob)return found.blob;}cursor=await cursor.continue();}return null;
}
export async function removeCachedMessageImages(uid,chatId,messageIds){
 ownerId(uid);const db=await database(),prefix='vision-message:'+uid+':'+chatId+':',tx=db.transaction('settings','readwrite');let cursor=await tx.store.openCursor();while(cursor){if(typeof cursor.key==='string'&&cursor.key.startsWith(prefix)&&(!messageIds||messageIds.includes(cursor.key.slice(prefix.length))))await cursor.delete();cursor=await cursor.continue();}await tx.done;
}

export async function saveDepth(uid,value){return updateSettings(uid,{depth:normalizeDepth(value)});}
export async function loadDepth(uid){return (await loadSettings(uid)).depth;}

export function readPersonalSettings(uid){ownerId(uid);try{const value=JSON.parse(localStorage.getItem('klee:personal:v1:'+uid)||'{}');return {...value,allowUncompressedPhotos:value?.allowUncompressedPhotos===true};}catch{return {allowUncompressedPhotos:false};}}
export function savePersonalSettings(uid,patch){const value={...readPersonalSettings(uid),...patch};localStorage.setItem('klee:personal:v1:'+uid,JSON.stringify(value));window.dispatchEvent(new CustomEvent('klee-personal-change',{detail:{uid,value}}));return value;}


function applySharedFailover(settings,gateway){
 if(!gateway||!Object.hasOwn(settings,'sharedFailoverOverride2929'))return gateway;
 const slot=settings.sharedFailoverOverride2929;
 const keys=gateway.keys.filter(entry=>entry.id!==DEFAULT_FAILOVER_KEY.id);
 if(slot&&!keys.some(entry=>entry.baseUrl===slot.baseUrl&&entry.key===slot.key)&&keys.length<GATEWAY_MAX_KEYS)keys.push(slot);
 return sanitizeSharedGateway({...gateway,keys});
}
export async function ensurePoolFailover(uid,shared=false){
 const initial=await loadSettings(uid),scope=shared?'shared':'device';
 if(initial.poolMigration2929[scope]>=FAILOVER_POOL_VERSION||shared&&!initial.sharedGateway)return initial;
 const currentKeys=shared?initial.sharedGateway.keys:initial.keys;
 if(migrateFailoverPool(currentKeys,initial.poolMigration2929[scope]).version<FAILOVER_POOL_VERSION)return initial;
 return updateSettings(uid,current=>{
  const gateway=shared?current.sharedGateway:null;
  if(shared&&!gateway)return {};
  const result=migrateFailoverPool(shared?gateway.keys:current.keys,current.poolMigration2929[scope]);
  const patch={poolMigration2929:{...current.poolMigration2929,[scope]:result.version}};
  if(shared){patch.sharedGateway={...gateway,keys:result.keys};if(result.added)patch.sharedFailoverOverride2929=result.keys.at(-1);}
  else patch.keys=result.keys;
  return patch;
 });
}
export async function rememberSharedFailoverEdit(uid,connection){
 return updateSettings(uid,current=>{
  if(!Object.hasOwn(current,'sharedFailoverOverride2929'))return {};
  const value=connection.keys.find(entry=>entry.id===DEFAULT_FAILOVER_KEY.id);
  const override=value?keyEntry(value,connection.baseUrl):null;
  return {sharedFailoverOverride2929:override,sharedGateway:applySharedFailover({...current,sharedFailoverOverride2929:override},current.sharedGateway)};
 });
}
