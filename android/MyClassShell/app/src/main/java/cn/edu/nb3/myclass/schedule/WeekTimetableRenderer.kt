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
 * - 满宽排布（窄左侧时间列 26dp + 极简边距），彻底消除左右空白浪费；
 * - 智能隐藏空早自修（如无课的「作业收整」）与无课尾行（如「时段2」/晚自修），大幅增加每格高度；
 * - 优先完整露出「班级名称」（自动按 高二/2804、高三/通选1 语义断行并自适应字号，绝不截断成“高二…”或被“通用…”挤掉）；
 * - 仅在空间富余或存在错峰异时/教室号时显示次要信息。
 */
object WeekTimetableRenderer {

    private val OPTIONAL_SLOT_RE = Regex("作业|收整|时段|早读|自修|辅导|答疑|预备")

    fun render(
        context: Context,
        schedule: TeacherSchedule,
        weekOffset: Int,
        widthDp: Int,
        heightDp: Int
    ): Bitmap {
        val safeW = widthDp.coerceIn(180, 620)
        val safeH = heightDp.coerceIn(120, 680)
        val density = WidgetStyle.safeRenderDensity(context, safeW, safeH, maxPixels = 540_000)
        val wPx = (safeW * density).roundToInt()
        val hPx = (safeH * density).roundToInt()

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

        // 统计本周真正被课程占用的节次，智能裁掉空白早自修（如作业收整）、空时段2与空晚自修
        val usedIndices = week.days.take(dayCount)
            .flatMap { d -> d.sessions.flatMap { s -> s.startPeriod until (s.startPeriod + s.span) } }
            .toSet()
        val usedMaxPeriod = usedIndices.maxOrNull() ?: 0

        val visiblePeriods = periods.filter { p ->
            when {
                p.index in usedIndices -> true
                p.group == "morning_study" -> false
                p.group == "evening" -> p.index <= usedMaxPeriod
                OPTIONAL_SLOT_RE.containsMatchIn(p.name) -> false
                else -> true
            }
        }.ifEmpty { periods }

        val periodRowIndex = visiblePeriods.withIndex().associate { (row, p) -> p.index to row }
        val rowCount = visiblePeriods.size

        // 充分利用整张卡片宽度：极窄外边距 + 紧凑时间列
        val padX = 3f * density
        val padTop = 1f * density
        val padBottom = 4f * density
        val headerH = 26f * density
        val timeColW = (if (dayCount >= 7) 25f else 28f) * density
        val gridLeft = padX + timeColW
        val gridTop = padTop + headerH
        val gridRight = wPx - padX
        val gridBottom = hPx - padBottom
        val colW = (gridRight - gridLeft) / dayCount
        val rowH = (gridBottom - gridTop) / max(1, rowCount)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = pal.gridLine
            strokeWidth = 0.7f * density
        }
        val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = pal.groupLine
            strokeWidth = 1.15f * density
        }

        // 1. 今日列 / 放假列柔和圆角背景柱
        for (col in 0 until dayCount) {
            val day = week.days[col]
            val x1 = gridLeft + col * colW + 0.8f * density
            val x2 = gridLeft + (col + 1) * colW - 0.8f * density
            if (day.date == today) {
                bgPaint.color = pal.todayColBg
                canvas.drawRoundRect(RectF(x1, padTop, x2, gridBottom), 9f * density, 9f * density, bgPaint)
            } else if (day.isHoliday) {
                bgPaint.color = pal.holidayColBg
                canvas.drawRoundRect(RectF(x1, padTop, x2, gridBottom), 9f * density, 9f * density, bgPaint)
            }
        }

        // 2. 星期与日期表头
        val headDayPaint = WidgetStyle.makePaint(pal.textPrimary, (if (dayCount >= 7) 9.6f else 10.4f) * density, align = Paint.Align.CENTER)
        val headDatePaint = WidgetStyle.makePaint(pal.textMuted, 7.8f * density, align = Paint.Align.CENTER)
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
                val pillW = min(colW - 2f * density, 38f * density)
                val pillRect = RectF(cx - pillW * 0.5f, padTop + 1f * density, cx + pillW * 0.5f, padTop + headerH - 2f * density)
                bgPaint.color = pal.todayPillBg
                canvas.drawRoundRect(pillRect, 7.5f * density, 7.5f * density, bgPaint)
                headDayPaint.color = pal.todayPillText
                headDayPaint.typeface = Typeface.DEFAULT_BOLD
                headDatePaint.color = WidgetStyle.withAlpha(pal.todayPillText, 0xE6)
                headDatePaint.typeface = Typeface.DEFAULT_BOLD
            } else {
                headDayPaint.color = if (day.isHoliday) Color.parseColor("#EC4899") else pal.textPrimary
                headDayPaint.typeface = Typeface.DEFAULT
                headDatePaint.color = pal.textMuted
                headDatePaint.typeface = Typeface.DEFAULT
            }
            canvas.drawText(WidgetStyle.ellipsize(topLabel, colW - 2f * density, headDayPaint), cx, padTop + 11f * density, headDayPaint)
            canvas.drawText(dateStr, cx, padTop + 20.8f * density, headDatePaint)
        }

        // 3. 左侧紧凑节次与极细水平分割线
        val periodNamePaint = WidgetStyle.makePaint(pal.textSecondary, 8.8f * density, bold = true, align = Paint.Align.CENTER)
        val periodTimePaint = WidgetStyle.makePaint(pal.textMuted, 6.8f * density, align = Paint.Align.CENTER)
        var prevGroup = ""
        for (r in 0 until rowCount) {
            val p = visiblePeriods[r]
            val y1 = gridTop + r * rowH
            val isGroupChange = prevGroup.isNotEmpty() && prevGroup != p.group
            if (r > 0) {
                canvas.drawLine(
                    if (isGroupChange) padX else gridLeft + 1f * density,
                    y1,
                    gridRight - 1f * density,
                    y1,
                    if (isGroupChange) dividerPaint else linePaint
                )
            }
            prevGroup = p.group

            val shortName = formatShortPeriodName(p.name)
            val cx = padX + timeColW * 0.48f
            val midY = y1 + rowH * 0.5f
            if (rowH >= 22f * density) {
                canvas.drawText(shortName, cx, midY - 1.2f * density, periodNamePaint)
                canvas.drawText(p.start, cx, midY + 7.4f * density, periodTimePaint)
            } else {
                canvas.drawText(shortName, cx, midY + 3f * density, periodNamePaint)
            }
        }

        // 4. 课程柔和玻璃卡片（优先完整露出关键信息：班级名 + 错峰时间/教室）
        val todaySessions = week.days.firstOrNull { it.date == today }?.sessions.orEmpty()
        val activeUid = todaySessions.firstOrNull { nowTime >= it.startTime && nowTime <= it.endTime }?.uid
        val nextUid = todaySessions.firstOrNull { nowTime < it.startTime }?.uid

        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val badgePaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val badgeTextPaint = WidgetStyle.makePaint(Color.WHITE, 6.5f * density, bold = true, align = Paint.Align.CENTER)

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
                val top = gridTop + startRow * rowH + 1.5f * density
                val bottom = gridTop + (endRow + 1) * rowH - 1.5f * density
                val rect = RectF(x1 + 1.2f * density, top, x2 - 1.2f * density, bottom)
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
                    radiusDp = 6.5f,
                    highlightGlow = isHighlight,
                    dimmed = isFinished && !isHighlight,
                    slimBar = true
                )

                // 角标（加/调/单/双）
                if (s.badge.isNotEmpty()) {
                    badgePaint.color = when (s.badge) {
                        "加" -> Color.parseColor("#EA580C")
                        "调" -> Color.parseColor("#E11D48")
                        else -> WidgetStyle.withAlpha(accentColor, 0xDD)
                    }
                    val bw = 10.5f * density
                    val bh = 9.5f * density
                    val badgeRect = RectF(rect.right - bw - 1f * density, rect.top + 1f * density, rect.right - 1f * density, rect.top + 1f * density + bh)
                    canvas.drawRoundRect(badgeRect, 3f * density, 3f * density, badgePaint)
                    canvas.drawText(s.badge.take(1), badgeRect.centerX(), badgeRect.bottom - 2f * density, badgeTextPaint)
                }

                // 文字区：紧贴 slimBar 右侧，最大化可用宽度！
                val textLeft = rect.left + 4.8f * density
                val availW = (rect.right - textLeft - 1.8f * density).coerceAtLeast(14f)
                val cardH = rect.height()

                // 次要信息只放高价值字段：错峰/周末精确时间 或 教室号（绝不拿重复的学科名挤掉班级名！）
                val rowDefaultStart = visiblePeriods[startRow].start
                val sessionStartStr = String.format("%02d:%02d", s.startTime.hour, s.startTime.minute)
                val timeDiffTag = if (sessionStartStr != rowDefaultStart) sessionStartStr else ""
                val highValueSub = listOf(timeDiffTag, s.location)
                    .filter { it.isNotBlank() }
                    .joinToString(" ")
                val subTextRaw = when {
                    highValueSub.isNotBlank() -> highValueSub
                    s.span >= 2 && s.subject.isNotBlank() && s.subject != s.displayTitle() -> s.subject
                    else -> ""
                }

                val subSize = 7.0f * density
                val subReserveH = if (subTextRaw.isNotEmpty() && cardH >= 24f * density) subSize * 1.3f else 0f
                val maxTitleH = (cardH - 3f * density - subReserveH).coerceAtLeast(8f * density)

                titlePaint.typeface = Typeface.DEFAULT_BOLD
                titlePaint.color = if (isFinished && !isHighlight) pal.textSecondary else pal.textPrimary
                val preferredPx = min(10.0f * density, max(8.2f * density, cardH * 0.38f))
                val minPx = 6.8f * density

                val (usedTitlePx, titleLines) = WidgetStyle.fitClassNameLines(
                    text = s.displayTitle(),
                    maxWidth = availW,
                    maxHeight = maxTitleH,
                    preferredPx = preferredPx,
                    minPx = minPx,
                    paint = titlePaint
                )

                val lineH = usedTitlePx * 1.14f
                val showSub = subTextRaw.isNotEmpty() && (lineH * titleLines.size + subSize * 1.25f <= cardH - 2.5f * density)
                val totalTextH = lineH * titleLines.size + (if (showSub) subSize * 1.2f else 0f)
                var curY = rect.centerY() - totalTextH * 0.5f + usedTitlePx * 0.85f

                titlePaint.textSize = usedTitlePx
                for (ln in titleLines) {
                    canvas.drawText(ln, textLeft, curY, titlePaint)
                    curY += lineH
                }
                if (showSub) {
                    subPaint.textSize = subSize
                    subPaint.typeface = if (timeDiffTag.isNotEmpty()) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    subPaint.color = if (timeDiffTag.isNotEmpty()) accentColor else pal.textSecondary
                    canvas.drawText(WidgetStyle.ellipsize(subTextRaw, availW, subPaint), textLeft, curY - (lineH - subSize * 1.15f) * 0.25f, subPaint)
                }

                totalSessionsDrawn++
            }
        }

        // 5. 当前时间水平进度线（仅本周且处于作息时间段前后 60 分钟内显示，随时间推移自动下移）
        val todayColIdx = week.days.take(dayCount).indexOfFirst { it.date == today }
        if (todayColIdx >= 0 && visiblePeriods.isNotEmpty()) {
            drawCurrentTimeLine(
                canvas = canvas,
                visiblePeriods = visiblePeriods,
                nowTime = nowTime,
                padX = padX,
                gridLeft = gridLeft,
                gridRight = gridRight,
                gridTop = gridTop,
                rowH = rowH,
                todayColLeft = gridLeft + todayColIdx * colW,
                todayColRight = gridLeft + (todayColIdx + 1) * colW,
                density = density
            )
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

    private fun drawCurrentTimeLine(
        canvas: Canvas,
        visiblePeriods: List<PeriodSlot>,
        nowTime: LocalTime,
        padX: Float,
        gridLeft: Float,
        gridRight: Float,
        gridTop: Float,
        rowH: Float,
        todayColLeft: Float,
        todayColRight: Float,
        density: Float
    ) {
        val slots = visiblePeriods.mapIndexedNotNull { idx, p ->
            val st = ScheduleEngine.parseTime(p.start) ?: return@mapIndexedNotNull null
            val et = ScheduleEngine.parseTime(p.end) ?: return@mapIndexedNotNull null
            Triple(idx, st.hour * 60f + st.minute, et.hour * 60f + et.minute)
        }
        if (slots.isEmpty()) return

        val nowMin = nowTime.hour * 60f + nowTime.minute + nowTime.second / 60f
        val first = slots.first()
        val last = slots.last()
        var y: Float? = null

        when {
            nowMin < first.second -> if (first.second - nowMin <= 60f) y = gridTop + 1f * density
            nowMin > last.third -> if (nowMin - last.third <= 60f) y = gridTop + visiblePeriods.size * rowH - 1f * density
            else -> {
                for (i in slots.indices) {
                    val (r, st, et) = slots[i]
                    if (nowMin >= st && nowMin <= et) {
                        val frac = ((nowMin - st) / max(1f, et - st)).coerceIn(0f, 1f)
                        y = gridTop + (r + frac) * rowH
                        break
                    }
                    if (i + 1 < slots.size) {
                        val next = slots[i + 1]
                        if (nowMin > et && nowMin < next.second) {
                            y = gridTop + (r + 1) * rowH
                            break
                        }
                    }
                }
            }
        }
        val lineY = y ?: return
        val rose = Color.parseColor("#F43F5E")

        // 整行半透明红线 + 今日列高亮红线
        val baseLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = WidgetStyle.withAlpha(rose, 0xB8)
            strokeWidth = 1.35f * density
        }
        canvas.drawLine(gridLeft, lineY, gridRight, lineY, baseLinePaint)

        val todayLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = rose
            strokeWidth = 2.0f * density
        }
        canvas.drawLine(todayColLeft, lineY, todayColRight, lineY, todayLinePaint)

        // 今日列左侧发光圆点
        val dotR = 3.0f * density
        canvas.drawCircle(todayColLeft, lineY, dotR + 0.9f * density, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE })
        canvas.drawCircle(todayColLeft, lineY, dotR, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = rose })

        // 左侧时间轴紧凑时间胶囊（如 13:26）
        val timeLabel = String.format("%02d:%02d", nowTime.hour, nowTime.minute)
        val badgeH = 11.5f * density
        val badgeW = (gridLeft - padX - 2f * density).coerceAtLeast(22f * density)
        val badgeTop = (lineY - badgeH * 0.5f).coerceIn(gridTop - 4f * density, gridTop + visiblePeriods.size * rowH - badgeH)
        val badgeRect = RectF(padX, badgeTop, padX + badgeW, badgeTop + badgeH)
        canvas.drawRoundRect(badgeRect, badgeH * 0.5f, badgeH * 0.5f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = rose })
        val tp = WidgetStyle.makePaint(Color.WHITE, 6.8f * density, bold = true, align = Paint.Align.CENTER)
        canvas.drawText(timeLabel, badgeRect.centerX(), badgeRect.centerY() + 2.4f * density, tp)
    }

    private fun formatShortPeriodName(name: String): String {
        val clean = name.trim()
        return when {
            clean.startsWith("时段") -> "时${clean.removePrefix("时段").take(2)}"
            clean.contains("早自修") -> "早"
            clean.contains("晚自修") -> "晚${clean.replace(Regex("[^0-9一二三]"), "").take(2)}"
            else -> clean.replace("第", "").replace("节", "").take(3)
        }
    }

    private fun drawEmptyHint(canvas: Canvas, w: Float, h: Float, density: Float, pal: WidgetPalette, text: String) {
        val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = pal.cardBg }
        val r = RectF(w * 0.08f, h * 0.43f, w * 0.92f, h * 0.57f)
        canvas.drawRoundRect(r, 12f * density, 12f * density, pillPaint)
        val p = WidgetStyle.makePaint(pal.textSecondary, 10.2f * density, align = Paint.Align.CENTER)
        canvas.drawText(WidgetStyle.ellipsize(text, r.width() - 14f * density, p), r.centerX(), r.centerY() + 3.6f * density, p)
    }
}
