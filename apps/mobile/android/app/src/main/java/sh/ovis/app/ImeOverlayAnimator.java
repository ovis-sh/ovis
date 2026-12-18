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
import java.util.function.Consumer;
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
    private static final long PREPARED_START_TIMEOUT_MS = 250;

    private final Window window;
    private final View decor;
    private final WebView webView;
    private final ViewGroup page;
    private final IntConsumer onImeDpPublished;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Set<WindowInsetsAnimationCompat> preparedAnimations = new HashSet<>();
    private final Set<WindowInsetsAnimationCompat> startedAnimations = new HashSet<>();

    private ImageView sidebarPin;
    private ImageView freezePin;
    private HeaderGlassView headerPin;
    private Bitmap sidebarBitmap;
    private Bitmap freezeBitmap;
    private Bitmap headerBitmap;

    private int settledImePx;
    private int webAppliedImePx;
    private int openBaseImePx;
    private int closeStartImePx;
    private int lastCloseImePx;
    private int headerHeightPx;
    private int composerPadDeltaPx;
    private int sidebarWidthPx;
    private boolean pageOptedIn;
    private boolean chatSlideEligible;
    private boolean slidOpen;
    private boolean slidingThisAnimation;
    private boolean slidingOpen;
    private boolean hidePending;
    private boolean preparedForClose;
    private boolean closeVisualReady;
    private long generation;
    private long sidebarVersion;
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
                    } else if ("chatSlide:1".equals(data)) {
                        chatSlideEligible = true;
                        if (webAppliedImePx > 0 && startedAnimations.isEmpty() && !preparedForClose) {
                            slidOpen = true;
                        }
                    } else if ("chatSlide:0".equals(data)) {
                        chatSlideEligible = false;
                        if (startedAnimations.isEmpty() && !preparedForClose) {
                            slidOpen = false;
                        }
                    } else if ("prepareHide".equals(data)) {
                        if (pageOptedIn) prepareHide();
                    } else if ("cancelHide".equals(data)) {
                        cancelPendingHide();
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
        sidebarVersion++;
        pendingReadyGen = -1;
        pendingReadyAction = null;
        preparedAnimations.clear();
        startedAnimations.clear();
        openBaseImePx = 0;
        chatSlideEligible = false;
        slidOpen = false;
        slidingThisAnimation = false;
        hidePending = false;
        preparedForClose = false;
        closeVisualReady = false;
        webAppliedImePx = 0;
        settledImePx = 0;
        headerHeightPx = 0;
        composerPadDeltaPx = 0;
        sidebarWidthPx = 0;
        headerCaptureGen = -1;
        sidebarCaptureGen = -1;
        webView.setTranslationY(0f);
        hidePins();
        if (headerPin != null) headerPin.clearBitmap();
        if (sidebarPin != null) sidebarPin.setImageDrawable(null);
        if (freezePin != null) freezePin.setImageDrawable(null);
        recycleBitmap(sidebarBitmap);
        sidebarBitmap = null;
        recycleBitmap(headerBitmap);
        headerBitmap = null;
        recycleBitmap(freezeBitmap);
        freezeBitmap = null;
        if (pageOptedIn) {
            pageOptedIn = false;
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
    }

    boolean shouldPublishInsets() {
        return !pageOptedIn || (startedAnimations.isEmpty() && preparedAnimations.isEmpty() && !preparedForClose && !hidePending);
    }

    void onInsetsApplied(int rawImePx) {
        if (!shouldPublishInsets()) return;
        settledImePx = rawImePx;
        webAppliedImePx = rawImePx;
        if (rawImePx <= 0) slidOpen = false;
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
                if (sidebar >= 0 && sidebar < 2000 && sidebar != sidebarWidthPx) {
                    sidebarVersion++;
                    sidebarWidthPx = sidebar;
                    sidebarCaptureGen = -1;
                    hideSidebarPin();
                    if (sidebar > 0 && slidingThisAnimation && !startedAnimations.isEmpty()) {
                        captureSidebarPin(generation);
                    }
                }
            }
            if (parts.length >= 10) {
                parseCardTop(parts[9]);
            }
        } catch (NumberFormatException ignored) {}
    }

    private void parseCardTop(String csv) {
        if ("0".equals(csv) || csv.isEmpty()) {
            headerPin.setCardTop(false, 0, 0, 0, 0, 0, 0, 0, 0, 0);
            return;
        }
        String[] nums = csv.split(",");
        if (nums.length != 9) {
            headerPin.setCardTop(false, 0, 0, 0, 0, 0, 0, 0, 0, 0);
            return;
        }
        try {
            float left = Float.parseFloat(nums[0]);
            float top = Float.parseFloat(nums[1]);
            float right = Float.parseFloat(nums[2]);
            float radius = Float.parseFloat(nums[3]);
            float stroke = Float.parseFloat(nums[4]);
            float maskL = Float.parseFloat(nums[5]);
            float maskR = Float.parseFloat(nums[6]);
            int canvasBg = (int) Long.parseLong(nums[7]);
            int borderArgb = (int) Long.parseLong(nums[8]);
            if (right > left && stroke > 0 && stroke < 20 && radius >= 0 && radius < 200) {
                headerPin.setCardTop(true, left, top, right, radius, stroke, maskL, maskR, canvasBg, borderArgb);
            } else {
                headerPin.setCardTop(false, 0, 0, 0, 0, 0, 0, 0, 0, 0);
            }
        } catch (NumberFormatException ignored) {
            headerPin.setCardTop(false, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        }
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
        final int w = Math.min(webView.getWidth(), sidebarWidthPx);
        final int h = webView.getHeight();
        if (w <= 0 || h <= 0) return;
        final long ver = sidebarVersion;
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
                    if (gen != generation || ver != sidebarVersion || sidebarWidthPx <= 0 || w != Math.min(webView.getWidth(), sidebarWidthPx)) return;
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

    private void capturePin(boolean isHeader, int heightPx, long gen, Consumer<Boolean> onReady) {
        if (isHeader) headerCaptureGen = gen;
        int w = webView.getWidth();
        int h = Math.min(webView.getHeight(), heightPx);
        if (w <= 0 || h <= 0) {
            if (onReady != null) onReady.accept(false);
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
                    boolean ok = result == PixelCopy.SUCCESS;
                    if (ok) {
                        if (isHeader) headerPin.showBitmap(target, h, false);
                        else showFreezeBitmap(target, h);
                    }
                    if (onReady != null) onReady.accept(ok);
                },
                mainHandler
            );
        } catch (RuntimeException ignored) {
            if (gen == generation && onReady != null) onReady.accept(false);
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

    private void blurDismissTarget() {
        webView.evaluateJavascript(
            "(()=>{const t=window.__ovisPendingHideEl;window.__ovisPendingHideEl=null;"
                + "if(t instanceof HTMLElement&&document.activeElement===t)t.blur();})();",
            null
        );
    }

    private void publishDirectIme(int imePx) {
        int imeDp = PageInsets.imeDp(imePx, density());
        onImeDpPublished.accept(imeDp);
        webView.evaluateJavascript(
            "document.documentElement.removeAttribute('data-ime-sliding');"
                + "window.__ovisNativeImeOverlay=true;document.documentElement.setAttribute('data-ime-overlay','');"
                + "window.__ovisNativeIme=" + imeDp
                + ";window.dispatchEvent(new CustomEvent('ovis-native-ime',{detail:" + imeDp + "}));",
            null
        );
    }

    private void resetClosed() {
        webView.setTranslationY(0f);
        hidePins();
        openBaseImePx = 0;
        slidOpen = false;
        slidingThisAnimation = false;
        hidePending = false;
        preparedForClose = false;
        closeVisualReady = false;
        webAppliedImePx = 0;
        settledImePx = 0;
        onImeDpPublished.accept(0);
        webView.evaluateJavascript(
            "window.__ovisPendingHideEl=null;document.documentElement.removeAttribute('data-ime-sliding');",
            null
        );
    }

    private void cancelPendingHide() {
        if (!hidePending && !preparedForClose) return;
        hidePending = false;
        preparedForClose = false;
        closeVisualReady = false;
        generation++;
        pendingReadyGen = -1;
        pendingReadyAction = null;
        webView.setTranslationY(0f);
        hidePins();
        WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decor);
        int currentPx = root != null && root.isVisible(WindowInsetsCompat.Type.ime())
            ? root.getInsets(WindowInsetsCompat.Type.ime()).bottom
            : 0;
        settledImePx = currentPx;
        webAppliedImePx = currentPx;
        publishDirectIme(currentPx);
    }

    private void expirePreparedAnimation(WindowInsetsAnimationCompat animation) {
        if (!preparedAnimations.remove(animation)) return;
        if (!startedAnimations.isEmpty() || !preparedAnimations.isEmpty()) return;
        if (!preparedForClose && !hidePending) {
            hidePins();
            WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decor);
            int currentPx = root != null && root.isVisible(WindowInsetsCompat.Type.ime())
                ? root.getInsets(WindowInsetsCompat.Type.ime()).bottom
                : 0;
            if (currentPx != settledImePx || currentPx != webAppliedImePx) {
                settledImePx = currentPx;
                webAppliedImePx = currentPx;
                if (currentPx <= 0) slidOpen = false;
                publishDirectIme(currentPx);
            }
        }
    }

    private void prepareHide() {
        if (webAppliedImePx <= 0 || !slidOpen || !startedAnimations.isEmpty() || !preparedAnimations.isEmpty()) {
            blurDismissTarget();
            return;
        }
        final int openPx = webAppliedImePx;
        final int padPx = composerPadDeltaPx;
        final float d = density();
        final long gen = ++generation;
        hidePending = true;
        preparedForClose = false;
        closeVisualReady = false;
        captureSidebarPin(gen);
        capturePin(
            false,
            visibleHeightAbove(openPx),
            gen,
            captured -> {
                if (gen != generation || !hidePending || !startedAnimations.isEmpty() || !preparedAnimations.isEmpty()) return;
                if (captured) deriveHeaderFromFreeze(false);
                runAfterLayoutSettled(
                    gen,
                    "window.__ovisNativeImePrepareClose&&window.__ovisNativeImePrepareClose("
                        + formatDp(openPx, d) + "," + formatDp(padPx, d) + "," + gen + ");",
                    () -> {
                        if (gen != generation || preparedForClose || !hidePending) return;
                        hidePending = false;
                        webAppliedImePx = 0;
                        webView.setTranslationY(-shiftFor(openPx, openPx));
                        if (captured) headerPin.setLiveGlassActive(true);
                        hideFreezePin();
                        preparedForClose = true;
                        closeVisualReady = true;
                        onImeDpPublished.accept(0);
                        WindowCompat.getInsetsController(window, decor).hide(WindowInsetsCompat.Type.ime());
                        blurDismissTarget();
                        webView.postDelayed(
                            () -> {
                                if (gen == generation && startedAnimations.isEmpty() && preparedAnimations.isEmpty() && preparedForClose) {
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
                    preparedAnimations.add(animation);
                    webView.postDelayed(() -> expirePreparedAnimation(animation), PREPARED_START_TIMEOUT_MS);
                    if (!chatSlideEligible && !slidOpen && !preparedForClose) return;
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
                    preparedAnimations.remove(animation);
                    startedAnimations.add(animation);
                    hidePending = false;
                    WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decor);
                    int targetPx = root != null && root.isVisible(WindowInsetsCompat.Type.ime())
                        ? root.getInsets(WindowInsetsCompat.Type.ime()).bottom
                        : 0;
                    if (targetPx > 0) {
                        if (!chatSlideEligible && !slidOpen) {
                            slidingThisAnimation = false;
                            slidingOpen = false;
                            preparedForClose = false;
                            closeVisualReady = false;
                            openBaseImePx = 0;
                            hidePins();
                            webView.setTranslationY(0f);
                            settledImePx = targetPx;
                            webAppliedImePx = targetPx;
                            publishDirectIme(targetPx);
                            return bounds;
                        }
                        slidingThisAnimation = true;
                        slidOpen = true;
                        slidingOpen = true;
                        preparedForClose = false;
                        closeVisualReady = false;
                        openBaseImePx = webAppliedImePx;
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
                                        if (openGen == generation && slidingOpen && !startedAnimations.isEmpty()) {
                                            headerPin.setLiveGlassActive(true);
                                        }
                                    }
                                );
                            }
                        );
                    } else {
                        if (!preparedForClose && !slidOpen) {
                            slidingThisAnimation = false;
                            slidingOpen = false;
                            openBaseImePx = 0;
                            closeVisualReady = false;
                            hidePins();
                            webView.setTranslationY(0f);
                            settledImePx = 0;
                            webAppliedImePx = 0;
                            publishDirectIme(0);
                            return bounds;
                        }
                        slidingThisAnimation = true;
                        slidingOpen = false;
                        openBaseImePx = 0;
                        closeStartImePx = Math.max(1, webAppliedImePx > 0 ? webAppliedImePx : settledImePx);
                        lastCloseImePx = closeStartImePx;
                        if (preparedForClose || webAppliedImePx <= 0) {
                            closeVisualReady = true;
                        } else {
                            closeVisualReady = false;
                            final float d = density();
                            final long gen = ++generation;
                            final int openPx = closeStartImePx;
                            final int padPx = composerPadDeltaPx;
                            captureSidebarPin(gen);
                            capturePin(
                                false,
                                visibleHeightAbove(openPx),
                                gen,
                                captured -> {
                                    if (gen != generation || startedAnimations.isEmpty()) return;
                                    if (captured) deriveHeaderFromFreeze(false);
                                    runAfterLayoutSettled(
                                        gen,
                                        "window.__ovisNativeImePrepareClose&&window.__ovisNativeImePrepareClose("
                                            + formatDp(openPx, d) + "," + formatDp(padPx, d) + "," + gen + ");",
                                        () -> {
                                            if (gen == generation && !startedAnimations.isEmpty()) {
                                                webAppliedImePx = 0;
                                                webView.setTranslationY(-shiftFor(lastCloseImePx, closeStartImePx));
                                                if (captured) headerPin.setLiveGlassActive(true);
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
                    if (slidingThisAnimation) {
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
                    preparedAnimations.remove(animation);
                    if (!startedAnimations.remove(animation) || !startedAnimations.isEmpty()) return;
                    if (!pageOptedIn) return;
                    openBaseImePx = 0;
                    float d = density();
                    WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decor);
                    int finalPx = root != null && root.isVisible(WindowInsetsCompat.Type.ime())
                        ? root.getInsets(WindowInsetsCompat.Type.ime()).bottom
                        : 0;
                    preparedForClose = false;
                    closeVisualReady = false;
                    if (!slidingThisAnimation) {
                        settledImePx = finalPx;
                        webAppliedImePx = finalPx;
                        if (finalPx <= 0) slidOpen = false;
                        publishDirectIme(finalPx);
                        return;
                    }
                    slidingThisAnimation = false;
                    final long gen = ++generation;
                    if (finalPx > 0) {
                        settledImePx = finalPx;
                        int imeDp = PageInsets.imeDp(finalPx, d);
                        onImeDpPublished.accept(imeDp);
                        capturePin(
                            false,
                            visibleHeightAbove(finalPx),
                            gen,
                            captured -> {
                                if (gen != generation || !startedAnimations.isEmpty() || !preparedAnimations.isEmpty()) return;
                                runAfterLayoutSettled(
                                    gen,
                                    "window.__ovisNativeImeOverlay=true;window.__ovisNativeIme=" + imeDp
                                        + ";if(window.__ovisNativeImeSettle){window.__ovisNativeImeSettle("
                                        + imeDp + "," + formatDp(finalPx, d) + "," + formatDp(composerPadDeltaPx, d) + "," + gen
                                        + ");}else{window.dispatchEvent(new CustomEvent('ovis-native-ime',{detail:" + imeDp + "}));}",
                                    () -> {
                                        if (gen != generation || !startedAnimations.isEmpty() || !preparedAnimations.isEmpty()) return;
                                        webAppliedImePx = finalPx;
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
                        slidOpen = false;
                        webAppliedImePx = 0;
                        settledImePx = 0;
                        onImeDpPublished.accept(0);
                        webView.evaluateJavascript(
                            "window.__ovisPendingHideEl=null;document.documentElement.removeAttribute('data-ime-sliding');"
                                + "window.__ovisNativeImeOverlay=true;window.__ovisNativeIme=0"
                                + ";if(window.__ovisNativeImeSettle){window.__ovisNativeImeSettle(0,0,0);}"
                                + "else{window.dispatchEvent(new CustomEvent('ovis-native-ime',{detail:0}));}",
                            ignored -> {
                                if (gen != generation || !startedAnimations.isEmpty() || !preparedAnimations.isEmpty()) return;
                                awaitVisualCommit(
                                    gen,
                                    () -> {
                                        if (gen == generation && startedAnimations.isEmpty() && preparedAnimations.isEmpty()) {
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
