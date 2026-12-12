package ai.fed.mobile;

import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RuntimeShader;
import android.graphics.Shader;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Composer-only prototype. No network, audio, storage or permissions.
 * The source is a clipped software draw of this WebView, never a screenshot
 * of the window: the sibling GPU lens therefore cannot capture itself.
 * Foreground DOM remains untouched; the lens draws ONLY the outer bevel.
 */
@CapacitorPlugin(name = "FedGlass")
public class FedGlassPlugin extends Plugin {
    private LensView lens;
    private boolean destroyed;

    private void state(boolean active, String reason) {
        JSObject data = new JSObject();
        data.put("active", active);
        data.put("reason", reason);
        notifyListeners("glassState", data);
    }

    @PluginMethod public void capabilities(PluginCall call) {
        JSObject data = new JSObject();
        data.put("supported", Build.VERSION.SDK_INT >= 33);
        data.put("minimumApi", 33);
        data.put("backend", "android-runtime-shader-edge-prototype");
        call.resolve(data);
    }

    @PluginMethod public void surface(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT < 33 || destroyed) {
                JSObject data = new JSObject(); data.put("active", false); call.resolve(data); return;
            }
            try {
                boolean enabled = call.getBoolean("enabled", false);
                if (!enabled) {
                    if (lens != null) lens.suspend();
                    JSObject data = new JSObject(); data.put("active", false); call.resolve(data); return;
                }
                WebView web = getBridge().getWebView();
                if (!web.isHardwareAccelerated()) throw new IllegalStateException("Hardware acceleration unavailable");
                if (lens == null) {
                    lens = new LensView(web);
                    lens.setClickable(false); lens.setFocusable(false);
                    lens.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                    getActivity().addContentView(lens, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                }
                float viewport = call.getFloat("viewport", 0f);
                float left = call.getFloat("left", 0f), top = call.getFloat("top", 0f);
                float width = call.getFloat("width", 0f), height = call.getFloat("height", 0f);
                float radius = call.getFloat("radius", 28f);
                if (!Float.isFinite(viewport) || viewport <= 0 || !Float.isFinite(left) || !Float.isFinite(top) || !Float.isFinite(width) || !Float.isFinite(height) || !Float.isFinite(radius)) throw new IllegalArgumentException("Invalid bounds");
                float scale = web.getWidth() / viewport;
                if (width < 24 || height < 24 || width > viewport + 2 || scale <= 0) throw new IllegalArgumentException("Invalid size");
                lens.configure(left * scale, top * scale, width * scale, height * scale, radius * scale, scale);
                JSObject data = new JSObject(); data.put("active", lens.ready); call.resolve(data);
            } catch (RuntimeException e) {
                android.util.Log.w("KleeGlass", "GPU lens disabled", e);
                if (lens != null) lens.suspend();
                state(false, "initialization-failed");
                call.reject("Нативная GPU-линза недоступна", "GPU_UNAVAILABLE");
            }
        });
    }

    @PluginMethod public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> { detach(); call.resolve(); });
    }

    private void detach() {
        if (Build.VERSION.SDK_INT >= 33 && lens != null) {
            lens.suspend();
            ViewGroup parent = (ViewGroup) lens.getParent();
            if (parent != null) parent.removeView(lens);
            lens = null;
        }
    }

    @Override protected void handleOnPause() {
        if (Build.VERSION.SDK_INT >= 33 && getActivity() != null) getActivity().runOnUiThread(() -> {
            if (lens != null) lens.suspend();
            state(false, "paused");
        });
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        if (getActivity() != null) getActivity().runOnUiThread(this::detach);
    }

    @android.annotation.TargetApi(33)
    private final class LensView extends View {
        private final WebView web;
        private final Handler handler = new Handler(Looper.getMainLooper());
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RuntimeShader shader;
        private final int[] webLocation = new int[2], ownLocation = new int[2];
        private Bitmap[] frames = new Bitmap[2];
        private int frameIndex;
        private float left, top, width, height, radius, scale;
        private boolean running, ready;
        private int slowFrames;
        private long delay = 50;

        // Signed-distance rounded rectangle. Positive 'inside' measures depth
        // from the contour. Only its 10 CSS-pixel band can output any pixels.
        // Every lookup is explicitly OUTSIDE this contour: never sample our
        // own text, controls or milk fill and mirror them back onto the edge.
        private static final String AGSL =
            "uniform shader source;\n" +
            "uniform float2 size;\n" +
            "uniform float2 origin;\n" +
            "uniform float radius;\n" +
            "uniform float bevel;\n" +
            "uniform float strength;\n" +
            "half4 main(float2 p) {\n" +
            " float2 q = abs(p-size*0.5)-(size*0.5-float2(radius));\n" +
            " float sd = length(max(q,float2(0.0)))+min(max(q.x,q.y),0.0)-radius;\n" +
            " float inside = -sd;\n" +
            " if (inside <= 0.0 || inside >= bevel) return half4(0.0);\n" +
            " float2 c = clamp(p,float2(radius),size-float2(radius));\n" +
            " float2 v = p-c;\n" +
            " float2 n = v/max(length(v),0.001);\n" +
            " float t = inside/bevel;\n" +
            " float unit = bevel/10.0;\n" +
            " float bend = inside+3.0*unit+sin(t*3.14159265)*strength;\n" +
            " float2 sampleP = p+n*bend;\n" +
            " float2 sq = abs(sampleP-size*0.5)-(size*0.5-float2(radius));\n" +
            " float sampleDistance = length(max(sq,float2(0.0)))+min(max(sq.x,sq.y),0.0)-radius;\n" +
            " if (sampleDistance < unit) return half4(0.0);\n" +
            " float2 tangent = float2(-n.y,n.x)*1.25*unit;\n" +
            " half4 pixel = source.eval(sampleP+origin)*0.5+source.eval(sampleP+origin+tangent)*0.25+source.eval(sampleP+origin-tangent)*0.25;\n" +
            " float alpha = smoothstep(0.0,1.3,inside)*(1.0-smoothstep(bevel*0.65,bevel,inside));\n" +
            " return pixel*half(alpha*0.48);\n" +
            "}\n";

        LensView(WebView web) {
            super(web.getContext()); this.web = web;
            shader = new RuntimeShader(AGSL);
            paint.setShader(shader);
            setWillNotDraw(false);
        }

        void configure(float x, float y, float w, float h, float r, float factor) {
            left = x; top = y; width = w; height = h;
            radius = Math.max(1, Math.min(r, Math.min(w, h) / 2)); scale = factor;
            if (!running) {
                running = true; ready = false; slowFrames = 0; delay = 50;
                setVisibility(View.VISIBLE); handler.post(capture);
            }
        }

        void suspend() {
            running = false; ready = false;
            handler.removeCallbacks(capture);
            setVisibility(View.GONE);
            // Drop references, do not recycle bitmaps which may still be used
            // by RenderThread. Android owns their final GPU lifetime.
            frames = new Bitmap[2];
        }

        private final Runnable capture = new Runnable() {
            @Override public void run() {
                if (!running || !web.isAttachedToWindow() || web.getWindowVisibility() != View.VISIBLE) {
                    suspend(); state(false, "not-visible"); return;
                }
                long started = android.os.SystemClock.uptimeMillis();
                try {
                    int padding = (int) Math.ceil(16 * scale);
                    int x = (int) Math.floor(left) - padding, y = (int) Math.floor(top) - padding;
                    int w = (int) Math.ceil(width) + padding * 2, h = (int) Math.ceil(height) + padding * 2;
                    if (w < 1 || h < 1 || (long) w * h > 2200000L) throw new IllegalStateException("Capture exceeds budget");
                    frameIndex = 1 - frameIndex;
                    Bitmap bitmap = frames[frameIndex];
                    if (bitmap == null || bitmap.getWidth() != w || bitmap.getHeight() != h) {
                        bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); frames[frameIndex] = bitmap;
                    }
                    bitmap.eraseColor(Color.TRANSPARENT);
                    Canvas snapshot = new Canvas(bitmap);
                    snapshot.translate(-x, -y);
                    web.draw(snapshot);
                    shader.setInputShader("source", new BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
                    shader.setFloatUniform("size", width, height);
                    shader.setFloatUniform("origin", left - x, top - y);
                    shader.setFloatUniform("radius", radius);
                    shader.setFloatUniform("bevel", 10 * scale);
                    shader.setFloatUniform("strength", 4 * scale);
                    if (!ready) { ready = true; state(true, "gpu-edge-ready"); }
                    invalidate();
                    long cost = android.os.SystemClock.uptimeMillis() - started;
                    if (cost > 40) { slowFrames++; delay = 100; } else slowFrames = Math.max(0, slowFrames - 1);
                    if (slowFrames >= 8) throw new IllegalStateException("Capture too slow");
                    if (running) handler.postDelayed(this, Math.max(16, delay - cost));
                } catch (RuntimeException | OutOfMemoryError e) {
                    android.util.Log.w("KleeGlass", "Capture stopped; retaining CSS fallback", e);
                    suspend(); state(false, "capture-failed");
                }
            }
        };

        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            if (!running || !ready) return;
            try {
                web.getLocationOnScreen(webLocation); getLocationOnScreen(ownLocation);
                int save = canvas.save();
                try {
                canvas.translate(webLocation[0] - ownLocation[0] + left, webLocation[1] - ownLocation[1] + top);
                canvas.drawRect(0, 0, width, height, paint);
                } finally { canvas.restoreToCount(save); }
            } catch (RuntimeException e) {
                android.util.Log.w("KleeGlass", "Draw stopped", e);
                suspend(); state(false, "draw-failed");
            }
        }
    }
}
