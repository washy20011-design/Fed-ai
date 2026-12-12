import {openDB} from 'idb';
let opening,queue=Promise.resolve();
function db(){return opening??=openDB('klee-protected-local-v1',1,{upgrade(d){d.createObjectStore('keys');d.createObjectStore('values');}});}
async function key(){const d=await db(),old=await d.get('keys','device');if(old)return old;const candidate=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);const t=d.transaction('keys','readwrite'),winner=await t.store.get('device');if(!winner)await t.store.put(candidate,'device');await t.done;return winner||candidate;}
const aad=name=>new TextEncoder().encode('klee-protected-local-v1:'+name);
export async function readProtected(name){const d=await db(),row=await d.get('values',name);if(!row)return null;const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:aad(name)},await key(),row.data);return JSON.parse(new TextDecoder().decode(bytes));}
export async function writeProtected(name,value){const iv=crypto.getRandomValues(new Uint8Array(12)),data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(name)},await key(),new TextEncoder().encode(JSON.stringify(value)));await(await db()).put('values',{iv,data},name);}
export async function removeProtected(name){await(await db()).delete('values',name);}
export function protectedTransaction(fn){const task=()=>globalThis.navigator?.locks?.request?globalThis.navigator.locks.request('klee-protected-accounts',fn):fn();const result=queue.catch(()=>{}).then(task);queue=result.catch(()=>{});return result;}
// SDK migrates an existing persisted primary session into encrypted persistence.
export class EncryptedAuthPersistence {
 type='LOCAL';_shouldAllowMigration=true;
 async _isAvailable(){try{await db();await key();return true;}catch{return false;}}
 async _set(k,v){await writeProtected('firebase:'+k,v);}
 async _get(k){return readProtected('firebase:'+k);}
 async _remove(k){await removeProtected('firebase:'+k);}
 _addListener(){} _removeListener(){}
}
