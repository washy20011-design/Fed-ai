package ai.fed.mobile;
import android.app.Activity;
import android.os.Bundle;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.View;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
public class ArtifactActivity extends Activity {
    private WebView view;
    private boolean showingCode;
    private int dp(int value){return Math.round(value*getResources().getDisplayMetrics().density);}
    private Button control(String text, int background){
        Button button=new Button(this);button.setText(text);button.setTextSize(12);button.setAllCaps(false);
        button.setTextColor(Color.rgb(122,120,112));
        GradientDrawable glass=new GradientDrawable();glass.setColor(background);glass.setCornerRadius(dp(12));glass.setStroke(dp(1),Color.argb(35,122,120,112));button.setBackground(glass);
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(0,dp(44),1);params.setMargins(dp(3),dp(4),dp(3),dp(4));button.setLayoutParams(params);return button;
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        boolean dark=getIntent().getBooleanExtra("dark",false);int background=Color.parseColor(dark?"#17161A":"#F9F8F6"),surface=Color.parseColor(dark?"#1F1E23":"#F2F1EC");
        getWindow().setStatusBarColor(background);getWindow().setNavigationBarColor(background);
        LinearLayout layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL);layout.setBackgroundColor(background);
        LinearLayout toolbar=new LinearLayout(this);toolbar.setPadding(dp(6),dp(2),dp(6),dp(2));layout.addView(toolbar);
        Button close=control("✕ Закрыть",surface),restart=control("↻ Перезапуск",surface),toggle=control("Код",surface);toolbar.addView(close);toolbar.addView(restart);toolbar.addView(toggle);close.setOnClickListener(v -> finish());
        view = new WebView(this);view.setBackgroundColor(background);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setAllowFileAccess(false); view.getSettings().setAllowContentAccess(false);
        view.getSettings().setDomStorageEnabled(false); view.getSettings().setBlockNetworkLoads(true);
        view.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Intentionally NO Capacitor bridge or addJavascriptInterface in this WebView.
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return true; }
        });
        String supplied=getIntent().getStringExtra("html");final String html=supplied==null?"":supplied;
        ScrollView sourceScroll=new ScrollView(this);TextView source=new TextView(this);source.setText(html);source.setTextIsSelectable(true);source.setTypeface(Typeface.MONOSPACE);source.setTextSize(13);source.setPadding(dp(12),dp(12),dp(12),dp(12));source.setTextColor(Color.parseColor(dark?"#EDEAE4":"#1F1E1D"));sourceScroll.addView(source);sourceScroll.setVisibility(View.GONE);
        layout.addView(view,new LinearLayout.LayoutParams(-1,0,1));layout.addView(sourceScroll,new LinearLayout.LayoutParams(-1,0,1));setContentView(layout);
        String csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';img-src data:;font-src data:;connect-src 'none';object-src 'none';frame-src 'none';base-uri 'none';form-action 'none'\">";
        final String document="<!doctype html><meta charset=\"utf-8\">"+csp+html;
        restart.setOnClickListener(v->{if(view!=null)view.loadDataWithBaseURL("https://artifact.invalid/",document,"text/html","UTF-8",null);});
        toggle.setOnClickListener(v->{showingCode=!showingCode;sourceScroll.setVisibility(showingCode?View.VISIBLE:View.GONE);view.setVisibility(showingCode?View.GONE:View.VISIBLE);toggle.setText(showingCode?"Результат":"Код");});
        view.loadDataWithBaseURL("https://artifact.invalid/",document,"text/html","UTF-8",null);
    }
    @Override protected void onDestroy() { if (view != null) { view.stopLoading(); view.destroy(); view = null; } super.onDestroy(); }
}
