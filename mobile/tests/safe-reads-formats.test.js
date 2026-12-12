import test from 'node:test';
import assert from 'node:assert/strict';
import {createSafeReaders} from '../www/js/firestore-read.js';
import {TEXT_EXTENSIONS,knownTextFile} from '../www/js/attachment-formats.js';
import {isFreshSnapshot} from '../www/js/store.js';
function fixture(server,cache){let caches=0;return{...createSafeReaders({getDocFromServer:server,getDocsFromServer:server,getDocFromCache:async()=>{caches++;return cache;},getDocsFromCache:async()=>{caches++;return cache;}}),cacheCount:()=>caches};}
const cached={exists:()=>true,metadata:{fromCache:true,hasPendingWrites:false},data:()=>({role:'admin'})};
test('fresh Firestore document bypasses cache',async()=>{const fresh={...cached,metadata:{fromCache:false,hasPendingWrites:false}},f=fixture(async()=>fresh,cached);assert.equal(await f.safeGetDoc({}),fresh);assert.equal(f.cacheCount(),0);assert.equal(isFreshSnapshot(fresh),true);});
test('network failure returns existing document/query cache without raw server error',async()=>{const f=fixture(async()=>{const e=new Error('Failed to get document from server');e.code='unavailable';throw e;},cached);assert.equal(await f.safeGetDoc({}),cached);assert.equal(await f.safeGetDocs({}),cached);assert.equal(f.cacheCount(),2);assert.equal(isFreshSnapshot(cached),false);});
test('Firestore timeout falls back without waiting for hung server',async()=>{const f=fixture(()=>new Promise(()=>{}),cached);assert.equal(await f.safeGetDoc({},{timeoutMs:5}),cached);});
test('permission-denied never uses cache',async()=>{const f=fixture(async()=>{const e=Error('Denied');e.code='permission-denied';throw e;},cached);await assert.rejects(f.safeGetDoc({}),e=>e.code==='permission-denied');assert.equal(f.cacheCount(),0);});
test('freshness-required operations cannot use cached admin roles',async()=>{const f=fixture(async()=>{const e=Error('offline');e.code='unavailable';throw e;},cached);await assert.rejects(f.safeGetDoc({},{requireFresh:true}),e=>e.code==='unavailable'&&!e.message.includes('Failed to'));assert.equal(f.cacheCount(),0);});
test('cache miss does not become an authoritative deletion',async()=>{const f=fixture(async()=>{const e=Error('offline');e.code='unavailable';throw e;},{exists:()=>false});await assert.rejects(f.safeGetDoc({}),e=>e.code==='unavailable');});
test('more than 100 unique text formats recognized, including requested languages and dotfiles',()=>{assert.ok(new Set(TEXT_EXTENSIONS).size>100);for(const ext of TEXT_EXTENSIONS)assert.ok(knownTextFile('source.'+ext));for(const name of ['LICENSE','Makefile','Procfile','.env','.editorconfig','Dockerfile'])assert.ok(knownTextFile(name));});
