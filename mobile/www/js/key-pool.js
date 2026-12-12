import {canonicalModelId} from './config.js';
import {transportReason} from './transport-errors.js';
import {getChatPolicy} from './api-budget.js';
import { normalizeManualTokenLimit } from './store.js';
import { metricIdentity, readKeySpend, recordKeySpend, saveProviderMetrics, parseKeyMetrics, fetchKeyMetrics, calibrateKeyBalance } from './key-metrics.js';
import { gatewayModelId,resolveTokenUsage, estimateTokenUsage, normalizeBaseUrl, keyChatEndpoint, validatePayload, consumeOpenAIStream, RETRY_STATUSES, PartialResponseError, responseError, responseErrorReason, vision502Fallback, gatewayFetch, usesNativeHttp } from './llm.js';
import { StreamError, abortError, throwIfAborted } from './sse.js';

export function validateKeyEntry(value) {
  if (value && typeof value === 'object') value = { ...value, key: value.key ?? value.apiKey, label: value.label ?? value.name };
  if (!value || typeof value.key !== 'string' || !value.key.trim() || /\s/.test(value.key.trim()) || value.key.length > 8192) throw new Error('Введите API-ключ без пробелов и переносов строк');
  if (value.provider !== undefined && !['compatible', 'openai', 'openrouter'].includes(value.provider)) throw new Error('В этой части поддерживаются OpenAI-совместимые провайдеры');
  if (value.models !== undefined && (!Array.isArray(value.models) || value.models.some(model => typeof model !== 'string' || !model.trim() || /[\r\n]/.test(model)))) throw new Error('ID моделей должны быть непустыми строками');
  const id = value.id || crypto.randomUUID();
  if (typeof id !== 'string' || id.length > 128 || !/^[\w-]+$/.test(id)) throw new Error('Некорректный ID ключа');
  const name = String(value.label || 'Мой ключ').replaceAll(value.key.trim(), '•••').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100);
  return {
    role:value.role==='failover'?'failover':'primary', manualTokenLimit: normalizeManualTokenLimit(value.manualTokenLimit),
    name, apiKey: value.key.trim(), addedAt: Number.isSafeInteger(value.addedAt) && value.addedAt >= 0 ? value.addedAt : 0,
    id, label: name, provider: value.provider || 'compatible',
    key: value.key.trim(), baseUrl: normalizeBaseUrl(value.baseUrl),
    enabled: value.enabled !== false, models: [...new Set((value.models || []).map(model => model.trim()))],
    status: ['active', 'error', 'temporary'].includes(value.status) ? value.status : 'active',
    cooldownUntil: Number.isFinite(value.cooldownUntil) ? Math.max(0, value.cooldownUntil) : 0,
    lastError: ['auth', 'credit', 'forbidden', 'rate_limit', 'server', 'timeout', 'network', 'protocol', 'request'].includes(value.lastError) ? value.lastError : '',
    successes: Number.isSafeInteger(value.successes) ? Math.max(0, value.successes) : 0,
    latencyMs: Number.isFinite(value.latencyMs) ? Math.max(0, Math.round(value.latencyMs)) : null
  };
}
export function maskKey(key) { return key.length <= 8 ? '••••••••' : key.slice(0, 3) + '••••••••' + key.slice(-4); }
function label(entry) {
  return String(entry.label || 'Ключ').replaceAll(entry.key, '•••').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100);
}
export function retryAfterMs(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return 60000;
  const seconds = Number(value), timestamp = Date.parse(value);
  const requested = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : Number.isFinite(timestamp) ? timestamp - now : 0;
  return Math.max(60000, Math.min(3600000, requested));
}
function errorState(error, now) {
  const status = error?.status || 0;
  if(/quota/i.test(String(error?.code||'')+' '+String(error?.message||'')))return {status:'temporary',cooldownUntil:now+60000,lastError:'rate_limit'};
  if ([401, 402, 403].includes(status)) return { status: 'error', cooldownUntil: 0, lastError: status === 401 ? 'auth' : status === 402 ? 'credit' : 'forbidden' };
  if (status === 429) return { status: 'temporary', cooldownUntil: now + retryAfterMs(error.retryAfter, now), lastError: 'rate_limit' };
  return { status: 'temporary', cooldownUntil: now + ([502,503].includes(status)?60000:15000), lastError: status >= 500 ? 'server' : /timeout/.test(error?.code || '') ? 'timeout' : status ? 'request' : /json|event|utf8|truncated|empty/.test(error?.code || '') ? 'protocol' : 'network' };
}
function safeReason(error) {const reason=responseErrorReason(error);return reason?`HTTP ${error.status}: ${reason}`:transportReason(error);}
function requestSizeNote(payload,body){
 let images=0;for(const message of payload.messages||[])if(Array.isArray(message.content))images+=message.content.filter(part=>part.type==='image_url').length;
 return images?'Изображений в запросе: '+images+'; JSON: примерно '+(body.length/1024**2).toFixed(1)+' МиБ.':'';
}

export function retryPause(ms,signal){
 return new Promise((resolve,reject)=>{let timer;const finish=()=>{signal?.removeEventListener('abort',abort);resolve();};const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(abortError());};signal?.addEventListener('abort',abort,{once:true});timer=setTimeout(finish,ms);if(signal?.aborted)abort();});
}
export class KeyPoolError extends Error {
  constructor(failures, requestInfo = '') {
    super(failures.length ? 'Ни один ключ не сработал:\n' + failures.map(item => `${item.label}: ${item.reason}`).join('\n') : 'Нет включённых ключей для выбранной модели');
    if(requestInfo)this.message+='\n'+requestInfo;
    this.name = 'KeyPoolError';
    this.failures = structuredClone(failures);
  }
}
export class KeyPool {
  #vault;
  #authorize;
  #fetch;
  #nativeAdapter;
  #notify;
  #now;
  #active = new Set();
  #unwatch;
  #disposed = false;
  #retryDelays;
  #runtime = new Map();
  #metrics = new Map();
  constructor(vault, { authorize, fetchImpl = gatewayFetch, notify, now = Date.now, retryDelays=[1200,2500] } = {}) {
    if (typeof authorize !== 'function') throw new TypeError('Нужна проверка текущего UID для пула ключей');
    if (typeof fetchImpl !== 'function') throw new TypeError('Не подключён сетевой транспорт');
    if(!Array.isArray(retryDelays)||retryDelays.length!==2||retryDelays.some(ms=>!Number.isFinite(ms)||ms<0||ms>60000))throw new TypeError('Нужны две задержки повторов');
    this.#retryDelays=[...retryDelays];
    this.#nativeAdapter = fetchImpl === gatewayFetch;
    this.#vault = vault; this.#authorize = authorize; this.#fetch = fetchImpl.bind(globalThis); this.#now = now;
    this.#notify = notify || (message => {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('fed-notice', { detail: { message, durationMs: 3000 } }));
    });
    this.#unwatch = vault.onLock(() => this.abort());
  }
  #notice(message) {
    try { this.#notify(message); } catch (error) { console.error('Fed AI notification callback failed:', error.name); }
  }
  async #access() {
    if (this.#disposed) throw new Error('Пул ключей закрыт');
    await this.#authorize(this.#vault.uid);
    if (!this.#vault.unlocked) throw new Error('Хранилище ключей ещё не готово или заблокировано');
  }
  clearRuntime() { this.#runtime.clear(); }
  async list() {
    await this.#access();
    return Promise.all(this.#vault.read().keys.map(validateKeyEntry).map(entry => ({ ...entry, ...this.#state(entry) })).map(async entry => {
      const { key, apiKey, ...metadata } = entry;
      let spend = {}; try { spend = await readKeySpend(this.#vault.uid, {...entry,isPrimary:entry.role!=='failover'&&entry.id===this.#vault.read().keys.find(e=>e.role!=='failover')?.id}, this.#now()); } catch { /* Metrics cannot disable a working key. */ }
      return { ...metadata, metrics: { ...this.#metrics.get(await metricIdentity(entry)), ...spend }, label: label(entry), maskedKey: maskKey(key) };
    }));
  }
  async reveal(id) {
    await this.#access();
    const entry = this.#vault.read().keys.find(item => item.id === id);
    if (!entry) throw new Error('Ключ не найден');
    return entry.key ?? entry.apiKey;
  }
  async save(value) {
    await this.#access();
    const entry = validateKeyEntry({ ...value, addedAt: value.addedAt ?? Date.now(), status: 'active', cooldownUntil: 0, lastError: '' });
    await this.#vault.update(data => {
      const index = data.keys.findIndex(item => item.id === entry.id);
      if (index < 0) data.keys.push(entry); else data.keys[index] = entry;
    });
    this.#runtime.delete(entry.id);
    return entry.id;
  }
  async remove(id) {
    await this.#access();
    await this.#vault.update(data => { data.keys = data.keys.filter(item => item.id !== id); });
    this.#runtime.delete(id);
  }
  async setEnabled(id, enabled) {
    await this.#access();
    await this.#vault.update(data => {
      const entry = data.keys.find(item => item.id === id);
      if (!entry) throw new Error('Ключ не найден');
      entry.enabled = !!enabled;
      // Enabling an errored key does NOT bypass the mandatory manual test.
    });
  }
  async move(id, position) {
    await this.#access();
    await this.#vault.update(data => {
      const index = data.keys.findIndex(item => item.id === id);
      if (index < 0) throw new Error('Ключ не найден');
      if (!Number.isSafeInteger(position) || position < 0 || position >= data.keys.length) throw new Error('Некорректная позиция ключа');
      const [entry] = data.keys.splice(index, 1);
      data.keys.splice(position, 0, entry);
    });
  }
  #state(entry) {
    const state = this.#runtime.get(entry.id);
    return state?.key === entry.key && state?.baseUrl === entry.baseUrl ? state : {};
  }
  async #patch(entry, patch, success = false) {
    this.#runtime.set(entry.id, { ...this.#state(entry), key: entry.key, baseUrl: entry.baseUrl, ...patch });
    if (!this.#vault.unlocked) return;
    try {
      await this.#vault.update(data => {
        const current = data.keys.find(item => item.id === entry.id && (item.key ?? item.apiKey) === entry.key && normalizeBaseUrl(item.baseUrl) === entry.baseUrl);
        if (current) {
          Object.assign(current, patch);
          if (success) current.successes = (current.successes || 0) + 1;
        }
      });
    } catch (error) {
      // Persistence failure must never trigger a second billable generation.
      if (this.#vault.unlocked) this.#notice('Статус ключа сохранён только в памяти; проверьте локальное хранилище');
    }
  }
  async calibrateBalance(id,remaining){await this.#access();const entry=this.#vault.read().keys.map(validateKeyEntry).find(e=>e.id===id);if(!entry)throw new Error('Ключ не найден');return calibrateKeyBalance(this.#vault.uid,entry,remaining);}
  async resetTemporary(id){await this.#access();for(const raw of this.#vault.read().keys){const entry=validateKeyEntry(raw);if(id&&entry.id!==id)continue;const state={...entry,...this.#state(entry)};if(state.status==='temporary')await this.#patch(entry,{status:'active',cooldownUntil:0,lastError:''});}}
  async retryTemporary(){
    await this.#access();for(const raw of this.#vault.read().keys){const entry=validateKeyEntry(raw),state={...entry,...this.#state(entry)};if(state.status==='temporary')await this.#patch(entry,{status:'active',cooldownUntil:0,lastError:''});}
  }
  abort() { for (const controller of this.#active) controller.abort(); }
  dispose() { this.#disposed = true; this.abort(); this.#unwatch?.(); }

  async *stream(payload, { signal, headerTimeoutMs = usesNativeHttp() ? 550000 : 60000, idleTimeoutMs = usesNativeHttp() ? 240000 : 60000, allowFinishWithoutDone = false, testEntryId, keyId, manualRequest = true, beforeAttempt } = {}) {
    await this.#access(); throwIfAborted(signal);
    if (!Number.isFinite(headerTimeoutMs) || headerTimeoutMs <= 0 || !Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) throw new Error('Некорректный таймаут');
    // Source messages and image bytes stay identical; only an explicitly rejected effort field may be removed.
    let body = validatePayload(payload);const model=payload.model;
    const entries = this.#vault.read().keys.map(validateKeyEntry).map(entry => ({ ...entry, ...this.#state(entry) })).filter(entry =>
      testEntryId ? entry.id === testEntryId : (!keyId || keyId === 'auto' || entry.id === keyId || entry.role==='failover') && entry.enabled && (!entry.models.length || entry.models.some(id=>canonicalModelId(id)===canonicalModelId(model))));
    entries.sort((a,b)=>Number(a.role==='failover')-Number(b.role==='failover'));
    if (!testEntryId && manualRequest) {
      const usable=entries.filter(e=>e.status!=='error');
      if(usable.length && !usable.some(e=>e.cooldownUntil<=this.#now())) {
        const first=usable.reduce((a,b)=>a.cooldownUntil<=b.cooldownUntil?a:b);
        await this.#patch(first,{status:'active',cooldownUntil:0,lastError:''});
        Object.assign(first,{status:'active',cooldownUntil:0,lastError:''});
      }
    }
    const failures = [];
    for (const entry of entries) {
      await this.#access(); throwIfAborted(signal);
      if (!testEntryId && entry.status === 'error') { failures.push({ id: entry.id, label: label(entry), reason: 'нужна ручная проверка ключа' }); continue; }
      if (!testEntryId && entry.cooldownUntil > this.#now()) { failures.push({ id: entry.id, label: label(entry), reason: `пауза ${Math.ceil((entry.cooldownUntil - this.#now()) / 1000)} с` }); continue; }
      body=validatePayload({...JSON.parse(body),model:gatewayModelId(model,entry.baseUrl)});
      for(let retryAttempt=0;retryAttempt<=2;retryAttempt++){
      await beforeAttempt?.();throwIfAborted(signal);
      const controller = new AbortController(); this.#active.add(controller);
      const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted || !this.#vault.unlocked) controller.abort();
      let timer, response, committed = false, done = false, timedOut = false, accounted = false, reportedTokens = 0, usageSeen = false, observedText = '', observedUsage;
      const spendEventId = crypto.randomUUID();
      const start = this.#now();
      try {
        throwIfAborted(controller.signal);
        // Promise.race is intentional: a misbehaving transport may ignore AbortSignal.
        let rejectAborted;
        const aborted = new Promise((_, reject) => { rejectAborted = () => reject(abortError()); controller.signal.addEventListener('abort', rejectAborted, { once: true }); });
        let responseArrived = false;
        const fetching = Promise.resolve().then(() => this.#fetch(keyChatEndpoint(entry), {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${entry.key}` },
          body,transportMode:getChatPolicy(payload)?'chat-hybrid':'native', signal: controller.signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
        })).then(result => {
          responseArrived = true;
          if (controller.signal.aborted) { void result.body?.cancel().catch(() => {}); throw abortError(); }
          return result;
        });
        timer = setTimeout(() => { if (!responseArrived) { timedOut = true; controller.abort(); } }, headerTimeoutMs);
        try { response = await Promise.race([fetching, aborted]); }
        finally { clearTimeout(timer); controller.signal.removeEventListener('abort', rejectAborted); }
        if (!response.ok) {
          throw await responseError(response,{secrets:[entry.key]});
        }
        try { await saveProviderMetrics(this.#vault.uid, entry, parseKeyMetrics({}, response.headers)); } catch { /* Optional headers must not affect generation. */ }
        for await (const event of consumeOpenAIStream(response, { signal: controller.signal, idleTimeoutMs, allowFinishWithoutDone })) {
          if (['text', 'thinking', 'refusal'].includes(event.type)) observedText += event.text || '';
          if (event.type === 'usage') { observedUsage = { ...observedUsage, ...event.usage }; usageSeen = true; const usage = event.usage || {}; const total = Number(usage.total_tokens ?? (Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0))); if (Number.isSafeInteger(total) && total >= 0) reportedTokens = Math.max(reportedTokens, total); }
          if (['text', 'thinking', 'refusal', 'tool_calls'].includes(event.type) || (event.type === 'usage' && event.usage.completion_tokens > 0)) committed = true;
          if (event.type === 'done') { done = true; continue; }
          yield { ...event, keyId: entry.id, attemptId:spendEventId };
        }
        if (!done || !committed) throw new StreamError('Шлюз вернул пустой ответ', 'empty_stream', { retryable: true });
        throwIfAborted(controller.signal);
        const spend = resolveTokenUsage(payload, observedText, observedUsage);
        try { await recordKeySpend(this.#vault.uid, {...entry,isPrimary:entry.role!=='failover'&&entry.id===this.#vault.read().keys.find(e=>e.role!=='failover')?.id}, spend.usage.total_tokens, this.#now(), spend.source !== 'api', spendEventId); accounted = true; } catch { this.#notice('Локальный счётчик расхода не удалось сохранить'); }
        const latencyMs = Math.max(0, this.#now() - start);
        await this.#patch(entry, { status: 'active', cooldownUntil: 0, lastError: '', latencyMs }, true);
        throwIfAborted(controller.signal);
        if (failures.length) this.#notice(`Переключено на «${label(entry)}». ` + failures.map(item => `${item.label}: ${item.reason}`).join('; '));
        yield { type: 'done', keyId: entry.id, latencyMs, attemptId:spendEventId };
        return;
      } catch (caught) {
        if (signal?.aborted || (controller.signal.aborted && !timedOut) || !this.#vault.unlocked || this.#disposed) throw abortError();
        const error = timedOut ? new StreamError('Таймаут подключения', 'header_timeout', { retryable: true }) : caught instanceof StreamError ? caught : caught instanceof RangeError || caught instanceof SyntaxError ? new StreamError('Локальная ошибка подготовки запроса', caught instanceof RangeError?'client_memory':'client_request') : new StreamError('Ошибка сети / CORS', 'network', { retryable: true });
        const patch = errorState(error, this.#now());
        if (testEntryId && entry.status === 'error') { patch.status = 'error'; patch.cooldownUntil = 0; }
        await this.#patch(entry, patch);
        if (committed) {
          this.#notice('Поток прервался после начала ответа. Автоповтор отключён, чтобы не дублировать ответ и оплату.');
          throw new PartialResponseError(error);
        }
        const draft=JSON.parse(body),visionFallback=vision502Fallback(draft,error.status),effortFallback=!visionFallback&&[400,502].includes(error.status)&&Object.hasOwn(draft,'reasoning_effort');
        const transient=[429,502,503,504].includes(error.status)||(!error.status&&/network|timeout|header_timeout/.test(error.code||''));
        if(retryAttempt<2&&(transient||effortFallback||visionFallback)){
          const fallbackHigh=effortFallback&&draft.reasoning_effort==='xhigh';
          if(visionFallback)body=validatePayload(visionFallback);
          if(effortFallback){if(fallbackHigh)draft.reasoning_effort='high';else delete draft.reasoning_effort;body=JSON.stringify(draft);}
          const delayMs=this.#retryDelays[retryAttempt];
          this.#notice('Временный сбой '+safeReason(error)+'. Повтор '+(retryAttempt+1)+'/2 через '+(delayMs/1000)+' с'+(visionFallback?' без thinking/reasoning_effort, stream:false':fallbackHigh?' с reasoning_effort=high':effortFallback?' без reasoning_effort':'')+'.');
          yield {type:'retry',reason:safeReason(error),keyId:entry.id,attempt:retryAttempt+1,delayMs,withoutReasoningEffort:!!visionFallback||effortFallback&&!fallbackHigh,withoutThinking:!!visionFallback,streamFalse:!!visionFallback,fallbackReasoningEffort:fallbackHigh?'high':undefined};
          if(controller.signal.aborted&&!timedOut)throw abortError();
          const pause=new AbortController(),stop=()=>pause.abort();this.#active.add(pause);signal?.addEventListener('abort',stop,{once:true});
          try{if(signal?.aborted)pause.abort();await retryPause(delayMs,pause.signal);await this.#access();}finally{signal?.removeEventListener('abort',stop);pause.abort();this.#active.delete(pause);}
          continue;
        }
        failures.push({ id: entry.id, label: label(entry), reason: safeReason(error) });
        if (!error.retryable&&!transient) {
          this.#notice(`Запрос отклонён: ${safeReason(error)}. Проверьте модель и параметры.`);
          throw new KeyPoolError(failures,requestSizeNote(payload,body));
        }
        this.#notice(`«${label(entry)}»: ${safeReason(error)}. Пробую следующий ключ…`);
        break;
      } finally {
        if (!accounted && (reportedTokens || observedText)) { const spend = resolveTokenUsage(payload, observedText, observedUsage); try { await recordKeySpend(this.#vault.uid, {...entry,isPrimary:entry.role!=='failover'&&entry.id===this.#vault.read().keys.find(e=>e.role!=='failover')?.id}, spend.usage.total_tokens, this.#now(), spend.source !== 'api', spendEventId); } catch { /* Never retry a generation for accounting. */ } }
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        controller.abort(); this.#active.delete(controller);
        if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      }
    }
    }
    const error = new KeyPoolError(failures,requestSizeNote(payload,body));
    this.#notice(error.message);
    throw error;
  }
  async transcribe(blob,{signal,keyId}={}){
    await this.#access();throwIfAborted(signal);
    if(!(blob instanceof Blob)||!blob.size||blob.size>12*1024*1024)throw new Error('Запись должна быть от1байта до12МБ');
    const entry=this.#vault.read().keys.map(validateKeyEntry).map(e=>({...e,...this.#state(e)})).find(e=>(!keyId||keyId==='auto'||e.id===keyId)&&e.enabled&&e.status!=='error'&&e.cooldownUntil<=this.#now());
    if(!entry)throw new Error('Нет доступного ключа активного провайдера для транскрипции');
    const {Capacitor,registerPlugin}=await import('@capacitor/core');const url=normalizeBaseUrl(entry.baseUrl)+'/audio/transcriptions';
    const controller=new AbortController();this.#active.add(controller);const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,90000);
    try{let data;if(Capacitor.isNativePlatform()){const plugin=registerPlugin('FedVoice');const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));const cancel=()=>{void plugin.cancelListening().catch(()=>{});};controller.signal.addEventListener('abort',cancel,{once:true});try{throwIfAborted(signal);data=await plugin.transcribe({url,key:entry.key,type:blob.type.split(';')[0],audio:btoa(binary)});}finally{controller.signal.removeEventListener('abort',cancel);}}
    else{const form=new FormData();form.append('model','whisper-1');form.append('language','ru');form.append('file',blob,'voice.'+(blob.type.includes('mp4')?'m4a':'webm'));const response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+entry.key},body:form,signal:controller.signal,redirect:'error',credentials:'omit'});if(!response.ok)throw new Error('Транскрипция: HTTP '+response.status);const text=await response.text();if(text.length>1048576)throw new Error('Ответ слишком большой');data=JSON.parse(text);}
    throwIfAborted(controller.signal);await this.#access();if(typeof data.text!=='string'||!data.text.trim())throw new Error('Речь не распознана');return data.text.trim();
    }catch(e){if(signal?.aborted)throw abortError();throw new Error(e.message+' Автоповтор отключён.');}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);this.#active.delete(controller);}
  }
  async refreshMetrics(id, { signal } = {}) {
    await this.#access(); throwIfAborted(signal);
    const raw = this.#vault.read().keys.find(entry => entry.id === id);
    if (!raw) throw new Error('Ключ не найден');
    const entry = validateKeyEntry(raw);
    const metrics = await fetchKeyMetrics(entry, this.#fetch, { signal });
    await this.#access(); this.#metrics.set(await metricIdentity(entry), metrics);
    await saveProviderMetrics(this.#vault.uid, entry, metrics);
    return metrics;
  }
  async testKey(id, model, { signal, timeoutMs = 30000 } = {}) {
    await this.#access(); throwIfAborted(signal);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Некорректный таймаут проверки');
    const raw = this.#vault.read().keys.find(entry => entry.id === id);
    if (!raw) throw new Error('Ключ не найден');
    const entry = validateKeyEntry(raw), controller = new AbortController(), start = this.#now();
    const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    this.#active.add(controller);
    let timer, rejectAbort;
    const aborted = new Promise((_, reject) => {
      rejectAbort = () => reject(abortError()); controller.signal.addEventListener('abort', rejectAbort, { once: true });
      timer = setTimeout(() => { controller.abort(); }, timeoutMs);
    });
    try {
      throwIfAborted(controller.signal);
      const response = await Promise.race([this.#fetch(normalizeBaseUrl(entry.baseUrl) + '/models', {
        method: 'GET', headers: { Authorization: 'Bearer ' + entry.key, Accept: 'application/json' }, signal: controller.signal,
        credentials: 'omit', redirect: 'error'
      }), aborted]);
      if (!response.ok) throw await responseError(response,{secrets:[entry.key]});
      const text = await Promise.race([response.text(), aborted]);
      if (text.length > 4 * 1024 * 1024) throw new StreamError('Список моделей больше 4 МиБ', 'invalid_json');
      let data;
      try { data = JSON.parse(text); } catch { throw new StreamError('GET /models не вернул JSON', 'invalid_json'); }
      if (!data || typeof data !== 'object' || data.error || !Array.isArray(data.data)) throw new StreamError('Неверный список GET /models: ожидается data[]', 'invalid_event');
      await this.#access(); throwIfAborted(controller.signal);
      const latencyMs = Math.max(0, this.#now() - start);
      await this.#patch(entry, { status: 'active', cooldownUntil: 0, lastError: '', latencyMs }, true);
      let metrics;
      try { metrics = await fetchKeyMetrics(entry, this.#fetch, { signal: controller.signal, headers: response.headers }); }
      catch { metrics = { ...parseKeyMetrics({}, response.headers), checkedAt: Date.now() }; }
      if (signal?.aborted) throw abortError();
      this.#metrics.set(await metricIdentity(entry), metrics);
      try { await saveProviderMetrics(this.#vault.uid, entry, metrics); } catch { /* A storage failure does not invalidate the key. */ }
      return { id, latencyMs, billable: false, modelCount: data.data.length, metrics };
    } catch (error) {
      if (signal?.aborted || this.#disposed || !this.#vault.unlocked) throw abortError();
      const patch = errorState(error, this.#now());
      // A missing /models endpoint is not proof that chat authorization has been repaired.
      if (entry.status === 'error' && ![401,402,403].includes(error.status)) { patch.status = 'error'; patch.cooldownUntil = 0; }
      await this.#patch(entry, patch);
      throw error.status ? new StreamError('Проверка GET /models: HTTP ' + error.status, 'key_test', { status: error.status })
        : new StreamError(controller.signal.aborted ? 'Таймаут проверки GET /models' : 'Не удалось проверить GET /models. Проверьте поддержку endpoint и доступность шлюза.', 'key_test');
    } finally { clearTimeout(timer); controller.signal.removeEventListener('abort', rejectAbort); signal?.removeEventListener('abort', abort); controller.abort(); this.#active.delete(controller); }
  }
}
