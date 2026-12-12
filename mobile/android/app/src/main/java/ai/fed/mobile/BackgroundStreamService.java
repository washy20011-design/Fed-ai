package ai.fed.mobile;
import android.app.*;
import android.content.Intent;
import android.os.*;
public class BackgroundStreamService extends Service {
    private PowerManager.WakeLock wake;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private final Runnable timeout=()->stopSelf();
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        int count=intent==null?0:intent.getIntExtra("count",0);
        if(count<=0){stopSelf();return START_NOT_STICKY;}
        String channel="klee_background_stream";
        NotificationManager manager=getSystemService(NotificationManager.class);
        if(Build.VERSION.SDK_INT>=26){NotificationChannel c=new NotificationChannel(channel,"Генерация ответов",NotificationManager.IMPORTANCE_LOW);c.setSound(null,null);c.enableVibration(false);manager.createNotificationChannel(c);}
        Intent launch=new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent action=PendingIntent.getActivity(this,0,launch,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b=Build.VERSION.SDK_INT>=26?new Notification.Builder(this,channel):new Notification.Builder(this);
        Notification n=b.setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle("klee генерирует ответ в фоне…").setContentText("Активных чатов: "+count).setContentIntent(action).setOngoing(true).setOnlyAlertOnce(true).build();
        startForeground(707,n);
        if(wake==null){PowerManager pm=(PowerManager)getSystemService(POWER_SERVICE);wake=pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"klee:background-stream");wake.setReferenceCounted(false);wake.acquire(30*60*1000L);}
        handler.removeCallbacks(timeout);handler.postDelayed(timeout,30*60*1000L);
        return START_NOT_STICKY;
    }
    public void onTimeout(int startId,int fgsType){stopSelf();}
    @Override public void onDestroy(){handler.removeCallbacks(timeout);if(wake!=null&&wake.isHeld())wake.release();wake=null;stopForeground(true);super.onDestroy();}
}
