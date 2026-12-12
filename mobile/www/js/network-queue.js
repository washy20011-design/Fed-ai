import {abortError,throwIfAborted} from './sse.js';
export async function waitForOnline(signal){
 throwIfAborted(signal);if(globalThis.navigator?.onLine!==false)return;
 await new Promise((resolve,reject)=>{const clean=()=>{globalThis.window?.removeEventListener('online',online);signal?.removeEventListener('abort',abort);};const online=()=>{if(globalThis.navigator?.onLine===false)return;clean();resolve();};const abort=()=>{clean();reject(abortError());};globalThis.window?.addEventListener('online',online);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();else online();});
}
export function localChatTitle(text){return String(text||'Новый диалог').replace(/[@#*`\n]/g,' ').trim().split(/\s+/).slice(0,4).join(' ')||'Новый диалог';}
export function queuePreferences(options){return Object.fromEntries(['model','modelId','depth','effort','mode','maxTokens','instructions'].filter(k=>options[k]!==undefined).map(k=>[k,options[k]]));}
