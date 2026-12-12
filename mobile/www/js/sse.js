export class StreamError extends Error {
  constructor(message, code, { retryable = false, status = 0 } = {}) {
    super(message);
    this.name = 'StreamError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}
export function abortError() { return new DOMException('Запрос остановлен', 'AbortError'); }
export function throwIfAborted(signal) { if (signal?.aborted) throw abortError(); }

// SSE is line based, not chunk based. Supports CRLF/CR/LF and multiline data fields.
export async function* readSSE(body, { signal, idleTimeoutMs = 60000, maxEventChars = 1024 * 1024 } = {}) {
  if (!body?.getReader) throw new StreamError('Шлюз вернул пустой поток', 'empty_stream', { retryable: true });
  if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0 || !Number.isSafeInteger(maxEventChars) || maxEventChars < 64) {
    throw new TypeError('Некорректные ограничения SSE');
  }
  throwIfAborted(signal);
  const reader = body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', data = [], dataLength = 0, eventName = '', lastId = '', eof = false;
  function line(value) {
    if (value === '') {
      if (!data.length) { eventName = ''; return null; }
      const result = { data: data.join('\n'), event: eventName || 'message', id: lastId };
      data = []; dataLength = 0; eventName = '';
      return result;
    }
    if (value.startsWith(':')) return null;
    const colon = value.indexOf(':');
    const field = colon < 0 ? value : value.slice(0, colon);
    let text = colon < 0 ? '' : value.slice(colon + 1);
    if (text.startsWith(' ')) text = text.slice(1);
    if (field === 'data') {
      dataLength += text.length + 1;
      if (dataLength > maxEventChars) throw new StreamError('Событие SSE слишком велико', 'event_too_large');
      data.push(text);
    } else if (field === 'event') eventName = text;
    else if (field === 'id' && !text.includes('\0')) lastId = text;
    return null;
  }
  async function next() {
    throwIfAborted(signal);
    let timer, onAbort;
    const read = reader.read();
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new StreamError('Поток не присылает данные', 'stream_timeout', { retryable: true })), idleTimeoutMs);
      onAbort = () => reject(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    try { return await Promise.race([read, deadline]); }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
  }
  try {
    while (!eof) {
      let part;
      try { part = await next(); }
      catch (error) {
        if (signal?.aborted) throw abortError();
        if (error instanceof StreamError) throw error;
        throw new StreamError('Сетевая ошибка при чтении потока', 'stream_network', { retryable: true });
      }
      eof = part.done;
      try { buffer += eof ? decoder.decode() : decoder.decode(part.value, { stream: true }); }
      catch { throw new StreamError('Повреждён UTF-8 в потоке', 'invalid_utf8', { retryable: true }); }
      let start = 0;
      for (let index = 0; index < buffer.length; index++) {
        const character = buffer[index];
        if (character !== '\n' && character !== '\r') continue;
        // Wait for the next chunk to find out whether a trailing CR belongs to CRLF.
        if (character === '\r' && index === buffer.length - 1 && !eof) break;
        if (index - start > maxEventChars) throw new StreamError('Строка SSE слишком велика', 'event_too_large');
        const event = line(buffer.slice(start, index));
        if (character === '\r' && buffer[index + 1] === '\n') index++;
        start = index + 1;
        if (event) yield event;
        throwIfAborted(signal);
      }
      buffer = buffer.slice(start);
      if (buffer.length > maxEventChars) throw new StreamError('Строка SSE слишком велика', 'event_too_large');
    }
    // Accept an EOF-terminated final event; completion semantics belong to the LLM protocol.
    if (buffer) { const event = line(buffer); if (event) yield event; }
    const event = line('');
    if (event) yield event;
  } finally {
    // Do not await a broken transport's cancellation promise: Stop must resolve promptly.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
