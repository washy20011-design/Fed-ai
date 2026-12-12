import {Capacitor,registerPlugin} from '@capacitor/core';
const nativeClipboard=registerPlugin('FedFiles');
let timer,sequence=0;
export function scheduleClipboardClear(secret,{clipboard=globalThis.navigator?.clipboard,delay=30000}={}){
 clearTimeout(timer);const token=++sequence;
 if(delay===30000&&Capacitor.isNativePlatform())void nativeClipboard.clearSecretAfter({secret}).catch(()=>{});
 timer=setTimeout(async()=>{if(token!==sequence||!clipboard?.readText||!clipboard?.writeText)return;try{if(await clipboard.readText()===secret&&token===sequence)await clipboard.writeText('');}catch{/* OS permissions/background suspension can prevent clearing. */}},delay);
 timer?.unref?.();return()=>{if(token===sequence){sequence++;clearTimeout(timer);}};
}
export async function copySecretText(value){const text=String(value);await navigator.clipboard.writeText(text);scheduleClipboardClear(text);}
export function watchSecretCopies(){if(typeof document==='undefined')return;document.addEventListener('copy',()=>{const n=document.activeElement;if(!n?.matches('input,textarea'))return;if(n.closest('.key-card,[data-testid=gateway-form]')||n.type==='password'||/token|secret|api.?key/i.test(n.name||'')){const text=n.value.slice(n.selectionStart??0,n.selectionEnd??n.value.length);if(text)scheduleClipboardClear(text);}});}
