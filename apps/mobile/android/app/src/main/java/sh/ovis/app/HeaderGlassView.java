package sh.ovis.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RecordingCanvas;
import android.graphics.RectF;
import android.graphics.RenderEffect;
import android.graphics.RenderNode;
import android.graphics.RuntimeShader;
import android.graphics.Shader;
import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.annotation.RequiresApi;

/**
 * Keeps the mobile header pinned at y=0 while WebView translates on the RenderThread.
 * On Android 13+ (API 33+) with a translucent glass header, composites the live blurred
 * WebView content behind the crisp header foreground at 120fps on the GPU.
 */
@RequiresApi(30)
@SuppressLint("ViewConstructor")
final class HeaderGlassView extends View {
    private static final float CSS_BLUR_RADIUS_DP = 20f;
    private static final float CSS_SATURATION = 1.8f;
    private static final float BLUR_BLEED_DP = 40f;

    private static final String LIVE_GLASS_AGSL =
        "uniform shader blurNow;\n" +
        "uniform shader header;\n" +
        "uniform float4 barBg;\n" +
        "uniform float3 pageBg;\n" +
        "uniform float4 pill0;\n" +
        "uniform float4 pill1;\n" +
        "float insidePill(float2 p, float4 r) {\n" +
        "  if (r.z <= r.x || r.w <= r.y) return 0.0;\n" +
        "  float2 c = 0.5 * (r.xy + r.zw);\n" +
        "  float2 hs = 0.5 * (r.zw - r.xy);\n" +
        "  float rad = min(hs.x, hs.y);\n" +
        "  float2 q = abs(p - c) - (hs - float2(rad));\n" +
        "  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;\n" +
        "  return 1.0 - smoothstep(-1.0, 1.0, d);\n" +
        "}\n" +
        "half4 main(float2 p) {\n" +
        "  half4 h = header.eval(p);\n" +
        "  half3 bt = blurNow.eval(p).rgb;\n" +
        "  half3 baseGlass = mix(pageBg, barBg.rgb, barBg.a);\n" +
        "  half3 liveGlass = mix(bt, barBg.rgb, barBg.a);\n" +
        "  half pill = half(max(insidePill(p, pill0), insidePill(p, pill1)));\n" +
        "  half fg = max(smoothstep(0.035, 0.09, length(h.rgb - baseGlass)), pill);\n" +
        "  return half4(mix(liveGlass, h.rgb, fg), 1.0);\n" +
        "}\n";

    private final WebView webView;
    private Bitmap headerBitmap;
    private int headerHeightPx;
    private boolean glassEnabled;
    private boolean liveGlassActive;
    private int barBgArgb;
    private int pageBgArgb;
    private final float[] pill0 = new float[4];
    private final float[] pill1 = new float[4];

    // Optional rounded chat-pane card top mask for wide/unfolded screens (keeps top card border
    // fixed while the chat glides smoothly underneath the rounded corners).
    private boolean hasCardTop;
    private float cardLeft;
    private float cardTop;
    private float cardRight;
    private float cardRadius;
    private float cardStroke;
    private float cardMaskLeft;
    private float cardMaskRight;
    private final Paint cardCanvasPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint cardBorderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path cardInnerPath = new Path();
    private final Path cardStrokePath = new Path();
    private final RectF cardRect = new RectF();

    // API 33+ GPU live-glass objects (lazily initialized)
    private RenderNode backdropNode;
    private RuntimeShader glassShader;
    private RenderEffect blurAndSaturate;
    private boolean shaderDirty = true;

    HeaderGlassView(Context context, WebView webView) {
        super(context);
        this.webView = webView;
        setVisibility(GONE);
        setClickable(false);
        setFocusable(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        cardCanvasPaint.setStyle(Paint.Style.FILL);
        cardBorderPaint.setStyle(Paint.Style.STROKE);
    }

    void setCardTop(
        boolean enabled,
        float left,
        float top,
        float right,
        float radius,
        float stroke,
        float maskLeft,
        float maskRight,
        int canvasArgb,
        int borderArgb
    ) {
        this.hasCardTop = enabled && right > left && stroke > 0f;
        this.cardLeft = left;
        this.cardTop = top;
        this.cardRight = right;
        this.cardRadius = Math.max(0f, radius);
        this.cardStroke = Math.max(1f, stroke);
        this.cardMaskLeft = maskLeft;
        this.cardMaskRight = maskRight;
        cardCanvasPaint.setColor(canvasArgb);
        cardBorderPaint.setColor(borderArgb);
        cardBorderPaint.setStrokeWidth(this.cardStroke);
        if (getVisibility() == VISIBLE) {
            updateLayoutHeight();
            invalidate();
        }
    }

    private int targetViewHeight() {
        int h = headerHeightPx;
        if (hasCardTop && !glassEnabled) {
            int cardBottom = (int) Math.ceil(cardTop + Math.max(cardRadius, cardStroke));
            if (cardBottom > h) h = cardBottom;
        }
        return h;
    }

    private void updateLayoutHeight() {
        ViewGroup.LayoutParams lp = getLayoutParams();
        int targetH = targetViewHeight();
        if (lp != null && lp.height != targetH) {
            lp.height = targetH;
            setLayoutParams(lp);
        }
    }

    void setGlassStyle(boolean enabled, int barBgArgb, int pageBgArgb, float[] p0, float[] p1) {
        boolean nextEnabled = enabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && Color.alpha(barBgArgb) < 250;
        this.glassEnabled = nextEnabled;
        if (!nextEnabled) this.liveGlassActive = false;
        this.barBgArgb = barBgArgb;
        this.pageBgArgb = pageBgArgb;
        if (p0 != null && p0.length == 4) System.arraycopy(p0, 0, this.pill0, 0, 4);
        if (p1 != null && p1.length == 4) System.arraycopy(p1, 0, this.pill1, 0, 4);
        this.shaderDirty = true;
        if (getVisibility() == VISIBLE) {
            updateLayoutHeight();
            invalidate();
        }
    }

    void showBitmap(Bitmap bitmap, int heightPx, boolean liveNow) {
        this.headerBitmap = bitmap;
        this.headerHeightPx = heightPx;
        this.liveGlassActive = liveNow && glassEnabled;
        this.shaderDirty = true;
        updateLayoutHeight();
        setVisibility(VISIBLE);
        invalidate();
    }

    void setLiveGlassActive(boolean active) {
        boolean next = active && glassEnabled;
        if (liveGlassActive == next) return;
        liveGlassActive = next;
        if (getVisibility() == VISIBLE) invalidate();
    }

    void hide() {
        liveGlassActive = false;
        setVisibility(GONE);
    }

    void clearBitmap() {
        hide();
        headerBitmap = null;
        headerHeightPx = 0;
        hasCardTop = false;
        shaderDirty = true;
    }

    void destroy() {
        hide();
        headerBitmap = null;
        shaderDirty = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backdropNode != null) {
            backdropNode.discardDisplayList();
            backdropNode = null;
        }
    }

    @RequiresApi(33)
    private boolean ensureLiveGlassReady() {
        if (headerBitmap == null || headerBitmap.isRecycled()) return false;
        if (backdropNode == null) {
            backdropNode = new RenderNode("ovis-header-glass");
            float density = getResources().getDisplayMetrics().density;
            float blurPx = CSS_BLUR_RADIUS_DP * density;
            ColorMatrix sat = new ColorMatrix();
            sat.setSaturation(CSS_SATURATION);
            blurAndSaturate = RenderEffect.createChainEffect(
                RenderEffect.createBlurEffect(blurPx, blurPx, Shader.TileMode.CLAMP),
                RenderEffect.createColorFilterEffect(new ColorMatrixColorFilter(sat))
            );
            glassShader = new RuntimeShader(LIVE_GLASS_AGSL);
            shaderDirty = true;
        }
        if (shaderDirty) {
            shaderDirty = false;
            updateShaderUniforms();
            glassShader.setInputShader("header", new BitmapShader(headerBitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
            backdropNode.setRenderEffect(
                RenderEffect.createChainEffect(
                    RenderEffect.createRuntimeShaderEffect(glassShader, "blurNow"),
                    blurAndSaturate
                )
            );
        }
        return true;
    }

    @RequiresApi(33)
    private void updateShaderUniforms() {
        if (glassShader == null) return;
        glassShader.setFloatUniform(
            "barBg",
            Color.red(barBgArgb) / 255f,
            Color.green(barBgArgb) / 255f,
            Color.blue(barBgArgb) / 255f,
            Color.alpha(barBgArgb) / 255f
        );
        glassShader.setFloatUniform(
            "pageBg",
            Color.red(pageBgArgb) / 255f,
            Color.green(pageBgArgb) / 255f,
            Color.blue(pageBgArgb) / 255f
        );
        glassShader.setFloatUniform("pill0", pill0[0], pill0[1], pill0[2], pill0[3]);
        glassShader.setFloatUniform("pill1", pill1[0], pill1[1], pill1[2], pill1[3]);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (headerBitmap == null || headerBitmap.isRecycled()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && liveGlassActive && glassEnabled && canvas.isHardwareAccelerated() && ensureLiveGlassReady()) {
            int w = getWidth();
            int h = getHeight();
            if (w > 0 && h > 0) {
                int bleed = Math.round(BLUR_BLEED_DP * getResources().getDisplayMetrics().density);
                backdropNode.setPosition(0, 0, w, h + bleed);
                RecordingCanvas rc = backdropNode.beginRecording(w, h + bleed);
                rc.drawColor(Color.rgb(Color.red(pageBgArgb), Color.green(pageBgArgb), Color.blue(pageBgArgb)));
                rc.translate(0f, webView.getTranslationY());
                webView.draw(rc);
                backdropNode.endRecording();
                canvas.drawRenderNode(backdropNode);
                return;
            }
        }
        canvas.drawBitmap(headerBitmap, 0f, 0f, null);
        if (hasCardTop && !glassEnabled && cardRight > cardLeft && getHeight() > headerHeightPx) {
            int viewH = getHeight();
            float extendBottom = viewH + cardRadius * 2f + 16f;
            canvas.save();
            canvas.clipRect(cardMaskLeft, headerHeightPx, cardMaskRight, viewH);

            float innerR = Math.max(0f, cardRadius - cardStroke);
            cardRect.set(cardLeft + cardStroke, cardTop + cardStroke, cardRight - cardStroke, extendBottom);
            cardInnerPath.reset();
            cardInnerPath.addRoundRect(cardRect, innerR, innerR, Path.Direction.CW);
            canvas.save();
            canvas.clipOutPath(cardInnerPath);
            canvas.drawRect(cardMaskLeft, headerHeightPx, cardMaskRight, viewH, cardCanvasPaint);
            canvas.restore();

            float half = cardStroke * 0.5f;
            float strokeR = Math.max(0f, cardRadius - half);
            cardRect.set(cardLeft + half, cardTop + half, cardRight - half, extendBottom);
            cardStrokePath.reset();
            cardStrokePath.addRoundRect(cardRect, strokeR, strokeR, Path.Direction.CW);
            canvas.drawPath(cardStrokePath, cardBorderPaint);
            canvas.restore();
        }
    }
}
