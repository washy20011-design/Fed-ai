package ai.fed.mobile;
import android.graphics.Color;
import android.view.View;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
@CapacitorPlugin(name = "FedShell")
public class FedShellPlugin extends Plugin {
    @PluginMethod public void appearance(PluginCall call) {
        boolean dark = call.getBoolean("dark", false);
        getActivity().runOnUiThread(() -> {
            int color = Color.parseColor(dark ? "#191919" : "#FAF9F5");
            getActivity().getWindow().setStatusBarColor(color); getActivity().getWindow().setNavigationBarColor(color);
            int flags = getActivity().getWindow().getDecorView().getSystemUiVisibility();
            if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR; else flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (android.os.Build.VERSION.SDK_INT >= 26) { if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR; else flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR; }
            getActivity().getWindow().getDecorView().setSystemUiVisibility(flags); call.resolve();
        });
    }
}
