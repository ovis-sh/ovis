package sh.ovis.trial.connection;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;
import sh.ovis.trial.phone.Phone_;

public final class MainActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private Phone_ phone;
    private WebView page;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        phone = Core.of(this);
        page = new WebView(this);
        page.getSettings().setJavaScriptEnabled(true);
        page.addJavascriptInterface(this, "trial");
        page.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                Core.page = state -> main.post(() -> page.evaluateJavascript("show(" + state + ")", null));
                Core.page.accept(phone.state());
            }
        });
        FrameLayout frame = new FrameLayout(this); // keeps the page clear of the status bar
        frame.setOnApplyWindowInsetsListener((view, bars) -> {
            view.setPadding(0, bars.getSystemWindowInsetTop(), 0, bars.getSystemWindowInsetBottom());
            return bars;
        });
        frame.addView(page);
        setContentView(frame);
        page.loadUrl("file:///android_asset/index.html");
        take(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        take(intent);
    }

    /** Lets a script pair an emulator that has no camera; a paired app does not listen to it. */
    private void take(Intent intent) {
        String code = intent.getStringExtra("code");
        if (code != null && phone.state().contains("\"unpaired\"")) scanned(code);
    }

    private void scanned(String code) {
        String problem = phone.scan(code, Build.MODEL);
        if (!problem.isEmpty()) Toast.makeText(this, "이 시험의 코드가 아니에요.", Toast.LENGTH_LONG).show();
    }

    @Override protected void onStart() {
        super.onStart();
        phone.resume();
        Core.noteBattery(this, "open");
    }

    @Override protected void onStop() {
        super.onStop();
        Core.noteBattery(this, "closed");
        phone.pause();
    }

    /** What the page's buttons say. */
    @JavascriptInterface public void postMessage(String what) {
        main.post(() -> {
            if (what.startsWith("send ")) phone.send(what.substring(5));
            else if (what.equals("trial")) {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); // the trial ends when the screen goes off
                new Thread(() -> {
                    phone.trial(100);
                    main.post(() -> getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON));
                }).start();
            }
            else if (what.equals("alert")) {
                if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] {"android.permission.POST_NOTIFICATIONS"}, 0);
                main.postDelayed(() -> Question.ask(getApplicationContext()), 10_000);
            } else if (what.equals("scan")) {
                new IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE).setBeepEnabled(false)
                    .setOrientationLocked(false).setPrompt("PC 화면의 코드를 비춰 주세요").initiateScan();
            }
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        IntentResult scan = IntentIntegrator.parseActivityResult(request, result, data);
        if (scan == null) super.onActivityResult(request, result, data);
        else if (scan.getContents() != null) scanned(scan.getContents());
    }
}
