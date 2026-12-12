import {initializeWeeklyUsage} from './usage-repair.js';
import {validateUserCharge} from './user-charge.js';
import {weightedTokenUsage} from './token-metrics.js';
import {withTokenCredit} from './chat-policy.js';
import { assertRequestBudget } from './api-budget.js';
import { canonicalModelId,isAdminProfile } from './config.js';
import { KeyPool, validateKeyEntry } from './key-pool.js';
import { ensurePoolFailover,rememberSharedFailoverEdit,loadSettings, updateSettings, saveConnection, loadUsageCache, loadModelsRoutingCache } from './store.js';
import { getRecord, putRecord } from './db.js';
import { getModel, normalizeUsage, normalizeModel, normalizePlan, modelMultiplier, isModelAvailable, createUsage, quotaStatus, getModelKeyId, isModelEnabled } from './config.js';
import { abortError } from './sse.js';

const queues = new Map();
function serial(uid, operation) {
  const previous = queues.get(uid) || Promise.resolve();
  const result = previous.catch(() => {}).then(() => globalThis.navigator?.locks?.request
    ? navigator.locks.request('fed-runtime:' + uid, operation) : operation());
  queues.set(uid, result);
  const clear = () => { if (queues.get(uid) === result) queues.delete(uid); };
  result.then(clear, clear); return result;
}
async function fingerprint(baseUrl, key) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(baseUrl + '\n' + key));
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
}
function keyStatus(entry) {
  return { status: entry.status || 'active', cooldownUntil: entry.cooldownUntil || 0,
    lastError: entry.lastError || '', successes: entry.successes || 0, latencyMs: entry.latencyMs ?? null };
}
class DeviceSettingsSource {
  #settings;
  #closed = false;
  #shared;
  #runtime = [];
  #fingerprints = new Map();
  #listeners = new Set();
  constructor(uid, shared) { this.uid = uid; this.#shared = shared; }
  get unlocked() { return !!this.#settings && !this.#closed; }
  get gateway() { return this.#shared ? this.#settings?.sharedGateway : this.#settings; }
  async refresh() {
    if (this.#closed) throw abortError();
    const settings = await ensurePoolFailover(this.uid,this.#shared), runtime = this.#shared ? await getRecord(this.uid, 'settings', 'sharedKeyRuntime') : null;
    const gateway = this.#shared ? settings.sharedGateway : settings;
    const signatures = new Map();
    if (this.#shared && gateway) for (const key of gateway.keys) signatures.set(key.id, await fingerprint(key.baseUrl ?? gateway.baseUrl, key.key));
    if (this.#closed) throw abortError();
    this.#settings = settings; this.#runtime = runtime?.entries || []; this.#fingerprints = signatures;
  }
  read() {
    if (!this.unlocked) throw new Error('Хранилище ключей не готово');
    const gateway = this.gateway;
    return { keys: (gateway?.keys || []).map(entry => {
      const runtime = this.#shared ? this.#runtime.find(row => row.id === entry.id && row.fingerprint === this.#fingerprints.get(entry.id)) : null;
      return { ...structuredClone(entry), ...runtime, baseUrl: entry.baseUrl ?? gateway.baseUrl, provider: 'compatible', models: [] };
    }) };
  }
  async update(change) {
    if (!this.unlocked) throw abortError();
    if (!this.#shared) {
      const result = await updateSettings(this.uid, async current => {
        if (this.#closed) throw abortError();
        const data = { keys: current.keys.map(entry => ({ ...entry, baseUrl: entry.baseUrl ?? current.baseUrl, provider: 'compatible', models: [] })) };
        await change(data); if (this.#closed) throw abortError(); return { keys: data.keys };
      });
      if (!this.#closed) this.#settings = result; return;
    }
    const before = this.read(), next = structuredClone(before); await change(next);
    const changed = next.keys.filter(entry => JSON.stringify(keyStatus(entry)) !== JSON.stringify(keyStatus(before.keys.find(row => row.id === entry.id) || {})));
    await serial(this.uid, async () => {
      if (this.#closed) throw abortError();
      const stored = await getRecord(this.uid, 'settings', 'sharedKeyRuntime');
      const entries = stored?.entries || [];
      for (const entry of changed) {
        const row = { id: entry.id, fingerprint: this.#fingerprints.get(entry.id), ...keyStatus(entry) };
        const index = entries.findIndex(item => item.id === row.id);
        if (index < 0) entries.push(row); else entries[index] = row;
      }
      this.#runtime = entries.filter(row => this.#fingerprints.has(row.id));
      await putRecord(this.uid, 'settings', 'sharedKeyRuntime', { entries: this.#runtime }, { cloud: false });
    });
  }
  onLock(callback) { this.#listeners.add(callback); return () => this.#listeners.delete(callback); }
  close() {
    this.#closed = true; this.#settings = undefined; this.#runtime = []; this.#fingerprints.clear();
    for (const callback of this.#listeners) callback(); this.#listeners.clear();
  }
}
export class QuotaExceededError extends Error {
  constructor(status) {
    super('Лимит токенов исчерпан. Сброс: ' + new Date(status.nextAllowedAt).toLocaleString('ru-RU'));
    this.name = 'QuotaExceededError'; this.status = status; this.retryAt = status.nextAllowedAt;
  }
}
export class TokenQuotaTracker {
  #uid;
  #services;
  #now;
  #closed = false;
  #flushing;
  #flushAgain = false;
  #bypass = false;
  #preview;
  constructor(uid, services, { now = Date.now } = {}) { this.#uid = uid; this.#services = services; this.#now = now; }
  async #context() {
    if (this.#closed) throw abortError();
    const service = await this.#services(); service.requireActiveUser(this.#uid);
    const snapshot = service.session(), profile = snapshot.profile;
    if (!profile || profile.disabled) throw new Error('Нет активного профиля');
    const admin = isAdminProfile(profile) && snapshot.profileVerified === true;
    return { service, profile, admin, plan: admin ? 'admin' : normalizePlan(profile.plan==='admin'&&snapshot.profileVerified!==true?'pro':profile.plan) };
  }
  async status() {
    const context = await this.#context();
    let base = await loadUsageCache(this.#uid);
    if (!base) base = await context.service.readQuota(this.#uid);
    base=initializeWeeklyUsage(base,context.plan,this.#now());
    const result = quotaStatus(base, context.plan, this.#now());
    const queue = await getRecord(this.#uid, 'settings', 'quotaOutbox') || { events: [], completed: [] };
    let credit=Number.isSafeInteger(context.profile.tokenCredit)?Math.max(0,context.profile.tokenCredit):0;
    for (const event of queue.events) {
      const prepaid=Math.min(credit,event.tokens),billable=event.tokens-prepaid;credit-=prepaid;
      if (event.occurredAt >= result.usage.windowStartedAt && event.occurredAt < result.usage.windowResetAt) result.usage.windowUsed = Math.min(Number.MAX_SAFE_INTEGER, result.usage.windowUsed + billable);
      if (event.occurredAt >= result.usage.weekStartedAt && event.occurredAt < result.usage.weekResetAt) result.usage.weekUsed = Math.min(Number.MAX_SAFE_INTEGER, result.usage.weekUsed + billable);
    }
    return { ...withTokenCredit(quotaStatus(result.usage, context.plan, this.#now()),credit), plan: context.plan,
      bypass: context.plan==='admin'||context.admin && this.#bypass, pending: queue.events.length };
  }
  async check(model) {
    const status = await this.status();
    if (!status.bypass && !isModelAvailable(model, status.plan)) throw new Error('Модель недоступна на текущем тарифе');
    if (!status.bypass && status.blocked) throw new QuotaExceededError(status);
    return status;
  }
  async begin(model) {
    const status = await this.check(model);
    return { id: crypto.randomUUID(), model, plan: status.plan, basis: status.usage,
      occurredAt: this.#now(), bypass: status.bypass };
  }
  async record(ticket, totalTokens, usage, userCharge) {
    await this.#context();
    if (!ticket || !/^[\w-]{1,100}$/.test(ticket.id) || !getModel(ticket.model) || !normalizeUsage(ticket.basis) || !Number.isSafeInteger(ticket.occurredAt) || ticket.occurredAt < 0 || !Number.isSafeInteger(totalTokens) || totalTokens < 0) throw new Error('Некорректный расход токенов');
    // Unknown legacy totals are classified as input, never multiplied as output.
    const multiplier=ticket.customModel?(['ultra','max','admin'].includes(ticket.plan)?1:ticket.customModel.multiplier):modelMultiplier(ticket.model,ticket.plan);
    const legacyMultiplier=ticket.legacyBillingVersion<3?((ticket.plan==='basic'&&['opus-4.7','opus-4.8'].includes(canonicalModelId(ticket.model))||ticket.plan==='lite'&&ticket.model==='gpt-6.2-astra')?2:1):multiplier;
    const tokens=userCharge?validateUserCharge(userCharge):weightedTokenUsage(totalTokens,usage,legacyMultiplier);
    if(userCharge&&userCharge.planMultiplier!==multiplier)throw new Error('Множитель события не соответствует пакету');
    if (!Number.isSafeInteger(tokens)) throw new Error('Слишком большой расход токенов');
    const context = await this.#context();
    if (ticket.bypass && (context.plan==='admin'||context.admin && this.#bypass)) return { tokens: 0, bypass: true };
    if (userCharge&&!isModelAvailable(ticket.model, ticket.plan)) throw new Error('Модель недоступна на тарифе события');
    await serial(this.#uid, async () => {
      const data = await getRecord(this.#uid, 'settings', 'quotaOutbox') || { events: [], completed: [] };
      if (!data.events.some(row => row.id === ticket.id) && !data.completed.includes(ticket.id)) {
        if (data.events.length >= 1000) throw new Error('Очередь учёта переполнена: восстановите синхронизацию');
        data.events.push({ id: ticket.id, tokens, occurredAt: ticket.occurredAt, basis: ticket.basis });
        await putRecord(this.#uid, 'settings', 'quotaOutbox', data, { cloud: false });
      }
    });
    if (this.#flushing) this.#flushAgain = true;
    void this.flush().catch(() => {}); return { tokens, bypass: false };
  }
  flush() {
    if (this.#flushing) return this.#flushing;
    this.#flushing = (async () => {
      let synced = 0;
      try {
        const { service } = await this.#context();
        while (!this.#closed) {
          const data = await getRecord(this.#uid, 'settings', 'quotaOutbox');
          const event = data?.events[0]; if (!event) break;
          await service.applyUsageEvent(this.#uid, event);
          await serial(this.#uid, async () => {
            const current = await getRecord(this.#uid, 'settings', 'quotaOutbox');
            current.events = current.events.filter(row => row.id !== event.id);
            current.completed = [...new Set([...current.completed, event.id])].slice(-512);
            await putRecord(this.#uid, 'settings', 'quotaOutbox', current, { cloud: false });
          }); synced++;
        }
        if (!this.#closed && service.syncQuota) await service.syncQuota(this.#uid);
        return { synced, pending: (await getRecord(this.#uid, 'settings', 'quotaOutbox'))?.events.length || 0 };
      } catch { return { synced, pending: (await getRecord(this.#uid, 'settings', 'quotaOutbox'))?.events.length || 0, offlineOrError: true }; }
    })().finally(() => {
      this.#flushing = undefined;
      if (this.#flushAgain && !this.#closed) {
        this.#flushAgain = false;
        queueMicrotask(() => { if (!this.#closed) void this.flush().catch(() => {}); });
      }
    });
    return this.#flushing;
  }
  async setAdminOptions({ bypass = false, previewPlan } = {}) {
    const { service } = await this.#context(); await service.requireAdmin(this.#uid);
    this.#bypass = !!bypass; this.#preview = previewPlan ? normalizePlan(previewPlan) : undefined;
    return this.status();
  }
  dispose() { this.#closed = true; this.#bypass = false; this.#preview = undefined; }
}
export class KeyEngine {
  #source;
  #pool;
  #closed = false;
  #assertOwner;
  #shared;
  #service;
  #unwatch;
  #online;
  #pulling;
  #remoteError;
  #notify;
  #routingUnwatch;
  constructor(uid, { assertOwner, fetchImpl, notify, now, retryDelays, shared = !!assertOwner, services } = {}) {
    if (typeof uid !== 'string' || !uid || uid.length > 128 || /[/\u0000-\u001f]/.test(uid)) throw new Error('Нужен UID владельца ключей');
    this.#notify = message => { try { if (notify) notify(message); else if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('fed-notice', { detail: { message, durationMs: 5000 } })); } catch { /* UI cannot alter request routing. */ } };
    this.#assertOwner = assertOwner; this.#shared = shared;
    this.#service = services ? Promise.resolve(services) : null;
    this.#source = new DeviceSettingsSource(uid, shared);
    this.#pool = new KeyPool(this.#source, { authorize: async owner => {
      if (this.#closed || owner !== uid) throw abortError();
      if (this.#assertOwner) await this.#assertOwner(owner);
      if (this.#shared) (await this.#services()).requireActiveUser(uid);
    }, fetchImpl, notify, now, retryDelays });
    this.quota = shared ? new TokenQuotaTracker(uid, () => this.#services(), { now }) : null;
    this.#online = () => { if (!this.#closed) { void this.refreshShared().catch(() => {}); if (this.quota) void this.quota.flush().catch(() => {}); } };
    if (shared && typeof window !== 'undefined') window.addEventListener('online', this.#online);
  }
  #services() { if (!this.#service) this.#service = import('./firebase.js'); return this.#service; }
  async #ready() {
    if (this.#closed) throw abortError();
    if (this.#assertOwner) await this.#assertOwner(this.#source.uid);
    if (this.#shared) {
      const service = await this.#services(); service.requireActiveUser(this.#source.uid);
      if (!this.#routingUnwatch && service.watchModelsRouting) this.#routingUnwatch = service.watchModelsRouting(this.#source.uid, (_value, error) => { if (error) this.#notify(error.message); });
      if (!this.#unwatch) {
        this.#unwatch = service.watchSharedGateway(this.#source.uid, (_value, error) => { this.#remoteError = error; });
        void this.quota.flush().catch(() => {});
      }
    }
    await this.#source.refresh();
    if (this.#shared && !this.#source.gateway) await this.refreshShared();
    if (this.#closed) throw abortError();
    if (this.#remoteError) throw new Error('Общий шлюз требует повторной синхронизации');
  }
  async refreshShared() {
    if (!this.#shared || this.#closed) return;
    if (this.#pulling) return this.#pulling;
    this.#pulling = (async () => {
      await (await this.#services()).readSharedGateway(this.#source.uid, { server: true });
      await this.#source.refresh(); this.#remoteError = null;
    })().finally(() => { this.#pulling = undefined; });
    return this.#pulling;
  }
  async #admin() { if (this.#shared) await (await this.#services()).requireAdmin(this.#source.uid); }
  async list() {
    await this.#ready(); const entries = await this.#pool.list();
    if (!this.#shared || isAdminProfile((await this.#services()).session().profile)) return entries;
    return entries.map((entry, index) => ({ id: entry.id, label: 'Общий ключ ' + (index + 1), enabled: entry.enabled,
      status: entry.status, cooldownUntil: entry.cooldownUntil, lastError: entry.lastError, maskedKey: 'Скрыто', shared: true }));
  }
  async balanceSummary(){await this.#ready();const rows=await this.#pool.list();return rows[0]?{id:rows[0].id,metrics:rows[0].metrics}:null;}
  async connectionStatus() {
    await this.#ready(); const entries = await this.#pool.list();
    return { shared: this.#shared, individualBaseUrls: true, configured: entries.some(row => row.enabled), keyCount: entries.length,
      baseUrl: this.#source.gateway?.baseUrl || null, providerCount: new Set(entries.map(row => row.baseUrl)).size, revision: this.#source.gateway?.revision || 0 };
  }
  async reveal(id) { await this.#ready(); await this.#admin(); return this.#pool.reveal(id); }
  async saveConnection(connection) {
    if (this.#closed) throw abortError();
    if (this.#assertOwner) await this.#assertOwner(this.#source.uid);
    await this.#admin();
    if (this.#shared) {
      await (await this.#services()).publishSharedGateway(this.#source.uid, connection);
      await rememberSharedFailoverEdit(this.#source.uid,connection);
      this.#remoteError = null;
    } else { await this.#ready(); await saveConnection(this.#source.uid, connection); }
    await this.#source.refresh();
    return { baseUrl: this.#source.gateway?.baseUrl, keys: await this.list() };
  }
  async #edit(change) {
    await this.#ready(); await this.#admin();
    const gateway = structuredClone(this.#source.gateway);
    if (!gateway) throw new Error('Общий шлюз ещё не задан');
    await change(gateway.keys); return this.saveConnection(gateway);
  }
  async save(value) {
    await this.#ready(); await this.#admin();
    if (!this.#shared) return this.#pool.save(validateKeyEntry({ ...value, addedAt: value.addedAt ?? Date.now(), baseUrl: value.baseUrl ?? this.#source.gateway.baseUrl }));
    const entry = validateKeyEntry({ ...value, addedAt: value.addedAt ?? Date.now(), baseUrl: value.baseUrl ?? this.#source.gateway?.baseUrl });
    await this.#edit(keys => { const index = keys.findIndex(row => row.id === entry.id); if (index < 0) keys.push(entry); else keys[index] = entry; });
    return entry.id;
  }
  async remove(id) {
    if (!this.#shared) { await this.#ready(); return this.#pool.remove(id); }
    return this.#edit(keys => { const index = keys.findIndex(row => row.id === id); if (index >= 0) keys.splice(index, 1); });
  }
  async move(id, position) {
    if (!this.#shared) { await this.#ready(); return this.#pool.move(id, position); }
    return this.#edit(keys => {
      const index = keys.findIndex(row => row.id === id);
      if (index < 0 || !Number.isSafeInteger(position) || position < 0 || position >= keys.length) throw new Error('Некорректная позиция ключа');
      const [entry] = keys.splice(index, 1); keys.splice(position, 0, entry);
    });
  }
  async setEnabled(id, enabled) {
    if (!this.#shared) { await this.#ready(); return this.#pool.setEnabled(id, enabled); }
    return this.#edit(keys => { const entry = keys.find(row => row.id === id); if (!entry) throw new Error('Ключ не найден'); entry.enabled = !!enabled; });
  }
  async #route(modelId) {
    let routing = await loadModelsRoutingCache(this.#source.uid);
    if (!routing && this.#shared) {
      const service = await this.#services();
      if (service.readModelsRouting) routing = await service.readModelsRouting(this.#source.uid);
    }
    if (!routing) return { keyId: 'auto' };
    if (!isModelEnabled(modelId, routing)) throw new Error('Модель отключена администратором или отсутствует в каталоге');
    const keyId = getModelKeyId(modelId, routing);
    if (keyId === 'auto') return { keyId };
    const assigned = (await this.#pool.list()).find(entry => entry.id === keyId);
    if (assigned?.enabled) return { keyId }; // Error/cooldown MUST NOT silently bypass a binding.
    this.#notify('Назначенный ключ удалён или отключён. Используется автоматический пул.');
    return { keyId: 'auto' };
  }
  async *stream(payload, options = {}) {
    assertRequestBudget(payload);
    await this.#ready(); const route = await this.#route(payload.model);
    yield* this.#pool.stream(payload, { manualRequest:true, ...options, ...route, testEntryId: undefined });
  }
  async transcribe(blob,{model,signal}={}){await this.#ready();const route=await this.#route(model);return this.#pool.transcribe(blob,{...route,signal});}
  async refreshMetrics(id, options = {}) {
    await this.#ready();
    if (this.#shared) await (await this.#services()).requireAdminDisplay(this.#source.uid);
    return this.#pool.refreshMetrics(id, options);
  }
  async testKey(id, model, options = {}) {
    await this.#ready(); await this.#admin();
    const routing = await loadModelsRoutingCache(this.#source.uid);
    return this.#pool.testKey(id, normalizeModel(model, undefined, routing), options);
  }
  async checkKeys(model, { signal, onResult } = {}) {
    await this.#admin(); const results = [];
    for (const entry of await this.list()) {
      if (signal?.aborted || this.#closed) throw abortError(); let result;
      try { result = { id: entry.id, ok: true, ...await this.testKey(entry.id, model, { signal }) }; }
      catch (error) {
        if (signal?.aborted || this.#closed || error.name === 'AbortError') throw abortError();
        result = { id: entry.id, ok: false, message: 'Проверка не пройдена; смотрите статус ключа' };
      }
      results.push(result); if (onResult) await onResult(result);
    }
    return results;
  }
  async calibrateBalance(id,remaining){await this.#ready();await this.#admin();return this.#pool.calibrateBalance(id,remaining);}
  async resetTemporary(id){await this.#ready();if(this.#shared)await (await this.#services()).requireAdmin(this.#source.uid);await this.#pool.resetTemporary(id);}
  async retryTemporary(){await this.#ready();await this.#pool.retryTemporary();}
  abort() { this.#pool.abort(); }
  dispose() {
    this.#closed = true; this.#routingUnwatch?.(); this.#unwatch?.(); this.quota?.dispose(); this.#source.close(); this.#pool.dispose();
    if (typeof window !== 'undefined') window.removeEventListener('online', this.#online);
  }
}
