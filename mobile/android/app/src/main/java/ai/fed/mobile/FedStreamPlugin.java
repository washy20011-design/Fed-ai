package ai.fed.mobile;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** Streaming HTTP, real upload deadline, default certificate verification, no implicit replay. */
@CapacitorPlugin(name="FedStream")
public class FedStreamPlugin extends Plugin {
    private static final int MAX_REQUEST=64*1024*1024,MAX_RESPONSE=20*1024*1024;
    private final ExecutorService workers=Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String,Job> calls=new ConcurrentHashMap<>();
    private final OkHttpClient client=new OkHttpClient.Builder().connectTimeout(60,TimeUnit.SECONDS).readTimeout(240,TimeUnit.SECONDS).writeTimeout(240,TimeUnit.SECONDS).callTimeout(15,TimeUnit.MINUTES).followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build();
    private static class Job {volatile Call operation;volatile boolean cancelled;void cancel(){cancelled=true;if(operation!=null)operation.cancel();}}
    @PluginMethod public void start(PluginCall call){
        final String id=call.getString("id",""),rawUrl=call.getString("url",""),body=call.getString("body","");
        final JSObject headers=call.getObject("headers",new JSObject());
        if(!id.matches("[A-Za-z0-9-]{1,80}")||body.length()>MAX_REQUEST){call.reject("Invalid request","native_request");return;}
        final Job job=new Job();if(calls.putIfAbsent(id,job)!=null){call.reject("Duplicate request","native_request");return;}
        workers.execute(()->{
            Call operation=null;boolean replied=false;
            try{
                java.net.URI uri=new java.net.URI(rawUrl);
                if(!"https".equals(uri.getScheme())||uri.getUserInfo()!=null||uri.getFragment()!=null||uri.getHost()==null)throw new IllegalArgumentException();
                byte[] bytes=body.getBytes(StandardCharsets.UTF_8);if(bytes.length>MAX_REQUEST)throw new IllegalArgumentException();
                Request.Builder builder=new Request.Builder().url(rawUrl).post(RequestBody.create(MediaType.get("application/json; charset=utf-8"),bytes));
                for(Iterator<String> keys=headers.keys();keys.hasNext();){String key=keys.next(),value=headers.optString(key,"");if(!key.equalsIgnoreCase("Host")&&!key.equalsIgnoreCase("Content-Length")&&!key.equalsIgnoreCase("Accept-Encoding"))builder.header(key,value);}
                builder.header("Accept","text/event-stream").header("Accept-Encoding","identity");
                operation=client.newCall(builder.build());job.operation=operation;if(job.cancelled)operation.cancel();
                try(Response response=operation.execute()){
                    JSObject result=new JSObject(),responseHeaders=new JSObject();for(String key:response.headers().names())responseHeaders.put(key,android.text.TextUtils.join(", ",response.headers(key)));
                    result.put("status",response.code());result.put("headers",responseHeaders);call.resolve(result);replied=true;
                    if(response.body()!=null)try(InputStream input=response.body().byteStream()){
                        byte[] buffer=new byte[16384];int count,total=0;
                        while(!operation.isCanceled()&&(count=input.read(buffer))!=-1){total+=count;if(total>MAX_RESPONSE)throw new ResponseTooLarge();JSObject event=new JSObject();event.put("id",id);event.put("data",Base64.encodeToString(buffer,0,count,Base64.NO_WRAP));notifyListeners("chunk",event);}
                    }
                    if(!operation.isCanceled()){JSObject done=new JSObject();done.put("id",id);done.put("done",true);notifyListeners("chunk",done);}
                }
            }catch(Exception error){
                String code=error instanceof java.io.InterruptedIOException?"SocketTimeoutException":error instanceof ResponseTooLarge?"native_too_large":error instanceof IllegalArgumentException?"native_request":error.getClass().getSimpleName();
                if(!replied)call.reject("Native stream request failed",code);
                else if(operation==null||!operation.isCanceled()){JSObject event=new JSObject();event.put("id",id);event.put("error",code);notifyListeners("chunk",event);}
            }finally{calls.remove(id,job);if(operation!=null)operation.cancel();}
        });
    }
    @PluginMethod public void cancel(PluginCall call){Job job=calls.get(call.getString("id",""));if(job!=null)job.cancel();call.resolve();}
    @Override protected void handleOnDestroy(){for(Job job:calls.values())job.cancel();calls.clear();workers.shutdownNow();client.dispatcher().executorService().shutdown();client.connectionPool().evictAll();}
    private static class ResponseTooLarge extends java.io.IOException {}
}
