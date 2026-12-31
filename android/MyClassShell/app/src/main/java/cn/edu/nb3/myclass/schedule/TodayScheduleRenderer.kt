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
 * 「今日课程与进度」4x2 / 4x3 / 4x4 自适应现代卡片渲染器：
 * - 顶部胶囊状态栏（正在上课 / XX分钟后上课倒计时）；
 * - 柔和玻璃质感的课程卡片，带时间轴、教室胶囊、角标及可视化课件进度条；
 * - 已结束课程柔和淡化，当前/下节课高亮描边；
 * - 当被拖窄为 2x2 时自动切换为「下节课聚焦卡」。
 */
object TodayScheduleRenderer {

    private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

    fun render(context: Context, schedule: TeacherSchedule, widthDp: Int, heightDp: Int): Bitmap {
        // 如果用户把今日课程小工具缩窄成 2x2，自动用聚焦卡片渲染，保证极度美观
        if (widthDp < 210) {
            return NextClassRenderer.renderBody(context, schedule, widthDp, heightDp, drawBg = false)
        }

        val safeW = widthDp.coerceIn(190, 620)
        val safeH = heightDp.coerceIn(82, 580)
        val density = WidgetStyle.safeRenderDensity(context, safeW, safeH)
        val wPx = (safeW * density).roundToInt()
        val hPx = (safeH * density).roundToInt()

        val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val pal = WidgetStyle.resolvePalette(context)

        val today = LocalDate.now()
        val now = LocalTime.now()
        val day = ScheduleEngine.resolveDay(schedule, today)

        val padX = 7f * density
        val padTop = 2f * density
        val padBottom = 6f * density

        val activeSession = day.sessions.firstOrNull { now >= it.startTime && now <= it.endTime }
        val nextSession = day.sessions.firstOrNull { now < it.startTime }

        // 1. 顶部状态胶囊行
        val pillH = 22f * density
        val statusColor: Int
        val statusBg: Int
        val pillBadge: String
        val statusDetail: String
        when {
            day.isHoliday && day.sessions.isEmpty() -> {
                statusColor = Color.parseColor("#EC4899")
                statusBg = WidgetStyle.withAlpha(statusColor, 0x24)
                pillBadge = "放假"
                statusDetail = "今日${day.holidayNote}，好好休息"
            }
            activeSession != null -> {
                statusColor = pal.activeGreen
                statusBg = pal.activeGreenSoft
                pillBadge = "上课中"
                statusDetail = "${activeSession.displayTitle()} · ${activeSession.periodRangeText()} ${activeSession.startTime.format(TIME_FMT)}-${activeSession.endTime.format(TIME_FMT)}"
            }
            nextSession != null -> {
                val mins = Duration.between(now, nextSession.startTime).toMinutes().coerceAtLeast(1)
                val durStr = if (mins >= 60) "${mins / 60}h${mins % 60}m后" else "${mins}分钟后"
                statusColor = pal.accent
                statusBg = pal.accentSoft
                pillBadge = durStr
                val loc = nextSession.location.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""
                statusDetail = "下节 ${nextSession.displayTitle()}（${nextSession.startTime.format(TIME_FMT)}$loc）"
            }
            day.sessions.isEmpty() -> {
                statusColor = pal.textMuted
                statusBg = pal.cardBg
                pillBadge = "空闲"
                statusDetail = "今日暂无排课"
            }
            else -> {
                statusColor = pal.activeGreen
                statusBg = pal.activeGreenSoft
                pillBadge = "已结课"
                statusDetail = "今日 ${day.sessions.size} 节课已全部完成"
            }
        }

        val badgeTextPaint = WidgetStyle.makePaint(statusColor, 9.5f * density, bold = true)
        val badgeW = badgeTextPaint.measureText(pillBadge) + 14f * density
        val badgeRect = RectF(padX, padTop, padX + badgeW, padTop + pillH)
        canvas.drawRoundRect(badgeRect, pillH * 0.5f, pillH * 0.5f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = statusBg })
        canvas.drawText(pillBadge, padX + 7f * density, badgeRect.centerY() + 3.4f * density, badgeTextPaint)

        val detailPaint = WidgetStyle.makePaint(pal.textPrimary, 10.5f * density, bold = true)
        val detailLeft = badgeRect.right + 7f * density
        val detailMaxW = (wPx - padX - detailLeft).coerceAtLeast(40f)
        canvas.drawText(WidgetStyle.ellipsize(statusDetail, detailMaxW, detailPaint), detailLeft, badgeRect.centerY() + 3.8f * density, detailPaint)

        // 2. 课程列表区域
        val listTop = badgeRect.bottom + 7f * density
        val availH = hPx - listTop - padBottom
        if (day.sessions.isEmpty()) {
            val outOfTerm = !day.isHoliday && schedule.courses.isNotEmpty() &&
                (day.weekNumber < 1 || day.weekNumber > schedule.term.totalWeeks)
            val emptyCard = RectF(padX, listTop, wPx - padX, hPx - padBottom)
            canvas.drawRoundRect(emptyCard, 12f * density, 12f * density, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.cardBg })
            val msg = when {
                day.isHoliday -> "今天已标记「${day.holidayNote}」，点击进入课表"
                outOfTerm -> "第${day.weekNumber}周已超出学期(${schedule.term.totalWeeks}周)，点击调整起始周"
                else -> "今天没有排课，点击这里设置课表或临时加课"
            }
            val ep = WidgetStyle.makePaint(pal.textSecondary, 10.5f * density, align = Paint.Align.CENTER)
            canvas.drawText(WidgetStyle.ellipsize(msg, emptyCard.width() - 16f * density, ep), emptyCard.centerX(), emptyCard.centerY() + 3.8f * density, ep)
            return bmp
        }

        val upcoming = day.sessions.filter { now <= it.endTime }
        val ordered = if (upcoming.isNotEmpty()) upcoming else day.sessions
        val gap = 6f * density
        val idealRowH = 44f * density
        val maxRows = ((availH + gap) / (38f * density + gap)).toInt().coerceIn(1, 7)
        val visible = ordered.take(maxRows)
        val rowH = min(idealRowH, (availH - gap * (visible.size - 1)) / visible.size).coerceAtLeast(32f * density)

        val timeMainPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val timeSubPaint = WidgetStyle.makePaint(pal.textMuted, 8.2f * density)
        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val tagBgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val tagTextPaint = WidgetStyle.makePaint(Color.WHITE, 8f * density, bold = true)

        var y = listTop
        for (s in visible) {
            val isNow = s.uid == activeSession?.uid
            val isNext = s.uid == nextSession?.uid
            val isFinished = now.isAfter(s.endTime)
            val accentColor = WidgetStyle.parseSafeColor(s.color, s.displayTitle())
            val rect = RectF(padX, y, wPx - padX, y + rowH)

            WidgetStyle.drawCourseSurface(
                canvas = canvas,
                rect = rect,
                accentColor = accentColor,
                density = density,
                pal = pal,
                radiusDp = 11f,
                highlightGlow = isNow || isNext,
                dimmed = isFinished && !isNow
            )

            // 时间列
            val timeX = rect.left + 11f * density
            timeMainPaint.color = if (isNow || isNext) accentColor else pal.textPrimary
            timeMainPaint.textSize = 10.8f * density
            timeMainPaint.typeface = Typeface.DEFAULT_BOLD
            canvas.drawText(s.startTime.format(TIME_FMT), timeX, rect.top + rowH * 0.43f, timeMainPaint)
            canvas.drawText(s.periodLabel.take(4), timeX, rect.top + rowH * 0.77f, timeSubPaint)

            // 细竖分隔线
            val sepX = rect.left + 50f * density
            canvas.drawLine(
                sepX,
                rect.top + 8f * density,
                sepX,
                rect.bottom - 8f * density,
                Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.gridLine; strokeWidth = 0.8f * density }
            )

            val infoX = sepX + 8f * density
            var infoRight = rect.right - 9f * density

            // 右上角状态/教室胶囊
            val rightChip = when {
                isNow -> "上课中"
                s.badge == "加" -> "加课"
                s.badge == "调" -> "调课"
                s.location.isNotBlank() -> s.location
                else -> ""
            }
            if (rightChip.isNotEmpty()) {
                val chipColor = when {
                    isNow -> pal.activeGreen
                    s.badge == "加" -> Color.parseColor("#EA580C")
                    s.badge == "调" -> Color.parseColor("#E11D48")
                    else -> accentColor
                }
                tagTextPaint.color = if (isNow || s.badge.isNotEmpty()) Color.WHITE else chipColor
                val chipW = min(72f * density, tagTextPaint.measureText(rightChip) + 10f * density)
                val chipRect = RectF(infoRight - chipW, rect.top + 5.5f * density, infoRight, rect.top + 19.5f * density)
                tagBgPaint.color = if (isNow || s.badge.isNotEmpty()) chipColor else WidgetStyle.withAlpha(chipColor, 0x22)
                canvas.drawRoundRect(chipRect, 7f * density, 7f * density, tagBgPaint)
                canvas.drawText(
                    WidgetStyle.ellipsize(rightChip, chipW - 8f * density, tagTextPaint),
                    chipRect.left + 5f * density,
                    chipRect.centerY() + 2.8f * density,
                    tagTextPaint
                )
                infoRight = chipRect.left - 6f * density
            }

            // 主标题：班级 + 学科
            val infoW = (infoRight - infoX).coerceAtLeast(40f)
            val subjSuffix = s.subject.takeIf { it.isNotBlank() && it != s.displayTitle() }?.let { " · $it" } ?: ""
            titlePaint.color = if (isFinished && !isNow) pal.textSecondary else pal.textPrimary
            titlePaint.textSize = 11f * density
            titlePaint.typeface = Typeface.DEFAULT_BOLD
            canvas.drawText(WidgetStyle.ellipsize("${s.displayTitle()}$subjSuffix", infoW, titlePaint), infoX, rect.top + rowH * 0.43f, titlePaint)

            // 第二行：上节课件进度 + 迷你进度条
            val prog = if (schedule.reminder.showLastProgress) {
                ScheduleStore.lookupClassProgress(context, s.classId, s.className)
            } else null

            val fullSubW = (rect.right - infoX - 9f * density).coerceAtLeast(40f)
            subPaint.textSize = 8.6f * density
            subPaint.typeface = Typeface.DEFAULT
            if (prog != null) {
                subPaint.color = if (isNow || isNext) pal.accent else pal.textSecondary
                val ratio = if (prog.pageCount > 0) prog.page.toFloat() / prog.pageCount.toFloat() else 0f
                val barW = if (prog.pageCount > 0 && fullSubW > 130f * density) 38f * density else 0f
                val textMaxW = if (barW > 0f) fullSubW - barW - 6f * density else fullSubW
                canvas.drawText(WidgetStyle.ellipsize("上节：${prog.formatSummary()}", textMaxW, subPaint), infoX, rect.top + rowH * 0.78f, subPaint)
                if (barW > 0f) {
                    WidgetStyle.drawProgressBar(
                        canvas,
                        rect.right - 9f * density - barW,
                        rect.top + rowH * 0.78f - 4.5f * density,
                        barW,
                        4f * density,
                        ratio,
                        accentColor,
                        pal
                    )
                }
            } else {
                subPaint.color = pal.textMuted
                val line2 = when {
                    s.note.isNotBlank() -> s.note
                    s.sourceHint.isNotBlank() -> s.sourceHint
                    else -> "${s.startTime.format(TIME_FMT)} - ${s.endTime.format(TIME_FMT)}"
                }
                canvas.drawText(WidgetStyle.ellipsize(line2, fullSubW, subPaint), infoX, rect.top + rowH * 0.78f, subPaint)
            }

            y += rowH + gap
        }
        return bmp
    }
}
