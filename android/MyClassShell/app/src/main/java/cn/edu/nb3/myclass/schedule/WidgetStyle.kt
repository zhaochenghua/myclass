package cn.edu.nb3.myclass.schedule

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Bundle
import cn.edu.nb3.myclass.R
import kotlin.math.min

/**
 * 桌面小工具统一视觉主题、精准尺寸解析与现代圆角磨砂卡片绘制工具。
 * 解决竖屏误用 MIN_HEIGHT 导致文字被拉伸的问题，并提供深空磨砂 / 清透白瓷 / 极简透明 / 跟随系统 4 种风格。
 */
data class WidgetPalette(
    val isLight: Boolean,
    val isUltraTransparent: Boolean,
    val bgTop: Int,
    val bgBottom: Int,
    val border: Int,
    val headerText: Int,
    val headerSubText: Int,
    val btnBg: Int,
    val btnText: Int,
    val accent: Int,
    val accentSoft: Int,
    val activeGreen: Int,
    val activeGreenSoft: Int,
    val cardBg: Int,
    val cardBorder: Int,
    val textPrimary: Int,
    val textSecondary: Int,
    val textMuted: Int,
    val gridLine: Int,
    val groupLine: Int,
    val todayColBg: Int,
    val todayPillBg: Int,
    val todayPillText: Int,
    val holidayColBg: Int,
    val progressTrack: Int
)

object WidgetStyle {

    const val THEME_AUTO = "auto"
    const val THEME_GLASS_DARK = "glass_dark"
    const val THEME_PORCELAIN_LIGHT = "porcelain_light"
    const val THEME_TRANSPARENT = "transparent"

    const val OPACITY_LOW = "low"       // 高透
    const val OPACITY_MEDIUM = "medium" // 磨砂（默认）
    const val OPACITY_HIGH = "high"     // 实色

    // 柔和现代 Morandi / 霓虹色板（用作课程左侧色条与浅底染色）
    val COURSE_ACCENTS = listOf(
        "#3B82F6", "#14B8A6", "#F59E0B", "#8B5CF6",
        "#EC4899", "#0EA5E9", "#10B981", "#F43F5E"
    )

    fun resolvePalette(context: Context): WidgetPalette {
        val rawTheme = ScheduleStore.getWidgetTheme(context)
        val opacity = ScheduleStore.getWidgetOpacity(context)
        val sysNight = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES

        val effectiveTheme = when (rawTheme) {
            THEME_PORCELAIN_LIGHT -> THEME_PORCELAIN_LIGHT
            THEME_TRANSPARENT -> THEME_TRANSPARENT
            THEME_GLASS_DARK -> THEME_GLASS_DARK
            else -> if (sysNight) THEME_GLASS_DARK else THEME_PORCELAIN_LIGHT
        }

        val bgAlpha = when (effectiveTheme) {
            THEME_TRANSPARENT -> when (opacity) {
                OPACITY_HIGH -> 0xB8
                OPACITY_LOW -> 0x52
                else -> 0x7A
            }
            THEME_PORCELAIN_LIGHT -> when (opacity) {
                OPACITY_HIGH -> 0xFA
                OPACITY_LOW -> 0xC8
                else -> 0xE8
            }
            else -> when (opacity) {
                OPACITY_HIGH -> 0xF5
                OPACITY_LOW -> 0x9E
                else -> 0xD8
            }
        }

        if (effectiveTheme == THEME_PORCELAIN_LIGHT) {
            return WidgetPalette(
                isLight = true,
                isUltraTransparent = false,
                bgTop = withAlpha(Color.parseColor("#FFFFFF"), bgAlpha),
                bgBottom = withAlpha(Color.parseColor("#F1F5F9"), bgAlpha),
                border = Color.parseColor("#240F172A"),
                headerText = Color.parseColor("#0F172A"),
                headerSubText = Color.parseColor("#64748B"),
                btnBg = Color.parseColor("#120F172A"),
                btnText = Color.parseColor("#1E293B"),
                accent = Color.parseColor("#2563EB"),
                accentSoft = Color.parseColor("#1C2563EB"),
                activeGreen = Color.parseColor("#059669"),
                activeGreenSoft = Color.parseColor("#1C059669"),
                cardBg = withAlpha(Color.parseColor("#FFFFFF"), if (opacity == OPACITY_LOW) 0xCC else 0xF2),
                cardBorder = Color.parseColor("#1A0F172A"),
                textPrimary = Color.parseColor("#0F172A"),
                textSecondary = Color.parseColor("#475569"),
                textMuted = Color.parseColor("#94A3B8"),
                gridLine = Color.parseColor("#140F172A"),
                groupLine = Color.parseColor("#2E3B82F6"),
                todayColBg = Color.parseColor("#122563EB"),
                todayPillBg = Color.parseColor("#2563EB"),
                todayPillText = Color.WHITE,
                holidayColBg = Color.parseColor("#12EC4899"),
                progressTrack = Color.parseColor("#1E0F172A")
            )
        }

        val isUltra = effectiveTheme == THEME_TRANSPARENT
        return WidgetPalette(
            isLight = false,
            isUltraTransparent = isUltra,
            bgTop = withAlpha(Color.parseColor("#111B30"), bgAlpha),
            bgBottom = withAlpha(Color.parseColor("#090F1E"), bgAlpha),
            border = if (isUltra) Color.parseColor("#45FFFFFF") else Color.parseColor("#2B94A3B8"),
            headerText = Color.parseColor("#F8FAFC"),
            headerSubText = Color.parseColor("#94A3B8"),
            btnBg = if (isUltra) Color.parseColor("#33FFFFFF") else Color.parseColor("#1EFFFFFF"),
            btnText = Color.parseColor("#F1F5F9"),
            accent = Color.parseColor("#38BDF8"),
            accentSoft = Color.parseColor("#2838BDF8"),
            activeGreen = Color.parseColor("#34D399"),
            activeGreenSoft = Color.parseColor("#2834D399"),
            cardBg = if (isUltra) Color.parseColor("#550F172A") else Color.parseColor("#99162238"),
            cardBorder = if (isUltra) Color.parseColor("#30FFFFFF") else Color.parseColor("#2294A3B8"),
            textPrimary = Color.parseColor("#F8FAFC"),
            textSecondary = Color.parseColor("#CBD5E1"),
            textMuted = Color.parseColor("#8CA0BC"),
            gridLine = Color.parseColor("#1894A3B8"),
            groupLine = Color.parseColor("#3838BDF8"),
            todayColBg = if (isUltra) Color.parseColor("#2638BDF8") else Color.parseColor("#1B38BDF8"),
            todayPillBg = Color.parseColor("#0EA5E9"),
            todayPillText = Color.WHITE,
            holidayColBg = Color.parseColor("#1AF472B6"),
            progressTrack = Color.parseColor("#29FFFFFF")
        )
    }

    /**
     * 按屏幕方向精准解析小工具实际 dp 宽高：
     * Android 竖屏时宽=MIN_WIDTH、高=MAX_HEIGHT；横屏时宽=MAX_WIDTH、高=MIN_HEIGHT。
     */
    fun resolveWidgetSizeDp(context: Context, options: Bundle?, defaultW: Int, defaultH: Int): Pair<Int, Int> {
        if (options == null) return defaultW to defaultH
        val isLand = context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
        val maxW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, 0)
        val minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0)
        val maxH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)
        val w = if (isLand) {
            (if (maxW > 0) maxW else minW).takeIf { it > 0 } ?: defaultW
        } else {
            (if (minW > 0) minW else maxW).takeIf { it > 0 } ?: defaultW
        }
        val h = if (isLand) {
            (if (minH > 0) minH else maxH).takeIf { it > 0 } ?: defaultH
        } else {
            (if (maxH > 0) maxH else minH).takeIf { it > 0 } ?: defaultH
        }
        return w.coerceIn(110, 620) to h.coerceIn(72, 720)
    }

    /** 绘制带渐变、玻璃高光边缘的大圆角底卡 */
    fun drawCardBackground(canvas: Canvas, w: Float, h: Float, density: Float, pal: WidgetPalette, radiusDp: Float = 22f) {
        val radius = min(radiusDp * density, min(w, h) * 0.25f)
        val inset = 0.75f * density
        val rect = RectF(inset, inset, w - inset, h - inset)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(0f, 0f, 0f, h, pal.bgTop, pal.bgBottom, Shader.TileMode.CLAMP)
        }
        canvas.drawRoundRect(rect, radius, radius, bgPaint)

        // 顶部柔和微光（营造现代磨砂玻璃质感）
        val glossH = min(h * 0.35f, 70f * density)
        val glossPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(
                0f, 0f, 0f, glossH,
                if (pal.isLight) Color.parseColor("#50FFFFFF") else Color.parseColor("#18FFFFFF"),
                Color.TRANSPARENT,
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRoundRect(RectF(inset, inset, w - inset, inset + glossH), radius, radius, glossPaint)

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1f * density
            color = pal.border
        }
        canvas.drawRoundRect(rect, radius, radius, borderPaint)
    }

    /** 为课程卡片绘制高级柔和玻璃底 + 左侧高亮色条 + 可选发光边 */
    fun drawCourseSurface(
        canvas: Canvas,
        rect: RectF,
        accentColor: Int,
        density: Float,
        pal: WidgetPalette,
        radiusDp: Float = 9f,
        highlightGlow: Boolean = false,
        dimmed: Boolean = false
    ) {
        val r = radiusDp * density
        val fillAlpha = when {
            dimmed -> if (pal.isLight) 0x14 else 0x22
            highlightGlow -> if (pal.isLight) 0x2E else 0x52
            pal.isLight -> 0x1F
            pal.isUltraTransparent -> 0x48
            else -> 0x36
        }
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = withAlpha(accentColor, fillAlpha)
        }
        canvas.drawRoundRect(rect, r, r, fillPaint)

        // 浅色主题先铺一层干净白底微光，避免发灰
        if (pal.isLight && !dimmed) {
            val baseTint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = withAlpha(Color.WHITE, 0x55)
            }
            canvas.drawRoundRect(rect, r, r, baseTint)
            canvas.drawRoundRect(rect, r, r, fillPaint)
        }

        // 边框或当前/下节课高亮发光环
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = if (highlightGlow) 1.5f * density else 0.8f * density
            color = if (highlightGlow) withAlpha(accentColor, 0xE6) else withAlpha(accentColor, if (pal.isLight) 0x40 else 0x52)
        }
        canvas.drawRoundRect(rect, r, r, borderPaint)

        // 左侧圆角竖色条
        val barW = 3.2f * density
        val barInsetY = min(5f * density, rect.height() * 0.2f)
        val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = withAlpha(accentColor, if (dimmed) 0x80 else 0xFF)
        }
        canvas.drawRoundRect(
            RectF(rect.left + 2.2f * density, rect.top + barInsetY, rect.left + 2.2f * density + barW, rect.bottom - barInsetY),
            barW * 0.5f,
            barW * 0.5f,
            barPaint
        )
    }

    /** 绘制细长胶囊状课件进度条 */
    fun drawProgressBar(
        canvas: Canvas,
        left: Float,
        top: Float,
        width: Float,
        height: Float,
        ratio: Float,
        accentColor: Int,
        pal: WidgetPalette
    ) {
        val r = height * 0.5f
        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.progressTrack }
        canvas.drawRoundRect(RectF(left, top, left + width, top + height), r, r, trackPaint)
        val fillW = (width * ratio.coerceIn(0f, 1f)).coerceAtLeast(if (ratio > 0f) height else 0f)
        if (fillW > 0f) {
            val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = accentColor }
            canvas.drawRoundRect(RectF(left, top, left + fillW, top + height), r, r, fillPaint)
        }
    }

    fun parseSafeColor(hex: String, fallbackKey: String): Int {
        val parsed = runCatching { Color.parseColor(hex) }.getOrNull()
        if (parsed != null) return parsed
        val idx = (fallbackKey.hashCode() and 0x7FFFFFFF) % COURSE_ACCENTS.size
        return Color.parseColor(COURSE_ACCENTS[idx])
    }

    fun withAlpha(color: Int, alpha: Int): Int =
        Color.argb(alpha.coerceIn(0, 255), Color.red(color), Color.green(color), Color.blue(color))

    fun ellipsize(text: String, maxWidth: Float, paint: Paint): String {
        if (text.isEmpty() || maxWidth <= 4f) return ""
        if (paint.measureText(text) <= maxWidth) return text
        var end = text.length
        while (end > 1 && paint.measureText(text.substring(0, end) + "…") > maxWidth) {
            end--
        }
        return if (end <= 1) text.take(1) else text.substring(0, end) + "…"
    }

    /** 将较长的班级名智能折成最多 2 行，避免在窄格中截断成“高三…” */
    fun wrapTwoLines(text: String, maxWidth: Float, paint: Paint): List<String> {
        if (text.isEmpty() || maxWidth <= 4f) return emptyList()
        if (paint.measureText(text) <= maxWidth) return listOf(text)
        var split = text.length
        while (split > 1 && paint.measureText(text.substring(0, split)) > maxWidth) {
            split--
        }
        val line1 = text.substring(0, split.coerceAtLeast(1))
        val rem = text.substring(line1.length)
        if (rem.isEmpty()) return listOf(line1)
        return listOf(line1, ellipsize(rem, maxWidth, paint))
    }

    fun makePaint(color: Int, textSizePx: Float, bold: Boolean = false, align: Paint.Align = Paint.Align.LEFT): Paint =
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = color
            this.textSize = textSizePx
            this.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            this.textAlign = align
        }

    fun cardBackgroundRes(context: Context): Int {
        val pal = resolvePalette(context)
        val opacity = ScheduleStore.getWidgetOpacity(context)
        return when {
            pal.isUltraTransparent -> when (opacity) {
                OPACITY_LOW -> R.drawable.bg_widget_card_transparent_low
                OPACITY_HIGH -> R.drawable.bg_widget_card_dark_low
                else -> R.drawable.bg_widget_card_transparent
            }
            pal.isLight -> when (opacity) {
                OPACITY_LOW -> R.drawable.bg_widget_card_light_low
                OPACITY_HIGH -> R.drawable.bg_widget_card_light_high
                else -> R.drawable.bg_widget_card_light
            }
            else -> when (opacity) {
                OPACITY_LOW -> R.drawable.bg_widget_card_dark_low
                OPACITY_HIGH -> R.drawable.bg_widget_card_dark_high
                else -> R.drawable.bg_widget_card
            }
        }
    }

    fun btnBackgroundRes(context: Context): Int {
        val pal = resolvePalette(context)
        return if (pal.isLight) R.drawable.bg_widget_btn_light else R.drawable.bg_widget_btn
    }
}
