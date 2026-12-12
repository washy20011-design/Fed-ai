package ai.fed.mobile;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.JavascriptInterface;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.util.ArrayList;

/** One native microphone owner. All recognizer operations run on the UI thread. */
public final class KleeVoiceBridge {
    private final MainActivity activity;
    private SpeechRecognizer recognizer;
    private int generation;
    KleeVoiceBridge(MainActivity activity){this.activity=activity;}
    private boolean trusted(){return activity.isTrustedVoicePage();}
    void emit(String type,String text,int code,double rms,boolean granted){
        if(!trusted()||activity.isFinishing()||activity.isDestroyed())return;
        try{JSONObject e=new JSONObject();e.put("type",type);e.put("text",text==null?"":text);e.put("code",code);e.put("rms",Double.isFinite(rms)?rms:0);e.put("granted",granted);
            activity.getBridge().getWebView().evaluateJavascript("window.onKleeNativeVoiceEvent && window.onKleeNativeVoiceEvent("+e.toString()+");",null);
        }catch(Exception error){android.util.Log.w("KleeVoice","Cannot deliver recognition event",error);}
    }
    @JavascriptInterface public void requestMicPermission(){activity.runOnUiThread(()->{if(trusted())activity.requestVoicePermission();});}
    @JavascriptInterface public void startNativeRecognition(String lang){activity.runOnUiThread(()->{
        if(!trusted())return;
        destroy();
        if(ContextCompat.checkSelfPermission(activity,Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED){emit("error","Разрешите доступ к микрофону в настройках приложения",9,0,false);return;}
        if(!SpeechRecognizer.isRecognitionAvailable(activity)){emit("unavailable","Системное распознавание недоступно",0,0,true);return;}
        final int session=generation;
        try{
            recognizer=SpeechRecognizer.createSpeechRecognizer(activity);
            recognizer.setRecognitionListener(new RecognitionListener(){
                private boolean current(){return session==generation&&recognizer!=null;}
                private void result(Bundle bundle,boolean complete){if(!current())return;ArrayList<String> values=bundle==null?null:bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);String value=values==null||values.isEmpty()?"":values.get(0);if(complete){destroy();emit("final",value,0,0,true);}else emit("partial",value,0,0,true);}
                public void onReadyForSpeech(Bundle b){if(current())emit("ready","",0,0,true);}
                public void onBeginningOfSpeech(){}
                public void onRmsChanged(float value){if(current())emit("rms","",0,value,true);}
                public void onBufferReceived(byte[] b){}
                public void onEndOfSpeech(){if(current())emit("end","",0,0,true);}
                public void onPartialResults(Bundle b){result(b,false);}
                public void onResults(Bundle b){result(b,true);}
                public void onError(int code){if(!current())return;destroy();emit("error","Ошибка системного распознавания: "+code,code,0,code!=SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS);}
                public void onEvent(int code,Bundle b){}
            });
            Intent intent=new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE,"ru-RU");
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS,true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS,1);
            recognizer.startListening(intent);
        }catch(RuntimeException error){destroy();emit("unavailable","Не удалось запустить системное распознавание",0,0,true);}
    });}
    @JavascriptInterface public void stopNativeRecognition(){activity.runOnUiThread(()->{if(!trusted())return;try{if(recognizer!=null)recognizer.stopListening();else emit("end","",0,0,true);}catch(RuntimeException error){destroy();emit("error","Распознаватель остановлен",5,0,true);}});}
    @JavascriptInterface public void cancelNativeRecognition(){activity.runOnUiThread(this::destroy);}
    void destroy(){generation++;SpeechRecognizer old=recognizer;recognizer=null;if(old!=null){try{old.cancel();}catch(RuntimeException ignored){}try{old.destroy();}catch(RuntimeException ignored){}}}
}
