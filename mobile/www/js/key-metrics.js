import { getRecord, putRecord } from './db.js';
import { readLocalKeySpend, writeLocalKeySpend, KEY_SPEND_PREFIX } from './store.js';

export const KEY_BALANCE_VERSION = 2828;
export const INITIAL_KEY_REMAINING = 1021028687;
export const INITIAL_KEY_TOTAL = 1035000000;
function balanceFor(record,entry){
 if(record.balanceVersion>=KEY_BALANCE_VERSION&&Number.isSafeInteger(record.remainingTokens))return {balanceVersion:record.balanceVersion,remainingTokens:Math.max(0,record.remainingTokens),balanceTotal:record.balanceTotal||INITIAL_KEY_TOTAL,balanceCalibratedAt:record.balanceCalibratedAt||0};
 return entry.isPrimary?{balanceVersion:KEY_BALANCE_VERSION,remainingTokens:INITIAL_KEY_REMAINING,balanceTotal:INITIAL_KEY_TOTAL,balanceCalibratedAt:0}:{};
}
export async function calibrateKeyBalance(uid,entry,remaining){
 if(!Number.isSafeInteger(remaining)||remaining<0)throw new Error('Введите целое неотрицательное число токенов');
 const id=await metricIdentity(entry);await serial(uid,id,async()=>{const record=await ledger(uid,entry,id);await persist(uid,entry,id,{...record,balanceVersion:KEY_BALANCE_VERSION,remainingTokens:remaining,balanceTotal:Math.max(INITIAL_KEY_TOTAL,remaining),balanceCalibratedAt:Date.now()});});
}
const sessions = new Map(), sessionEstimates = new Set(), queues = new Map();
async function hash(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return 'key-metrics-' + [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export function metricIdentity(entry) { return hash((entry.id ? entry.id + '\n' : '') + entry.baseUrl + '\n' + entry.key); }
const day = now => new Date(now).toISOString().slice(0, 10);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
function notify(uid, keyId) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('klee-key-metrics', { detail: { uid, keyId } }));
}
export function watchKeyMetrics(uid, callback) {
  if (typeof window === 'undefined') return () => {};
  const own = event => { if (event.detail?.uid === uid) callback(); };
  const other = event => { if (event.key?.startsWith(KEY_SPEND_PREFIX + encodeURIComponent(uid) + ':')) callback(); };
  window.addEventListener('klee-key-metrics', own); window.addEventListener('storage', other);
  return () => { window.removeEventListener('klee-key-metrics', own); window.removeEventListener('storage', other); };
}
async function readRecord(uid, id) {
  const local = readLocalKeySpend(uid, id); let indexed;
  try { indexed = await getRecord(uid, 'settings', id); } catch { /* localStorage survives a temporary IndexedDB failure. */ }
  return (count(local?.updatedAt) >= count(indexed?.updatedAt) ? local || indexed : indexed) || {};
}
async function ledger(uid, entry, id) {
  const value = await readRecord(uid, id);
  if (value.balanceVersion || value.day || value.provider || value.totalTokens !== undefined) return value;
  // Migrate the last known 0.6.0 day without deleting keys or inventing older usage.
  if (entry.id) return readRecord(uid, await hash(entry.baseUrl + '\n' + entry.key));
  return value;
}
async function serial(uid, id, operation) {
  const lock = uid + ':' + id, previous = queues.get(lock) || Promise.resolve();
  const task = previous.catch(() => {}).then(() => globalThis.navigator?.locks?.request
    ? navigator.locks.request('klee-spend:' + lock, operation) : operation());
  queues.set(lock, task);
  try { return await task; } finally { if (queues.get(lock) === task) queues.delete(lock); }
}
async function persist(uid, entry, id, value) {
  value.updatedAt = Date.now();
  const local = writeLocalKeySpend(uid, id, value);
  if (local) notify(uid, entry.id);
  try { await putRecord(uid, 'settings', id, value, { cloud: false }); }
  catch (error) { if (!local) throw error; }
  if (!local) notify(uid, entry.id);
}
export async function readKeySpend(uid, entry, now = Date.now()) {
  const id = await metricIdentity(entry), lock = uid + ':' + id;
  const record=await serial(uid,id,async()=>{const value=await ledger(uid,entry,id);const balance=balanceFor(value,entry);if(balance.balanceVersion && value.balanceVersion!==balance.balanceVersion){Object.assign(value,balance);await persist(uid,entry,id,value);}return value;});
  return {
    ...sanitizeMetrics(record.provider), ...balanceFor(record,entry), sessionTokens: sessions.get(lock) || 0,
    dayTokens: record.day === day(now) ? count(record.tokens) : 0,
    totalTokens: count(record.totalTokens ?? record.tokens), day: day(now),
    manualTokenLimit: entry.manualTokenLimit ?? null,
    estimated: sessionEstimates.has(lock) || record.estimated === true,
    totalEstimated: record.totalEstimated === true || record.estimated === true,
    legacyHistoryIncomplete: record.legacyHistoryIncomplete === true || (record.tokens !== undefined && record.totalTokens === undefined)
  };
}
export async function recordKeySpend(uid, entry, tokens, now = Date.now(), estimated = false, eventId) {
  if (!Number.isSafeInteger(tokens) || tokens < 0) return;
  const id = await metricIdentity(entry), lock = uid + ':' + id;
  return serial(uid, id, async () => {
    const record = await ledger(uid, entry, id), events = Array.isArray(record.events) ? record.events.filter(x => typeof x === 'string').slice(-63) : [];
    if (eventId && events.includes(eventId)) return;
    if (eventId) events.push(eventId);
    if (estimated) sessionEstimates.add(lock);
    sessions.set(lock, Math.min(Number.MAX_SAFE_INTEGER, (sessions.get(lock) || 0) + tokens));
    await persist(uid, entry, id, {
      ...record, ...balanceFor(record,entry), ...(balanceFor(record,entry).remainingTokens!==undefined?{remainingTokens:Math.max(0,balanceFor(record,entry).remainingTokens-tokens)}:{}), events, keyId: entry.id || '', day: day(now),
      tokens: Math.min(Number.MAX_SAFE_INTEGER, (record.day === day(now) ? count(record.tokens) : 0) + tokens),
      totalTokens: Math.min(Number.MAX_SAFE_INTEGER, count(record.totalTokens ?? record.tokens) + tokens),
      estimated: estimated || (record.day === day(now) && record.estimated === true),
      totalEstimated: estimated || record.totalEstimated === true || record.estimated === true,
      legacyHistoryIncomplete: record.legacyHistoryIncomplete === true || (record.tokens !== undefined && record.totalTokens === undefined)
    });
  });
}
export async function saveProviderMetrics(uid, entry, metrics) {
  const id = await metricIdentity(entry);
  await serial(uid, id, async () => {
    const record = await ledger(uid, entry, id);
    const incoming = sanitizeMetrics(metrics), provider = { ...sanitizeMetrics(record.provider), ...incoming };
    if (incoming.quotaUnits !== undefined && incoming.quotaUsdEstimate === undefined) delete provider.quotaUsdEstimate;
    await persist(uid, entry, id, { ...record, provider });
  });
}
const finite = value => (typeof value === 'number' || typeof value === 'string') && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : undefined;
function sanitizeMetrics(value = {}) {
  const result = {};
  for (const key of ['remainingTokens','limitTokens','remainingRequests','balance','creditLimit','quotaUnits','quotaUsdEstimate','checkedAt']) {
    const number = finite(value?.[key]); if (number !== undefined) result[key] = number;
  }
  if (/^[A-Z]{3}$/.test(value?.currency || '')) result.currency = value.currency;
  return result;
}
export function parseKeyMetrics(data = {}, headers, { endpoint = '' } = {}) {
  const result = {}, get = name => finite(headers?.get?.(name));
  for (const [key, header] of [['remainingTokens','x-ratelimit-remaining-tokens'],['limitTokens','x-ratelimit-limit-tokens'],['remainingRequests','x-ratelimit-remaining-requests'],['quotaUnits','x-quota-remaining'],['balance','x-balance']]) {
    const value = get(header); if (value !== undefined) result[key] = value;
  }
  const queue = [{value:data,depth:0}], visited = new Set(); let inspected = 0;
  while (queue.length && inspected++ < 64) {
    const {value:body,depth} = queue.shift();
    if (!body || typeof body !== 'object' || visited.has(body)) continue;
    visited.add(body);
    for (const [target, names] of Object.entries({balance:['total_available','balance','available_balance','credits','credits_remaining','remaining_credits','limit_remaining'],remainingTokens:['remaining_tokens','tokens_left'],limitTokens:['token_limit'],creditLimit:['hard_limit_usd'],quotaUnits:['remain_quota','quota']})) {
      for (const name of names) { const value = finite(body[name]); if (value !== undefined && result[target] === undefined) { result[target] = value; break; } }
    }
    if (result.balance === undefined && finite(body.total_credits) !== undefined && finite(body.total_usage) !== undefined) result.balance = Math.max(0, Number(body.total_credits) - Number(body.total_usage));
    const currency = String(body.currency || '').toUpperCase();
    if (/^[A-Z]{3}$/.test(currency)) result.currency = currency;
    else if (finite(body.total_available) !== undefined || finite(body.hard_limit_usd) !== undefined || body.object === 'credit_summary') result.currency = 'USD';
    if (depth < 4) for (const key of Object.keys(body).slice(0, 32)) {
      if (!['__proto__','constructor','prototype'].includes(key) && body[key] && typeof body[key] === 'object') queue.push({value:body[key],depth:depth+1});
    }
  }
  // Quota is not necessarily tokens or money. Expose the raw amount and label the conventional estimate.
  if (result.quotaUnits >= 500000 && /\/api\/user\/self(?:$|\?)/.test(endpoint)) result.quotaUsdEstimate = result.quotaUnits / 500000;
  return result;
}
export function keyMetricRows(metrics = {}) {
  const fmt = value => Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 }), rows = [];
  if (metrics.balance !== undefined) rows.push(['Баланс', metrics.currency === 'USD' ? '$' + Number(metrics.balance).toFixed(2) : fmt(metrics.balance) + ' ' + (metrics.currency || 'кредитов')]);
  if (metrics.remainingTokens !== undefined) rows.push([metrics.balanceVersion?'Баланс ключа':'Остаток шлюза', metrics.balanceVersion?fmt(metrics.remainingTokens)+' / '+fmt(metrics.balanceTotal)+' ток. · '+fmt(metrics.remainingTokens/metrics.balanceTotal*100)+'%':fmt(metrics.remainingTokens)+' токенов']);
  if (metrics.quotaUnits !== undefined) rows.push(['Квота шлюза', fmt(metrics.quotaUnits) + ' ед.' + (metrics.quotaUsdEstimate !== undefined ? ' · ≈$' + metrics.quotaUsdEstimate.toFixed(2) + ' при 500 000 ед./$' : '')]);
  if (metrics.creditLimit !== undefined) rows.push(['Кредитный лимит', '$' + Number(metrics.creditLimit).toFixed(2) + ' (не остаток)']);
  if (metrics.limitTokens !== undefined) rows.push(['Лимит токенов', fmt(metrics.limitTokens)]);
  if (metrics.remainingRequests !== undefined) rows.push(['Осталось запросов', fmt(metrics.remainingRequests)]);
  if (!rows.length) rows.push(['Баланс', 'Не передаётся шлюзом']);
  if (metrics.manualTokenLimit !== null && metrics.manualTokenLimit !== undefined) {
    const rest = Math.max(0, metrics.manualTokenLimit - (metrics.totalTokens || 0));
    rows.push(['Локальный остаток', (metrics.totalEstimated || metrics.legacyHistoryIncomplete ? '≈ ' : '') + fmt(rest) + ' из ' + fmt(metrics.manualTokenLimit) + ' ток.']);
  }
  rows.push(['Потрачено в klee', (metrics.estimated ? '≈ ' : '') + fmt(metrics.dayTokens || 0) + ' ток. за день (UTC)']);
  rows.push(['За сессию', (metrics.estimated ? '≈ ' : '') + fmt(metrics.sessionTokens || 0) + ' ток.']);
  return rows;
}
export function keyMetricEndpoints(baseUrl) {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Некорректный HTTPS Base URL');
  const versioned = base.href.replace(/\/$/, ''), root = versioned.replace(/\/v\d+$/i, '');
  const paths = ['/dashboard/billing/credit_grants','/dashboard/billing/subscription','/credits','/auth/key','/me','/user/balance','/billing/balance','/quota'];
  return [...new Set([...paths.map(path => versioned + path), ...paths.map(path => root + path), base.origin + '/api/user/self', base.origin + '/v1/token/info'])];
}
// Only GET, same origin, no redirects/cookies. A bounded unsuccessful scan never repairs or blocks a key.
export async function fetchKeyMetrics(entry, fetchImpl, { signal, headers, timeoutMs = 1500, totalTimeoutMs = 24000 } = {}) {
  let metrics = parseKeyMetrics({}, headers); const deadline = Date.now() + totalTimeoutMs;
  for (const endpoint of keyMetricEndpoints(entry.baseUrl)) {
    if (signal?.aborted) throw new DOMException('Операция остановлена', 'AbortError');
    const remaining = deadline - Date.now(); if (remaining <= 0) break;
    const controller = new AbortController(), abort = () => controller.abort(), budget = Math.min(timeoutMs, remaining);
    signal?.addEventListener('abort', abort, { once: true });
    let timer, response;
    const stopped = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new DOMException('Проверка баланса остановлена', 'AbortError')), { once: true });
      timer = setTimeout(abort, budget);
    });
    try {
      response = await Promise.race([fetchImpl(endpoint, { method:'GET', headers:{Authorization:'Bearer ' + entry.key,Accept:'application/json'}, credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:controller.signal, timeoutMs:budget }), stopped]);
      if (!response.ok) continue;
      metrics = { ...metrics, ...parseKeyMetrics({}, response.headers) };
      const reader = response.body?.getReader(); if (!reader) continue;
      let bytes = 0, text = ''; const decoder = new TextDecoder();
      try {
        while (true) { const item = await Promise.race([reader.read(), stopped]); if (item.done) break; bytes += item.value.length; if (bytes > 65536) throw new Error('Ответ баланса слишком велик'); text += decoder.decode(item.value, {stream:true}); }
        text += decoder.decode();
      } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      const data = JSON.parse(text);
      if (data?.success === false || data?.error) continue;
      metrics = { ...metrics, ...parseKeyMetrics(data, undefined, {endpoint}) };
      if (metrics.balance !== undefined || metrics.remainingTokens !== undefined || metrics.quotaUnits !== undefined) break;
    } catch { if (signal?.aborted) throw new DOMException('Операция остановлена', 'AbortError'); }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); controller.abort(); if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {}); }
  }
  return { ...metrics, checkedAt:Date.now() };
}
