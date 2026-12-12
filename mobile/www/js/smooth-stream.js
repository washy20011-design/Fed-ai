import { abortError, throwIfAborted } from './sse.js';

function nextFrame(signal) {
  return new Promise((resolve, reject) => {
    let frame, timer, ended = false;
    const done = () => { if (ended) return; ended = true; cleanup(); resolve(); };
    const abort = () => { if (ended) return; ended = true; cleanup(); reject(abortError()); };
    const cleanup = () => { if (frame !== undefined) globalThis.cancelAnimationFrame?.(frame); clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    signal?.addEventListener('abort', abort, { once:true });
    // Background WebViews suspend RAF. The bounded fallback prevents a stuck Stop/send button.
    timer = setTimeout(done, typeof requestAnimationFrame === 'function' ? 100 : 16);
    if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(done);
    if (signal?.aborted) abort();
  });
}
export function safeRevealEnd(text, end) {
  end = Math.min(text.length, Math.max(0, end));
  if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return end;
}
// One bounded visual buffer, shared by Chat and Studio over native HTTP and SSE.
export class SmoothTextRevealer {
  targetText=''; revealedLength=0; #deadline=0; #start=0; #lastFrame=0;
  append(text){this.targetText+=text;}
  get pending(){return this.targetText.length-this.revealedLength;}
  next(now=performance.now()){
    if(!this.pending)return '';
    if(!this.#deadline){this.#start=now;const n=this.pending;this.#deadline=now+(n<=250?900:n<500?1200:Math.min(2800,1500+n/12));}
    const frameMs=this.#lastFrame?Math.max(6,Math.min(34,now-this.#lastFrame)):8.33;this.#lastFrame=now;
    const remaining=Math.max(frameMs,this.#deadline-now),frames=Math.max(1,remaining/frameMs);
    let size=Math.max(1,Math.ceil(this.pending/frames));
    // Prefer the end of the next word, without stalling on minified source/long URLs.
    const from=this.revealedLength;let end=Math.min(this.targetText.length,from+size);
    if(end<this.targetText.length&&!/\s/.test(this.targetText[end-1])){const next=this.targetText.slice(end,end+32).search(/\s/);if(next>=0)end+=next+1;}
    end=safeRevealEnd(this.targetText,end);if(end===from)end=Math.min(this.targetText.length,from+2);
    const text=this.targetText.slice(from,end);this.revealedLength=end;
    if(!this.pending){this.targetText='';this.revealedLength=0;this.#deadline=0;this.#lastFrame=0;}
    return text;
  }
}
// The transport/accounting consumes independently; visual Stop never re-dispatches a paid request.
export async function* smoothResponse(stream, { signal, reducedMotion = false } = {}) {
  const iterator = stream[Symbol.asyncIterator](), queue = [];
  let finished = false, failure, wake, queuedChars = 0, revealer = null, activeEvent = null;
  const announce = () => { const fn = wake; wake = null; fn?.(); };
  const aborted = () => announce(); signal?.addEventListener('abort', aborted);
  const producer = (async () => {
    try {
      while (true) {
        throwIfAborted(signal); const item = await iterator.next(); if (item.done) break;
        const event = item.value;
        if (['text','refusal','thinking'].includes(event.type) && event.text) {
          queuedChars += event.text.length;
          if (queuedChars > 3 * 1024 ** 2) throw new Error('Ответ слишком велик для плавного вывода');
          const last = queue.at(-1);
          if (last?.type === event.type && last.keyId === event.keyId) last.text += event.text;
          else queue.push({ ...event });
        } else queue.push(event);
        announce();
      }
    } catch (error) { failure = error; }
    finally { finished = true; announce(); }
  })();
  try {
    while (!finished || queue.length) {
      throwIfAborted(signal);
      if (!queue.length) { await new Promise(resolve => { wake = resolve; if (finished || queue.length || signal?.aborted) announce(); }); continue; }
      const event = queue[0];
      if (!['text','refusal','thinking'].includes(event.type) || (!event.text && activeEvent!==event)) { yield queue.shift(); continue; }
      if (reducedMotion) { queue.shift(); queuedChars -= event.text.length; yield event; continue; }
      await nextFrame(signal); throwIfAborted(signal);
      if(activeEvent!==event){revealer=new SmoothTextRevealer();activeEvent=event;revealer.append(event.text);event.text='';}
      else if(event.text){revealer.append(event.text);event.text='';}
      const part=revealer.next();queuedChars-=part.length;
      if(!revealer.pending&&!event.text){queue.shift();activeEvent=null;}
      yield {...event,text:part};
    }
    if (failure) throw failure;
    await producer;
  } finally {
    signal?.removeEventListener('abort', aborted);
    void Promise.resolve(iterator.return?.()).catch(() => {});
  }
}
