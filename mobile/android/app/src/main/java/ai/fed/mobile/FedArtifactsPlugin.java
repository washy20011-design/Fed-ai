package ai.fed.mobile;
import android.content.Intent;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
@CapacitorPlugin(name = "FedArtifacts")
public class FedArtifactsPlugin extends Plugin {
    @PluginMethod public void open(PluginCall call) {
        String html = call.getString("html", "");
        if (html.getBytes(StandardCharsets.UTF_8).length > 400000) { call.reject("Preview ограничен 400 КБ"); return; }
        Intent intent = new Intent(getActivity(), ArtifactActivity.class); intent.putExtra("html", html);intent.putExtra("dark",call.getBoolean("dark",false));
        getActivity().runOnUiThread(() -> { getActivity().startActivity(intent); call.resolve(); });
    }
}
