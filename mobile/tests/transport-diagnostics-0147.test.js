import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeTransportError,transportReason} from '../www/js/transport-errors.js';
import {nativePostJson,validatePayload} from '../www/js/llm.js';

test('Native errors retain allowlisted distinctions without leaking raw messages',()=>{
 for(const [raw,code] of [['UnknownHostException','native_network_dns'],['SSLHandshakeException','native_tls'],['SocketTimeoutException','native_timeout'],['Connection reset by peer','native_network_reset'],['ConnectException','native_network_connect'],['OutOfMemoryError','client_memory'],['JSONException','native_request']]){
  const e=nativeTransportError({code:raw,message:'Bearer secret-token https://private.example/path?key=secret-token'});
  assert.equal(e.code,code);assert.ok(!e.message.includes('secret-token'));assert.ok(!e.message.includes('private.example'));assert.notEqual(transportReason(e),'сетевая ошибка / CORS');
 }
 assert.equal(nativeTransportError(new Error('private text')).code,'native_network');
 assert.equal(transportReason({status:413}),'HTTP 413');
});

test('Six 2 MiB original photo payloads reach the mocked native plugin without dropping or changing images',async()=>{
 const before=globalThis.window,oldFetch=globalThis.fetch;
 const original='data:image/jpeg;base64,'+Buffer.alloc(2*1024*1024,90).toString('base64');
 const images=Array.from({length:6},()=>({type:'image_url',image_url:{url:original,detail:'high'}}));
 let calls=0;
 globalThis.window={Capacitor:{isNativePlatform:()=>true,Plugins:{CapacitorHttp:{request:async options=>{
  calls++;assert.equal(options.data.messages[0].content.length,7);
  for(const part of options.data.messages[0].content.slice(1))assert.equal(part.image_url.url,original);
  return {status:200,data:{choices:[{message:{content:'OK'}}]},headers:{}};
 }}}}};
 globalThis.fetch=()=>{throw new Error('Native request must not use browser fetch');};
 try{const payload={model:'gpt-6-astra',messages:[{role:'user',content:[{type:'text',text:'Реши'},...images]}],stream:true};const body=validatePayload(payload);assert.ok(body.length>16*1024*1024);await nativePostJson('https://example.test/v1/chat/completions',{},body);assert.equal(calls,1);}finally{globalThis.window=before;globalThis.fetch=oldFetch;}
});
