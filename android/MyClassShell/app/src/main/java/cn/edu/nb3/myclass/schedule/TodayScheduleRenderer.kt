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
import kotlin.math.roundToInt

/**
 * 渲染「今日课程与下节提醒」4x2 桌面小工具：
 * 直观显示今日日期/第几周/距下节课倒计时，以及今日每节课的班级、教室与上节课课件进度（文件名、第几页、还剩几页）。
 */
object TodayScheduleRenderer {

    private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

    fun render(context: Context, schedule: TeacherSchedule, widthDp: Int, heightDp: Int): Bitmap {
        val density = context.resources.displayMetrics.density.coerceIn(1.5f, 3.0f)
        val wPx = (widthDp.coerceIn(220, 520) * density).roundToInt()
        val hPx = (heightDp.coerceIn(110, 360) * density).roundToInt()

        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(Color.parseColor("#0F172A"))

        val today = LocalDate.now()
        val now = LocalTime.now()
        val day = ScheduleEngine.resolveDay(schedule, today)

        val pad = 10f * density
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)

        // 状态摘要行
        val activeSession = day.sessions.firstOrNull { now >= it.startTime && now <= it.endTime }
        val nextSession = day.sessions.firstOrNull { now < it.startTime }
        val statusText = when {
            day.isHoliday && day.sessions.isEmpty() -> "今日${day.holidayNote}，好好休息"
            activeSession != null -> "正在上课 · ${activeSession.displayTitle()}（${activeSession.periodRangeText()}）"
            nextSession != null -> {
                val mins = Duration.between(now, nextSession.startTime).toMinutes().coerceAtLeast(1)
                val durStr = if (mins >= 60) "${mins / 60}小时${mins % 60}分后" else "${mins}分钟后"
                "$durStr · ${nextSession.displayTitle()}（${nextSession.startTime.format(TIME_FMT)}）"
            }
            day.sessions.isEmpty() -> "今日暂无课程"
            else -> "今日 ${day.sessions.size} 节课已全部结束"
        }

        paint.color = when {
            activeSession != null -> Color.parseColor("#34D399")
            nextSession != null -> Color.parseColor("#38BDF8")
            else -> Color.parseColor("#94A3B8")
        }
        paint.textSize = 11.5f * density
        paint.typeface = Typeface.DEFAULT_BOLD
        canvas.drawText(ellipsize(statusText, wPx - pad * 2, paint), pad, pad + 11f * density, paint)

        val listTop = pad + 20f * density
        val availH = hPx - listTop - pad
        if (day.sessions.isEmpty()) {
            paint.color = Color.parseColor("#64748B")
            paint.textSize = 11f * density
            paint.typeface = Typeface.DEFAULT
            val outOfTerm = !day.isHoliday && schedule.courses.isNotEmpty() &&
                (day.weekNumber < 1 || day.weekNumber > schedule.term.totalWeeks)
            val msg = when {
                day.isHoliday -> "今天已标记为「${day.holidayNote}」，点击进入课表管理"
                outOfTerm -> "第${day.weekNumber}周已超出学期范围（共${schedule.term.totalWeeks}周），点击调整起始周"
                else -> "今天无排课，点击这里设置课表或临时加课"
            }
            canvas.drawText(ellipsize(msg, wPx - pad * 2, paint), pad, listTop + availH * 0.45f, paint)
            return bmp
        }

        // 优先展示当前及后续课程；若全部结束则展示今天最后几节
        val upcoming = day.sessions.filter { now <= it.endTime }
        val toShow = if (upcoming.isNotEmpty()) upcoming else day.sessions
        val rowH = 38f * density
        val gap = 5f * density
        val maxRows = ((availH + gap) / (rowH + gap)).toInt().coerceIn(1, 6)
        val visible = toShow.take(maxRows)

        val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val accentPaint = Paint(Paint.ANTI_ALIAS_FLAG)

        var y = listTop
        for (s in visible) {
            val isNow = s.uid == activeSession?.uid
            val isNext = s.uid == nextSession?.uid
            val rect = RectF(pad, y, wPx - pad, y + rowH)
            cardPaint.color = when {
                isNow -> Color.parseColor("#113A2F")
                isNext -> Color.parseColor("#172B4D")
                else -> Color.parseColor("#1E293B")
            }
            canvas.drawRoundRect(rect, 7f * density, 7f * density, cardPaint)

            // 左侧色条
            accentPaint.color = runCatching { Color.parseColor(s.color) }.getOrElse { Color.parseColor("#38BDF8") }
            canvas.drawRoundRect(RectF(rect.left, rect.top + 4f * density, rect.left + 3.5f * density, rect.bottom - 4f * density), 2f * density, 2f * density, accentPaint)

            // 时间列
            val timeX = rect.left + 9f * density
            paint.color = if (isNow || isNext) Color.parseColor("#F8FAFC") else Color.parseColor("#CBD5E1")
            paint.textSize = 10f * density
            paint.typeface = Typeface.DEFAULT_BOLD
            canvas.drawText(s.startTime.format(TIME_FMT), timeX, rect.top + 14.5f * density, paint)

            paint.color = Color.parseColor("#94A3B8")
            paint.textSize = 8.2f * density
            paint.typeface = Typeface.DEFAULT
            canvas.drawText(s.periodLabel.take(4), timeX, rect.top + 28f * density, paint)

            // 主信息：班级 + 教室/学科 + 角标
            val infoX = rect.left + 50f * density
            val infoW = (rect.right - infoX - 8f * density).coerceAtLeast(40f)
            val badgePrefix = when (s.badge) {
                "加" -> "[加] "
                "调" -> "[调] "
                else -> ""
            }
            val meta = listOfNotNull(
                s.subject.takeIf { it.isNotBlank() && it != s.displayTitle() },
                s.location.takeIf { it.isNotBlank() }
            ).joinToString(" · ")
            val line1 = "$badgePrefix${s.displayTitle()}${if (meta.isNotBlank()) "  $meta" else ""}"
            paint.color = Color.WHITE
            paint.textSize = 10.5f * density
            paint.typeface = Typeface.DEFAULT_BOLD
            canvas.drawText(ellipsize(line1, infoW, paint), infoX, rect.top + 15f * density, paint)

            // 第二行：上节课件进度（或备注）
            val prog = if (schedule.reminder.showLastProgress) {
                ScheduleStore.lookupClassProgress(context, s.classId, s.className)
            } else null
            val line2 = when {
                prog != null -> "上次：${prog.formatSummary()}"
                s.note.isNotBlank() -> "备注：${s.note}"
                s.sourceHint.isNotBlank() -> s.sourceHint
                else -> "${s.startTime.format(TIME_FMT)}-${s.endTime.format(TIME_FMT)}"
            }
            paint.color = if (prog != null) Color.parseColor("#7DD3FC") else Color.parseColor("#94A3B8")
            paint.textSize = 8.5f * density
            paint.typeface = Typeface.DEFAULT
            canvas.drawText(ellipsize(line2, infoW, paint), infoX, rect.top + 29.5f * density, paint)

            y += rowH + gap
        }

        return bmp
    }

    private fun ellipsize(text: String, maxWidth: Float, paint: Paint): String {
        if (paint.measureText(text) <= maxWidth) return text
        var end = text.length
        while (end > 1 && paint.measureText(text.substring(0, end) + "…") > maxWidth) {
            end--
        }
        return if (end <= 1) text.take(1) else text.substring(0, end) + "…"
    }
}
