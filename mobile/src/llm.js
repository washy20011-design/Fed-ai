import { EFFORTS, DEFAULT_LLM_API_KEY, DEFAULT_IMAGE_MODEL } from './config.js';

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 3.2));
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function extractText(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const choices = obj.choices || [];
  if (choices.length && choices[0]?.delta?.content) return String(choices[0].delta.content);
  if (choices.length && choices[0]?.message?.content) return String(choices[0].message.content);
  if (obj.delta?.text) return String(obj.delta.text);
  if (obj.delta?.content?.[0]?.text) return String(obj.delta.content[0].text);
  if (obj.content?.[0]?.text) return String(obj.content[0].text);
  if (typeof obj.text === 'string') return obj.text;
  return '';
}
function extractReasoning(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const delta = obj.choices?.[0]?.delta || obj.delta || {};
  return String(delta.reasoning_content || delta.reasoning || delta.thinking || obj.reasoning_content || obj.reasoning || obj.thinking || '');
}
function extractUsage(obj) {
  const u = obj?.usage || obj?.message?.usage || obj?.delta?.usage;
  if (!u) return null;
  return {
    prompt: Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0,
    completion: Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0,
    cached: Number(u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? 0) || 0
  };
}
function finishReason(obj) {
  return obj?.choices?.[0]?.finish_reason || obj?.delta?.stop_reason || obj?.stop_reason || null;
}
function extractToolCalls(obj) {
  const out = [];
  const calls = obj?.choices?.[0]?.delta?.tool_calls || obj?.choices?.[0]?.message?.tool_calls || [];
  calls.forEach((tc, i) => {
    out.push({ index: tc.index ?? i, name: tc.function?.name || tc.name || '', arguments: tc.function?.arguments ?? tc.input ?? tc.arguments ?? '' });
  });
  if (obj?.type === 'content_block_start' && obj.content_block?.type === 'tool_use') {
    out.push({ index: obj.index || 0, name: obj.content_block.name || '', arguments: '' });
  }
  if (obj?.type === 'content_block_delta' && obj.delta?.type === 'input_json_delta') {
    out.push({ index: obj.index || 0, name: '', arguments: obj.delta.partial_json || '' });
  }
  return out;
}
export function repetitionReason(text) {
  if (String(text || '').length > 1200) return 'reasoning_too_long';
  if (/([^\s])\1{9,}/.test(text)) return 'repeated_characters';
  const words = String(text || '').toLowerCase().match(/[^\W_]+/gu) || [];
  if (words.length >= 6) {
    let run = 1;
    for (let i = 1; i < words.length; i++) {
      if (words[i] === words[i - 1]) { run++; if (run >= 6) return 'repeated_token'; } else run = 1;
    }
  }
  for (const size of [5, 4, 3]) {
    if (words.length < size * 3) continue;
    const seen = new Map();
    for (let i = 0; i <= words.length - size; i++) {
      const phrase = words.slice(i, i + size).join(' ');
      const n = (seen.get(phrase) || 0) + 1;
      seen.set(phrase, n);
      if (n >= 3) return 'repeated_phrase';
    }
  }
  return '';
}
function llmPayload(messages, model, effort, maxTokens) {
  const reasoning = EFFORTS[effort]?.reasoning || 'medium';
  const payload = { model, messages, stream: true, temperature: 0.7 };
  if (maxTokens) payload.max_tokens = maxTokens;
  if (model.startsWith('gpt') || model.includes('reasoning')) payload.reasoning_effort = reasoning;
  if (effort === 'extra' || effort === 'max') payload.reasoning_effort = 'high';
  return payload;
}
function bases(settings) {
  const list = [settings.apiBaseUrl, settings.apiBackupUrl].filter(Boolean).map(s => String(s).replace(/\/$/, '')).filter(s => s.startsWith('https://'));
  return list.length ? list : ['https://tokify.sale/v1'];
}
function apiKey(settings) {
  return String(settings.apiKey || '').trim() || DEFAULT_LLM_API_KEY;
}
async function openStream(messages, model, effort, settings, maxTokens, signal) {
  const payload = llmPayload(messages, model, effort, maxTokens);
  let lastError = null;
  for (const base of bases(settings)) {
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey(settings)}` },
        body: JSON.stringify(payload),
        signal
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = new Error(`LLM ${res.status}: ${text.slice(0, 500)}`);
        err.status = res.status;
        throw err;
      }
      return { res, base };
    } catch (e) {
      lastError = e;
      if (e?.name === 'AbortError') throw e;
      if (e?.status && ![429, 502, 503, 504].includes(e.status)) throw e;
    }
  }
  throw lastError || new Error('LLM gateway недоступен');
}
export async function* iterLLM(messages, model, effort, settings, opts = {}) {
  const maxTokens = opts.maxTokens ?? (settings.maxOutputTokens > 0 ? Math.min(settings.maxOutputTokens, 32768) : null);
  const continueLimit = opts.allowContinue === false ? 0 : (settings.autoContinue ? Number(settings.autoContinueMax || 16) : 0);
  const work = messages.map(m => ({ ...m }));
  const usageTotal = { prompt: 0, completion: 0, cached: 0 };
  const produced = [];
  const nativeCalls = new Map();
  const reasoningParts = [];
  let finish = null;
  let round = 0;
  for (round = 0; round <= continueLimit; round++) {
    let stream;
    try {
      stream = await openStream(work, model, effort, settings, maxTokens, opts.signal);
    } catch (e) {
      yield { type: 'error', message: e.message || String(e) };
      return;
    }
    const reader = stream.res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const chunkText = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line || line.startsWith('event:')) continue;
          const data = line.startsWith('data:') ? line.slice(5).trim() : line;
          if (data === '[DONE]' || data === 'done') continue;
          let obj;
          try { obj = JSON.parse(data); } catch { continue; }
          if (!opts.agentMode) { const thinking = extractReasoning(obj); if (thinking) yield { type: 'thinking', text: thinking }; }
          if (opts.agentMode) {
            const reasoning = extractReasoning(obj);
            if (reasoning) {
              reasoningParts.push(reasoning);
              const reason = repetitionReason(reasoningParts.join(''));
              if (reason) { yield { type: 'loop_detected', reason, usage: { ...usageTotal } }; return; }
            }
          }
          for (const tc of extractToolCalls(obj)) {
            const cur = nativeCalls.get(tc.index) || { name: '', arguments: '' };
            if (tc.name) cur.name = tc.name;
            if (tc.arguments != null) cur.arguments += typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments);
            nativeCalls.set(tc.index, cur);
          }
          const u = extractUsage(obj);
          if (u) {
            usageTotal.prompt = Math.max(usageTotal.prompt, u.prompt);
            usageTotal.completion += u.completion;
            usageTotal.cached = Math.max(usageTotal.cached, u.cached);
          }
          const fr = finishReason(obj);
          if (fr) finish = fr;
          const delta = extractText(obj);
          if (delta) { chunkText.push(delta); produced.push(delta); yield { type: 'delta', text: delta }; }
        }
      }
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      yield { type: 'error', message: `Обрыв потока LLM: ${e.message || e}` };
      return;
    } finally {
      try { await reader.cancel(); reader.releaseLock(); } catch {}
    }
    const part = chunkText.join('');
    const needMore = ['length', 'max_tokens', 'max_output_tokens', 'model_context_window_exceeded'].includes(finish);
    if (needMore && round < continueLimit) {
      work.push({ role: 'assistant', content: part });
      work.push({ role: 'user', content: 'Продолжи строго с места остановки. Не повторяй уже написанное, не добавляй вступлений и пояснений — просто продолжай код/текст с той же позиции.' });
      yield { type: 'delta', text: '\n' };
      continue;
    }
    break;
  }
  const text = produced.join('');
  for (const idx of [...nativeCalls.keys()].sort((a, b) => a - b)) {
    const call = nativeCalls.get(idx);
    const name = String(call.name || '').trim();
    if (!name) continue;
    let args = {};
    let invalid = '';
    try { args = JSON.parse(call.arguments || '{}'); } catch { invalid = call.arguments; }
    yield { type: 'native_tool', tool: { name, args: typeof args === 'object' && args ? args : {}, ...(invalid ? { _invalid_arguments: invalid } : {}) } };
  }
  if (!usageTotal.completion) usageTotal.completion = estimateTokens(text);
  yield { type: 'usage', usage: usageTotal };
  yield { type: 'info', finish, continuations: round, text };
}
export async function fetchModels(settings, signal) {
  for (const base of bases(settings)) {
    try {
      const res = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${apiKey(settings)}` }, signal });
      if (!res.ok) continue;
      const data = await res.json();
      const ids = (data.data || data.models || []).map(m => m.id || m.name).filter(Boolean);
      return { ids, base };
    } catch {}
  }
  return { ids: [], base: '' };
}
export async function generateImage(prompt, settings, signal) {
  const model = settings.imageModel || DEFAULT_IMAGE_MODEL;
  for (const base of bases(settings)) {
    try {
      const res = await fetch(`${base}/images/generations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey(settings)}` },
        body: JSON.stringify({ model, prompt, size: '1024x1024' }),
        signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);
      const url = data.data?.[0]?.url || data.data?.[0]?.b64_json;
      if (!url) throw new Error('Шлюз не вернул изображение');
      return { ok: true, url: url.startsWith('data:') || url.startsWith('http') ? url : `data:image/png;base64,${url}`, provider: base };
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      lastImageError = e;
    }
  }
  return { ok: false, error: lastImageError?.message || 'Не удалось создать изображение' };
}
let lastImageError = null;
