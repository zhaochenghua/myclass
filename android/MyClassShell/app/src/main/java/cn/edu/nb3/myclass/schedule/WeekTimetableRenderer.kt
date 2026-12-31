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
 * 4x4（及 4x3 / 5x5）完整本周课表高清渲染器：
 * - 透明画布无缝融入大圆角磨砂卡片，零黑边、零拉伸；
 * - 柔和浅底染色卡片 + 圆角左侧色条 + 当前/下节课高亮描边；
 * - 自动两行折行完整展示班级名，错峰/周末异时课程自动高亮真实上课时间；
 * - 今日列柔和高亮 + 今日日期胶囊徽章 + 极细分组参考线。
 */
object WeekTimetableRenderer {

    fun render(
        context: Context,
        schedule: TeacherSchedule,
        weekOffset: Int,
        widthDp: Int,
        heightDp: Int
    ): Bitmap {
        val density = context.resources.displayMetrics.density.coerceIn(2.0f, 3.25f)
        val wPx = (widthDp.coerceIn(200, 620) * density).roundToInt()
        val hPx = (heightDp.coerceIn(140, 680) * density).roundToInt()

        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val pal = WidgetStyle.resolvePalette(context)

        val today = LocalDate.now()
        val nowTime = LocalTime.now()
        val week = ScheduleEngine.resolveWeek(schedule, weekOffset, today)
        val periods = week.bellSchedule.periods
        val dayCount = week.visibleDayCount.coerceIn(5, 7)

        if (periods.isEmpty()) {
            drawEmptyHint(canvas, wPx.toFloat(), hPx.toFloat(), density, pal, "暂无作息表，点击右上角「课表」设置")
            return bmp
        }

        // 只展示实际有课覆盖或标准上午/下午节次，保持每格饱满舒展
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

        val padX = 6f * density
        val padTop = 2f * density
        val padBottom = 6f * density
        val headerH = 29f * density
        val timeColW = (if (widthDp < 280) 30f else 36f) * density
        val gridLeft = padX + timeColW
        val gridTop = padTop + headerH
        val gridRight = wPx - padX
        val gridBottom = hPx - padBottom
        val colW = (gridRight - gridLeft) / dayCount
        val rowH = (gridBottom - gridTop) / max(1, rowCount)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = pal.gridLine
            strokeWidth = 0.75f * density
        }
        val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = pal.groupLine
            strokeWidth = 1.2f * density
        }

        // 1. 今日列 / 放假列柔和圆角背景柱
        for (col in 0 until dayCount) {
            val day = week.days[col]
            val x1 = gridLeft + col * colW + 1f * density
            val x2 = gridLeft + (col + 1) * colW - 1f * density
            if (day.date == today) {
                bgPaint.color = pal.todayColBg
                canvas.drawRoundRect(RectF(x1, padTop, x2, gridBottom), 10f * density, 10f * density, bgPaint)
            } else if (day.isHoliday) {
                bgPaint.color = pal.holidayColBg
                canvas.drawRoundRect(RectF(x1, padTop, x2, gridBottom), 10f * density, 10f * density, bgPaint)
            }
        }

        // 2. 星期与日期表头
        val headDayPaint = WidgetStyle.makePaint(pal.textPrimary, 10.2f * density, bold = false, align = Paint.Align.CENTER)
        val headDatePaint = WidgetStyle.makePaint(pal.textMuted, 8.2f * density, bold = false, align = Paint.Align.CENTER)
        for (col in 0 until dayCount) {
            val day = week.days[col]
            val cx = gridLeft + (col + 0.5f) * colW
            val isToday = day.date == today

            val topLabel = when {
                day.isHoliday -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}·休"
                day.workdayAsDayOfWeek > 0 -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}·补${ScheduleEngine.weekdayShort(day.workdayAsDayOfWeek)}"
                else -> "周${ScheduleEngine.weekdayShort(day.dayOfWeek)}"
            }
            val dateStr = "${day.date.monthValue}/${day.date.dayOfMonth}"

            if (isToday) {
                val pillW = min(colW - 4f * density, 40f * density)
                val pillRect = RectF(cx - pillW * 0.5f, padTop + 2f * density, cx + pillW * 0.5f, padTop + headerH - 3f * density)
                bgPaint.color = pal.todayPillBg
                canvas.drawRoundRect(pillRect, 8f * density, 8f * density, bgPaint)
                headDayPaint.color = pal.todayPillText
                headDayPaint.typeface = Typeface.DEFAULT_BOLD
                headDatePaint.color = WidgetStyle.withAlpha(pal.todayPillText, 0xDF)
                headDatePaint.typeface = Typeface.DEFAULT_BOLD
            } else {
                headDayPaint.color = if (day.isHoliday) Color.parseColor("#EC4899") else pal.textPrimary
                headDayPaint.typeface = Typeface.DEFAULT
                headDatePaint.color = pal.textMuted
                headDatePaint.typeface = Typeface.DEFAULT
            }
            canvas.drawText(topLabel, cx, padTop + 12.2f * density, headDayPaint)
            canvas.drawText(dateStr, cx, padTop + 22.8f * density, headDatePaint)
        }

        // 3. 左侧节次与极细水平分割线
        val periodNamePaint = WidgetStyle.makePaint(pal.textSecondary, 9.2f * density, bold = true, align = Paint.Align.CENTER)
        val periodTimePaint = WidgetStyle.makePaint(pal.textMuted, 7.6f * density, bold = false, align = Paint.Align.CENTER)
        var prevGroup = ""
        for (r in 0 until rowCount) {
            val p = visiblePeriods[r]
            val y1 = gridTop + r * rowH
            val isGroupChange = prevGroup.isNotEmpty() && prevGroup != p.group
            if (r > 0) {
                canvas.drawLine(
                    if (isGroupChange) padX else gridLeft + 2f * density,
                    y1,
                    gridRight - 2f * density,
                    y1,
                    if (isGroupChange) dividerPaint else linePaint
                )
            }
            prevGroup = p.group

            val shortName = p.name.replace("第", "").replace("节", "").replace("晚自修", "晚").take(3)
            val cx = padX + timeColW * 0.48f
            val midY = y1 + rowH * 0.5f
            if (rowH >= 24f * density) {
                canvas.drawText(shortName, cx, midY - 1.5f * density, periodNamePaint)
                canvas.drawText(p.start, cx, midY + 8.5f * density, periodTimePaint)
            } else {
                canvas.drawText(shortName, cx, midY + 3.2f * density, periodNamePaint)
            }
        }

        // 4. 课程柔和玻璃卡片
        val todaySessions = week.days.firstOrNull { it.date == today }?.sessions.orEmpty()
        val activeUid = todaySessions.firstOrNull { nowTime >= it.startTime && nowTime <= it.endTime }?.uid
        val nextUid = todaySessions.firstOrNull { nowTime < it.startTime }?.uid

        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val badgePaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val badgeTextPaint = WidgetStyle.makePaint(Color.WHITE, 6.8f * density, bold = true, align = Paint.Align.CENTER)

        var totalSessionsDrawn = 0
        for (col in 0 until dayCount) {
            val day = week.days[col]
            val isPastDay = day.date.isBefore(today)
            val x1 = gridLeft + col * colW
            val x2 = x1 + colW

            for (s in day.sessions) {
                val startRow = periodRowIndex[s.startPeriod] ?: continue
                var endRow = startRow
                for (k in 1 until s.span) {
                    val nextR = periodRowIndex[s.startPeriod + k]
                    if (nextR != null && nextR == endRow + 1) endRow = nextR
                }
                val top = gridTop + startRow * rowH + 2f * density
                val bottom = gridTop + (endRow + 1) * rowH - 2f * density
                val rect = RectF(x1 + 2.2f * density, top, x2 - 2.2f * density, bottom)
                if (rect.height() < 10f * density || rect.width() < 14f * density) continue

                val accentColor = WidgetStyle.parseSafeColor(s.color, s.className.ifBlank { s.subject })
                val isHighlight = s.uid == activeUid || s.uid == nextUid
                val isFinished = isPastDay || (day.date == today && nowTime.isAfter(s.endTime))

                WidgetStyle.drawCourseSurface(
                    canvas = canvas,
                    rect = rect,
                    accentColor = accentColor,
                    density = density,
                    pal = pal,
                    radiusDp = 7.5f,
                    highlightGlow = isHighlight,
                    dimmed = isFinished && !isHighlight
                )

                // 角标（加/调/单/双）
                if (s.badge.isNotEmpty()) {
                    badgePaint.color = when (s.badge) {
                        "加" -> Color.parseColor("#EA580C")
                        "调" -> Color.parseColor("#E11D48")
                        else -> WidgetStyle.withAlpha(accentColor, 0xDD)
                    }
                    val bw = 11.5f * density
                    val bh = 10.5f * density
                    val badgeRect = RectF(rect.right - bw - 1.5f * density, rect.top + 1.5f * density, rect.right - 1.5f * density, rect.top + 1.5f * density + bh)
                    canvas.drawRoundRect(badgeRect, 3.5f * density, 3.5f * density, badgePaint)
                    canvas.drawText(s.badge.take(1), badgeRect.centerX(), badgeRect.bottom - 2.3f * density, badgeTextPaint)
                }

                // 文字区（避开左侧色条）
                val textLeft = rect.left + 7.2f * density
                val availW = (rect.right - textLeft - 2.5f * density).coerceAtLeast(14f)
                val cardH = rect.height()

                val titleSize = min(9.4f * density, max(7.4f * density, cardH * 0.34f))
                titlePaint.textSize = titleSize
                titlePaint.typeface = Typeface.DEFAULT_BOLD
                titlePaint.color = if (isFinished && !isHighlight) pal.textSecondary else pal.textPrimary

                val rowDefaultStart = visiblePeriods[startRow].start
                val sessionStartStr = String.format("%02d:%02d", s.startTime.hour, s.startTime.minute)
                val timeDiffTag = if (sessionStartStr != rowDefaultStart) sessionStartStr else ""
                val subRaw = listOf(
                    timeDiffTag,
                    s.location.ifBlank { if (s.subject != s.displayTitle()) s.subject else "" }
                ).filter { it.isNotBlank() }.joinToString(" ")

                val titleLines = WidgetStyle.wrapTwoLines(s.displayTitle(), availW, titlePaint)
                val subSize = min(7.5f * density, titleSize * 0.82f)
                subPaint.textSize = subSize
                subPaint.typeface = Typeface.DEFAULT
                subPaint.color = if (timeDiffTag.isNotEmpty()) accentColor else pal.textSecondary

                val lineH = titleSize * 1.15f
                val subH = if (subRaw.isNotEmpty()) subSize * 1.25f else 0f
                val canShow2Title = titleLines.size > 1 && (lineH * 2 + (if (subRaw.isNotEmpty()) subH else 0f)) <= cardH - 4f * density
                val linesToDraw = if (canShow2Title) titleLines else listOf(WidgetStyle.ellipsize(s.displayTitle(), availW, titlePaint))
                val showSub = subRaw.isNotEmpty() && (lineH * linesToDraw.size + subH <= cardH - 3f * density)

                val totalTextH = lineH * linesToDraw.size + (if (showSub) subH else 0f)
                var curY = rect.centerY() - totalTextH * 0.5f + titleSize * 0.85f
                for (ln in linesToDraw) {
                    canvas.drawText(ln, textLeft, curY, titlePaint)
                    curY += lineH
                }
                if (showSub) {
                    val subEllip = WidgetStyle.ellipsize(subRaw, availW, subPaint)
                    canvas.drawText(subEllip, textLeft, curY - (lineH - subH) * 0.2f, subPaint)
                }

                totalSessionsDrawn++
            }
        }

        if (totalSessionsDrawn == 0) {
            val outOfTerm = schedule.courses.isNotEmpty() &&
                (week.weekNumber < 1 || week.weekNumber > schedule.term.totalWeeks)
            val emptyMsg = if (outOfTerm) {
                "第${week.weekNumber}周超出学期(${schedule.term.totalWeeks}周)，点「课表」调起始周"
            } else {
                "本周暂无排课，点击右上角「课表」添加"
            }
            drawEmptyHint(canvas, wPx.toFloat(), hPx.toFloat(), density, pal, emptyMsg)
        }
        return bmp
    }

    private fun drawEmptyHint(canvas: Canvas, w: Float, h: Float, density: Float, pal: WidgetPalette, text: String) {
        val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.cardBg }
        val r = RectF(w * 0.10f, h * 0.43f, w * 0.90f, h * 0.57f)
        canvas.drawRoundRect(r, 12f * density, 12f * density, pillPaint)
        val p = WidgetStyle.makePaint(pal.textSecondary, 10.5f * density, bold = false, align = Paint.Align.CENTER)
        canvas.drawText(WidgetStyle.ellipsize(text, r.width() - 16f * density, p), r.centerX(), r.centerY() + 3.8f * density, p)
    }
}
