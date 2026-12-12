import {Capacitor,registerPlugin} from '@capacitor/core';
import {backDispatcher} from './android.js';
const NativeVoice=registerPlugin('FedVoice');
let activeVoice=null;
export function voiceTime(ms){const seconds=Math.floor(Math.max(0,ms)/1000);return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');}
export function voiceCaptureError(error,native=false){
 if(error?.code==='MIC_DENIED')return 'Android запретил микрофон. Разрешите доступ к микрофону в настройках приложения.';
 if(error?.name==='NotAllowedError'||error?.name==='SecurityError')return native?'WebView не открыл микрофон. Проверьте общий переключатель «Доступ к микрофону» Android; затем перезапустите klee. Если доступ уже включён — это ошибка WebView, а не выданных разрешений.':'Браузер запретил микрофон. Проверьте разрешение для этого сайта.';
 if(error?.name==='NotReadableError'||error?.name==='AbortError')return 'Не удалось открыть микрофон: он занят звонком, записью или другим приложением. Освободите его и повторите.';
 if(error?.name==='NotFoundError')return 'Микрофон не найден. Проверьте подключённую гарнитуру.';
 return error?.message||'Не удалось запустить запись микрофона.';
}
export async function listenVoice({transcribe}={}){
 if(activeVoice)return null;
 const panel=document.getElementById('voicePanel'),composer=document.getElementById('composer'),stack=document.getElementById('composerStack'),preview=document.getElementById('voicePreview'),status=document.getElementById('voiceStatus'),clock=document.getElementById('voiceTimer'),wave=document.getElementById('voiceWave'),cancel=document.getElementById('voiceCancel'),insert=document.getElementById('voiceInsert'),send=document.getElementById('voiceSend');
 if(!panel)throw new Error('Голосовая панель не найдена');
 document.getElementById('depthClose')?.click();
 let done=false,finishing=false,stream,context,analyser,recorder,recognition,raf=0,interval,transcript='',chunks=[],listeners=[],recorded,resolveRecording,finalWait,removeBack=()=>{},start=Date.now();
 const controller=new AbortController(),native=Capacitor.isNativePlatform(),bridge=globalThis.KleeVoiceBridge;
 const direct=!!(bridge?.requestMicPermission&&bridge?.startNativeRecognition);
 const oldNativeHandler=globalThis.onKleeNativeVoiceEvent;
 let permissionResolve,permissionReject,nativeRunning=false,nativeFinal=false,fallbackStarting=false,requesting=false;
 const retry=document.createElement('button');retry.type='button';retry.className='btn voice-retry';retry.textContent='Повторить проверку микрофона';retry.hidden=true;status.after(retry);
 const result=new Promise(resolve=>{
 function releaseMic(){cancelAnimationFrame(raf);clearInterval(interval);stream?.getTracks().forEach(t=>t.stop());void context?.close().catch(()=>{});}
 async function stopRecording(){if(!recorder||recorder.state==='inactive')return recorded||new Blob(chunks,{type:recorder?.mimeType||'audio/webm'});const waiting=new Promise(r=>resolveRecording=r);recorder.stop();return waiting;}
 function detach(){retry.remove();if(direct&&globalThis.onKleeNativeVoiceEvent===nativeEvent)globalThis.onKleeNativeVoiceEvent=oldNativeHandler;permissionReject?.(new DOMException('Отменено','AbortError'));cancel.removeEventListener('click',onCancel);insert.removeEventListener('click',onInsert);send.removeEventListener('click',onSend);document.removeEventListener('keydown',key,true);document.removeEventListener('visibilitychange',visibility);removeBack();for(const l of listeners)void l.remove();listeners=[];}
 function close(value){if(done)return;done=true;controller.abort();if(recorder?.state==='recording')recorder.stop();try{recognition?.abort();if(direct)bridge.cancelNativeRecognition?.();}catch{}if(native&&!direct)void NativeVoice.cancelListening().catch(()=>{});releaseMic();detach();panel.classList.remove('is-open');panel.setAttribute('aria-hidden','true');panel.inert=true;stack.classList.remove('voice-is-open');composer.inert=false;activeVoice=null;document.getElementById('btnVoice')?.focus({preventScroll:true});chunks=[];preview.textContent='';resolve(value);}
 const onCancel=()=>close(null),onInsert=()=>void finish(false),onSend=()=>void finish(true);
 activeVoice={cancel:onCancel};
 async function finish(shouldSend){if(done||finishing)return;finishing=true;insert.disabled=true;send.disabled=true;status.textContent='Завершаю распознавание…';
 try{const finalResult=new Promise(r=>finalWait=r);if(direct&&nativeRunning){bridge.stopNativeRecognition();}else if(!direct)recognition?.stop();if(!nativeFinal)await Promise.race([finalResult,new Promise(r=>setTimeout(r,1200))]);if(done)return;const audio=await stopRecording();releaseMic();if(done)return;
 if(!transcript.trim()){if(!audio.size)throw new Error('Речь не записана. Проверьте микрофон.');if(!transcribe)throw new Error('Провайдер транскрипции не подключён');if(!confirm('Фоновое распознавание недоступно или не распознало речь. Отправить запись активному AI-провайдеру для whisper-1? Возможна отдельная оплата.')){finishing=false;insert.disabled=false;send.disabled=false;status.textContent='Запись остановлена. Отмените или повторите отправку записи.';return;}status.textContent='Распознаю запись у провайдера…';transcript=await transcribe(audio,{signal:controller.signal});}
 if(!done)close({text:transcript.trim(),send:shouldSend});
 }catch(e){if(done||controller.signal.aborted)return;releaseMic();finishing=false;insert.disabled=false;send.disabled=false;status.textContent=e.message;}}
 function key(e){if(e.key==='Escape'){e.preventDefault();e.stopPropagation();onCancel();}}
 function visibility(){if(document.hidden&&!requesting&&(stream||nativeRunning))onCancel();}
 function text(value){if(done||!value)return;transcript=value;preview.textContent=value;preview.scrollTop=preview.scrollHeight;}
 function recordingUI(message){panel.dataset.voiceState='recording';start=Date.now();clearInterval(interval);interval=setInterval(()=>{if(!done)clock.textContent=voiceTime(Date.now()-start);if(Date.now()-start>=120000)void finish(false);},250);insert.disabled=false;send.disabled=false;status.textContent=message;}
 function showError(error){if(done)return;releaseMic();nativeRunning=false;panel.dataset.voiceState='error';status.textContent='Микрофон недоступен';preview.textContent=voiceCaptureError(error,native);retry.hidden=false;insert.disabled=true;send.disabled=true;}
 async function fallback(){if(done||fallbackStarting)return;fallbackStarting=true;nativeRunning=false;try{bridge?.cancelNativeRecognition?.();status.textContent='Переключаюсь на запись аудио…';await browserCapture();}catch(error){showError(error);}finally{fallbackStarting=false;}}
 function nativeEvent(event){if(done)return;
  if(event.type==='permission'){const resolve=permissionResolve,reject=permissionReject;permissionResolve=permissionReject=null;event.granted?resolve?.():reject?.({code:'MIC_DENIED'});return;}
  if(event.type==='partial'||event.type==='final'){text(event.text);if(event.type==='final'){nativeFinal=true;nativeRunning=false;clearInterval(interval);status.textContent='Речь распознана · ✓ вставить, ↑ отправить';retry.hidden=false;retry.textContent='Записать заново';finalWait?.();}return;}
  if(event.type==='rms'){const amplitude=Math.max(0,Math.min(1,(Number(event.rms)+2)/14));[...wave.children].forEach((bar,i)=>bar.style.setProperty('--voice-amplitude',String(amplitude*(.45+.55*Math.abs(Math.sin(i*1.7+Date.now()/180))))));return;}
  if(event.type==='ready'){status.textContent='Слушаю · говорите';return;}
  if(event.type==='error'||event.type==='unavailable'){nativeRunning=false;finalWait?.();if(event.code===9||event.granted===false){showError({code:'MIC_DENIED'});return;}if(finishing)return;if(event.code===6||event.code===7){status.textContent='Речь не распознана. Повторите запись';retry.hidden=false;return;}if(transcript.trim()){status.textContent='Распознавание завершилось · текст сохранён';retry.hidden=false;return;}void fallback();}
 }
 async function nativeCapture(){if(done||requesting)return;requesting=true;retry.hidden=true;insert.disabled=true;send.disabled=true;status.textContent='Разрешите доступ к микрофону в системном окне…';try{await new Promise((resolve,reject)=>{permissionResolve=resolve;permissionReject=reject;bridge.requestMicPermission();});if(done)return;transcript='';preview.textContent='Говорите — текст появится здесь';nativeFinal=false;nativeRunning=true;recordingUI('Подключаю системное распознавание…');bridge.startNativeRecognition('ru-RU');}catch(error){showError(error);}finally{requesting=false;}}
 retry.onclick=()=>{if(done||finishing||requesting||fallbackStarting)return;releaseMic();chunks=[];recorded=undefined;stream=undefined;recorder=undefined;if(direct)void nativeCapture();else void browserCapture().catch(showError);};
 if(direct)globalThis.onKleeNativeVoiceEvent=nativeEvent;
 panel.dataset.voiceState='starting';panel.hidden=false;panel.inert=false;panel.setAttribute('aria-hidden','false');panel.classList.add('is-open');stack.classList.add('voice-is-open');composer.inert=true;preview.textContent='Говорите — текст появится здесь';status.textContent='Подключаю микрофон…';clock.textContent='00:00';insert.disabled=true;send.disabled=true;wave.replaceChildren(...Array.from({length:22},()=>document.createElement('i')));
 cancel.addEventListener('click',onCancel);insert.addEventListener('click',onInsert);send.addEventListener('click',onSend);document.addEventListener('keydown',key,true);document.addEventListener('visibilitychange',visibility);removeBack=backDispatcher.register(()=>{onCancel();return true;},160);cancel.focus({preventScroll:true});
 async function browserCapture(){
 if(native&&!direct){await NativeVoice.prepareMicrophone();if(done)return;}
 if(!navigator.mediaDevices?.getUserMedia)throw new Error('Доступ к микрофону недоступен');
 const Audio=globalThis.AudioContext||globalThis.webkitAudioContext;if(Audio){context=new Audio();void context.resume().catch(()=>{});}
 stream=await navigator.mediaDevices.getUserMedia({audio:true});if(done){stream.getTracks().forEach(t=>t.stop());return;}
 if(context){analyser=context.createAnalyser();analyser.fftSize=256;context.createMediaStreamSource(stream).connect(analyser);const values=new Uint8Array(analyser.fftSize),bars=[...wave.children];let last=0;const draw=now=>{if(done)return;raf=requestAnimationFrame(draw);if(document.hidden||now-last<16)return;last=now;analyser.getByteTimeDomainData(values);for(let b=0;b<bars.length;b++){let energy=0;const from=Math.floor(b*values.length/bars.length),to=Math.floor((b+1)*values.length/bars.length);for(let i=from;i<to;i++)energy+=((values[i]-128)/128)**2;bars[b].style.setProperty('--voice-amplitude',String(Math.min(1,Math.sqrt(energy/Math.max(1,to-from))*4)));}};raf=requestAnimationFrame(draw);}
 if(globalThis.MediaRecorder){const mime=['audio/webm;codecs=opus','audio/mp4','audio/webm','audio/ogg;codecs=opus'].find(t=>MediaRecorder.isTypeSupported(t));recorder=new MediaRecorder(stream,mime?{mimeType:mime}:undefined);recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);if(chunks.reduce((n,c)=>n+c.size,0)>12*1024*1024)void finish(false);};recorder.onstop=()=>{recorded=new Blob(chunks,{type:recorder.mimeType});resolveRecording?.(recorded);};recorder.start(1000);}
 panel.dataset.voiceState='recording';start=Date.now();interval=setInterval(()=>{if(!done)clock.textContent=voiceTime(Date.now()-start);if(Date.now()-start>=120000)void finish(false);},250);insert.disabled=false;send.disabled=false;status.textContent='Запись · говорите';
 if(native||direct){status.textContent='Запись · распознавание у провайдера после завершения';return;} else{const Recognition=globalThis.SpeechRecognition||globalThis.webkitSpeechRecognition;if(!Recognition){status.textContent='Запись · распознавание у провайдера после завершения';return;}recognition=new Recognition();recognition.lang='ru-RU';recognition.interimResults=true;recognition.continuous=true;recognition.onresult=e=>text(Array.from(e.results).map(r=>r[0].transcript).join(' '));recognition.onend=()=>finalWait?.();recognition.onerror=()=>{if(!done)status.textContent='Микрофон записывает · доступна транскрипция записи';};recognition.start({language:'ru-RU',partialResults:true,popup:false});}
 }
 void(direct?nativeCapture():browserCapture()).catch(showError);
 });
 return result;
}
export async function speakVoice(text) {
  if (text.length > 20000) throw new Error('Для озвучивания выберите фрагмент до 20000 символов');
  if (Capacitor.isNativePlatform()) return NativeVoice.speak({ text, language: 'ru-RU' });
  if (!globalThis.speechSynthesis) throw new Error('Озвучивание недоступно');
  speechSynthesis.cancel(); const utterance = new SpeechSynthesisUtterance(text); utterance.lang = 'ru-RU'; speechSynthesis.speak(utterance);
}
export async function stopVoice() { activeVoice?.cancel(); if (Capacitor.isNativePlatform()) await NativeVoice.stop(); else globalThis.speechSynthesis?.cancel(); }
