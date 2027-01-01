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
import java.time.format.DateTimeFormatter
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 「紧凑周课表」4x2 / 3x2 / 5x2 渲染器：
 * 充分利用卡片宽度，智能按「高二/2804」「高三/通选1」语义断行完整展示班级名与上课时间，零浪费边距！
 */
object CompactWeekRenderer {

    private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

    fun render(
        context: Context,
        schedule: TeacherSchedule,
        weekOffset: Int,
        widthDp: Int,
        heightDp: Int
    ): Bitmap {
        val safeW = widthDp.coerceIn(180, 620)
        val safeH = heightDp.coerceIn(82, 340)
        val density = WidgetStyle.safeRenderDensity(context, safeW, safeH, maxPixels = 540_000)
        val wPx = (safeW * density).roundToInt()
        val hPx = (safeH * density).roundToInt()

        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val pal = WidgetStyle.resolvePalette(context)

        val today = LocalDate.now()
        val nowTime = LocalTime.now()
        val week = ScheduleEngine.resolveWeek(schedule, weekOffset, today)
        val dayCount = week.visibleDayCount.coerceIn(5, 7)

        val padX = 4f * density
        val padTop = 1f * density
        val padBottom = 4f * density
        val headerH = 20f * density
        val colGap = 2.5f * density
        val colW = (wPx - padX * 2 - colGap * (dayCount - 1)) / dayCount
        val bodyTop = padTop + headerH + 2f * density
        val bodyBottom = hPx - padBottom
        val bodyH = (bodyBottom - bodyTop).coerceAtLeast(36f * density)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val dayHeadPaint = WidgetStyle.makePaint(pal.textPrimary, (if (dayCount >= 7) 8.8f else 9.6f) * density, align = Paint.Align.CENTER)
        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val timePaint = Paint(Paint.ANTI_ALIAS_FLAG)

        var totalDrawn = 0
        for (col in 0 until dayCount) {
            val day = week.days[col]
            val isToday = day.date == today
            val isPastDay = day.date.isBefore(today)
            val x1 = padX + col * (colW + colGap)
            val x2 = x1 + colW
            val cx = (x1 + x2) * 0.5f

            bgPaint.color = when {
                isToday -> pal.todayColBg
                day.isHoliday -> pal.holidayColBg
                else -> WidgetStyle.withAlpha(pal.cardBg, if (pal.isLight) 0x70 else 0x55)
            }
            canvas.drawRoundRect(RectF(x1, padTop, x2, bodyBottom), 8.5f * density, 8.5f * density, bgPaint)

            val dayLabel = when {
                day.isHoliday -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}休"
                day.workdayAsDayOfWeek > 0 -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}补${ScheduleEngine.weekdayShort(day.workdayAsDayOfWeek)}"
                dayCount >= 7 -> "周${ScheduleEngine.weekdayShort(day.dayOfWeek)}"
                else -> "周${ScheduleEngine.weekdayShort(day.dayOfWeek)} ${day.date.dayOfMonth}"
            }
            if (isToday) {
                bgPaint.color = pal.todayPillBg
                canvas.drawRoundRect(
                    RectF(x1 + 2f * density, padTop + 1.5f * density, x2 - 2f * density, padTop + headerH - 1f * density),
                    7f * density,
                    7f * density,
                    bgPaint
                )
                dayHeadPaint.color = pal.todayPillText
                dayHeadPaint.typeface = Typeface.DEFAULT_BOLD
            } else {
                dayHeadPaint.color = if (day.isHoliday) Color.parseColor("#EC4899") else pal.textSecondary
                dayHeadPaint.typeface = Typeface.DEFAULT
            }
            canvas.drawText(WidgetStyle.ellipsize(dayLabel, colW - 4f * density, dayHeadPaint), cx, padTop + 13.5f * density, dayHeadPaint)

            val sessions = day.sessions
            if (sessions.isEmpty()) {
                val emptyPaint = WidgetStyle.makePaint(pal.textMuted, 8.5f * density, align = Paint.Align.CENTER)
                val emptyTxt = if (day.isHoliday) "休" else "—"
                canvas.drawText(emptyTxt, cx, bodyTop + bodyH * 0.5f + 3f * density, emptyPaint)
                continue
            }

            val cardGap = 2.5f * density
            val maxItems = ((bodyH + cardGap) / (22f * density + cardGap)).toInt().coerceIn(1, 5)
            val hasOverflow = sessions.size > maxItems
            val visibleCount = if (hasOverflow) (maxItems - 1).coerceAtLeast(1) else sessions.size
            val overflowReserve = if (hasOverflow) 12f * density else 0f
            val cardH = min(
                36f * density,
                ((bodyH - overflowReserve - cardGap * (visibleCount - 1)) / visibleCount)
            ).coerceAtLeast(18f * density)

            val activeUid = if (isToday) sessions.firstOrNull { nowTime >= it.startTime && nowTime <= it.endTime }?.uid else null
            val nextUid = if (isToday) sessions.firstOrNull { nowTime < it.startTime }?.uid else null

            var y = bodyTop + 1f * density
            for (i in 0 until visibleCount) {
                val s = sessions[i]
                val accent = WidgetStyle.parseSafeColor(s.color, s.displayTitle())
                val isHighlight = s.uid == activeUid || s.uid == nextUid
                val isFinished = isPastDay || (isToday && nowTime.isAfter(s.endTime))
                val r = RectF(x1 + 2f * density, y, x2 - 2f * density, y + cardH)

                WidgetStyle.drawCourseSurface(
                    canvas = canvas,
                    rect = r,
                    accentColor = accent,
                    density = density,
                    pal = pal,
                    radiusDp = 6f,
                    highlightGlow = isHighlight,
                    dimmed = isFinished && !isHighlight,
                    slimBar = true
                )

                val tx = r.left + 4.8f * density
                val tw = (r.right - tx - 1.8f * density).coerceAtLeast(14f)
                val timeSize = 6.8f * density
                val showTime = cardH >= 24f * density
                val maxTitleH = (cardH - 2.5f * density - (if (showTime) timeSize * 1.25f else 0f)).coerceAtLeast(8f * density)

                titlePaint.typeface = Typeface.DEFAULT_BOLD
                titlePaint.color = if (isFinished && !isHighlight) pal.textSecondary else pal.textPrimary
                val (usedSz, lines) = WidgetStyle.fitClassNameLines(
                    text = s.displayTitle(),
                    maxWidth = tw,
                    maxHeight = maxTitleH,
                    preferredPx = min(9.2f * density, cardH * 0.38f),
                    minPx = 6.6f * density,
                    paint = titlePaint
                )

                val lineH = usedSz * 1.12f
                val canShowTime = showTime && (lineH * lines.size + timeSize * 1.2f <= cardH - 2f * density)
                val totalH = lineH * lines.size + (if (canShowTime) timeSize * 1.15f else 0f)
                var cy = r.centerY() - totalH * 0.5f + usedSz * 0.85f
                titlePaint.textSize = usedSz
                for (ln in lines) {
                    canvas.drawText(ln, tx, cy, titlePaint)
                    cy += lineH
                }
                if (canShowTime) {
                    timePaint.textSize = timeSize
                    timePaint.color = if (isHighlight) accent else pal.textMuted
                    val sub = "${s.startTime.format(TIME_FMT)} ${s.location}".trim()
                    canvas.drawText(WidgetStyle.ellipsize(sub, tw, timePaint), tx, cy - (lineH - timeSize * 1.1f) * 0.25f, timePaint)
                }

                y += cardH + cardGap
                totalDrawn++
            }

            if (hasOverflow) {
                val morePaint = WidgetStyle.makePaint(pal.accent, 7.4f * density, bold = true, align = Paint.Align.CENTER)
                canvas.drawText("+${sessions.size - visibleCount}节", cx, bodyBottom - 2f * density, morePaint)
            }
        }

        if (totalDrawn == 0 && schedule.courses.isNotEmpty() && (week.weekNumber < 1 || week.weekNumber > schedule.term.totalWeeks)) {
            val pill = RectF(wPx * 0.08f, hPx * 0.42f, wPx * 0.92f, hPx * 0.64f)
            canvas.drawRoundRect(pill, 10f * density, 10f * density, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.cardBg })
            val p = WidgetStyle.makePaint(pal.accent, 9.6f * density, bold = true, align = Paint.Align.CENTER)
            canvas.drawText(
                WidgetStyle.ellipsize("第${week.weekNumber}周超出学期(${schedule.term.totalWeeks}周)，点击调起始周", pill.width() - 12f * density, p),
                pill.centerX(),
                pill.centerY() + 3.4f * density,
                p
            )
        }
        return bmp
    }
}
