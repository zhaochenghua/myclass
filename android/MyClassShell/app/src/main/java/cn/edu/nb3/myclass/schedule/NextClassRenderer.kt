package cn.edu.nb3.myclass.schedule

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import java.time.Duration
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 「下节课与进度」2x2 / 2x1 / 3x2 精致聚焦卡片：
 * 整张卡片由原生 Canvas 一次性高质量绘制（含圆角玻璃底、倒计时状态胶囊、大号班级名、时间教室标签、课件进度条），
 * 视觉干净利落，极度适合摆在手机首屏图标旁。
 */
object NextClassRenderer {

    private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

    fun render(context: Context, schedule: TeacherSchedule, widthDp: Int, heightDp: Int): Bitmap =
        renderBody(context, schedule, widthDp, heightDp, drawBg = true)

    fun renderBody(
        context: Context,
        schedule: TeacherSchedule,
        widthDp: Int,
        heightDp: Int,
        drawBg: Boolean
    ): Bitmap {
        val safeW = widthDp.coerceIn(115, 520)
        val safeH = heightDp.coerceIn(68, 420)
        val density = WidgetStyle.safeRenderDensity(context, safeW, safeH)
        val wPx = (safeW * density).roundToInt()
        val hPx = (safeH * density).roundToInt()

        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val pal = WidgetStyle.resolvePalette(context)

        if (drawBg) {
            WidgetStyle.drawCardBackground(canvas, wPx.toFloat(), hPx.toFloat(), density, pal, radiusDp = WidgetStyle.systemCornerRadiusDp(context))
        }

        val today = LocalDate.now()
        val now = LocalTime.now()
        val day = ScheduleEngine.resolveDay(schedule, today)
        val active = day.sessions.firstOrNull { now >= it.startTime && now <= it.endTime }
        val nextToday = day.sessions.firstOrNull { now < it.startTime }

        // 若今天已无课，向后最多找 7 天内最近一节课，方便老师提前看下一节
        var target = active ?: nextToday
        var targetDayOffset = 0
        if (target == null && schedule.courses.isNotEmpty()) {
            for (d in 1..7) {
                val future = ScheduleEngine.resolveDay(schedule, today.plusDays(d.toLong()))
                if (future.sessions.isNotEmpty()) {
                    target = future.sessions.first()
                    targetDayOffset = d
                    break
                }
            }
        }

        val pad = (if (heightDp < 100) 9f else 11f) * density
        val contentW = (wPx - pad * 2).coerceAtLeast(60f)
        val isCompactH = heightDp < 108

        // 1. 顶部状态胶囊 + 日期
        val pillH = 20f * density
        val statusColor: Int
        val statusBg: Int
        val statusText: String
        when {
            active != null -> {
                statusColor = pal.activeGreen
                statusBg = pal.activeGreenSoft
                statusText = "正在上课"
            }
            nextToday != null -> {
                val mins = Duration.between(now, nextToday.startTime).toMinutes().coerceAtLeast(1)
                statusColor = pal.accent
                statusBg = pal.accentSoft
                statusText = if (mins >= 60) "${mins / 60}小时${mins % 60}分后" else "${mins}分钟后"
            }
            target != null && targetDayOffset == 1 -> {
                statusColor = Color.parseColor("#8B5CF6")
                statusBg = WidgetStyle.withAlpha(statusColor, 0x24)
                statusText = "明天首节"
            }
            target != null -> {
                statusColor = Color.parseColor("#8B5CF6")
                statusBg = WidgetStyle.withAlpha(statusColor, 0x24)
                val fd = today.plusDays(targetDayOffset.toLong())
                statusText = "周${ScheduleEngine.weekdayShort(fd.dayOfWeek.value)}首节"
            }
            day.isHoliday -> {
                statusColor = Color.parseColor("#EC4899")
                statusBg = WidgetStyle.withAlpha(statusColor, 0x24)
                statusText = "今日放假"
            }
            else -> {
                statusColor = pal.textMuted
                statusBg = pal.cardBg
                statusText = "暂无排课"
            }
        }

        val pillTextPaint = WidgetStyle.makePaint(statusColor, 9.2f * density, bold = true)
        val pillW = min(contentW * 0.65f, pillTextPaint.measureText(statusText) + 14f * density)
        val pillRect = RectF(pad, pad, pad + pillW, pad + pillH)
        canvas.drawRoundRect(pillRect, pillH * 0.5f, pillH * 0.5f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = statusBg })
        canvas.drawText(
            WidgetStyle.ellipsize(statusText, pillW - 10f * density, pillTextPaint),
            pad + 7f * density,
            pillRect.centerY() + 3.2f * density,
            pillTextPaint
        )

        val dateStr = "${today.monthValue}/${today.dayOfMonth} 周${ScheduleEngine.weekdayShort(day.dayOfWeek)}"
        val datePaint = WidgetStyle.makePaint(pal.textMuted, 9f * density, align = Paint.Align.RIGHT)
        canvas.drawText(dateStr, wPx - pad, pillRect.centerY() + 3.2f * density, datePaint)

        // 无课兜底态
        if (target == null) {
            val outOfTerm = schedule.courses.isNotEmpty() &&
                (day.weekNumber < 1 || day.weekNumber > schedule.term.totalWeeks)
            val mainMsg = when {
                day.isHoliday -> day.holidayNote
                outOfTerm -> "已超学期周数"
                else -> "近期无课程"
            }
            val subMsg = if (outOfTerm) "点击调整开学起始周" else "点击进入课表管理"
            val mp = WidgetStyle.makePaint(pal.textPrimary, 15f * density, bold = true)
            val sp = WidgetStyle.makePaint(pal.textSecondary, 10f * density)
            canvas.drawText(WidgetStyle.ellipsize(mainMsg, contentW, mp), pad, hPx * 0.56f, mp)
            canvas.drawText(WidgetStyle.ellipsize(subMsg, contentW, sp), pad, hPx * 0.56f + 18f * density, sp)
            return bmp
        }

        val accentColor = WidgetStyle.parseSafeColor(target.color, target.displayTitle())

        // 2. 中部核心课程信息（色条 + 大号班级名 + 时间与教室）
        val heroTop = pillRect.bottom + (if (isCompactH) 7f else 11f) * density
        val titleSize = (if (isCompactH) 14.5f else 17.5f) * density
        val titlePaint = WidgetStyle.makePaint(pal.textPrimary, titleSize, bold = true)
        val barW = 3.5f * density
        val textX = pad + barW + 7f * density
        val heroTextW = (wPx - pad - textX).coerceAtLeast(48f)

        val titleLines = if (isCompactH) {
            listOf(WidgetStyle.ellipsize(target.displayTitle(), heroTextW, titlePaint))
        } else {
            WidgetStyle.wrapTwoLines(target.displayTitle(), heroTextW, titlePaint)
        }
        val titleLineH = titleSize * 1.18f
        val timeRoomStr = listOf(
            "${target.startTime.format(TIME_FMT)}-${target.endTime.format(TIME_FMT)}",
            target.periodLabel,
            target.location
        ).filter { it.isNotBlank() }.joinToString(" · ")
        val metaPaint = WidgetStyle.makePaint(pal.textSecondary, (if (isCompactH) 9.5f else 10.2f) * density)
        val heroBlockH = titleLineH * titleLines.size + 14f * density

        // 左侧圆角强调色条
        canvas.drawRoundRect(
            RectF(pad, heroTop + 2f * density, pad + barW, heroTop + heroBlockH - 2f * density),
            barW * 0.5f,
            barW * 0.5f,
            Paint(Paint.ANTI_ALIAS_FLAG).apply { color = accentColor }
        )

        var curY = heroTop + titleSize * 0.92f
        for (ln in titleLines) {
            canvas.drawText(ln, textX, curY, titlePaint)
            curY += titleLineH
        }
        canvas.drawText(WidgetStyle.ellipsize(timeRoomStr, heroTextW, metaPaint), textX, curY + 2f * density, metaPaint)

        // 3. 底部课件进度条卡片（空间足够时展示）
        val footerTop = heroTop + heroBlockH + 8f * density
        val footerAvail = hPx - pad - footerTop
        if (footerAvail >= 24f * density) {
            val prog = if (schedule.reminder.showLastProgress) {
                ScheduleStore.lookupClassProgress(context, target.classId, target.className)
            } else null

            val footRect = RectF(pad, hPx - pad - min(footerAvail, 38f * density), wPx - pad, hPx - pad)
            canvas.drawRoundRect(footRect, 10f * density, 10f * density, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.cardBg })

            val fPadX = 8f * density
            val fTextW = (footRect.width() - fPadX * 2).coerceAtLeast(40f)
            val fp = WidgetStyle.makePaint(pal.textSecondary, 8.8f * density, bold = false)

            if (prog != null) {
                val label = if (prog.pageCount > 0 && prog.remaining != null) {
                    val remTxt = if (prog.remaining == 0) "已讲完" else "余${prog.remaining}页"
                    "${prog.title.ifBlank { prog.fileName }} · ${prog.page}/${prog.pageCount} ($remTxt)"
                } else {
                    "上节：${prog.formatSummary()}"
                }
                fp.color = pal.textPrimary
                canvas.drawText(WidgetStyle.ellipsize(label, fTextW, fp), footRect.left + fPadX, footRect.top + 13.5f * density, fp)
                if (prog.pageCount > 0 && footRect.height() >= 26f * density) {
                    val ratio = prog.page.toFloat() / prog.pageCount.toFloat()
                    WidgetStyle.drawProgressBar(
                        canvas,
                        footRect.left + fPadX,
                        footRect.bottom - 9f * density,
                        fTextW,
                        4.2f * density,
                        ratio,
                        accentColor,
                        pal
                    )
                }
            } else {
                val fallback = target.note.ifBlank {
                    val remCount = day.sessions.count { now <= it.endTime }
                    if (targetDayOffset == 0 && remCount > 0) "今日剩余 $remCount 节课 · 点击查看课表" else "暂无上节课件记录"
                }
                canvas.drawText(WidgetStyle.ellipsize(fallback, fTextW, fp), footRect.left + fPadX, footRect.centerY() + 3.2f * density, fp)
            }
        }
        return bmp
    }
}
