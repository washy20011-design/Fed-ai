package ai.fed.mobile;
import android.os.Bundle;
import android.webkit.WebView;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {
    private android.webkit.ValueCallback<android.net.Uri[]> cameraCallback;
    private android.net.Uri cameraOutput;
    private androidx.activity.result.ActivityResultLauncher<android.content.Intent> cameraLauncher;
    private android.webkit.ValueCallback<android.net.Uri[]> galleryCallback;
    private androidx.activity.result.ActivityResultLauncher<android.content.Intent> galleryLauncher;
    private final java.util.concurrent.ExecutorService galleryReader=java.util.concurrent.Executors.newSingleThreadExecutor();
    private static final int MIC_REQUEST=808;
    private void copyGalleryResult(androidx.activity.result.ActivityResult result){
        final android.webkit.ValueCallback<android.net.Uri[]> callback=galleryCallback;
        if(callback==null)return;
        android.content.Intent data=result.getData();
        if(result.getResultCode()!=RESULT_OK||data==null){galleryCallback=null;callback.onReceiveValue(null);return;}
        java.util.ArrayList<android.net.Uri> selected=new java.util.ArrayList<>();
        if(data.getClipData()!=null){for(int i=0;i<data.getClipData().getItemCount();i++)selected.add(data.getClipData().getItemAt(i).getUri());}else if(data.getData()!=null)selected.add(data.getData());
        if(selected.size()>15){galleryCallback=null;callback.onReceiveValue(null);android.widget.Toast.makeText(this,"За один выбор допустимо до 15 фото",android.widget.Toast.LENGTH_LONG).show();return;}
        final int flags=data.getFlags();
        galleryReader.execute(()->{
            java.util.ArrayList<android.net.Uri> local=new java.util.ArrayList<>();java.util.ArrayList<java.io.File> created=new java.util.ArrayList<>();boolean success=false;
            try{
                for(android.net.Uri uri:selected){
                    if(Thread.currentThread().isInterrupted())throw new java.io.InterruptedIOException();
                    boolean persisted=false;
                    try{
                        if((flags&android.content.Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)!=0){try{getContentResolver().takePersistableUriPermission(uri,android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);persisted=true;}catch(SecurityException ignored){}}
                        String name="photo.jpg";
                        try(android.database.Cursor cursor=getContentResolver().query(uri,new String[]{android.provider.OpenableColumns.DISPLAY_NAME},null,null,null)){if(cursor!=null&&cursor.moveToFirst())name=cursor.getString(0);}
                        if(name==null)name="photo.jpg";name=name.replaceAll("[^\\p{L}\\p{N}._ -]","_");if(name.length()>120)name=name.substring(name.length()-120);if(name.equals(".")||name.equals("..")||name.isEmpty())name="photo.jpg";
                        java.io.File directory=new java.io.File(getCacheDir(),"shared/klee-gallery-"+java.util.UUID.randomUUID());if(!directory.mkdirs())throw new java.io.IOException();
                        java.io.File target=new java.io.File(directory,name);created.add(target);
                        try(java.io.InputStream input=getContentResolver().openInputStream(uri);java.io.OutputStream output=new java.io.FileOutputStream(target)){
                            if(input==null)throw new java.io.IOException();byte[] buffer=new byte[65536];int count;long total=0;
                            while((count=input.read(buffer))!=-1){if(Thread.currentThread().isInterrupted())throw new java.io.InterruptedIOException();total+=count;if(total>40L*1024*1024)throw new java.io.IOException();output.write(buffer,0,count);}
                            if(total==0)throw new java.io.IOException();
                        }
                        local.add(androidx.core.content.FileProvider.getUriForFile(this,getPackageName()+".fileprovider",target));
                    }finally{if(persisted)try{getContentResolver().releasePersistableUriPermission(uri,android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);}catch(Exception ignored){}}
                }
                success=true;
            }catch(Exception error){for(java.io.File file:created){file.delete();file.getParentFile().delete();}}
            final boolean ok=success;
            runOnUiThread(()->{if(galleryCallback!=callback)return;galleryCallback=null;callback.onReceiveValue(ok?local.toArray(new android.net.Uri[0]):null);if(!ok)android.widget.Toast.makeText(this,"Не удалось скопировать выбранные фото. Проверьте доступ и свободное место; размер каждого фото — до 40 МиБ.",android.widget.Toast.LENGTH_LONG).show();});
        });
    }

    private KleeVoiceBridge voiceBridge;
    private android.webkit.PermissionRequest pendingWebMic;
    private boolean micRequestPending;
    boolean isTrustedVoicePage(){
        if(bridge==null||bridge.getWebView()==null)return false;
        return trustedOrigin(bridge.getWebView().getUrl());
    }
    private boolean trustedOrigin(String value){
        if(value==null)return false;
        android.net.Uri uri=android.net.Uri.parse(value);
        return "https".equals(uri.getScheme())&&"localhost".equals(uri.getHost())&&(uri.getPort()==-1||uri.getPort()==443);
    }
    void requestVoicePermission(){
        if(!isTrustedVoicePage())return;
        if(androidx.core.content.ContextCompat.checkSelfPermission(this,android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED){finishMicPermission(true);return;}
        if(micRequestPending)return;
        micRequestPending=true;
        androidx.core.app.ActivityCompat.requestPermissions(this,new String[]{android.Manifest.permission.RECORD_AUDIO},MIC_REQUEST);
    }
    private void finishMicPermission(boolean granted){
        micRequestPending=false;
        android.webkit.PermissionRequest request=pendingWebMic;pendingWebMic=null;
        if(request!=null){if(granted&&isTrustedVoicePage()&&trustedOrigin(request.getOrigin().toString()))request.grant(new String[]{android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE});else request.deny();}
        if(voiceBridge!=null)voiceBridge.emit("permission","",granted?0:9,0,granted);
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results){
        super.onRequestPermissionsResult(code,permissions,results);
        if(code==MIC_REQUEST)finishMicPermission(results.length>0&&results[0]==android.content.pm.PackageManager.PERMISSION_GRANTED);
    }
    @Override public void onCreate(Bundle state) {
        registerPlugin(FedVoicePlugin.class);
        registerPlugin(FedGlassPlugin.class);
        registerPlugin(FedArtifactsPlugin.class);
        registerPlugin(FedShellPlugin.class);
        registerPlugin(FedFilesPlugin.class);
        registerPlugin(FedStreamPlugin.class);
        super.onCreate(state);
        galleryLauncher=registerForActivityResult(new androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult(),this::copyGalleryResult);
        cameraLauncher=registerForActivityResult(new androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult(), result->{
            android.webkit.ValueCallback<android.net.Uri[]> callback=cameraCallback;
            android.net.Uri output=cameraOutput;cameraCallback=null;cameraOutput=null;
            if(callback!=null)callback.onReceiveValue(result.getResultCode()==RESULT_OK&&output!=null?new android.net.Uri[]{output}:null);
        });
        bridge.getWebView().setLayerType(android.view.View.LAYER_TYPE_HARDWARE,null);
        preferHighRefreshRate();
        voiceBridge=new KleeVoiceBridge(this);
        bridge.getWebView().addJavascriptInterface(voiceBridge,"KleeVoiceBridge");
        bridge.getWebView().setWebChromeClient(new com.getcapacitor.BridgeWebChromeClient(bridge){
            @Override public boolean onShowFileChooser(WebView view,android.webkit.ValueCallback<android.net.Uri[]> callback,android.webkit.WebChromeClient.FileChooserParams params){
                boolean image=false;for(String type:params.getAcceptTypes())if(type!=null&&type.startsWith("image/"))image=true;
                if(image&&!params.isCaptureEnabled()){
                    if(!isTrustedVoicePage()||galleryCallback!=null){callback.onReceiveValue(null);return true;}
                    android.content.Intent picker=new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT);picker.addCategory(android.content.Intent.CATEGORY_OPENABLE);picker.setType("image/*");picker.putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==android.webkit.WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);picker.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION|android.content.Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    try{galleryCallback=callback;galleryLauncher.launch(picker);}catch(Exception error){galleryCallback=null;callback.onReceiveValue(null);}return true;
                }
                if(!params.isCaptureEnabled()||!image)return super.onShowFileChooser(view,callback,params);
                if(!isTrustedVoicePage()){callback.onReceiveValue(null);return true;}
                if(cameraCallback!=null){callback.onReceiveValue(null);return true;}
                try{
                    java.io.File directory=new java.io.File(getCacheDir(),"shared");
                    if(!directory.exists()&&!directory.mkdirs())throw new java.io.IOException("Camera directory");
                    java.io.File[] old=directory.listFiles((dir,name)->name.startsWith("klee-camera-"));
                    if(old!=null)for(java.io.File file:old)if(System.currentTimeMillis()-file.lastModified()>86400000L)file.delete();
                    java.io.File photo=java.io.File.createTempFile("klee-camera-",".jpg",directory);
                    cameraOutput=androidx.core.content.FileProvider.getUriForFile(MainActivity.this,getPackageName()+".fileprovider",photo);
                    android.content.Intent intent=new android.content.Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                    intent.putExtra(android.provider.MediaStore.EXTRA_OUTPUT,cameraOutput);
                    intent.setClipData(android.content.ClipData.newRawUri("Camera photo",cameraOutput));
                    intent.addFlags(android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION|android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    cameraCallback=callback;cameraLauncher.launch(intent);
                }catch(Exception error){cameraCallback=null;cameraOutput=null;callback.onReceiveValue(null);android.widget.Toast.makeText(MainActivity.this,"Не удалось открыть камеру. Проверьте наличие приложения камеры.",android.widget.Toast.LENGTH_LONG).show();}
                return true;
            }
            @Override public void onPermissionRequest(android.webkit.PermissionRequest request){runOnUiThread(()->{
                boolean audio=java.util.Arrays.asList(request.getResources()).contains(android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE);
                if(!audio||!isTrustedVoicePage()||!trustedOrigin(request.getOrigin().toString())){request.deny();return;}
                if(pendingWebMic!=null)pendingWebMic.deny();
                pendingWebMic=request;requestVoicePermission();
            });}
            @Override public void onPermissionRequestCanceled(android.webkit.PermissionRequest request){if(pendingWebMic==request)pendingWebMic=null;}
        });
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        bridge.getWebView().addJavascriptInterface(new Object(){
            @android.webkit.JavascriptInterface public void requestNotifications(){runOnUiThread(()->{if(!isTrustedVoicePage())return;if(android.os.Build.VERSION.SDK_INT>=33)requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},9108);});}
            @android.webkit.JavascriptInterface public String consumeChatTarget(){
                android.content.Intent intent=getIntent();String target=intent==null?null:intent.getStringExtra("kleeChatId");if(intent!=null)intent.removeExtra("kleeChatId");return target!=null&&target.matches("[A-Za-z0-9_-]{1,128}")?target:"";
            }
            @android.webkit.JavascriptInterface public void completed(String chatId,String title,String snippet){runOnUiThread(()->{
                if(!isTrustedVoicePage()||chatId==null||!chatId.matches("[A-Za-z0-9_-]{1,128}"))return;
                android.app.NotificationManager manager=getSystemService(android.app.NotificationManager.class);String channel="klee_answers";
                if(android.os.Build.VERSION.SDK_INT>=26)manager.createNotificationChannel(new android.app.NotificationChannel(channel,"Готовые ответы",android.app.NotificationManager.IMPORTANCE_DEFAULT));
                android.content.Intent launch=new android.content.Intent(MainActivity.this,MainActivity.class).addFlags(android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP|android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP).putExtra("kleeChatId",chatId);
                android.app.PendingIntent action=android.app.PendingIntent.getActivity(MainActivity.this,chatId.hashCode(),launch,android.app.PendingIntent.FLAG_IMMUTABLE|android.app.PendingIntent.FLAG_UPDATE_CURRENT);
                android.app.Notification.Builder b=android.os.Build.VERSION.SDK_INT>=26?new android.app.Notification.Builder(MainActivity.this,channel):new android.app.Notification.Builder(MainActivity.this);
                String safeTitle=title==null?"klee":title.substring(0,Math.min(100,title.length())),safeSnippet=snippet==null?"Ответ готов":snippet.substring(0,Math.min(200,snippet.length()));
                try{manager.notify(chatId.hashCode(),b.setSmallIcon(android.R.drawable.stat_notify_chat).setContentTitle(safeTitle).setContentText(safeSnippet).setContentIntent(action).setAutoCancel(true).build());}catch(SecurityException error){android.util.Log.w("klee","Notification permission not granted");}
            });}
            @android.webkit.JavascriptInterface public void setActiveCount(int count){
                final int safe=Math.max(0,Math.min(3,count));
                runOnUiThread(()->{String url=bridge.getWebView().getUrl();
                    if(url==null||!(url.equals("https://localhost")||url.startsWith("https://localhost/")))return;
                    android.content.Intent intent=new android.content.Intent(MainActivity.this,BackgroundStreamService.class).putExtra("count",safe);
                    try{if(safe>0){if(android.os.Build.VERSION.SDK_INT>=26)startForegroundService(intent);else startService(intent);}else stopService(intent);}catch(RuntimeException error){android.util.Log.w("klee","Background service unavailable",error);}
                });
            }
        },"KleeBackgroundBridge");
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0);
    }
    // Request a supported same-resolution mode up to 120 Hz; the OS/user policy has final say.
    private void preferHighRefreshRate(){
        if(android.os.Build.VERSION.SDK_INT<23)return;
        android.view.Display display=getWindowManager().getDefaultDisplay();if(display==null)return;
        android.view.Display.Mode current=display.getMode(),best=null;
        for(android.view.Display.Mode mode:display.getSupportedModes())if(mode.getPhysicalWidth()==current.getPhysicalWidth()&&mode.getPhysicalHeight()==current.getPhysicalHeight()&&mode.getRefreshRate()<=120.5f&&(best==null||mode.getRefreshRate()>best.getRefreshRate()))best=mode;
        if(best!=null){android.view.WindowManager.LayoutParams attrs=getWindow().getAttributes();attrs.preferredDisplayModeId=best.getModeId();attrs.preferredRefreshRate=best.getRefreshRate();getWindow().setAttributes(attrs);}
    }
    @Override protected void onNewIntent(android.content.Intent intent){super.onNewIntent(intent);setIntent(intent);if(bridge!=null)bridge.getWebView().postDelayed(()->bridge.getWebView().evaluateJavascript("window.dispatchEvent(new Event(\"klee-notification-target\"))",null),350);}
    @Override public void onPause(){if(voiceBridge!=null)voiceBridge.destroy();super.onPause();if(bridge!=null)bridge.getWebView().resumeTimers();}
    @Override public void onDestroy(){galleryReader.shutdownNow();if(galleryCallback!=null){galleryCallback.onReceiveValue(null);galleryCallback=null;}if(cameraCallback!=null){cameraCallback.onReceiveValue(null);cameraCallback=null;}if(voiceBridge!=null)voiceBridge.destroy();if(pendingWebMic!=null){pendingWebMic.deny();pendingWebMic=null;}super.onDestroy();}
}

