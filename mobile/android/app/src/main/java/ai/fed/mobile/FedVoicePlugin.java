package ai.fed.mobile;
import android.Manifest;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.SpeechRecognizer;
import android.speech.RecognizerIntent;
import android.speech.tts.TextToSpeech;
import android.util.Base64;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.util.*;
import java.net.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
@CapacitorPlugin(name="FedVoice",permissions={@Permission(alias="microphone",strings={Manifest.permission.RECORD_AUDIO})})
public class FedVoicePlugin extends Plugin {
 private TextToSpeech tts;private boolean ready=false;private PluginCall pending;private SpeechRecognizer recognizer;private volatile HttpURLConnection upload;
 // Ask Android before getUserMedia; do not start a second microphone session here.
 @PluginMethod public void prepareMicrophone(PluginCall call){getActivity().runOnUiThread(()->{try{if(getPermissionState("microphone")==PermissionState.GRANTED){call.resolve();return;}requestPermissionForAlias("microphone",call,"prepareMicrophoneResult");}catch(RuntimeException e){android.util.Log.e("KleeVoice","permission request failed",e);call.reject("Не удалось проверить доступ к микрофону","MIC_INIT");}});}
 @PermissionCallback private void prepareMicrophoneResult(PluginCall call){if(getPermissionState("microphone")==PermissionState.GRANTED)call.resolve();else call.reject("Доступ к микрофону запрещён Android","MIC_DENIED");}
 @PluginMethod public void start(PluginCall call){getActivity().runOnUiThread(()->{try{if(getPermissionState("microphone")!=PermissionState.GRANTED){requestPermissionForAlias("microphone",call,"microphoneResult");return;}startRecognizer(call);}catch(RuntimeException e){android.util.Log.e("KleeVoice","start failed",e);call.reject("Не удалось запустить распознаватель","UNAVAILABLE");}});}
 @PermissionCallback private void microphoneResult(PluginCall call){if(getPermissionState("microphone")==PermissionState.GRANTED)startRecognizer(call);else call.reject("Разрешите доступ к микрофону","MIC_DENIED");}
 private void destroyRecognizerOnMain(){SpeechRecognizer old=recognizer;recognizer=null;if(old==null)return;try{old.cancel();}catch(RuntimeException e){android.util.Log.w("KleeVoice","cancel failed",e);}try{old.destroy();}catch(RuntimeException e){android.util.Log.w("KleeVoice","destroy failed",e);}}
 private void cancelRecognition(){if(getActivity()!=null)getActivity().runOnUiThread(this::destroyRecognizerOnMain);}
 private void cancelUpload(){HttpURLConnection current=upload;if(current!=null)new Thread(()->{try{current.disconnect();}catch(RuntimeException e){android.util.Log.w("KleeVoice","disconnect failed",e);}},"klee-voice-cancel").start();}
 private void startRecognizer(PluginCall call){getActivity().runOnUiThread(()->{try{if(!SpeechRecognizer.isRecognitionAvailable(getContext())){call.reject("Фоновое распознавание недоступно","UNAVAILABLE");return;}destroyRecognizerOnMain();recognizer=SpeechRecognizer.createSpeechRecognizer(getContext());recognizer.setRecognitionListener(new RecognitionListener(){
 public void onReadyForSpeech(Bundle b){}public void onBeginningOfSpeech(){}public void onRmsChanged(float rms){}public void onBufferReceived(byte[] b){}public void onEndOfSpeech(){}public void onEvent(int e,Bundle b){}
 private void result(Bundle b,boolean done){ArrayList<String> list=b==null?null:b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);JSObject out=new JSObject();out.put("text",list==null||list.isEmpty()?"":list.get(0));out.put("final",done);notifyListeners("voiceResult",out);}
 public void onPartialResults(Bundle b){result(b,false);}public void onResults(Bundle b){result(b,true);}public void onError(int code){JSObject out=new JSObject();out.put("code",code);notifyListeners("voiceError",out);}
 });Intent intent=new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE,"ru-RU");intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS,true);recognizer.startListening(intent);call.resolve();}catch(Exception e){android.util.Log.e("KleeVoice","recognizer start failed",e);destroyRecognizerOnMain();call.reject("Фоновое распознавание недоступно","UNAVAILABLE");}});}
 @PluginMethod public void finishListening(PluginCall call){getActivity().runOnUiThread(()->{try{if(recognizer!=null)recognizer.stopListening();call.resolve();}catch(RuntimeException e){android.util.Log.w("KleeVoice","finish failed",e);destroyRecognizerOnMain();call.reject("Распознаватель остановлен","UNAVAILABLE");}});}
 @PluginMethod public void cancelListening(PluginCall call){cancelRecognition();cancelUpload();call.resolve();}
 @PluginMethod public void transcribe(PluginCall call){new Thread(()->{HttpURLConnection connection=null;try{URL url=new URL(call.getString("url",""));if(!url.getProtocol().equals("https")||url.getUserInfo()!=null)throw new Exception();String audio=call.getString("audio","");if(audio.length()>18000000)throw new Exception();byte[] bytes=Base64.decode(audio,Base64.DEFAULT);String boundary="klee-"+UUID.randomUUID();connection=(HttpURLConnection)url.openConnection();upload=connection;connection.setInstanceFollowRedirects(false);connection.setConnectTimeout(30000);connection.setReadTimeout(90000);connection.setRequestMethod("POST");connection.setDoOutput(true);connection.setRequestProperty("Authorization","Bearer "+call.getString("key",""));connection.setRequestProperty("Content-Type","multipart/form-data; boundary="+boundary);String mime=call.getString("type","audio/webm");if(!mime.equals("audio/webm")&&!mime.equals("audio/mp4")&&!mime.equals("audio/ogg"))mime="audio/webm";String ext=mime.equals("audio/mp4")?"m4a":mime.equals("audio/ogg")?"ogg":"webm";
 try(OutputStream out=connection.getOutputStream()){out.write(("--"+boundary+"\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n--"+boundary+"\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\nru\r\n--"+boundary+"\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice."+ext+"\"\r\nContent-Type: "+mime+"\r\n\r\n").getBytes(StandardCharsets.UTF_8));out.write(bytes);out.write(("\r\n--"+boundary+"--\r\n").getBytes(StandardCharsets.UTF_8));}int status=connection.getResponseCode();if(status<200||status>=300){call.reject("Транскрипция: HTTP "+status+". Автоповтор отключён.");return;}try(InputStream in=connection.getInputStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] buffer=new byte[8192];int n,total=0;while((n=in.read(buffer))!=-1){total+=n;if(total>1048576)throw new Exception();out.write(buffer,0,n);}call.resolve(new JSObject(out.toString("UTF-8")));}}catch(Exception e){call.reject("Транскрипция не завершена. Автоповтор отключён: результат оплаты может быть неизвестен.");}finally{if(connection!=null)connection.disconnect();upload=null;}},"klee-transcription").start();}
    @PluginMethod public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text.isEmpty() || text.length() > 20000) { call.reject("Текст озвучивания должен содержать 1–20000 символов"); return; }
        getActivity().runOnUiThread(() -> {
            if (ready) { speakNow(call); return; }
            if (pending != null) { call.reject("Синтезатор ещё запускается"); return; }
            pending = call;
            tts = new TextToSpeech(getContext(), status -> {
                PluginCall waiting = pending; pending = null;
                if (status != TextToSpeech.SUCCESS) { if (waiting != null) waiting.reject("Системный синтезатор речи недоступен"); return; }
                ready = true; if (waiting != null) speakNow(waiting);
            });
        });
    }
    private void speakNow(PluginCall call) {
        Locale locale = Locale.forLanguageTag(call.getString("language", "ru-RU"));
        int available = tts.setLanguage(locale);
        if (available == TextToSpeech.LANG_MISSING_DATA || available == TextToSpeech.LANG_NOT_SUPPORTED) { call.reject("Установите голос выбранного языка в настройках Android"); return; }
        if (tts.speak(call.getString("text", ""), TextToSpeech.QUEUE_FLUSH, null, "fed-ai") == TextToSpeech.ERROR) call.reject("Ошибка озвучивания");
        else call.resolve();
    }
    @PluginMethod public void stop(PluginCall call) {
        if (tts != null) tts.stop();
        if (pending != null) { pending.reject("Озвучивание остановлено"); pending = null; }
        call.resolve();
    }
    @Override protected void handleOnPause() { cancelRecognition(); cancelUpload(); if (pending != null) { pending.reject("Озвучивание остановлено уходом в фон"); pending = null; } if (tts != null) tts.stop(); }
    @Override protected void handleOnDestroy() { cancelRecognition();cancelUpload();
        if (pending != null) { pending.reject("Приложение закрыто"); pending = null; }
        if (tts != null) { tts.stop(); tts.shutdown(); tts = null; ready = false; }
    }
}
