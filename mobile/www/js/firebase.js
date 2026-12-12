import {reportStartupError} from './startup-errors.js';
import {EncryptedAuthPersistence} from './secure-local.js';
import {configureAccountAuth,rememberAccount,loginSavedAccount,assertAccountCapacity,removeSavedAccount} from './auth.js';
import {normalizePlan} from './config.js';
import { safeGetDoc, safeGetDocs } from './firestore-read.js';
export { safeGetDoc, safeGetDocs };
import { loadSettings,readSessionSnapshot, writeSessionSnapshot, clearSessionSnapshot, saveSharedGatewayCache, loadSharedGatewayCache, clearSharedGatewayCache, sanitizeSharedGateway, saveUsageCache, loadUsageCache, saveModelsRoutingCache, loadModelsRoutingCache, isFreshSnapshot } from './store.js';
import {getPlan} from './config.js';
import { isAdminProfile, normalizeUsage, createUsage, resetExpiredUsage, isOwnerAdminEmail, isValidAdminCode, ADMIN_ENTRY_CODE, sanitizeModelsRouting, createDefaultModelsRouting } from './config.js';
import { initializeApp, getApp, getApps } from 'firebase/app';
import {
  initializeAuth, getAuth, indexedDBLocalPersistence, browserLocalPersistence,
  onAuthStateChanged, onIdTokenChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  updateProfile, signOut, sendPasswordResetEmail, connectAuthEmulator
} from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  writeBatch, runTransaction, collection, doc, onSnapshot, getDocFromCache,
  setDoc, deleteDoc, serverTimestamp, query, orderBy, limit, connectFirestoreEmulator
} from 'firebase/firestore';
import { pendingJobs, acknowledgeJob, applyRemote, putRecord } from './db.js';
import { validateEnvelope } from './vault.js';

// Firebase web configuration identifies a public project; it is NOT an LLM API credential.
// Authorization is enforced by Auth + deployed firestore.rules, never by hiding this config.
export const firebaseConfig = Object.freeze({
  apiKey: 'AIzaSyCR-MezJVTbhNNRenLHWz-GV1doK6Nqi1A',
  authDomain: 'fedriko-shops.firebaseapp.com',
  projectId: import.meta.env?.DEV && import.meta.env?.VITE_USE_EMULATORS === 'true' ? 'fed-ai-local-rules-test' : 'fedriko-shops',
  storageBucket: 'fedriko-shops.firebasestorage.app',
  messagingSenderId: '89955876472',
  appId: '1:89955876472:web:ba181021688d11f8cab78d'
});
const listeners = new Set();
let instance;
let state = { ready: false, user: null, profile: null, profileVerified: false, error: null };
let generation = 0;
let stopProfile, stopGateway, stopUsage;
let explicitLogout = false;
let verification;
const gatewayListeners = new Set(), usageListeners = new Set();
let initialResolve;
const initial = new Promise(resolve => { initialResolve = resolve; });
function notify() {
  if (!explicitLogout && state.user && state.profile) {
    if (state.profile.disabled) clearSessionSnapshot(state.user.uid);
    else {
      try { writeSessionSnapshot({ uid: state.user.uid, email: state.user.email || '', name: state.profile.name || '', role: state.profile.role || 'user', isAdmin: state.profile.isAdmin === true, plan: state.profile.plan || 'basic', disabled: false }); }
      catch { /* Invalid profiles are not boot credentials. */ }
    }
  }
  const snapshot = session();
  for (const callback of listeners) {
    try { callback(snapshot); } catch (error) { reportStartupError(error,'firebase.js:session-observer'); }
  }
}
export function session() {
  return {
    ...state,
    user: state.user ? { uid: state.user.uid, email: state.user.email, displayName: state.user.displayName } : null,
    profile: state.profile ? structuredClone(state.profile) : null
  };
}
export function watchSession(callback) {
  listeners.add(callback);
  callback(session());
  return () => listeners.delete(callback);
}
const ownerPromotions = new Map();
function assertAuthUser(user) {
  if (!user || explicitLogout || initializeFirebase().auth.currentUser?.uid !== user.uid) throw new Error('Сначала войдите в текущий аккаунт');
}
function adminFields() { return { role: 'admin', plan: 'pro', fileLimitBytes: 1073741824, disabled: false }; }
function hasOwnerFields(profile) {
  return profile?.role === 'admin' && profile.fileLimitBytes === 1073741824 && profile.disabled === false;
}
function newProfile(user, name = user.displayName || '') {
  const now = new Date().toISOString();
  return { email: user.email || '', name: String(name).trim().slice(0, 120), role: 'user', plan: 'none', disabled: false,
    balance: 0, fileLimitBytes: 1073741824, createdAt: now, updatedAt: now, ...(isOwnerAdminEmail(user.email) ? adminFields() : {}) };
}
async function promoteAdminProfile(user, byCode) {
  assertAuthUser(user); requireOnline();
  const version = generation, ref = doc(initializeFirebase().db, 'users', user.uid);
  const profile = await runTransaction(initializeFirebase().db, async transaction => {
    assertAuthUser(user);
    const snapshot = await transaction.get(ref); assertAuthUser(user);
    const previous = snapshot.exists() ? snapshot.data() : newProfile(user);
    if (!byCode && hasOwnerFields(previous) && snapshot.exists()) return previous;
    const next = { ...previous, email: user.email || '', ...adminFields(), updatedAt: new Date().toISOString(),
      ...(byCode ? { adminCode: ADMIN_ENTRY_CODE } : {}) };
    transaction.delete(doc(initializeFirebase().db,'systemConfig','api_gateway'));
    transaction.set(ref, next); return next;
  });
  assertAuthUser(user);
  // Only a committed server transaction updates the live/session snapshot.
  if (version === generation && state.user?.uid === user.uid) {
    state.profile = profile; state.profileVerified = true; state.error = null;
    if (!stopGateway) stopGateway = subscribeGateway(user.uid, version);
    if (!stopUsage) stopUsage = subscribeUsage(user.uid, version);
    notify();
  }
  return structuredClone(profile);
}
export function ensureOwnerAdminProfile(user = initializeFirebase().auth.currentUser) {
  if (!user || !isOwnerAdminEmail(user.email)) return Promise.resolve(null);
  if (ownerPromotions.has(user.uid)) return ownerPromotions.get(user.uid);
  const operation = promoteAdminProfile(user, false).finally(() => ownerPromotions.delete(user.uid));
  ownerPromotions.set(user.uid, operation); return operation;
}
function scheduleOwnerAdmin(user, version = generation) {
  if (!isOwnerAdminEmail(user?.email)) return;
  void ensureOwnerAdminProfile(user).catch(error => {
    if (!currentOwner(user.uid, version)) return;
    // Retain offline Auth/history. Never grant a role only from localStorage.
    if (!transient(error) && !(typeof navigator !== 'undefined' && navigator.onLine === false)) {
      state.error = 'Не удалось активировать владельца. Опубликуйте новые Firestore Rules и повторите вход.';
      notify();
    }
  });
}
export async function activateAdminByCode(code) {
  if (!isValidAdminCode(code)) throw new Error('Неверный код админа');
  const user = initializeFirebase().auth.currentUser;
  if (!user) throw new Error('Сначала войдите в аккаунт');
  // Deliberately allow repair of a disabled/missing own profile, as allowed by the new Rules.
  try { return await promoteAdminProfile(user, true); }
  catch (error) {
    if (error.code === 'permission-denied') throw new Error('Активация отклонена сервером. Сначала опубликуйте новые Firestore Rules.');
    throw error;
  }
}

export function initializeFirebase() {
  if (instance) return instance;
  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  let auth;
  try { auth = initializeAuth(app, { persistence: [EncryptedAuthPersistence, indexedDBLocalPersistence, browserLocalPersistence] }); }
  catch (error) {
    if (error.code !== 'auth/already-initialized') throw error;
    auth = getAuth(app);
  }
  const db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    experimentalAutoDetectLongPolling: true
  });
  if (import.meta.env?.DEV && import.meta.env?.VITE_USE_EMULATORS === 'true') {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8082);
  }
  instance = { app, auth, db };
  configureAccountAuth({auth:()=>auth,config:firebaseConfig,emulator:import.meta.env?.DEV&&import.meta.env?.VITE_USE_EMULATORS==='true'?'http://127.0.0.1:9099':null});
  onIdTokenChanged(auth,user=>{if(user&&state.user?.uid===user.uid)void rememberAccount(user,state.profile||{}).catch(()=>{});});
  onAuthStateChanged(auth, user => {
    if(!user&&readSessionSnapshot())clearSessionSnapshot();
    const version = ++generation;
    stopProfile?.(); stopGateway?.(); stopUsage?.();
    stopProfile = stopGateway = stopUsage = undefined;
    const previous = state.user?.uid === user?.uid ? state.profile : null;
    state = { ready: true, user, profile: previous, profileVerified: false, restoring: false, error: null };
    initialResolve(); notify();
    if (!user) return;
    explicitLogout = false;
    stopProfile = onSnapshot(doc(db, 'users', user.uid), { includeMetadataChanges: true }, snapshot => {
      if (version !== generation) return;
      if (snapshot.exists() || !snapshot.metadata.fromCache) state.profile = snapshot.exists() ? snapshot.data() : null;
      state.profileVerified = isFreshSnapshot(snapshot);
      if(state.profile&&!state.profile.disabled)void rememberAccount(user,state.profile).catch(()=>{});
      state.error = state.profile?.disabled ? 'Аккаунт заблокирован' : null;
      if (state.profile?.disabled) { stopGateway?.(); stopUsage?.(); stopGateway = stopUsage = undefined; clearSessionSnapshot(user.uid); }
      else if (state.profile && !snapshot.metadata.hasPendingWrites && !stopGateway) {
        stopGateway = subscribeGateway(user.uid, version);
        stopUsage = subscribeUsage(user.uid, version);
      }
      notify();
      if (isOwnerAdminEmail(user.email) && !snapshot.metadata.hasPendingWrites && !hasOwnerFields(state.profile)) scheduleOwnerAdmin(user, version);
    }, error => {
      if (version !== generation) return;
      state.profileVerified = false; state.error = 'Профиль временно недоступен'; notify();
      void handleAuthFailure(error);
    });
    scheduleOwnerAdmin(user, version);
    void verifyCurrentSession();
  }, error => {
    state = { ...state, ready: true, error: 'Сеанс временно недоступен' };
    initialResolve(); notify(); void handleAuthFailure(error);
  });
  if (typeof window !== 'undefined') window.addEventListener('online', () => { void verifyCurrentSession(); scheduleOwnerAdmin(instance.auth.currentUser); });
  return instance;
}
export async function waitForInitialSession(timeoutMs = 5000) {
  initializeFirebase();
  let timer;
  await Promise.race([initial, new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })]).finally(() => clearTimeout(timer));
  return session();
}
function requireOnline() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Для этой операции нужен интернет');
}
export function requireUser(uid) {
  const { auth } = initializeFirebase();
  const user = auth.currentUser;
  if (!user || (uid && user.uid !== uid)) throw new Error('Профиль изменился; повторите операцию');
  if (state.user?.uid === user.uid && state.profile?.disabled) throw new Error('Аккаунт заблокирован');
  return user;
}
export async function login(email, password) {
  requireOnline();
  const { auth } = initializeFirebase();
  return loginSavedAccount(email,password);
}
export async function register(email, password, name) {
  requireOnline();
  await assertAccountCapacity(email);
  const { auth, db } = initializeFirebase();
  const user = (await createUserWithEmailAndPassword(auth, String(email).trim(), password)).user;
  const profile = newProfile(user, name);
  try {
    await setDoc(doc(db, 'users', user.uid), profile);
    await updateProfile(user, { displayName: profile.name });
  } catch (error) {
    // Auth account may already exist; never silently delete it or report full registration success.
    error.message = 'Аккаунт Auth создан, но настройка профиля не завершена: ' + error.message;
    throw error;
  }
  return user;
}
export async function completeOwnProfile(name) {
  requireOnline();
  const user = initializeFirebase().auth.currentUser, { db } = initializeFirebase();
  assertAuthUser(user);
  if (isOwnerAdminEmail(user.email)) return ensureOwnerAdminProfile(user);
  const ref = doc(db, 'users', user.uid), existing = await safeGetDoc(ref, { requireFresh: true });
  requireUser(user.uid);
  if (existing.exists()) return existing.data();
  const profile = newProfile(user, name || user.displayName || '');
  await setDoc(ref, profile);
  return profile;
}
export async function logout() {
  const uid=initializeFirebase().auth.currentUser?.uid;if(uid)await removeSavedAccount(uid);
  explicitLogout = true; clearSessionSnapshot();
  stopProfile?.(); stopGateway?.(); stopUsage?.();
  await signOut(initializeFirebase().auth);
  clearSessionSnapshot();
  clearSessionState();
}
export async function resetOwnPassword(email) {
  requireOnline();
  await sendPasswordResetEmail(initializeFirebase().auth, String(email).trim());
}
export async function readOwnProfile({ cached = false } = {}) {
  const user = requireUser(), { db } = initializeFirebase();
  const snapshot = await (cached ? getDocFromCache : safeGetDoc)(doc(db, 'users', user.uid));
  requireUser(user.uid);
  return { profile: snapshot.exists() ? snapshot.data() : null, verified: !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites };
}
export async function trustedUploadRole() {
  const user = requireActiveUser();
  return isAdminProfile(state.profile) ? 'admin' : 'user';
}
export async function trustedUploadPolicy() {
  requireActiveUser();
  // Original blobs stay in local IndexedDB. Firestore receives small metadata only.
  // The old per-role 25 MiB tier is retired; existing profiles need no migration.
  const configured = state.profile.fileLimitBytes;
  const limit = Number.isSafeInteger(configured) && configured !== 26214400 ? Math.max(0, Math.min(1073741824, configured)) : 1073741824;
  return { role: isAdminProfile(state.profile) ? 'admin' : 'user', tier:normalizePlan(state.profile.plan), limit };
}
export async function requireAdminDisplay(uid) {
  const user = requireActiveUser(uid);
  if (isAdminProfile(state.profile)) return state.profile;
  const ref = doc(initializeFirebase().db, 'users', user.uid);
  let snapshot;
  try { snapshot = await getDocFromCache(ref); } catch { /* Cache miss: ask server next. */ }
  requireActiveUser(uid);
  if (snapshot?.exists()) {
    if (snapshot.data().disabled === true) throw new Error('Аккаунт заблокирован');
    if (isAdminProfile(snapshot.data())) return snapshot.data();
  }
  snapshot = await safeGetDoc(ref); requireActiveUser(uid);
  if (!snapshot.exists() || !isAdminProfile(snapshot.data())) throw new Error('Раздел доступен только администраторам');
  return snapshot.data();
}
function recordRef(uid, kind, id) {
  const { db } = initializeFirebase();
  if (kind === 'messages') {
    const parts = id.split('::');
    if (parts.length !== 2 || parts.some(part => !part || part.includes('/'))) throw new Error('ID сообщения должен быть chatId::messageId');
    return doc(db, 'users', uid, 'chats', parts[0], 'messages', parts[1]);
  }
  if (!['chats', 'projects', 'studio', 'settings', 'files'].includes(kind) || !id || id.includes('/')) throw new Error('Недопустимый путь синхронизации');
  return doc(db, 'users', uid, kind, id);
}
const syncing = new Map();
export function syncPending(uid) {
  requireUser(uid);
  if (syncing.has(uid)) return syncing.get(uid);
  const operation = (async () => {
    requireOnline();
    let acknowledged = 0;
    const jobs = await pendingJobs(uid, 50);
    for (const job of jobs) {
      requireUser(uid);
      const ref = recordRef(uid, job.kind, job.id);
      // Stable document IDs and revision-aware acknowledgement make retries idempotent.
      if (job.operation === 'delete') await deleteDoc(ref);
      else await setDoc(ref, job.data);
      await acknowledgeJob(job);
      acknowledged++;
    }
    return { acknowledged, remaining: (await pendingJobs(uid, 1)).length > 0 };
  })().finally(() => syncing.delete(uid));
  syncing.set(uid, operation);
  return operation;
}
export async function savePreferences(uid, preferences) {
  requireUser(uid);
  const allowed = ['theme', 'model', 'effort', 'mode', 'voice'];
  const clean = Object.fromEntries(Object.entries(preferences).filter(([key]) => allowed.includes(key)));
  await putRecord(uid, 'settings', 'preferences', { ...clean, updatedAt: new Date().toISOString() });
}
export function observeRecords(uid, kind, callback, { chatId, max = 100, onError = console.error } = {}) {
  requireUser(uid);
  const { db } = initializeFirebase();
  if (!['chats', 'projects', 'messages'].includes(kind)) throw new Error('Неизвестный раздел подписки');
  if (kind === 'messages' && (!chatId || chatId.includes('/') || chatId.includes('::'))) throw new Error('Нужен ID чата');
  const source = kind === 'messages' ? collection(db, 'users', uid, 'chats', chatId, 'messages') : collection(db, 'users', uid, kind);
  const request = query(source, orderBy(kind === 'messages' || kind === 'projects' ? 'createdAt' : 'updatedAt', 'desc'), limit(Math.max(1, Math.min(500, max))));
  let alive = true;
  const unsubscribe = onSnapshot(request, { includeMetadataChanges: true }, snapshot => {
    if (!alive || initializeFirebase().auth.currentUser?.uid !== uid) return;
    void (async () => {
      // Removed events from a limited query can mean window eviction, NOT deletion.
      const changes = snapshot.docChanges().filter(change => change.type !== 'removed');
      for (const change of changes) {
        if (!alive || initializeFirebase().auth.currentUser?.uid !== uid) return;
        const data = change.doc.data();
        if (kind === 'messages') {
          data.chatId = chatId;
          if (!data.chunk && Array.isArray(data.attachments)) data.attachments = data.attachments.map(file => ({ localId: file.localId || file.id || 'legacy-' + change.doc.id, name: file.name || 'Вложение', size: file.size || 0, type: file.type || '', kind: file.kind || 'file' }));
        }
        await applyRemote(uid, kind, kind === 'messages' ? chatId + '::' + change.doc.id : change.doc.id, data);
      }
      if (alive && initializeFirebase().auth.currentUser?.uid === uid) callback(snapshot.docs.map(row => ({ id: row.id, ...row.data() })), { cached: snapshot.metadata.fromCache });
    })().catch(onError);
  }, onError);
  return () => { alive = false; unsubscribe(); };
}
export async function uploadEncryptedVault(vault, { consent = false, overwrite = false } = {}) {
  if (!consent) throw new Error('Нужно явное согласие на облачную копию ключей');
  requireOnline(); requireUser(vault.uid);
  const envelope = await vault.exportEncrypted();
  validateEnvelope(envelope);
  const { db } = initializeFirebase(), ref = doc(db, 'users', vault.uid, 'vault', 'secrets');
  const existing = await safeGetDoc(ref, { requireFresh: true });
  requireUser(vault.uid);
  if (existing.exists() && existing.data().ciphertext !== envelope.ciphertext && !overwrite) throw new Error('В облаке есть другая копия. Подтвердите её замену');
  await setDoc(ref, envelope);
}
export async function downloadEncryptedVault(vault, password, { replace = false } = {}) {
  requireOnline(); requireUser(vault.uid);
  const { db } = initializeFirebase();
  const snapshot = await safeGetDoc(doc(db, 'users', vault.uid, 'vault', 'secrets'));
  requireUser(vault.uid);
  if (!snapshot.exists()) throw new Error('Облачной копии нет');
  await vault.importEncrypted(snapshot.data(), password, { replace });
  if (initializeFirebase().auth.currentUser?.uid !== vault.uid) { vault.lock(); throw new Error('Профиль изменился'); }
}
export async function deleteCloudVault(uid) {
  requireOnline(); requireUser(uid);
  await deleteDoc(doc(initializeFirebase().db, 'users', uid, 'vault', 'secrets'));
}
export { collection, doc, setDoc, deleteDoc, serverTimestamp };

export function bindVaultToSession(vault) {
  return watchSession(snapshot => {
    if (snapshot.user?.uid !== vault.uid || snapshot.profile?.disabled) vault.lock();
  });
}

function clearSessionState(error = null) {
  generation++; stopProfile?.(); stopGateway?.(); stopUsage?.();
  stopProfile = stopGateway = stopUsage = undefined;
  state = { ready: true, user: null, profile: null, profileVerified: false, restoring: false, error };
  notify();
}
const REVOKED_AUTH = new Set(['auth/user-disabled', 'auth/user-token-expired', 'auth/invalid-user-token', 'auth/user-not-found']);
async function handleAuthFailure(error, expectedUid) {
  const current = initializeFirebase().auth.currentUser;
  if (expectedUid && ((current && current.uid !== expectedUid) || (state.user && state.user.uid !== expectedUid))) return false;
  if (!REVOKED_AUTH.has(error?.code)) return false;
  explicitLogout = true; clearSessionSnapshot();
  await signOut(initializeFirebase().auth);
  clearSessionSnapshot(); clearSessionState('Сеанс отозван сервером'); return true;
}
export function verifyCurrentSession() {
  if (verification) return verification;
  const user = initializeFirebase().auth.currentUser;
  if (!user || (typeof navigator !== 'undefined' && navigator.onLine === false)) return Promise.resolve(false);
  verification = user.getIdToken(true).then(() => true).catch(async error => {
    await handleAuthFailure(error, user.uid); return false;
  }).finally(() => { verification = undefined; });
  return verification;
}
export function requireActiveUser(uid) {
  const user = requireUser(uid);
  if (state.user?.uid !== user.uid || !state.profile || state.profile.disabled) throw new Error('Нет активного профиля');
  return user;
}
export async function requireAdmin(uid) {
  const user = initializeFirebase().auth.currentUser;
  assertAuthUser(user); if (uid && uid !== user.uid) throw new Error('Профиль изменился');
  if (isOwnerAdminEmail(user.email)) await ensureOwnerAdminProfile(user);
  requireActiveUser(uid); requireOnline();
  const snapshot = await safeGetDoc(doc(initializeFirebase().db, 'users', user.uid), { requireFresh: true });
  const result = { profile: snapshot.exists() ? snapshot.data() : null, verified: isFreshSnapshot(snapshot) };
  if (!result.verified || !isAdminProfile(result.profile)) throw new Error('Нужна подтверждённая роль администратора');
  requireUser(uid); return result.profile;
}
function currentOwner(uid, version) {
  return version === generation && initializeFirebase().auth.currentUser?.uid === uid;
}
function emit(list, uid, value, error = null) {
  for (const listener of list) if (listener.uid === uid) {
    try { listener.callback(structuredClone(value), error); } catch { console.warn('Fed AI observer callback failed'); }
  }
}
export function watchSharedGateway(uid, callback) {
  requireActiveUser(uid); const listener = { uid, callback }; gatewayListeners.add(listener);
  return () => gatewayListeners.delete(listener);
}
export function watchUsage(uid, callback) {
  requireActiveUser(uid); const listener = { uid, callback }; usageListeners.add(listener);
  return () => usageListeners.delete(listener);
}
function subscribeGateway(uid, version) {
  if(!isAdminProfile(state.profile)){void readSharedGateway(uid).then(value=>{if(currentOwner(uid,version))emit(gatewayListeners,uid,value);}).catch(()=>{});return ()=>{};}
  let queue = Promise.resolve();
  return onSnapshot(doc(initializeFirebase().db, 'adminConfig', 'api_gateway'), { includeMetadataChanges: true }, snapshot => {
    queue = queue.catch(() => {}).then(async () => {
      if (!currentOwner(uid, version) || state.profile?.disabled || snapshot.metadata.hasPendingWrites) return;
      if (!snapshot.exists() && snapshot.metadata.fromCache) return;
      const gateway = snapshot.exists() ? sanitizeSharedGateway(snapshot.data()) : null;
      if (gateway) await saveSharedGatewayCache(uid, gateway); else await clearSharedGatewayCache(uid);
      if (currentOwner(uid, version)) emit(gatewayListeners, uid, gateway);
    }).catch(() => emit(gatewayListeners, uid, null, new Error('Общий шлюз недоступен или некорректен')));
  }, error => { if (!transient(error)) emit(gatewayListeners, uid, null, new Error('Не удалось обновить общий шлюз: ' + error.code)); });
}
function subscribeUsage(uid, version) {
  let queue = Promise.resolve();
  return onSnapshot(doc(initializeFirebase().db, 'users', uid, 'usage', 'quota'), { includeMetadataChanges: true }, snapshot => {
    queue = queue.catch(() => {}).then(async () => {
      if (!currentOwner(uid, version) || state.profile?.disabled || snapshot.metadata.hasPendingWrites) return;
      if (!snapshot.exists() && snapshot.metadata.fromCache) return;
      const usage = normalizeUsage(snapshot.exists() ? snapshot.data() : null) || createUsage(state.profile.plan);
      await saveUsageCache(uid, usage);
      if (currentOwner(uid, version)) emit(usageListeners, uid, usage);
    }).catch(() => emit(usageListeners, uid, null, new Error('Не удалось кэшировать квоту')));
  }, error => emit(usageListeners, uid, null, new Error('Не удалось обновить квоту: ' + error.code)));
}
function deadline(operation, timeoutMs = 6000) {
  let timer;
  return Promise.race([operation, new Promise((_, reject) => {
    timer = setTimeout(() => { const error = new Error('Сервер временно недоступен'); error.code = 'local-timeout'; reject(error); }, timeoutMs);
  })]).finally(() => clearTimeout(timer));
}
function transient(error) { return ['unavailable', 'deadline-exceeded', 'local-timeout', 'aborted'].includes(error?.code); }
export async function readSharedGateway(uid, { server = false } = {}) {
  requireActiveUser(uid);
  const cached = await loadSharedGatewayCache(uid);
  if(!isAdminProfile(state.profile)){if(cached)return cached;const local=await loadSettings(uid);return local.keys.length?sanitizeSharedGateway({version:1,revision:0,baseUrl:local.baseUrl,keys:local.keys}):null;}
  if (cached && !server) return cached;
  try {
    const snapshot = await safeGetDoc(doc(initializeFirebase().db, 'adminConfig', 'api_gateway'));
    requireActiveUser(uid);
    if (!snapshot.exists()) { await clearSharedGatewayCache(uid); return null; }
    const gateway = sanitizeSharedGateway(snapshot.data()); await saveSharedGatewayCache(uid, gateway); return gateway;
  } catch (error) { if (cached && transient(error)) return cached; throw error; }
}
export async function publishSharedGateway(uid, value) {
  await requireAdmin(uid); const clean = sanitizeSharedGateway(value);
  const ref = doc(initializeFirebase().db, 'adminConfig', 'api_gateway');
  const result = await runTransaction(initializeFirebase().db, async transaction => {
    const previous = await transaction.get(ref); requireActiveUser(uid);
    const revision = previous.exists() ? previous.data().revision || 0 : 0;
    if (value.expectedRevision !== undefined && value.expectedRevision !== revision) throw new Error('Шлюз изменён в другом окне. Обновите форму перед сохранением.');
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) throw new Error('Некорректная ревизия шлюза');
    const gateway = { ...clean, revision: revision + 1, updatedAt: Date.now(), updatedBy: uid };
    transaction.delete(doc(initializeFirebase().db,'systemConfig','api_gateway'));
    transaction.set(ref, gateway);
    transaction.set(doc(collection(initializeFirebase().db, 'adminAudit')), { actor: uid, action: 'publish:gateway', target: 'adminConfig/api_gateway', createdAt: new Date().toISOString() });
    return gateway;
  });
  requireActiveUser(uid);
  // Do not retry a successful cloud publication just because the local cache is full.
  try { await saveSharedGatewayCache(uid, result); } catch { return { ...result, cacheWarning: true }; }
  emit(gatewayListeners, uid, result); return result;
}
export async function readQuota(uid, { server = false } = {}) {
  requireActiveUser(uid); const cached = await loadUsageCache(uid);
  if (cached && !server) return cached;
  try {
    const snapshot = await safeGetDoc(doc(initializeFirebase().db, 'users', uid, 'usage', 'quota'));
    requireActiveUser(uid);
    const usage = normalizeUsage(snapshot.exists() ? snapshot.data() : null) || createUsage(state.profile.plan);
    await saveUsageCache(uid, usage); return usage;
  } catch (error) { if (cached && transient(error)) return cached; throw error; }
}
export async function applyUsageEvent(uid, event) {
  requireActiveUser(uid); requireOnline();
  if (!event || typeof event.id !== 'string' || !/^[\w-]{1,100}$/.test(event.id) || !Number.isSafeInteger(event.tokens) || event.tokens < 0 || !Number.isSafeInteger(event.occurredAt) || event.occurredAt < 0) throw new Error('Некорректное событие расхода');
  const basis = normalizeUsage(event.basis); if (!basis) throw new Error('Нет интервалов расхода');
  const { db } = initializeFirebase(), ref = doc(db, 'users', uid, 'usage', 'quota');
  const receipt = doc(db, 'users', uid, 'usage', 'event_' + event.id);
  const usage = await runTransaction(db, async transaction => {
    const [profile, snapshot, seen] = await Promise.all([
      transaction.get(doc(db, 'users', uid)), transaction.get(ref), transaction.get(receipt)
    ]);
    requireActiveUser(uid);
    if (!profile.exists() || profile.data().disabled) throw new Error('Нет активного профиля');
    const now = Date.now(), plan = profile.data().plan;
    const value = resetExpiredUsage(normalizeUsage(snapshot.exists() ? snapshot.data() : null) || { ...basis, windowUsed: 0, weekUsed: 0 }, plan, now);
    if (seen.exists()) return value;
    const credit=Number.isSafeInteger(profile.data().tokenCredit)?Math.max(0,profile.data().tokenCredit):0,prepaid=Math.min(credit,event.tokens),billable=event.tokens-prepaid;
    if(prepaid)transaction.update(doc(db,'users',uid),{tokenCredit:credit-prepaid});
    if (event.occurredAt >= value.windowStartedAt && event.occurredAt < value.windowResetAt) value.windowUsed += billable;
    if (event.occurredAt >= value.weekStartedAt && event.occurredAt < value.weekResetAt) value.weekUsed += billable;
    if (!Number.isSafeInteger(value.windowUsed) || !Number.isSafeInteger(value.weekUsed)) throw new Error('Счётчик вышел за безопасный диапазон');
    value.updatedAt = now;
    transaction.delete(doc(initializeFirebase().db,'systemConfig','api_gateway'));
    transaction.set(ref, value);
    transaction.set(receipt, { ...basis, windowUsed: event.tokens, weekUsed: event.tokens, updatedAt: now });
    return value;
  });
  requireActiveUser(uid);
  await saveUsageCache(uid, usage); emit(usageListeners, uid, usage); return usage;
}
export async function adminSetQuota(uid, targetUid, value) {
  await requireAdmin(uid);
  if (typeof targetUid !== 'string' || !targetUid || targetUid.includes('/') || targetUid.length > 128) throw new Error('Некорректный UID');
  const usage = normalizeUsage(value); if (!usage) throw new Error('Некорректная квота');
  const { db } = initializeFirebase(), batch = writeBatch(db);
  batch.set(doc(db, 'users', targetUid, 'usage', 'quota'), usage);
  batch.set(doc(collection(db, 'adminAudit')), { actor: uid, action: 'set:quota', target: targetUid, createdAt: new Date().toISOString() });
  await batch.commit();
  if (uid === targetUid) await saveUsageCache(uid, usage);
  return usage;
}

export async function syncQuota(uid) {
  requireActiveUser(uid); requireOnline();
  const { db } = initializeFirebase(), ref = doc(db, 'users', uid, 'usage', 'quota');
  const result = await runTransaction(db, async transaction => {
    const [profile, snapshot] = await Promise.all([transaction.get(doc(db, 'users', uid)), transaction.get(ref)]);
    requireActiveUser(uid);
    if (!profile.exists() || profile.data().disabled) throw new Error('Нет активного профиля');
    const previous = normalizeUsage(snapshot.exists() ? snapshot.data() : null);
    const usage = resetExpiredUsage(previous, profile.data().plan, Date.now());
    const changed = !previous || Object.keys(usage).some(key => key !== 'updatedAt' && usage[key] !== previous[key]);
    if (changed) transaction.set(ref, usage);
    return changed ? usage : previous;
  });
  requireActiveUser(uid); await saveUsageCache(uid, result); emit(usageListeners, uid, result); return result;
}

// Routing contains public catalogue policy and key IDs only; never credentials.
function requireRoutingUser(uid) {
  const user = initializeFirebase().auth.currentUser;
  if (!user || user.uid !== uid) throw new Error('Профиль изменился');
  return user;
}
export async function readModelsRouting(uid, { server = false } = {}) {
  requireRoutingUser(uid); const cached = await loadModelsRoutingCache(uid);
  requireRoutingUser(uid);
  if (cached && !server) return cached;
  try {
    const snapshot = await safeGetDoc(doc(initializeFirebase().db, 'systemConfig', 'models_routing'));
    requireRoutingUser(uid);
    const value = snapshot.exists() ? sanitizeModelsRouting(snapshot.data()) : createDefaultModelsRouting();
    await saveModelsRoutingCache(uid, value); requireRoutingUser(uid); return value;
  } catch (error) { requireRoutingUser(uid); if (cached && transient(error)) return cached; throw error; }
}
export function watchModelsRouting(uid, callback) {
  requireRoutingUser(uid); let closed = false, queue = Promise.resolve();
  const unsubscribe = onSnapshot(doc(initializeFirebase().db, 'systemConfig', 'models_routing'), { includeMetadataChanges: true }, snapshot => {
    queue = queue.catch(() => {}).then(async () => {
      if (closed) return; requireRoutingUser(uid);
      if (snapshot.metadata.hasPendingWrites || (!snapshot.exists() && snapshot.metadata.fromCache)) return;
      const value = snapshot.exists() ? sanitizeModelsRouting(snapshot.data()) : createDefaultModelsRouting();
      await saveModelsRoutingCache(uid, value);
      if (!closed) { requireRoutingUser(uid); callback(structuredClone(value), null); }
    }).catch(() => { if (!closed) callback(null, new Error('Маршрутизация моделей недоступна или некорректна')); });
  }, () => { if (!closed) callback(null, new Error('Не удалось обновить маршрутизацию моделей')); });
  return () => { closed = true; unsubscribe(); };
}
export async function publishModelsRouting(uid, value) {
  await requireAdmin(uid);
  const clean = sanitizeModelsRouting({ ...value, updatedAt: Date.now() });
  await setDoc(doc(initializeFirebase().db, 'systemConfig', 'models_routing'), clean);
  requireRoutingUser(uid);
  try { await saveModelsRoutingCache(uid, clean); } catch { return { ...clean, cacheWarning: true }; }
  return clean;
}
