package sh.ovis.app;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.ImageView;
import androidx.annotation.RequiresApi;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.IntConsumer;

/**
 * Drives 120fps native RenderThread keyboard slides on Android 11+ (API 30+) under
 * SOFT_INPUT_ADJUST_NOTHING: translates the WebView in lockstep with Gboard via
 * WindowInsetsAnimationCompat while pinning the header and masking layout handoffs
 * with GPU-exact PixelCopy snapshots.
 */
@RequiresApi(30)
final class ImeOverlayAnimator {
    private static final long LAYOUT_READY_FALLBACK_MS = 120;
    private static final long VISUAL_COMMIT_FALLBACK_MS = 250;
    private static final long PREPARED_HIDE_TIMEOUT_MS = 300;

    private final Window window;
    private final View decor;
    private final WebView webView;
    private final ViewGroup page;
    private final IntConsumer onImeDpPublished;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Set<WindowInsetsAnimationCompat> activeAnimations = new HashSet<>();

    private ImageView sidebarPin;
    private ImageView freezePin;
    private HeaderGlassView headerPin;
    private Bitmap sidebarBitmap;
    private Bitmap freezeBitmap;
    private Bitmap headerBitmap;

    private int settledImePx;
    private int openBaseImePx;
    private int closeStartImePx;
    private int lastCloseImePx;
    private int headerHeightPx;
    private int composerPadDeltaPx;
    private int sidebarWidthPx;
    private boolean pageOptedIn;
    private boolean layoutShrunk;
    private boolean slidingOpen;
    private boolean preparedForClose;
    private boolean closeVisualReady;
    private long generation;
    private long headerCaptureGen = -1;
    private long sidebarCaptureGen = -1;
    private long pendingReadyGen = -1;
    private Runnable pendingReadyAction;

    ImeOverlayAnimator(Window window, WebView webView, IntConsumer onImeDpPublished) {
        this.window = window;
        this.decor = window.getDecorView();
        this.webView = webView;
        this.page = (ViewGroup) webView.getParent();
        this.onImeDpPublished = onImeDpPublished;
        addPinViews();
        installAnimationCallback();
    }

    void attachBridge(Set<String> origins) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        try {
            WebViewCompat.addWebMessageListener(
                webView,
                "OvisIme",
                origins,
                (view, message, sourceOrigin, isMainFrame, replyProxy) -> {
                    if (!isMainFrame || message.getData() == null) return;
                    String data = message.getData().trim();
                    if ("optin".equals(data)) {
                        optIn();
                    } else if (data.startsWith("metrics:")) {
                        optIn();
                        parseMetrics(data);
                    } else if ("prepareHide".equals(data)) {
                        if (pageOptedIn) prepareHide();
                    } else if (data.startsWith("ready:")) {
                        try {
                            onLayoutReady(Long.parseLong(data.substring(6)));
                        } catch (NumberFormatException ignored) {}
                    }
                }
            );
        } catch (IllegalArgumentException ignored) {}
    }

    boolean isPageOptedIn() {
        return pageOptedIn;
    }

    private void optIn() {
        if (pageOptedIn) return;
        pageOptedIn = true;
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        webView.evaluateJavascript(
            "window.__ovisNativeImeOverlay=true;document.documentElement.setAttribute('data-ime-overlay','');",
            null
        );
    }

    void onPageStarted() {
        generation++;
        pendingReadyGen = -1;
        pendingReadyAction = null;
        activeAnimations.clear();
        openBaseImePx = 0;
        preparedForClose = false;
        closeVisualReady = false;
        layoutShrunk = false;
        settledImePx = 0;
        headerHeightPx = 0;
        composerPadDeltaPx = 0;
        sidebarWidthPx = 0;
        webView.setTranslationY(0f);
        hidePins();
        if (pageOptedIn) {
            pageOptedIn = false;
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
    }

    boolean shouldPublishInsets() {
        return !pageOptedIn || (activeAnimations.isEmpty() && !preparedForClose);
    }

    void onInsetsApplied(int rawImePx) {
        if (!shouldPublishInsets()) return;
        settledImePx = rawImePx;
        layoutShrunk = rawImePx > 0;
    }

    void destroy() {
        generation++;
        pendingReadyGen = -1;
        pendingReadyAction = null;
        if (headerPin != null) headerPin.destroy();
        recycleBitmap(sidebarBitmap);
        sidebarBitmap = null;
        recycleBitmap(headerBitmap);
        headerBitmap = null;
        recycleBitmap(freezeBitmap);
        freezeBitmap = null;
    }

    private void addPinViews() {
        sidebarPin = makePinImageView();
        freezePin = makePinImageView();
        headerPin = new HeaderGlassView(webView.getContext(), webView);
        page.addView(sidebarPin, new ViewGroup.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT));
        page.addView(freezePin, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0));
        page.addView(headerPin, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0));
    }

    private ImageView makePinImageView() {
        ImageView pin = new ImageView(webView.getContext());
        pin.setScaleType(ImageView.ScaleType.MATRIX);
        pin.setVisibility(View.GONE);
        pin.setClickable(false);
        pin.setFocusable(false);
        pin.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return pin;
    }

    private void parseMetrics(String data) {
        String[] parts = data.split(":");
        if (parts.length < 3) return;
        try {
            int header = Integer.parseInt(parts[1]);
            int padDelta = Integer.parseInt(parts[2]);
            if (header >= 0 && header < 1000) headerHeightPx = header;
            if (padDelta >= 0 && padDelta < 200) composerPadDeltaPx = padDelta;
            if (parts.length >= 6) {
                boolean glass = "1".equals(parts[3]);
                int barBg = (int) Long.parseLong(parts[4]);
                int pageBg = (int) Long.parseLong(parts[5]);
                float[] p0 = parts.length >= 7 ? parseRect(parts[6]) : new float[4];
                float[] p1 = parts.length >= 8 ? parseRect(parts[7]) : new float[4];
                headerPin.setGlassStyle(glass, barBg, pageBg, p0, p1);
            }
            if (parts.length >= 9) {
                int sidebar = Integer.parseInt(parts[8]);
                if (sidebar >= 0 && sidebar < 2000) {
                    sidebarWidthPx = sidebar;
                    if (sidebar == 0) hideSidebarPin();
                }
            }
        } catch (NumberFormatException ignored) {}
    }

    private static float[] parseRect(String csv) {
        float[] out = new float[4];
        String[] nums = csv.split(",");
        if (nums.length != 4) return out;
        try {
            for (int i = 0; i < 4; i++) out[i] = Float.parseFloat(nums[i]);
        } catch (NumberFormatException ignored) {
            return new float[4];
        }
        return out;
    }

    private int resolvedHeaderPx() {
        if (headerHeightPx > 0) return headerHeightPx;
        WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decor);
        int statusTop = root != null ? root.getInsets(WindowInsetsCompat.Type.statusBars()).top : 0;
        return statusTop + Math.round(48 * density());
    }

    private float density() {
        return webView.getResources().getDisplayMetrics().density;
    }

    private int shiftFor(int imePx, int maxPx) {
        int denom = Math.max(1, maxPx);
        float ratio = Math.max(0f, Math.min(1f, (float) imePx / denom));
        return Math.max(0, imePx - Math.round(ratio * composerPadDeltaPx));
    }

    private int visibleHeightAbove(int imePx) {
        return Math.max(0, webView.getHeight() - imePx);
    }

    private static String formatDp(int px, float density) {
        if (px <= 0) return "0";
        return String.format(Locale.US, "%.2f", density > 0f ? px / density : px);
    }

    private static void recycleBitmap(Bitmap bitmap) {
        if (bitmap != null && !bitmap.isRecycled()) bitmap.recycle();
    }

    private Bitmap ensureBitmap(Bitmap current, int w, int h) {
        if (current != null && !current.isRecycled() && current.getWidth() == w && current.getHeight() == h) {
            return current;
        }
        recycleBitmap(current);
        return Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
    }

    private void showFreezeBitmap(Bitmap bitmap, int height) {
        ViewGroup.LayoutParams lp = freezePin.getLayoutParams();
        if (lp.height != height) {
            lp.height = height;
            freezePin.setLayoutParams(lp);
        }
        freezePin.setTranslationY(0f);
        freezePin.setImageBitmap(bitmap);
        freezePin.setVisibility(View.VISIBLE);
    }

    private void hideSidebarPin() {
        sidebarPin.setVisibility(View.GONE);
    }

    private void hideHeaderPin() {
        headerPin.hide();
    }

    private void hideFreezePin() {
        freezePin.setTranslationY(0f);
        freezePin.setVisibility(View.GONE);
    }

    private void hidePins() {
        hideHeaderPin();
        hideFreezePin();
        hideSidebarPin();
    }

    private void captureSidebarPin(long gen) {
        if (sidebarWidthPx <= 0 || sidebarPin.getVisibility() == View.VISIBLE || sidebarCaptureGen == gen) return;
        int w = Math.min(webView.getWidth(), sidebarWidthPx);
        int h = webView.getHeight();
        if (w <= 0 || h <= 0) return;
        sidebarCaptureGen = gen;
        Bitmap target = ensureBitmap(sidebarBitmap, w, h);
        sidebarBitmap = target;
        int[] loc = new int[2];
        page.getLocationInWindow(loc);
        int left = loc[0] + page.getPaddingLeft();
        int top = loc[1] + page.getPaddingTop();
        Rect src = new Rect(left, top, left + w, top + h);
        try {
            PixelCopy.request(
                window,
                src,
                target,
                result -> {
                    if (gen != generation) return;
                    if (result == PixelCopy.SUCCESS) {
                        ViewGroup.LayoutParams lp = sidebarPin.getLayoutParams();
                        if (lp.width != w || lp.height != h) {
                            lp.width = w;
                            lp.height = h;
                            sidebarPin.setLayoutParams(lp);
                        }
                        sidebarPin.setImageBitmap(target);
                        sidebarPin.setVisibility(View.VISIBLE);
                    }
                },
                mainHandler
            );
        } catch (RuntimeException ignored) {}
    }

    private void capturePin(boolean isHeader, int heightPx, long gen, Runnable onReady) {
        if (isHeader) headerCaptureGen = gen;
        int w = webView.getWidth();
        int h = Math.min(webView.getHeight(), heightPx);
        if (w <= 0 || h <= 0) {
            if (onReady != null) onReady.run();
            return;
        }
        Bitmap target = ensureBitmap(isHeader ? headerBitmap : freezeBitmap, w, h);
        if (isHeader) headerBitmap = target;
        else freezeBitmap = target;

        int[] loc = new int[2];
        page.getLocationInWindow(loc);
        int left = loc[0] + page.getPaddingLeft();
        int top = loc[1] + page.getPaddingTop();
        Rect src = new Rect(left, top, left + w, top + h);
        try {
            PixelCopy.request(
                window,
                src,
                target,
                result -> {
                    if (gen != generation) return;
                    if (result == PixelCopy.SUCCESS) {
                        if (isHeader) headerPin.showBitmap(target, h, false);
                        else showFreezeBitmap(target, h);
                    }
                    if (onReady != null) onReady.run();
                },
                mainHandler
            );
        } catch (RuntimeException ignored) {
            if (gen == generation && onReady != null) onReady.run();
        }
    }

    private void deriveHeaderFromFreeze(boolean liveNow) {
        if (freezeBitmap == null || freezeBitmap.isRecycled()) return;
        int w = freezeBitmap.getWidth();
        int h = Math.min(freezeBitmap.getHeight(), resolvedHeaderPx());
        if (w <= 0 || h <= 0) return;
        headerBitmap = ensureBitmap(headerBitmap, w, h);
        new Canvas(headerBitmap).drawBitmap(freezeBitmap, 0f, 0f, null);
        headerPin.showBitmap(headerBitmap, h, liveNow);
    }

    private void awaitVisualCommit(long gen, Runnable action) {
        boolean[] done = { false };
        Runnable once = () -> {
            if (done[0]) return;
            done[0] = true;
            action.run();
        };
        webView.postVisualStateCallback(
            gen,
            new WebView.VisualStateCallback() {
                @Override
                public void onComplete(long requestId) {
                    once.run();
                }
            }
        );
        webView.postDelayed(once, VISUAL_COMMIT_FALLBACK_MS);
    }

    private void onLayoutReady(long gen) {
        if (gen != pendingReadyGen || pendingReadyAction == null) return;
        Runnable action = pendingReadyAction;
        pendingReadyAction = null;
        pendingReadyGen = -1;
        if (gen != generation) return;
        awaitVisualCommit(gen, action);
    }

    private void runAfterLayoutSettled(long gen, String js, Runnable onSettled) {
        pendingReadyGen = gen;
        pendingReadyAction = onSettled;
        webView.evaluateJavascript(js, null);
        webView.postDelayed(() -> onLayoutReady(gen), LAYOUT_READY_FALLBACK_MS);
    }

    private void blurActiveElement() {
        webView.evaluateJavascript("document.activeElement instanceof HTMLElement&&document.activeElement.blur();", null);
    }

    private void resetClosed() {
        webView.setTranslationY(0f);
        hidePins();
        openBaseImePx = 0;
        preparedForClose = false;
        closeVisualReady = false;
        layoutShrunk = false;
        settledImePx = 0;
        onImeDpPublished.accept(0);
        webView.evaluateJavascript("document.documentElement.removeAttribute('data-ime-sliding');", null);
    }

    private void prepareHide() {
        if (!layoutShrunk || settledImePx <= 0 || !activeAnimations.isEmpty()) {
            blurActiveElement();
            return;
        }
        final int openPx = settledImePx;
        final int padPx = composerPadDeltaPx;
        final float d = density();
        final long gen = ++generation;
        preparedForClose = false;
        closeVisualReady = false;
        captureSidebarPin(gen);
        capturePin(
            false,
            visibleHeightAbove(openPx),
            gen,
            () -> {
                if (gen != generation || !activeAnimations.isEmpty()) return;
                deriveHeaderFromFreeze(false);
                layoutShrunk = false;
                runAfterLayoutSettled(
                    gen,
                    "window.__ovisNativeImePrepareClose&&window.__ovisNativeImePrepareClose("
                        + formatDp(openPx, d) + "," + formatDp(padPx, d) + "," + gen + ");",
                    () -> {
                        if (gen != generation || preparedForClose) return;
                        webView.setTranslationY(-shiftFor(openPx, openPx));
                        headerPin.setLiveGlassActive(true);
                        hideFreezePin();
                        preparedForClose = true;
                        closeVisualReady = true;
                        onImeDpPublished.accept(0);
                        WindowCompat.getInsetsController(window, decor).hide(WindowInsetsCompat.Type.ime());
                        blurActiveElement();
                        webView.postDelayed(
                            () -> {
                                if (gen == generation && activeAnimations.isEmpty() && preparedForClose) {
                                    resetClosed();
                                }
                            },
                            PREPARED_HIDE_TIMEOUT_MS
                        );
                    }
                );
            }
        );
    }

    private void installAnimationCallback() {
        ViewCompat.setWindowInsetsAnimationCallback(
            decor,
            new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                @Override
                public void onPrepare(WindowInsetsAnimationCompat animation) {
                    if (!pageOptedIn || (animation.getTypeMask() & WindowInsetsCompat.Type.ime()) == 0) return;
                    activeAnimations.add(animation);
                    long gen = ++generation;
                    if (headerPin.getVisibility() != View.VISIBLE) {
                        capturePin(true, resolvedHeaderPx(), gen, null);
                    }
                    captureSidebarPin(gen);
                }

                @Override
                public WindowInsetsAnimationCompat.BoundsCompat onStart(
                    WindowInsetsAnimationCompat animation,
                    WindowInsetsAnimationCompat.BoundsCompat bounds
                ) {
                    if (!pageOptedIn || (animation.getTypeMask() & WindowInsetsCompat.Type.ime()) == 0) return bounds;
                    WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decor);
                    int targetPx = root != null && root.isVisible(WindowInsetsCompat.Type.ime())
                        ? root.getInsets(WindowInsetsCompat.Type.ime()).bottom
                        : 0;
                    if (targetPx > 0) {
                        slidingOpen = true;
                        preparedForClose = false;
                        closeVisualReady = false;
                        openBaseImePx = layoutShrunk ? settledImePx : 0;
                        settledImePx = targetPx;
                        hideFreezePin();
                        final long openGen = generation;
                        if (headerPin.getVisibility() != View.VISIBLE && headerCaptureGen != openGen) {
                            capturePin(true, resolvedHeaderPx(), openGen, null);
                        }
                        captureSidebarPin(openGen);
                        webView.evaluateJavascript(
                            "document.documentElement.setAttribute('data-ime-sliding','');",
                            ignored -> {
                                if (openGen != generation || !slidingOpen) return;
                                awaitVisualCommit(
                                    openGen,
                                    () -> {
                                        if (openGen == generation && slidingOpen && !activeAnimations.isEmpty()) {
                                            headerPin.setLiveGlassActive(true);
                                        }
                                    }
                                );
                            }
                        );
                    } else {
                        slidingOpen = false;
                        openBaseImePx = 0;
                        closeStartImePx = Math.max(1, settledImePx);
                        lastCloseImePx = closeStartImePx;
                        if (preparedForClose || !layoutShrunk) {
                            closeVisualReady = true;
                        } else {
                            closeVisualReady = false;
                            layoutShrunk = false;
                            final float d = density();
                            final long gen = ++generation;
                            final int openPx = closeStartImePx;
                            final int padPx = composerPadDeltaPx;
                            captureSidebarPin(gen);
                            capturePin(
                                false,
                                visibleHeightAbove(openPx),
                                gen,
                                () -> {
                                    if (gen != generation || activeAnimations.isEmpty()) return;
                                    deriveHeaderFromFreeze(false);
                                    runAfterLayoutSettled(
                                        gen,
                                        "window.__ovisNativeImePrepareClose&&window.__ovisNativeImePrepareClose("
                                            + formatDp(openPx, d) + "," + formatDp(padPx, d) + "," + gen + ");",
                                        () -> {
                                            if (gen == generation && !activeAnimations.isEmpty()) {
                                                webView.setTranslationY(-shiftFor(lastCloseImePx, closeStartImePx));
                                                headerPin.setLiveGlassActive(true);
                                                closeVisualReady = true;
                                                hideFreezePin();
                                            }
                                        }
                                    );
                                }
                            );
                        }
                    }
                    return bounds;
                }

                @Override
                public WindowInsetsCompat onProgress(
                    WindowInsetsCompat insets,
                    List<WindowInsetsAnimationCompat> runningAnimations
                ) {
                    boolean animatingIme = false;
                    for (WindowInsetsAnimationCompat animation : runningAnimations) {
                        if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                            animatingIme = true;
                            break;
                        }
                    }
                    if (!pageOptedIn || !animatingIme) return insets;
                    Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                    if (slidingOpen) {
                        float shift = openBaseImePx > 0
                            ? (ime.bottom - openBaseImePx)
                            : shiftFor(ime.bottom, settledImePx);
                        webView.setTranslationY(-shift);
                        if (headerPin.getVisibility() == View.VISIBLE) headerPin.invalidate();
                    } else {
                        lastCloseImePx = ime.bottom;
                        if (closeVisualReady) {
                            webView.setTranslationY(-shiftFor(ime.bottom, closeStartImePx));
                            if (headerPin.getVisibility() == View.VISIBLE) headerPin.invalidate();
                        } else if (freezePin.getVisibility() == View.VISIBLE) {
                            freezePin.setTranslationY(Math.max(0, closeStartImePx - ime.bottom));
                        }
                    }
                    if (ime.bottom > 0 || insets.isVisible(WindowInsetsCompat.Type.ime())) {
                        WindowInsetsCompat.Builder out = new WindowInsetsCompat.Builder(insets);
                        out.setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE);
                        out.setVisible(WindowInsetsCompat.Type.ime(), false);
                        return out.build();
                    }
                    return insets;
                }

                @Override
                public void onEnd(WindowInsetsAnimationCompat animation) {
                    if (!activeAnimations.remove(animation) || !activeAnimations.isEmpty()) return;
                    if (!pageOptedIn) return;
                    openBaseImePx = 0;
                    float d = density();
                    WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decor);
                    int finalPx = root != null && root.isVisible(WindowInsetsCompat.Type.ime())
                        ? root.getInsets(WindowInsetsCompat.Type.ime()).bottom
                        : 0;
                    preparedForClose = false;
                    closeVisualReady = false;
                    final long gen = ++generation;
                    if (finalPx > 0) {
                        settledImePx = finalPx;
                        layoutShrunk = true;
                        int imeDp = PageInsets.imeDp(finalPx, d);
                        onImeDpPublished.accept(imeDp);
                        capturePin(
                            false,
                            visibleHeightAbove(finalPx),
                            gen,
                            () -> {
                                if (gen != generation || !activeAnimations.isEmpty()) return;
                                runAfterLayoutSettled(
                                    gen,
                                    "window.__ovisNativeImeOverlay=true;window.__ovisNativeIme=" + imeDp
                                        + ";if(window.__ovisNativeImeSettle){window.__ovisNativeImeSettle("
                                        + imeDp + "," + formatDp(finalPx, d) + "," + formatDp(composerPadDeltaPx, d) + "," + gen
                                        + ");}else{window.dispatchEvent(new CustomEvent('ovis-native-ime',{detail:" + imeDp + "}));}",
                                    () -> {
                                        if (gen != generation || !activeAnimations.isEmpty()) return;
                                        webView.setTranslationY(0f);
                                        hidePins();
                                    }
                                );
                            }
                        );
                    } else {
                        webView.setTranslationY(0f);
                        hideFreezePin();
                        if (headerPin.getVisibility() == View.VISIBLE) headerPin.invalidate();
                        preparedForClose = false;
                        closeVisualReady = false;
                        layoutShrunk = false;
                        settledImePx = 0;
                        onImeDpPublished.accept(0);
                        webView.evaluateJavascript(
                            "document.documentElement.removeAttribute('data-ime-sliding');"
                                + "window.__ovisNativeImeOverlay=true;window.__ovisNativeIme=0"
                                + ";if(window.__ovisNativeImeSettle){window.__ovisNativeImeSettle(0,0,0);}"
                                + "else{window.dispatchEvent(new CustomEvent('ovis-native-ime',{detail:0}));}",
                            ignored -> {
                                if (gen != generation || !activeAnimations.isEmpty()) return;
                                awaitVisualCommit(
                                    gen,
                                    () -> {
                                        if (gen == generation && activeAnimations.isEmpty()) {
                                            hidePins();
                                        }
                                    }
                                );
                            }
                        );
                    }
                }
            }
        );
    }
}
