import 'fake-indexeddb/auto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { isAdminProfile } from '../www/js/config.js';
import { parseKeyMetrics, keyMetricRows, fetchKeyMetrics, readKeySpend, recordKeySpend } from '../www/js/key-metrics.js';
import { FileService } from '../www/js/files.js';
import { closeDatabase } from '../www/js/db.js';
after(closeDatabase);
test('display roles accept admin/owner/isAdmin but not plan, email or disabled accounts', () => {
  for (const profile of [{role:'admin'},{role:'owner'},{role:'user',isAdmin:true}]) assert.equal(isAdminProfile(profile),true);
  for (const profile of [{role:'user',plan:'pro'},{email:'washy20011@gmail.com'},{role:'admin',disabled:true},null]) assert.equal(isAdminProfile(profile),false);
});
test('billing parsers distinguish credits and dollars and read remaining header tokens', () => {
  const headers = new Headers({'x-ratelimit-remaining-tokens':'1250000','x-ratelimit-limit-tokens':'500000','x-ratelimit-remaining-requests':'99'});
  const data = parseKeyMetrics({total_available:4.85},headers);
  assert.equal(data.remainingTokens,1250000);assert.equal(data.currency,'USD');assert.equal(data.balance,4.85);
  assert.equal(parseKeyMetrics({data:{total_credits:10,total_usage:5.15}}).balance,4.85);
  assert.equal(parseKeyMetrics({data:{limit_remaining:0}}).balance,0);
  assert.equal(parseKeyMetrics({balance:-1}).balance,undefined);
  assert.ok(keyMetricRows({}).some(row=>row[1]==='Не передаётся шлюзом'));
});
test('optional balance GETs use own base/bearer, tolerate 404 and never generate or rotate', async () => {
  const calls=[];const entry={baseUrl:'https://gateway.test/v1',key:'synthetic'};
  const metrics=await fetchKeyMetrics(entry,async(url,options)=>{calls.push({url,options});return new Response(url.endsWith('/credits')?JSON.stringify({balance:4.85,currency:'USD'}):'{}',{status:url.endsWith('/credits')?200:404});});
  assert.equal(calls.length,3);assert.equal(metrics.balance,4.85);
  for(const {url,options} of calls){assert.equal(options.method,'GET');assert.ok(url.startsWith(entry.baseUrl+'/'));assert.equal(options.headers.Authorization,'Bearer synthetic');assert.equal(options.redirect,'error');}
  const absent=await fetchKeyMetrics(entry,async()=>new Response('{}',{status:403}));assert.equal(absent.balance,undefined);
});
test('optional billing bounds response size and aborts even a transport ignoring signal', async()=>{
  const entry={baseUrl:'https://gateway.test/v1',key:'synthetic'};
  const metrics=await fetchKeyMetrics(entry,async()=>new Response('X'.repeat(70000)));assert.equal(metrics.balance,undefined);
  const start=Date.now();await fetchKeyMetrics(entry,()=>new Promise(()=>{}),{timeoutMs:10});assert.ok(Date.now()-start<1000);
});
test('per-key daily counters are serialized, UID and credential isolated, and reset by UTC day',async()=>{
  const key={baseUrl:'https://a.test/v1',key:'synthetic-a'},now=Date.UTC(2026,11,3);
  await Promise.all([recordKeySpend('metrics-a',key,12,now),recordKeySpend('metrics-a',key,8,now)]);
  assert.equal((await readKeySpend('metrics-a',key,now)).dayTokens,20);
  assert.equal((await readKeySpend('metrics-a',key,now)).sessionTokens,20);
  assert.equal((await readKeySpend('metrics-b',key,now)).dayTokens,0);
  assert.equal((await readKeySpend('metrics-a',{...key,key:'different'},now)).dayTokens,0);
  assert.equal((await readKeySpend('metrics-a',key,now+86400000)).dayTokens,0);
});
test('27.4 MiB originals no longer hit retired user tier; >1GiB rejected before reading',async()=>{
  const service=new FileService('large-060',{authorize:()=>{},getRole:async()=> 'user'});
  const source=new Blob([new Uint8Array(Math.ceil(27.4*1024**2))]);Object.defineProperty(source,'name',{value:'large.bin'});
  const reference=await service.import(source);assert.equal(reference.size,source.size);await service.remove(reference.id);
  const fake=new Blob(['x']);Object.defineProperty(fake,'size',{value:1024**3+1});Object.defineProperty(fake,'name',{value:'oversize.zip'});
  await assert.rejects(service.import(fake),/Лимит исходного файла/);
});
test('static native/WebView protections and same-signature release config',()=>{
  const root=new URL('../',import.meta.url),read=p=>fs.readFileSync(new URL(p,root),'utf8');
  const html=read('www/index.html'),cap=JSON.parse(read('capacitor.config.json'));
  assert.ok(html.includes("script-src 'self';"));assert.ok(!html.includes('wasm-unsafe-eval'));assert.deepEqual(cap.server.allowNavigation,[]);assert.equal(cap.appId,'ai.fed.mobile');
  assert.ok(read('android/app/src/main/AndroidManifest.xml').includes('android:networkSecurityConfig="@xml/network_security_config"'));
  const paths=read('android/app/src/main/res/xml/file_paths.xml');assert.ok(!paths.includes('root-path'));assert.ok(!paths.includes('external-path'));assert.ok(!paths.includes('path="."'));
  const gradle=read('android/app/build.gradle');for(const value of ['debuggable false','minifyEnabled true','shrinkResources true','signingConfig signingConfigs.existingProjectKey'])assert.ok(gradle.includes(value));
});
