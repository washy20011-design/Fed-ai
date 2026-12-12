import {readPersonalSettings,savePersonalSettings} from './store.js';
import {portablePersonal} from './personalization.js';
import {requireUser} from './firebase.js';
import {database,restorePortableBackup} from './db.js';
import {saveBlob} from './download.js';
export async function exportPortableBackup(uid){
 requireUser(uid);const db=await database(),all=await db.getAll('records'),stored=await db.getAllFromIndex('files','byOwner',uid),records=all.filter(r=>r.uid===uid&&['chats','messages','projects'].includes(r.kind)).map(({kind,id,data})=>({kind,id,data})),files=[];
 for(const row of stored){const bytes=new Uint8Array(await row.blob.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));files.push({id:row.id,name:row.metadata.name,projectId:row.metadata.projectId,type:row.blob.type,base64:btoa(binary)});}
 requireUser(uid);await saveBlob(new Blob([JSON.stringify({format:'klee-local-backup',version:1,exportedAt:new Date().toISOString(),personal:portablePersonal(readPersonalSettings(uid)),records,files})],{type:'application/json'}),'klee-backup.json');
}
export function choosePortableBackup(uid){
 const input=document.createElement('input');input.type='file';input.accept='.json,application/json';input.onchange=()=>{void(async()=>{const file=input.files?.[0];if(!file)return;if(file.size>720*1048576)throw new Error('Копия слишком велика');const backup=JSON.parse(await file.text());requireUser(uid);if(!confirm('Импортировать локальные чаты и оригиналы файлов? Совпадающие ID будут заменены. Ключи и права Admin не импортируются.'))return;requireUser(uid);await restorePortableBackup(uid,backup);requireUser(uid);if(backup.personal)savePersonalSettings(uid,portablePersonal(backup.personal));window.dispatchEvent(new Event('klee-history-change'));alert('Копия восстановлена локально. Импорт не изменяет ключи, тариф и права.');})().catch(error=>alert(error.message));};input.click();
}
