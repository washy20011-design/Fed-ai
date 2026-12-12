import 'fake-indexeddb/auto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { decodeAnyTextBuffer } from '../www/js/text-codec.js';
import { readTextExcerpt, FileService } from '../www/js/files.js';
import { KeyPool } from '../www/js/key-pool.js';
import { readKeySpend, recordKeySpend, saveProviderMetrics, parseKeyMetrics, fetchKeyMetrics, keyMetricRows, keyMetricEndpoints } from '../www/js/key-metrics.js';
import { sanitizeSharedGateway, normalizeManualTokenLimit, KEY_SPEND_PREFIX } from '../www/js/store.js';
import { closeDatabase } from '../www/js/db.js';
after(closeDatabase);
const storage = new Map();
globalThis.localStorage = { getItem:key=>storage.get(key)??null, setItem:(key,value)=>storage.set(key,value), removeItem:key=>storage.delete(key) };
const cp = Uint8Array.from([207,240,232,226,229,242]), koi = Uint8Array.from([240,210,201,215,197,212]);
function utf16(text, big=false, bom=true) {
  const bytes=new Uint8Array((text.length+(bom?1:0))*2), view=new DataView(bytes.buffer);let i=0;
  if(bom){view.setUint16(0,0xfeff,!big);i=2;}
  for(const c of text){view.setUint16(i,c.charCodeAt(0),!big);i+=2;}return bytes;
}
test('any text decoder: BOMs, UTF16 without BOM, Windows1251, KOI8R and Latin1',()=>{
  assert.equal(decodeAnyTextBuffer(new TextEncoder().encode('\ufeffПривет')),'Привет');
  for(const big of [false,true])for(const bom of [false,true])assert.equal(decodeAnyTextBuffer(utf16('Привет мир',big,bom)),'Привет мир');
  assert.equal(decodeAnyTextBuffer(cp),'Привет');assert.equal(decodeAnyTextBuffer(koi),'Привет');
  assert.equal(decodeAnyTextBuffer(Uint8Array.from([99,97,102,233])),'café');
  assert.equal(decodeAnyTextBuffer(Uint8Array.from([255,254,0,0,65,0,0,0])),'A');
});
test('decoder respects typed-view offset and bounded incomplete UTF8 character',async()=>{
  const bytes=new TextEncoder().encode('xxПриветzz');assert.equal(decodeAnyTextBuffer(bytes.subarray(2,bytes.length-2)),'Привет');
  const part=await readTextExcerpt(new Blob(['😀😀😀']),{maxBytes:7,maxChars:20});assert.equal(part.text,'😀');assert.equal(part.truncated,true);
  assert.ok(decodeAnyTextBuffer(Uint8Array.from([255])).length);
});
test('file service accepts legacy .key/.env/.cfg/.ini/.py/.md/.log and UTF16',async()=>{
  const service=new FileService('encoding-061',{authorize:()=>{},getRole:async()=> 'user'});
  for(const name of ['secret.key','.env','settings.cfg','app.ini','code.py','README.md','app.log']){
    const blob=new Blob([cp]);Object.defineProperty(blob,'name',{value:name});const ref=await service.import(blob);
    assert.match((await service.resolve(ref))[0].text,/Привет/);await service.remove(ref.id);
  }
  assert.equal((await readTextExcerpt(new Blob([utf16('Hello Привет')]))).text,'Hello Привет');
  await assert.rejects(readTextExcerpt(new Blob([Uint8Array.from([0,255,1,2])])),/бинарные/);
});
test('billing endpoints cover versioned/root variants on same origin with no duplicate requests',()=>{
  const endpoints=keyMetricEndpoints('https://proxy.test/v1');assert.equal(endpoints.length,18);assert.equal(new Set(endpoints).size,18);
  for(const endpoint of endpoints)assert.equal(new URL(endpoint).origin,'https://proxy.test');
  for(const path of ['/dashboard/billing/subscription','/v1/quota','/api/user/self','/v1/token/info'])assert.ok(endpoints.includes('https://proxy.test'+path));
  assert.throws(()=>keyMetricEndpoints('http://proxy.test/v1'));
});
test('nested balance/quota aliases and live successful response headers',()=>{
  for(const key of ['total_available','balance','credits','limit_remaining','available_balance'])assert.equal(parseKeyMetrics({data:{result:{[key]:4.85}}}).balance,4.85);
  assert.equal(parseKeyMetrics({result:{tokens_left:123}}).remainingTokens,123);
  const limit=parseKeyMetrics({hard_limit_usd:100});assert.equal(limit.creditLimit,100);assert.equal(limit.balance,undefined);
  const quota=parseKeyMetrics({data:{remain_quota:1000000}},null,{endpoint:'https://proxy.test/api/user/self'});assert.equal(quota.quotaUsdEstimate,2);assert.equal(quota.balance,undefined);
  const headers=parseKeyMetrics({},new Headers({'x-quota-remaining':'1250000','x-balance':'4.85','x-ratelimit-remaining-tokens':'777'}));assert.equal(headers.quotaUnits,1250000);assert.equal(headers.balance,4.85);assert.equal(headers.remainingTokens,777);
});
test('optional probing reaches root OneAPI endpoint, never POSTs or follows redirects',async()=>{
  const calls=[],metrics=await fetchKeyMetrics({baseUrl:'https://proxy.test/v1',key:'synthetic'},async(url,options)=>{
    calls.push(url);assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');assert.ok(options.timeoutMs<=1500);
    return new Response(url.endsWith('/api/user/self')?JSON.stringify({success:true,data:{quota:2500000}}):'{}',{status:url.endsWith('/api/user/self')?200:404});
  });assert.equal(calls.length,17);assert.equal(metrics.quotaUnits,2500000);assert.equal(metrics.quotaUsdEstimate,5);
});
test('localStorage daily ledger is per UID/key.id/credential; deduped totals survive day reset',async()=>{
  const key={id:'key-a',baseUrl:'https://proxy.test/v1',key:'synthetic',manualTokenLimit:50000000},now=Date.UTC(2026,11,3);
  await recordKeySpend('ledger-061',key,150000,now,false,'once');await recordKeySpend('ledger-061',key,150000,now,false,'once');
  const result=await readKeySpend('ledger-061',key,now);assert.equal(result.dayTokens,150000);assert.equal(result.totalTokens,150000);
  assert.equal((await readKeySpend('ledger-061',{...key,id:'other'},now)).totalTokens,0);
  assert.equal((await readKeySpend('other-uid',key,now)).totalTokens,0);
  const next=await readKeySpend('ledger-061',key,now+86400000);assert.equal(next.dayTokens,0);assert.equal(next.totalTokens,150000);
  assert.ok(keyMetricRows(result).some(row=>row[1].replace(/\s/g,'').includes('49850000из50000000')));
  const raw=[...storage].find(([key,value])=>key.startsWith(KEY_SPEND_PREFIX)&&JSON.parse(value).keyId==='key-a');assert.ok(raw);assert.ok(!raw[1].includes('synthetic'));
});
test('manual limit is preserved by shared gateway sanitizer and validates grouped input',()=>{
  assert.equal(normalizeManualTokenLimit('50 000 000'),50000000);assert.equal(normalizeManualTokenLimit(''),null);assert.throws(()=>normalizeManualTokenLimit('-1'));
  const gateway=sanitizeSharedGateway({baseUrl:'https://proxy.test/v1',keys:[{id:'a',key:'synthetic',manualTokenLimit:50000000}]});assert.equal(gateway.keys[0].manualTokenLimit,50000000);
});
function fixture(uid,reply) {
  const data={keys:[{id:'a',key:'synthetic',baseUrl:'https://proxy.test/v1',enabled:true}]};
  const vault={uid,unlocked:true,read:()=>structuredClone(data),onLock:()=>()=>{},update:async fn=>fn(data)};
  return new KeyPool(vault,{authorize:()=>{},fetchImpl:async()=>new Response(reply,{headers:{'content-type':'text/event-stream','x-balance':'9.25'}})});
}
const payload={model:'gpt-6-sol',messages:[{role:'user',content:'hello'}],stream:true};
test('actual SSE generation records API usage once to the key and its localStorage ledger',async()=>{
  const pool=fixture('actual-spend-061','data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: {"choices":[],"usage":{"total_tokens":123}}\n\ndata: [DONE]\n\n');
  for await(const event of pool.stream(payload))assert.equal(event.keyId,'a');
  const row=(await pool.list())[0];assert.equal(row.metrics.dayTokens,123);assert.equal(row.metrics.sessionTokens,123);assert.equal(row.metrics.balance,9.25);pool.dispose();
});
test('generation with no usage and an interrupted iterator records a nonzero marked estimate',async()=>{
  const pool=fixture('partial-spend-061','data: {"choices":[{"delta":{"content":"answer without usage"}}]}\n\ndata: [DONE]\n\n');
  for await(const event of pool.stream(payload)){if(event.type==='text')break;}
  const row=(await pool.list())[0];assert.ok(row.metrics.dayTokens>0);assert.equal(row.metrics.estimated,true);pool.dispose();
});

test('a fresh quota header clears an obsolete derived dollar estimate',async()=>{
 const key={id:'quota-zero',baseUrl:'https://proxy.test/v1',key:'synthetic'};
 await saveProviderMetrics('quota-refresh-061',key,{quotaUnits:2500000,quotaUsdEstimate:5});
 await saveProviderMetrics('quota-refresh-061',key,{quotaUnits:0});
 const metrics=await readKeySpend('quota-refresh-061',key);assert.equal(metrics.quotaUnits,0);assert.equal(metrics.quotaUsdEstimate,undefined);
});
