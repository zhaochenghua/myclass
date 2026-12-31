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
 * 按星期横向分列，每列只按时间顺序紧凑堆叠当天真实有课的精致小卡片（不占空白节次空间），
 * 让老师只用桌面 2 行高度就能一眼总览全周课程安排与今日高亮！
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
        val density = context.resources.displayMetrics.density.coerceIn(2.0f, 3.25f)
        val wPx = (widthDp.coerceIn(200, 620) * density).roundToInt()
        val hPx = (heightDp.coerceIn(88, 320) * density).roundToInt()

        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val pal = WidgetStyle.resolvePalette(context)

        val today = LocalDate.now()
        val nowTime = LocalTime.now()
        val week = ScheduleEngine.resolveWeek(schedule, weekOffset, today)
        val dayCount = week.visibleDayCount.coerceIn(5, 7)

        val padX = 7f * density
        val padTop = 2f * density
        val padBottom = 6f * density
        val headerH = 22f * density
        val colGap = 4f * density
        val colW = (wPx - padX * 2 - colGap * (dayCount - 1)) / dayCount
        val bodyTop = padTop + headerH + 3f * density
        val bodyBottom = hPx - padBottom
        val bodyH = (bodyBottom - bodyTop).coerceAtLeast(36f * density)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val dayHeadPaint = WidgetStyle.makePaint(pal.textPrimary, 9.6f * density, align = Paint.Align.CENTER)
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

            // 列柔和底板
            bgPaint.color = when {
                isToday -> pal.todayColBg
                day.isHoliday -> pal.holidayColBg
                else -> WidgetStyle.withAlpha(pal.cardBg, if (pal.isLight) 0x70 else 0x55)
            }
            canvas.drawRoundRect(RectF(x1, padTop, x2, bodyBottom), 10f * density, 10f * density, bgPaint)

            // 顶部星期胶囊
            val dayLabel = when {
                day.isHoliday -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}休"
                day.workdayAsDayOfWeek > 0 -> "${ScheduleEngine.weekdayShort(day.dayOfWeek)}补"
                else -> "周${ScheduleEngine.weekdayShort(day.dayOfWeek)} ${day.date.dayOfMonth}"
            }
            if (isToday) {
                bgPaint.color = pal.todayPillBg
                canvas.drawRoundRect(
                    RectF(x1 + 3f * density, padTop + 2f * density, x2 - 3f * density, padTop + headerH - 1f * density),
                    8f * density,
                    8f * density,
                    bgPaint
                )
                dayHeadPaint.color = pal.todayPillText
                dayHeadPaint.typeface = Typeface.DEFAULT_BOLD
            } else {
                dayHeadPaint.color = if (day.isHoliday) Color.parseColor("#EC4899") else pal.textSecondary
                dayHeadPaint.typeface = Typeface.DEFAULT
            }
            canvas.drawText(WidgetStyle.ellipsize(dayLabel, colW - 6f * density, dayHeadPaint), cx, padTop + 14.5f * density, dayHeadPaint)

            // 当天课程紧凑卡片堆叠
            val sessions = day.sessions
            if (sessions.isEmpty()) {
                val emptyPaint = WidgetStyle.makePaint(pal.textMuted, 8.5f * density, align = Paint.Align.CENTER)
                val emptyTxt = if (day.isHoliday) "休" else "—"
                canvas.drawText(emptyTxt, cx, bodyTop + bodyH * 0.5f + 3f * density, emptyPaint)
                continue
            }

            val cardGap = 3f * density
            val maxItems = ((bodyH + cardGap) / (21f * density + cardGap)).toInt().coerceIn(1, 5)
            val hasOverflow = sessions.size > maxItems
            val visibleCount = if (hasOverflow) (maxItems - 1).coerceAtLeast(1) else sessions.size
            val overflowReserve = if (hasOverflow) 13f * density else 0f
            val cardH = min(
                32f * density,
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
                val r = RectF(x1 + 3f * density, y, x2 - 3f * density, y + cardH)

                WidgetStyle.drawCourseSurface(
                    canvas = canvas,
                    rect = r,
                    accentColor = accent,
                    density = density,
                    pal = pal,
                    radiusDp = 6.5f,
                    highlightGlow = isHighlight,
                    dimmed = isFinished && !isHighlight
                )

                val tx = r.left + 6.5f * density
                val tw = (r.right - tx - 2.5f * density).coerceAtLeast(12f)
                titlePaint.textSize = min(8.8f * density, cardH * 0.42f)
                titlePaint.typeface = Typeface.DEFAULT_BOLD
                titlePaint.color = if (isFinished && !isHighlight) pal.textSecondary else pal.textPrimary

                if (cardH >= 24f * density) {
                    canvas.drawText(WidgetStyle.ellipsize(s.displayTitle(), tw, titlePaint), tx, r.top + cardH * 0.46f, titlePaint)
                    timePaint.textSize = 7.3f * density
                    timePaint.color = if (isHighlight) accent else pal.textMuted
                    val sub = "${s.startTime.format(TIME_FMT)} ${s.location}".trim()
                    canvas.drawText(WidgetStyle.ellipsize(sub, tw, timePaint), tx, r.top + cardH * 0.84f, timePaint)
                } else {
                    canvas.drawText(WidgetStyle.ellipsize(s.displayTitle(), tw, titlePaint), tx, r.centerY() + titlePaint.textSize * 0.36f, titlePaint)
                }

                y += cardH + cardGap
                totalDrawn++
            }

            if (hasOverflow) {
                val morePaint = WidgetStyle.makePaint(pal.accent, 7.6f * density, bold = true, align = Paint.Align.CENTER)
                canvas.drawText("+${sessions.size - visibleCount}节", cx, bodyBottom - 2.5f * density, morePaint)
            }
        }

        if (totalDrawn == 0 && schedule.courses.isNotEmpty() && (week.weekNumber < 1 || week.weekNumber > schedule.term.totalWeeks)) {
            val pill = RectF(wPx * 0.12f, hPx * 0.42f, wPx * 0.88f, hPx * 0.64f)
            canvas.drawRoundRect(pill, 10f * density, 10f * density, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.cardBg })
            val p = WidgetStyle.makePaint(pal.accent, 9.8f * density, bold = true, align = Paint.Align.CENTER)
            canvas.drawText(
                WidgetStyle.ellipsize("第${week.weekNumber}周超出学期(${schedule.term.totalWeeks}周)，点击调起始周", pill.width() - 12f * density, p),
                pill.centerX(),
                pill.centerY() + 3.5f * density,
                p
            )
        }
        return bmp
    }
}
