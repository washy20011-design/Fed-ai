// This module intentionally has no imports: it can report a failed application graph.
const state = globalThis.__kleeStartup ||= {phase:'loading', steps:{}, errors:[]};
function safeText(value) {
 return String(value || 'Неизвестная ошибка').replace(/(?:sk-|gk-|AIza)[\w-]{8,}|Bearer\s+\S+/gi,'[скрыто]').replace(/https?:\/\/[^\s)]+/g, url => {try{return new URL(url).pathname.split('/').pop() || 'module';}catch{return 'module';}}).slice(0,360);
}
export function reportStartupError(error, source='startup') {
 const message = safeText(error?.message || error), file = safeText(source || error?.fileName || 'startup');
 state.errors.push({message,file}); if(state.errors.length>20)state.errors.shift();
 console.error('klee startup ['+file+']:', message);
 const show=()=>{
  let box=document.getElementById('startupError');
  if(!box){box=document.createElement('aside');box.id='startupError';box.setAttribute('role','alert');const text=document.createElement('span'),close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label','Скрыть ошибку');close.onclick=()=>box.remove();box.append(text,close);document.body.append(box);}
  box.firstElementChild.textContent='Ошибка: '+message+' · '+file;
 };
 if(typeof document==='undefined')return;
 if(document.body)show();else document.addEventListener('DOMContentLoaded',show,{once:true});
}
export function startupStep(name,fn,fallback) {
 try {const result=fn();state.steps[name]='ok';return result;}
 catch(error){state.steps[name]='failed';reportStartupError(error,name);return typeof fallback==='function'?fallback():fallback;}
}
export async function startupAsyncStep(name,fn,fallback) {
 try {const result=await fn();state.steps[name]='ok';return result;}
 catch(error){state.steps[name]='failed';reportStartupError(error,name);return typeof fallback==='function'?fallback():fallback;}
}
export function markStartup(phase){state.phase=phase;document.documentElement.dataset.startup=phase;window.dispatchEvent(new CustomEvent('klee-startup',{detail:phase}));}
export function installStartupErrors(){
 if(typeof window==='undefined'||!window.addEventListener||state.handlers)return;state.handlers=true;
 window.addEventListener('error',event=>{if(event.error||event.message)reportStartupError(event.error||event.message,event.filename?.split('/').pop()||'script');else if(event.target?.tagName==='SCRIPT')reportStartupError('Не удалось загрузить модуль',event.target.src?.split('/').pop()||'script');},true);
 window.addEventListener('unhandledrejection',event=>reportStartupError(event.reason,event.reason?.stack?.match(/(?:\/)([^/\s]+\.js)(?::\d+)/)?.[1]||'promise'));
}
installStartupErrors();
