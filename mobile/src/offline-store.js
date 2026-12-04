// Local-first history. Stable document IDs make outbox replay idempotent.
export * from './store.js';
import {firestore,doc,setDoc,deleteDoc,getDocs,collection,query,orderBy} from './firebase.js';
import {auth} from './firebase.js';
const key=uid=>'fed-history-v2:'+uid;
function load(uid){return JSON.parse(localStorage.getItem(key(uid))||'{"chats":{},"messages":{},"outbox":[]}');}
function save(uid,data){localStorage.setItem(key(uid),JSON.stringify(data));}
let flushing=false;
async function deadline(p){let timer;try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Синхронизация отложена')),6000);})]);}finally{clearTimeout(timer);}}
export async function flush(){const uid=auth.currentUser?.uid;if(!uid||flushing)return;flushing=true;try{while(auth.currentUser?.uid===uid){const data=load(uid),job=data.outbox[0];if(!job)break;const ref=doc(firestore,...job.path);await deadline(job.remove?deleteDoc(ref):setDoc(ref,job.data,{merge:true}));const fresh=load(uid);fresh.outbox=fresh.outbox.filter(j=>j.id!==job.id);save(uid,fresh);}window.dispatchEvent(new Event('fed-synced'));}catch(e){window.dispatchEvent(new CustomEvent('fed-sync-error',{detail:e}));}finally{flushing=false;}}
function queue(uid,data,path,value,remove=false){data.outbox.push({id:crypto.randomUUID(),path,data:value,remove});save(uid,data);void flush();}
const stamp=()=>new Date().toISOString();
export async function createChat(uid,data){const d=load(uid),id=crypto.randomUUID(),chat={...data,id,createdAt:stamp(),updatedAt:stamp()};d.chats[id]=chat;queue(uid,d,['users',uid,'chats',id],chat);return chat;}
export async function patchChat(uid,id,patch){const d=load(uid);d.chats[id]={...d.chats[id],...patch,updatedAt:stamp()};queue(uid,d,['users',uid,'chats',id],d.chats[id]);}
export async function addMessage(uid,id,message){const d=load(uid),mid=crypto.randomUUID(),m={...message,id:mid,createdAt:stamp()};if(m.attachments)m.attachments=m.attachments.map(({data_url,text,...meta})=>meta);(d.messages[id]??=[]).push(m);if(d.chats[id])d.chats[id].updatedAt=stamp();queue(uid,d,['users',uid,'chats',id,'messages',mid],m);if(d.chats[id])await patchChat(uid,id,{});return m;}
export async function listChats(uid){const d=load(uid);if(!d.outbox.length){try{const snap=await deadline(getDocs(query(collection(firestore,'users',uid,'chats'),orderBy('updatedAt','desc'))));const fresh=load(uid);if(!fresh.outbox.length){fresh.chats=Object.fromEntries(snap.docs.map(s=>[s.id,{...s.data(),id:s.id}]));save(uid,fresh);}}catch{}}return Object.values(load(uid).chats).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||String(b.updatedAt).localeCompare(a.updatedAt));}
export async function listMessages(uid,id){const d=load(uid);if(!d.outbox.length){try{const snap=await deadline(getDocs(query(collection(firestore,'users',uid,'chats',id,'messages'),orderBy('createdAt'))));const fresh=load(uid);if(!fresh.outbox.length){fresh.messages[id]=snap.docs.map(s=>({...s.data(),id:s.id}));save(uid,fresh);}}catch{}}return load(uid).messages[id]||[];}
export async function deleteChat(uid,id){await listMessages(uid,id);const d=load(uid);for(const m of d.messages[id]||[])d.outbox.push({id:crypto.randomUUID(),path:['users',uid,'chats',id,'messages',m.id],remove:true});delete d.chats[id];delete d.messages[id];queue(uid,d,['users',uid,'chats',id],null,true);}
window.addEventListener('online',()=>void flush());setInterval(()=>void flush(),30000);
// Projects use the same UID-scoped outbox as chats.
export async function createProject(uid,name,instructions){const d=load(uid),id=crypto.randomUUID(),p={id,name:name.slice(0,120),instructions:String(instructions||'').slice(0,8000),createdAt:stamp()};(d.projects??={})[id]=p;queue(uid,d,['users',uid,'projects',id],p);return p;}
export async function patchProject(uid,id,patch){const d=load(uid);if(!d.projects?.[id])throw Error('Проект не найден');d.projects[id]={...d.projects[id],...patch};queue(uid,d,['users',uid,'projects',id],d.projects[id]);}
export async function deleteProject(uid,id){const d=load(uid);delete (d.projects??={})[id];queue(uid,d,['users',uid,'projects',id],null,true);}
export async function listProjects(uid){const d=load(uid);if(!d.outbox.length){try{const snap=await deadline(getDocs(collection(firestore,'users',uid,'projects')));const fresh=load(uid);if(!fresh.outbox.length){fresh.projects=Object.fromEntries(snap.docs.map(s=>[s.id,{...s.data(),id:s.id}]));save(uid,fresh);}}catch{}}return Object.values(load(uid).projects||{});}
export async function recordFileMetadata(uid,metadata,paths=[]){let d=load(uid);queue(uid,d,['users',uid,'files',metadata.id],{...metadata,updatedAt:stamp(),indexPages:Math.ceil(paths.length/100)});for(let start=0;start<paths.length;start+=100){d=load(uid);queue(uid,d,['users',uid,'files',metadata.id,'index',String(start/100)],{entries:paths.slice(start,start+100).map(p=>({path:p.path,size:p.size||0}))});}}
