import {Capacitor,registerPlugin} from '@capacitor/core';
import {StreamError,abortError,throwIfAborted} from './sse.js';
import {nativeTransportError} from './transport-errors.js';

const registered=registerPlugin('FedStream');
function streamPlugin(){
 const cap=globalThis.window?.Capacitor??Capacitor;
 if(!cap?.isNativePlatform?.())return null;
 if(cap.Plugins?.FedStream)return cap.Plugins.FedStream;
 return Capacitor.isNativePlatform()&&Capacitor.isPluginAvailable('FedStream')?registered:null;
}
export function hasNativeStreaming(){return !!streamPlugin();}

// Headers resolve fetch immediately; raw chunks feed the existing incremental SSE parser.
// No browser CORS, no forced stream:false, no second generation on transport fallback.
export async function nativeStreamFetch(url,{headers,body,signal}={}){
 throwIfAborted(signal);
 const plugin=streamPlugin();if(!plugin)throw new StreamError('Нативный поток недоступен','native_unavailable');
 const id=crypto.randomUUID();
 let controller,listener,ended=false,failure=null,dispatched=false,rejectAbort;
 const cleanup=()=>{signal?.removeEventListener('abort',abort);if(listener){void Promise.resolve(listener.remove()).catch(()=>{});listener=null;}};
 const cancelNative=()=>{if(dispatched)void plugin.cancel({id}).catch(()=>{});};
 const fail=error=>{if(ended)return;ended=true;failure=error;controller.error(error);rejectAbort?.(error);cancelNative();cleanup();};
 const abort=()=>{const error=abortError();fail(error);rejectAbort?.(error);};
 const stream=new ReadableStream({start(c){controller=c;},cancel(){if(!ended){ended=true;cancelNative();cleanup();}}});
 const aborted=new Promise((_,reject)=>{rejectAbort=reject;});
 // Attach rejection handling before the first await to avoid an unhandled abort.
 void aborted.catch(()=>{});
 signal?.addEventListener('abort',abort,{once:true});
 try{
  listener=await plugin.addListener('chunk',event=>{
   if(event.id!==id||ended)return;
   if(event.error){fail(nativeTransportError({code:event.error}));return;}
   if(event.done){ended=true;controller.close();cleanup();return;}
   if(typeof event.data==='string'){
    try{const bytes=atob(event.data);controller.enqueue(Uint8Array.from(bytes,c=>c.charCodeAt(0)));}
    catch{fail(new StreamError('Повреждён блок нативного потока','invalid_utf8'));}
   }
  });
  throwIfAborted(signal);if(failure)throw failure;
  const requestHeaders=Object.fromEntries(new Headers(headers).entries());requestHeaders.accept='text/event-stream';
  dispatched=true;
  const result=await Promise.race([plugin.start({id,url,headers:requestHeaders,body:typeof body==='string'?body:JSON.stringify(body)}),aborted]);
  if(failure)throw failure;throwIfAborted(signal);
  if(!Number.isInteger(result?.status)||result.status<200||result.status>599)throw new StreamError('Неверный статус нативного потока','native_protocol');
  return new Response([204,205,304].includes(result.status)?null:stream,{status:result.status,headers:result.headers||{}});
 }catch(error){
  const safe=error?.name==='AbortError'?abortError():nativeTransportError(error);safe.nativeRequestDispatched=dispatched;fail(safe);cleanup();throw safe;
 }
}
