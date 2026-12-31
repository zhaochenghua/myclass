package cn.edu.nb3.myclass.schedule

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import java.time.LocalDate
import java.time.LocalTime
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 使用原生 Canvas 高清绘制「本周课表」桌面小工具主体网格，
 * 完美支持 5/6/7 列自适应、连堂课跨行合并色块、早/午/晚自修分组线、今日列高亮、下节课高亮以及加/调/休/补周X角标。
 */
object WeekTimetableRenderer {

    private val PALETTE = listOf(
        "#1d6fe8", "#0d9488", "#d97706", "#7c3aed", "#db2777", "#0284c7", "#059669", "#dc2626"
    )

    fun render(
        context: Context,
        schedule: TeacherSchedule,
        weekOffset: Int,
        widthDp: Int,
        heightDp: Int
    ): Bitmap {
        val density = context.resources.displayMetrics.density.coerceIn(1.5f, 3.0f)
        val wPx = (widthDp.coerceIn(240, 560) * density).roundToInt()
        val hPx = (heightDp.coerceIn(180, 620) * density).roundToInt()

        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(Color.parseColor("#0F172A"))

        val today = LocalDate.now()
        val nowTime = LocalTime.now()
        val week = ScheduleEngine.resolveWeek(schedule, weekOffset, today)
        val periods = week.bellSchedule.periods
        val dayCount = week.visibleDayCount.coerceIn(5, 7)

        if (periods.isEmpty()) {
            drawEmptyHint(canvas, wPx, hPx, density, "暂无作息表，点击上方「管理」设置")
            return bmp
        }

        // 只展示实际有课覆盖或标准上午/下午节次，避免晚自修无课时白白压扁每格高度
        val usedMaxPeriod = week.days.take(dayCount)
            .flatMap { it.sessions }
            .maxOfOrNull { it.startPeriod + it.span - 1 } ?: 0
        val hasMorningStudy = week.days.take(dayCount).any { d ->
            d.sessions.any { it.group == "morning_study" }
        }
        val visiblePeriods = periods.filter { p ->
            when (p.group) {
                "morning_study" -> hasMorningStudy
                "evening" -> p.index <= usedMaxPeriod
                else -> true
            }
        }.ifEmpty { periods }

        val periodRowIndex = visiblePeriods.withIndex().associate { (row, p) -> p.index to row }
        val rowCount = visiblePeriods.size

        val pad = 4f * density
        val headerH = 26f * density
        val timeColW = 36f * density
        val gridLeft = pad + timeColW
        val gridTop = pad + headerH
        val gridRight = wPx - pad
        val gridBottom = hPx - pad
        val colW = (gridRight - gridLeft) / dayCount
        val rowH = (gridBottom - gridTop) / max(1, rowCount)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#1E293B")
            strokeWidth = 1f * density
        }
        val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#334155")
            strokeWidth = 1.4f * density
        }
        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#E2E8F0")
            textAlign = Paint.Align.CENTER
        }

        // 1. 今日列浅色高亮背景
        for (col in 0 until dayCount) {
            val day = week.days[col]
            val x1 = gridLeft + col * colW
            val x2 = x1 + colW
            if (day.date == today) {
                bgPaint.color = Color.parseColor("#172554")
                canvas.drawRect(x1, pad, x2, gridBottom, bgPaint)
            } else if (day.isHoliday) {
                bgPaint.color = Color.parseColor("#1B1929")
                canvas.drawRect(x1, pad, x2, gridBottom, bgPaint)
            }
        }

        // 2. 星期表头（含日期 + 休/补周X 标识）
        for (col in 0 until dayCount) {
            val day = week.days[col]
            val cx = gridLeft + (col + 0.5f) * colW
            val isToday = day.date == today
            textPaint.typeface = if (isToday) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            textPaint.textSize = 10.5f * density
            textPaint.color = if (isToday) Color.parseColor("#38BDF8") else Color.parseColor("#CBD5E1")
            val topLabel = when {
                day.isHoliday -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}·休"
                day.workdayAsDayOfWeek > 0 -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}·补${ScheduleEngine.weekdayShort(day.workdayAsDayOfWeek)}"
                else -> "周${ScheduleEngine.weekdayShort(day.dayOfWeek)}"
            }
            canvas.drawText(topLabel, cx, pad + 11.5f * density, textPaint)

            textPaint.typeface = Typeface.DEFAULT
            textPaint.textSize = 8.5f * density
            textPaint.color = if (isToday) Color.parseColor("#7DD3FC") else Color.parseColor("#64748B")
            canvas.drawText("${day.date.monthValue}/${day.date.dayOfMonth}", cx, pad + 22f * density, textPaint)
        }

        // 3. 左侧节次与时间 + 网格线
        var prevGroup = ""
        for (r in 0 until rowCount) {
            val p = visiblePeriods[r]
            val y1 = gridTop + r * rowH
            val isGroupChange = prevGroup.isNotEmpty() && prevGroup != p.group
            canvas.drawLine(pad, y1, gridRight, y1, if (isGroupChange) dividerPaint else linePaint)
            prevGroup = p.group

            val shortName = p.name.replace("第", "").replace("节", "")
            val midY = y1 + rowH * 0.5f
            textPaint.textAlign = Paint.Align.CENTER
            textPaint.typeface = Typeface.DEFAULT_BOLD
            textPaint.textSize = min(9.5f * density, rowH * 0.38f)
            textPaint.color = Color.parseColor("#CBD5E1")
            canvas.drawText(shortName, pad + timeColW * 0.5f, midY - 1f * density, textPaint)

            if (rowH >= 19f * density) {
                textPaint.typeface = Typeface.DEFAULT
                textPaint.textSize = min(7.5f * density, rowH * 0.30f)
                textPaint.color = Color.parseColor("#64748B")
                canvas.drawText(p.start, pad + timeColW * 0.5f, midY + 8.5f * density, textPaint)
            }
        }
        for (col in 0..dayCount) {
            val x = gridLeft + col * colW
            canvas.drawLine(x, gridTop, x, gridBottom, linePaint)
        }

        // 找今日当前正在上或即将开始的下一节课，加亮边框
        val todaySessions = week.days.firstOrNull { it.date == today }?.sessions.orEmpty()
        val highlightUid = todaySessions.firstOrNull { nowTime <= it.endTime }?.uid

        // 4. 绘制课程色块（自动合并连堂跨行）
        val cardRadius = 5f * density
        val inset = 1.6f * density
        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.8f * density
            color = Color.parseColor("#FDE047")
        }

        var totalSessionsDrawn = 0
        for (col in 0 until dayCount) {
            val day = week.days[col]
            if (day.isHoliday && day.sessions.isEmpty()) {
                textPaint.textAlign = Paint.Align.CENTER
                textPaint.typeface = Typeface.DEFAULT_BOLD
                textPaint.textSize = 11f * density
                textPaint.color = Color.parseColor("#64748B")
                canvas.drawText(
                    day.holidayNote.take(4),
                    gridLeft + (col + 0.5f) * colW,
                    gridTop + (gridBottom - gridTop) * 0.48f,
                    textPaint
                )
                continue
            }

            for (s in day.sessions) {
                val startRow = periodRowIndex[s.startPeriod] ?: continue
                var endRow = startRow
                for (offset in 1 until s.span) {
                    val r = periodRowIndex[s.startPeriod + offset]
                    if (r != null) endRow = max(endRow, r)
                }
                val rect = RectF(
                    gridLeft + col * colW + inset,
                    gridTop + startRow * rowH + inset,
                    gridLeft + (col + 1) * colW - inset,
                    gridTop + (endRow + 1) * rowH - inset
                )
                val baseColor = parseSafeColor(s.color, s.displayTitle())
                bgPaint.color = withAlpha(baseColor, 220)
                canvas.drawRoundRect(rect, cardRadius, cardRadius, bgPaint)

                if (s.uid == highlightUid) {
                    canvas.drawRoundRect(rect, cardRadius, cardRadius, strokePaint)
                }

                // 角标（加/调/单/双）
                if (s.badge.isNotEmpty()) {
                    val badgeW = 12.5f * density
                    val badgeH = 11f * density
                    val badgeRect = RectF(rect.right - badgeW - 1f * density, rect.top + 1f * density, rect.right - 1f * density, rect.top + 1f * density + badgeH)
                    bgPaint.color = when (s.badge) {
                        "加" -> Color.parseColor("#EA580C")
                        "调" -> Color.parseColor("#E11D48")
                        else -> Color.parseColor("#0F172A")
                    }
                    canvas.drawRoundRect(badgeRect, 3f * density, 3f * density, bgPaint)
                    textPaint.textAlign = Paint.Align.CENTER
                    textPaint.typeface = Typeface.DEFAULT_BOLD
                    textPaint.textSize = 7.2f * density
                    textPaint.color = Color.WHITE
                    canvas.drawText(s.badge, badgeRect.centerX(), badgeRect.bottom - 2.3f * density, textPaint)
                }

                // 卡片文字：班级 + 错峰/周末时间（若与左侧默认行时间不同）或教室/学科
                val availW = (rect.width() - 5f * density).coerceAtLeast(16f)
                val cardH = rect.height()
                val titleText = ellipsize(s.displayTitle(), availW, 9.4f * density, true)
                val rowDefaultStart = visiblePeriods[startRow].start
                val sessionStartStr = String.format("%02d:%02d", s.startTime.hour, s.startTime.minute)
                val timeDiffTag = if (sessionStartStr != rowDefaultStart) sessionStartStr else ""
                val subRaw = listOf(
                    timeDiffTag,
                    s.location.ifBlank { if (s.subject != s.displayTitle()) s.subject else "" }
                ).filter { it.isNotBlank() }.joinToString(" ")
                val subText = if (subRaw.isNotBlank()) ellipsize(subRaw, availW, 7.6f * density, false) else ""

                textPaint.textAlign = Paint.Align.LEFT
                textPaint.color = Color.WHITE
                textPaint.typeface = Typeface.DEFAULT_BOLD
                textPaint.textSize = min(9.4f * density, cardH * 0.42f)
                val textX = rect.left + 3f * density
                if (subText.isNotEmpty() && cardH >= 24f * density) {
                    val topY = rect.top + cardH * 0.44f
                    canvas.drawText(titleText, textX, topY, textPaint)
                    textPaint.typeface = Typeface.DEFAULT
                    textPaint.textSize = min(7.6f * density, cardH * 0.30f)
                    textPaint.color = Color.parseColor("#E0F2FE")
                    canvas.drawText(subText, textX, topY + 9.5f * density, textPaint)
                } else {
                    canvas.drawText(titleText, textX, rect.centerY() + textPaint.textSize * 0.36f, textPaint)
                }
                totalSessionsDrawn++
            }
        }

        if (totalSessionsDrawn == 0) {
            val outOfTerm = schedule.courses.isNotEmpty() &&
                (week.weekNumber < 1 || week.weekNumber > schedule.term.totalWeeks)
            val emptyMsg = if (outOfTerm) {
                "第${week.weekNumber}周超出学期(${schedule.term.totalWeeks}周)，点「管理」调起始周"
            } else {
                "本周暂无排课，点击右上角「管理」添加课程"
            }
            drawEmptyHint(canvas, wPx, hPx, density, emptyMsg)
        }
        return bmp
    }

    private fun drawEmptyHint(canvas: Canvas, wPx: Int, hPx: Int, density: Float, text: String) {
        val boxPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#CC0F172A") }
        val r = RectF(wPx * 0.12f, hPx * 0.42f, wPx * 0.88f, hPx * 0.58f)
        canvas.drawRoundRect(r, 8f * density, 8f * density, boxPaint)
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#94A3B8")
            textSize = 11f * density
            textAlign = Paint.Align.CENTER
        }
        canvas.drawText(text, r.centerX(), r.centerY() + 4f * density, p)
    }

    private fun parseSafeColor(hex: String, fallbackKey: String): Int {
        val parsed = runCatching { Color.parseColor(hex) }.getOrNull()
        if (parsed != null) return parsed
        val idx = (fallbackKey.hashCode() and 0x7FFFFFFF) % PALETTE.size
        return Color.parseColor(PALETTE[idx])
    }

    private fun withAlpha(color: Int, alpha: Int): Int =
        Color.argb(alpha.coerceIn(0, 255), Color.red(color), Color.green(color), Color.blue(color))

    private fun ellipsize(text: String, maxWidth: Float, textSizePx: Float, bold: Boolean): String {
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = textSizePx
            typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        }
        if (p.measureText(text) <= maxWidth) return text
        var end = text.length
        while (end > 1 && p.measureText(text.substring(0, end) + "…") > maxWidth) {
            end--
        }
        return if (end <= 1) text.take(1) else text.substring(0, end) + "…"
    }
}
