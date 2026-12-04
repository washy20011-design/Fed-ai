import {Preferences} from '@capacitor/preferences';
import {auth,firestore,doc,getDoc,setDoc,deleteDoc} from './firebase.js';
import {DEFAULT_LLM_API_KEY} from './config.js';
import {rotateRequest,validateEntry,PROVIDERS} from './key-engine.js';
let data={entries:[],sync:false,initialized:false},owner='',ready=Promise.resolve();
const storageKey=()=>`fed-key-pool-v1:${owner||'guest'}`;
const cloudRef=uid=>doc(firestore,'users',uid,'settings','keyPool');
let persistChain=Promise.resolve();
function emit(){window.dispatchEvent(new Event('fed-key-pool'));}
async function persist(){const key=storageKey(),value=JSON.stringify(data);localStorage.setItem(key,value);persistChain=persistChain.catch(()=>{}).then(()=>Preferences.set({key,value}));await persistChain;}
function timeout(p){let t;return Promise.race([p,new Promise((_,r)=>{t=setTimeout(()=>r(Error('Firestore недоступен')),6000);})]).finally(()=>clearTimeout(t));}
export function initPool(uid=''){ready=load(uid);return ready;}
async function load(uid){owner=uid;const key=storageKey();let value=localStorage.getItem(key);try{value=(await Preferences.get({key})).value||value;}catch{}data=value?JSON.parse(value):{entries:[],sync:false,initialized:false};emit();}
export function pool(){return structuredClone(data);}
export async function savePool(entries){data.entries=entries.map(validateEntry);data.initialized=true;await persist();emit();if(data.sync)await syncPool();}
export async function syncPool(){if(!data.sync||!owner||auth.currentUser?.uid!==owner)throw Error('Войдите в профиль и явно включите синхронизацию');await timeout(setDoc(cloudRef(owner),{entries:data.entries,updatedAt:new Date().toISOString()}));}
export async function setSync(enabled){if(enabled&&!owner)throw Error('Сначала войдите в профиль');if(enabled&&!confirm('Сохранить API-ключи в Firestore вашего профиля? Они будут доступны владельцам/администраторам Firebase-проекта. Хранение не зашифровано на уровне приложения.'))return;data.sync=enabled;await persist();emit();if(enabled){const snap=await timeout(getDoc(cloudRef(owner)));if(snap.exists()){data.entries=(snap.data().entries||[]).map(validateEntry);data.initialized=true;await persist();emit();}else await syncPool();}else if(owner)await timeout(deleteDoc(cloudRef(owner)));}
export async function importPool(){if(!data.sync||!owner)throw Error('Сначала явно включите синхронизацию');const snap=await timeout(getDoc(cloudRef(owner)));if(snap.exists()){data.entries=(snap.data().entries||[]).map(validateEntry);data.initialized=true;await persist();emit();}}
function state(entry,patch){const item=data.entries.find(e=>e.id===entry.id);if(item){Object.assign(item,patch);void persist().catch(()=>{});emit();}}
export function markSuccess(entry){if(entry)state(entry,{successes:(data.entries.find(e=>e.id===entry.id)?.successes||0)+1,status:'active',lastError:''});}
export async function poolStream(payload,settings,signal){await ready;const entries=data.initialized?data.entries:[{id:'legacy',label:'Основной (из прежних настроек)',key:settings.apiKey||DEFAULT_LLM_API_KEY,baseUrl:settings.apiBaseUrl||'https://tokify.sale/v1',provider:'compatible',enabled:true}];return rotateRequest(entries,payload,{signal,onState:state,notify:message=>window.dispatchEvent(new CustomEvent('fed-key-toast',{detail:message}))});}
export async function testEntry(entry,model){const result=await rotateRequest([validateEntry(entry)],{model,messages:[{role:'user',content:'Reply OK'}],max_tokens:16,stream:true},{onState:state,timeoutMs:15000});let bytes=0;const reader=result.res.body.getReader();const timer=setTimeout(()=>reader.cancel(),15000);try{while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.length;}if(!bytes)throw Error('Пустой ответ');markSuccess(entry);return 'Запрос принят (HTTP 200)';}finally{clearTimeout(timer);await reader.cancel().catch(()=>{});}}
export {PROVIDERS};
