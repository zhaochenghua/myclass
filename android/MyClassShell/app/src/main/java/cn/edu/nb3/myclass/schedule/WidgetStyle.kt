package cn.edu.nb3.myclass.schedule

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.widget.RemoteViews
import cn.edu.nb3.myclass.R
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * 桌面小工具统一视觉主题、API 31+ 精准尺寸自适应（消除左右黑边/留白与拉伸）以及智能班级名折行工具。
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
    const val THEME_MATERIAL_YOU = "material_you"
    const val THEME_GLASS_DARK = "glass_dark"
    const val THEME_PORCELAIN_LIGHT = "porcelain_light"
    const val THEME_TRANSPARENT = "transparent"

    const val OPACITY_LOW = "low"
    const val OPACITY_MEDIUM = "medium"
    const val OPACITY_HIGH = "high"

    val COURSE_ACCENTS = listOf(
        "#3B82F6", "#14B8A6", "#F59E0B", "#8B5CF6",
        "#EC4899", "#0EA5E9", "#10B981", "#F43F5E"
    )

    private val GRADE_PREFIX_RE = Regex("^(高一|高二|高三|初一|初二|初三)(.+)$")

    fun resolvePalette(context: Context): WidgetPalette {
        val rawTheme = ScheduleStore.getWidgetTheme(context)
        val opacity = ScheduleStore.getWidgetOpacity(context)
        val sysNight = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES

        val effectiveTheme = when (rawTheme) {
            THEME_MATERIAL_YOU -> THEME_MATERIAL_YOU
            THEME_PORCELAIN_LIGHT -> THEME_PORCELAIN_LIGHT
            THEME_TRANSPARENT -> THEME_TRANSPARENT
            THEME_GLASS_DARK -> THEME_GLASS_DARK
            else -> if (sysNight) THEME_GLASS_DARK else THEME_PORCELAIN_LIGHT
        }

        // Android 12+ Material You 壁纸动态取色主题（随系统深浅色与手机壁纸自动融为一体）
        if (effectiveTheme == THEME_MATERIAL_YOU) {
            val isLight = !sysNight
            val accent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                runCatching {
                    context.getColor(
                        if (isLight) android.R.color.system_accent1_600 else android.R.color.system_accent1_200
                    )
                }.getOrElse { if (isLight) Color.parseColor("#2563EB") else Color.parseColor("#38BDF8") }
            } else {
                if (isLight) Color.parseColor("#2563EB") else Color.parseColor("#38BDF8")
            }
            val bgStart = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                runCatching {
                    context.getColor(
                        if (isLight) android.R.color.system_neutral1_10 else android.R.color.system_neutral1_900
                    )
                }.getOrElse { if (isLight) Color.parseColor("#F5F7FA") else Color.parseColor("#111827") }
            } else {
                if (isLight) Color.parseColor("#F0F6FF") else Color.parseColor("#111B30")
            }
            val bgEnd = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                runCatching {
                    context.getColor(
                        if (isLight) android.R.color.system_accent2_50 else android.R.color.system_neutral2_900
                    )
                }.getOrElse { bgStart }
            } else {
                if (isLight) Color.parseColor("#E2ECF8") else Color.parseColor("#0B1221")
            }
            val alpha = when (opacity) {
                OPACITY_HIGH -> 0xFA
                OPACITY_LOW -> 0xB8
                else -> 0xE6
            }
            return if (isLight) {
                WidgetPalette(
                    isLight = true,
                    isUltraTransparent = false,
                    bgTop = withAlpha(bgStart, alpha),
                    bgBottom = withAlpha(bgEnd, alpha),
                    border = withAlpha(accent, 0x44),
                    headerText = Color.parseColor("#0F172A"),
                    headerSubText = Color.parseColor("#475569"),
                    btnBg = withAlpha(accent, 0x1A),
                    btnText = Color.parseColor("#1E293B"),
                    accent = accent,
                    accentSoft = withAlpha(accent, 0x20),
                    activeGreen = Color.parseColor("#059669"),
                    activeGreenSoft = Color.parseColor("#1F059669"),
                    cardBg = withAlpha(Color.WHITE, 0xDC),
                    cardBorder = withAlpha(accent, 0x2E),
                    textPrimary = Color.parseColor("#0F172A"),
                    textSecondary = Color.parseColor("#475569"),
                    textMuted = Color.parseColor("#64748B"),
                    gridLine = withAlpha(accent, 0x18),
                    groupLine = withAlpha(accent, 0x45),
                    todayColBg = withAlpha(accent, 0x16),
                    todayPillBg = accent,
                    todayPillText = Color.WHITE,
                    holidayColBg = Color.parseColor("#14EC4899"),
                    progressTrack = withAlpha(accent, 0x22)
                )
            } else {
                WidgetPalette(
                    isLight = false,
                    isUltraTransparent = false,
                    bgTop = withAlpha(bgStart, alpha),
                    bgBottom = withAlpha(bgEnd, alpha),
                    border = withAlpha(accent, 0x4A),
                    headerText = Color.parseColor("#F8FAFC"),
                    headerSubText = Color.parseColor("#CBD5E1"),
                    btnBg = withAlpha(accent, 0x22),
                    btnText = Color.parseColor("#F8FAFC"),
                    accent = accent,
                    accentSoft = withAlpha(accent, 0x2C),
                    activeGreen = Color.parseColor("#34D399"),
                    activeGreenSoft = Color.parseColor("#2834D399"),
                    cardBg = withAlpha(Color.WHITE, 0x18),
                    cardBorder = withAlpha(accent, 0x35),
                    textPrimary = Color.parseColor("#F8FAFC"),
                    textSecondary = Color.parseColor("#CBD5E1"),
                    textMuted = Color.parseColor("#94A3B8"),
                    gridLine = withAlpha(accent, 0x1C),
                    groupLine = withAlpha(accent, 0x4D),
                    todayColBg = withAlpha(accent, 0x20),
                    todayPillBg = accent,
                    todayPillText = Color.parseColor("#0F172A"),
                    holidayColBg = Color.parseColor("#1AF472B6"),
                    progressTrack = Color.parseColor("#2EFFFFFF")
                )
            }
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
     * 计算渲染像素密度：既保证视网膜级清晰度，又在多尺寸 RemoteViews 映射时安全控内存，避免触发桌面 Bitmap 限制。
     */
    fun safeRenderDensity(context: Context, widthDp: Int, heightDp: Int, maxPixels: Int = 720_000): Float {
        val raw = context.resources.displayMetrics.density.coerceIn(2.0f, 3.0f)
        val estPixels = widthDp.toFloat() * heightDp.toFloat() * raw * raw
        if (estPixels <= maxPixels) return raw
        return (raw * sqrt(maxPixels / estPixels)).coerceAtLeast(1.5f)
    }

    /**
     * Android 12+ (API 31+) 使用 OPTION_APPWIDGET_SIZES + RemoteViews(sizeMap)，
     * 让桌面按小工具真实槽位 dp 尺寸 1:1 精确显示，彻底消除左右空白柱和拉伸变形！
     */
    fun buildAdaptiveRemoteViews(
        context: Context,
        mgr: AppWidgetManager,
        appWidgetId: Int,
        defaultW: Int,
        defaultH: Int,
        builder: (widthDp: Int, heightDp: Int) -> RemoteViews
    ): RemoteViews {
        val options = mgr.getAppWidgetOptions(appWidgetId)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && options != null) {
            @Suppress("DEPRECATION")
            val sizes: ArrayList<SizeF>? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES, SizeF::class.java)
            } else {
                options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES)
            }
            val valid = sizes?.filter { it.width >= 60f && it.height >= 40f }.orEmpty()
            if (valid.size == 1) {
                val sz = valid[0]
                return builder(sz.width.roundToInt().coerceIn(110, 620), sz.height.roundToInt().coerceIn(72, 720))
            }
            if (valid.size > 1) {
                val map = LinkedHashMap<SizeF, RemoteViews>()
                for (sz in valid.take(3)) {
                    map[sz] = builder(
                        sz.width.roundToInt().coerceIn(110, 620),
                        sz.height.roundToInt().coerceIn(72, 720)
                    )
                }
                return RemoteViews(map)
            }
        }
        val (wDp, hDp) = resolveWidgetSizeDp(context, options, defaultW, defaultH)
        return builder(wDp, hDp)
    }

    /** Android 11 及以下兜底：按屏幕方向取真实宽高 */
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

    fun drawCardBackground(canvas: Canvas, w: Float, h: Float, density: Float, pal: WidgetPalette, radiusDp: Float = 22f) {
        val radius = min(radiusDp * density, min(w, h) * 0.25f)
        val inset = 0.75f * density
        val rect = RectF(inset, inset, w - inset, h - inset)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(0f, 0f, 0f, h, pal.bgTop, pal.bgBottom, Shader.TileMode.CLAMP)
        }
        canvas.drawRoundRect(rect, radius, radius, bgPaint)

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

    fun drawCourseSurface(
        canvas: Canvas,
        rect: RectF,
        accentColor: Int,
        density: Float,
        pal: WidgetPalette,
        radiusDp: Float = 8f,
        highlightGlow: Boolean = false,
        dimmed: Boolean = false,
        slimBar: Boolean = false
    ) {
        val r = radiusDp * density
        val fillAlpha = when {
            dimmed -> if (pal.isLight) 0x16 else 0x28
            highlightGlow -> if (pal.isLight) 0x30 else 0x56
            pal.isLight -> 0x20
            pal.isUltraTransparent -> 0x4E
            else -> 0x3C
        }
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = withAlpha(accentColor, fillAlpha)
        }
        if (pal.isLight && !dimmed) {
            val baseTint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = withAlpha(Color.WHITE, 0x55) }
            canvas.drawRoundRect(rect, r, r, baseTint)
        }
        canvas.drawRoundRect(rect, r, r, fillPaint)

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = if (highlightGlow) 1.4f * density else 0.75f * density
            color = if (highlightGlow) withAlpha(accentColor, 0xEE) else withAlpha(accentColor, if (pal.isLight) 0x46 else 0x5C)
        }
        canvas.drawRoundRect(rect, r, r, borderPaint)

        val barW = (if (slimBar) 2.2f else 3.2f) * density
        val barInsetX = (if (slimBar) 1.2f else 2.2f) * density
        val barInsetY = min((if (slimBar) 3.5f else 5f) * density, rect.height() * 0.2f)
        val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = withAlpha(accentColor, if (dimmed) 0x90 else 0xFF)
        }
        canvas.drawRoundRect(
            RectF(rect.left + barInsetX, rect.top + barInsetY, rect.left + barInsetX + barW, rect.bottom - barInsetY),
            barW * 0.5f,
            barW * 0.5f,
            barPaint
        )
    }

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

    /**
     * 针对高中班级名智能排版（高二2804 → ["高二", "2804"]，高三通选1 → ["高三", "通选1"]）：
     * 优先单行完整显示；单行放不下时按年级边界优雅断两行，并在必要时微调字号，尽量做到零省略号！
     */
    fun fitClassNameLines(
        text: String,
        maxWidth: Float,
        maxHeight: Float,
        preferredPx: Float,
        minPx: Float,
        paint: Paint
    ): Pair<Float, List<String>> {
        val clean = text.trim()
        if (clean.isEmpty() || maxWidth <= 4f) return preferredPx to emptyList()

        // 1. 先尝试单行（允许温和缩小最多 18% 以保持单行饱满）
        paint.textSize = preferredPx
        if (paint.measureText(clean) <= maxWidth) return preferredPx to listOf(clean)
        val oneLineShrink = preferredPx * (maxWidth / paint.measureText(clean))
        if (oneLineShrink >= maxOf(minPx, preferredPx * 0.80f)) {
            paint.textSize = oneLineShrink
            return oneLineShrink to listOf(clean)
        }

        // 2. 若高度支持 2 行，优先按「高一/高二/高三」语义分两行，再微调字号让两行都完整露出
        val canTwoLines = maxHeight >= minPx * 2.15f
        if (canTwoLines) {
            val gradeMatch = GRADE_PREFIX_RE.matchEntire(clean)
            val candidatePair = if (gradeMatch != null) {
                listOf(gradeMatch.groupValues[1], gradeMatch.groupValues[2])
            } else {
                val mid = (clean.length + 1) / 2
                listOf(clean.substring(0, mid), clean.substring(mid))
            }
            val maxTwoLinePx = min(preferredPx, maxHeight / 2.25f)
            var sz = maxTwoLinePx.coerceAtLeast(minPx)
            paint.textSize = sz
            val widest = maxOf(paint.measureText(candidatePair[0]), paint.measureText(candidatePair[1]))
            if (widest > maxWidth) {
                sz = (sz * (maxWidth / widest)).coerceAtLeast(minPx)
            }
            paint.textSize = sz
            val l1 = ellipsize(candidatePair[0], maxWidth, paint)
            val l2 = ellipsize(candidatePair[1], maxWidth, paint)
            return sz to listOf(l1, l2)
        }

        // 3. 极矮单行格：缩小至 minPx 后完整或紧凑显示
        val finalSz = oneLineShrink.coerceIn(minPx, preferredPx)
        paint.textSize = finalSz
        return finalSz to listOf(ellipsize(clean, maxWidth, paint))
    }

    fun makePaint(color: Int, textSizePx: Float, bold: Boolean = false, align: Paint.Align = Paint.Align.LEFT): Paint =
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = color
            this.textSize = textSizePx
            this.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            this.textAlign = align
        }

    fun cardBackgroundRes(context: Context): Int {
        val rawTheme = ScheduleStore.getWidgetTheme(context)
        if (rawTheme == THEME_MATERIAL_YOU) return R.drawable.bg_widget_card_monet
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
        if (ScheduleStore.getWidgetTheme(context) == THEME_MATERIAL_YOU) return R.drawable.bg_widget_btn_monet
        val pal = resolvePalette(context)
        return if (pal.isLight) R.drawable.bg_widget_btn_light else R.drawable.bg_widget_btn
    }

    /**
     * 读取系统卡片圆角半径（dp），与 Android 12+ 桌面小组件规范保持一致。
     */
    fun systemCornerRadiusDp(context: Context): Float {
        val px = runCatching { context.resources.getDimension(R.dimen.widget_corner_radius) }.getOrDefault(0f)
        val density = context.resources.displayMetrics.density.coerceAtLeast(1f)
        return if (px > 0f) (px / density).coerceIn(14f, 30f) else 22f
    }

    /**
     * 将卡片底板渲染为轻量级 Bitmap，放入底层 ImageView：
     * 彻底规避国产安卓桌面深色模式（Force Dark）把 XML 白色 `<shape>` 强制反成黑底、导致深色文字看不清的问题，
     * 同时确保底色与文字颜色始终来自同一份 `WidgetPalette`。
     */
    fun renderCardBackgroundBitmap(
        context: Context,
        widthDp: Int,
        heightDp: Int,
        pal: WidgetPalette
    ): Bitmap {
        val safeW = widthDp.coerceIn(110, 620)
        val safeH = heightDp.coerceIn(64, 680)
        val density = safeRenderDensity(context, safeW, safeH, maxPixels = 140_000)
        val wPx = (safeW * density).roundToInt().coerceAtLeast(64)
        val hPx = (safeH * density).roundToInt().coerceAtLeast(48)
        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        drawCardBackground(canvas, wPx.toFloat(), hPx.toFloat(), density, pal, radiusDp = systemCornerRadiusDp(context))
        return bmp
    }

    /**
     * 为「今日课程」列表行渲染抗深色模式反色的圆角行底板。
     */
    fun renderItemBackgroundBitmap(
        pal: WidgetPalette,
        highlight: Boolean
    ): Bitmap {
        val w = 320
        val h = 112
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val inset = 1.5f
        val rect = RectF(inset, inset, w - inset, h - inset)
        val r = 24f
        val fillColor = when {
            highlight && pal.isLight -> Color.parseColor("#F0EFF6FF")
            highlight && !pal.isLight -> Color.parseColor("#3838BDF8")
            pal.isLight -> Color.parseColor("#ECFFFFFF")
            else -> Color.parseColor("#381E293B")
        }
        val strokeColor = when {
            highlight && pal.isLight -> Color.parseColor("#662563EB")
            highlight && !pal.isLight -> Color.parseColor("#6638BDF8")
            pal.isLight -> Color.parseColor("#1F0F172A")
            else -> Color.parseColor("#2E94A3B8")
        }
        canvas.drawRoundRect(rect, r, r, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = fillColor })
        canvas.drawRoundRect(
            rect,
            r,
            r,
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 2f
                color = strokeColor
            }
        )
        return bmp
    }
}
