package ai.fed.mobile;
import android.app.Activity;
import android.content.Intent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.JSObject;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileInputStream;
import java.io.OutputStream;
import java.util.UUID;

@CapacitorPlugin(name = "FedFiles")
public class FedFilesPlugin extends Plugin {
    private File temporary;
    private FileOutputStream stream;
    private String id, name, type;
    private long expected, written;
    private volatile boolean cancelled;
    private boolean offerActions;
    @Override public void load() {
        File[] stale = getContext().getCacheDir().listFiles((directory, filename) -> filename.startsWith("fed-export-"));
        if (stale != null) for (File file : stale) file.delete();
    }
    private final android.os.Handler clipboardHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private Runnable clipboardClear;
    @PluginMethod public void clearSecretAfter(PluginCall call) {
        final String secret = call.getString("secret", "");
        if (secret.isEmpty() || secret.length() > 65536) { call.reject("Invalid clipboard value"); return; }
        getActivity().runOnUiThread(() -> {
            if (clipboardClear != null) clipboardHandler.removeCallbacks(clipboardClear);
            clipboardClear = () -> {
                try {
                    ClipboardManager clipboard = (ClipboardManager)getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                    ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0 && secret.contentEquals(clip.getItemAt(0).coerceToText(getContext()))) {
                        if (android.os.Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip();
                        else clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
                    }
                } catch (Exception ignored) { }
            };
            clipboardHandler.postDelayed(clipboardClear, 30000L);
            call.resolve();
        });
    }
    @PluginMethod public void copyTable(PluginCall call) {
        final String html = call.getString("html", ""), text = call.getString("text", "");
        if (html.length() > 2097152 || text.length() > 2097152) { call.reject("Таблица больше 2 МиБ для буфера обмена"); return; }
        getActivity().runOnUiThread(() -> {
            try {
                ClipboardManager clipboard = (ClipboardManager)getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard == null) throw new Exception("clipboard");
                clipboard.setPrimaryClip(ClipData.newHtmlText("Таблица klee", text, html)); call.resolve();
            } catch (Exception error) { call.reject("Не удалось скопировать таблицу"); }
        });
    }
    @PluginMethod public synchronized void begin(PluginCall call) {
        if (temporary != null) { call.reject("Другое сохранение ещё не закончено"); return; }
        try {
            expected = call.getLong("size", -1L);
            if (expected < 0 || expected > 1073741824L) { call.reject("Файл должен быть до 1 ГБ"); return; }
            name = call.getString("name", "file").replaceAll("[\\p{Cntrl}/\\\\]", "_"); if (name.length() > 128) name = name.substring(0,128);
            type = call.getString("type", "application/octet-stream");
            temporary = File.createTempFile("fed-export-", ".tmp", getContext().getCacheDir()); stream = new FileOutputStream(temporary);
            written = 0; cancelled = false; id = UUID.randomUUID().toString(); JSObject response = new JSObject(); response.put("id",id); call.resolve(response);
        } catch (Exception error) { cleanup(); call.reject("Недостаточно места для временного файла"); }
    }
    private boolean valid(PluginCall call) { return id != null && id.equals(call.getString("id")) && !cancelled; }
    @PluginMethod public synchronized void append(PluginCall call) {
        if (!valid(call) || stream == null) { call.reject("Сохранение отменено"); return; }
        try {
            String value = call.getString("data", ""); if (value.length() > 90000) throw new Exception("chunk");
            byte[] bytes = Base64.decode(value, Base64.DEFAULT); if (bytes.length > 65536 || written + bytes.length > expected) throw new Exception("size");
            stream.write(bytes); written += bytes.length; call.resolve();
        } catch (Exception error) { cleanup(); call.reject("Не удалось записать блок файла"); }
    }
    @PluginMethod public synchronized void finish(PluginCall call) {
        if (!valid(call) || written != expected || stream == null) { call.reject("Файл записан не полностью"); return; }
        try {
            stream.close(); stream = null;offerActions=call.getBoolean("offerActions",false);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT); intent.addCategory(Intent.CATEGORY_OPENABLE); intent.setType(type); intent.putExtra(Intent.EXTRA_TITLE, name);
            startActivityForResult(call, intent, "destination");
        } catch (Exception error) { cleanup(); call.reject("Не удалось открыть выбор места сохранения"); }
    }
    @ActivityCallback private void destination(PluginCall call, ActivityResult result) {
        if (call == null) { cleanup(); return; }
        if (!valid(call) || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) { cleanup(); call.reject("Сохранение отменено"); return; }
        final File source = temporary;
        final android.net.Uri savedUri=result.getData().getData();
        final String savedType=type;final boolean actions=offerActions;
        new Thread(() -> {
            try (FileInputStream input = new FileInputStream(source); OutputStream output = getContext().getContentResolver().openOutputStream(result.getData().getData())) {
                if (output == null) throw new Exception("output");
                byte[] buffer = new byte[65536]; int count;
                while ((count = input.read(buffer)) != -1) { if (cancelled) throw new Exception("cancelled"); output.write(buffer,0,count); }
                output.flush(); call.resolve();
                if(actions)getActivity().runOnUiThread(() -> {
                    if(getActivity().isFinishing())return;
                    new android.app.AlertDialog.Builder(getActivity()).setTitle("Файл сохранён").setItems(new String[]{"Открыть", "Поделиться", "Готово"}, (dialog, which) -> {
                        if(which==2)return;
                        try {
                            Intent action=new Intent(which==0?Intent.ACTION_VIEW:Intent.ACTION_SEND);
                            if(which==0)action.setDataAndType(savedUri,savedType);else {action.setType(savedType);action.putExtra(Intent.EXTRA_STREAM,savedUri);}
                            action.setClipData(ClipData.newRawUri("klee export",savedUri));action.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            getActivity().startActivity(Intent.createChooser(action,which==0?"Открыть файл":"Поделиться файлом"));
                        }catch(Exception error){android.widget.Toast.makeText(getContext(),"Нет приложения для этого формата",android.widget.Toast.LENGTH_LONG).show();}
                    }).show();
                });
            } catch (Exception error) { call.reject("Файл не сохранён полностью: проверьте свободное место и разрешение на запись"); }
            finally { cleanup(); }
        }, "fed-file-export").start();
    }
    @PluginMethod public synchronized void cancel(PluginCall call) { if (id != null && id.equals(call.getString("id"))) cleanup(); call.resolve(); }
    private synchronized void cleanup() { cancelled = true; if (stream != null) try { stream.close(); } catch (Exception ignored) {} stream = null; if (temporary != null) temporary.delete(); temporary = null; id = null; }
    @Override protected void handleOnDestroy() { cleanup(); }
}
