package cn.edu.nb3.myclass.schedule

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters

data class ResolvedSession(
    val uid: String,
    val courseId: String,
    val date: LocalDate,
    val classId: String,
    val className: String,
    val subject: String,
    val type: String,
    val location: String,
    val startPeriod: Int,
    val span: Int,
    val periodLabel: String,
    val group: String,
    val startTime: LocalTime,
    val endTime: LocalTime,
    val color: String,
    val note: String,
    val badge: String, // "" | "加" | "调" | "单" | "双"
    val sourceHint: String,
    val remindEnabled: Boolean
) {
    fun displayTitle(): String = className.ifBlank { subject }.ifBlank { type }
    fun periodRangeText(): String =
        if (span > 1) "${periodLabel}等${span}节" else periodLabel
}

data class ResolvedDay(
    val date: LocalDate,
    val dayOfWeek: Int, // 1=Mon .. 7=Sun
    val weekNumber: Int, // <=0 before startMonday
    val isHoliday: Boolean,
    val holidayNote: String,
    val workdayAsDayOfWeek: Int, // 0 if normal, 1..7 if makeup workday
    val workdayNote: String,
    val sessions: List<ResolvedSession>
)

data class ResolvedWeek(
    val weekStartMonday: LocalDate,
    val weekNumber: Int,
    val visibleDayCount: Int, // 5, 6, or 7
    val bellSchedule: BellSchedule,
    val days: List<ResolvedDay> // always 7 days Mon..Sun
)

data class ReminderTrigger(
    val triggerAtMillis: Long,
    val leadMinutes: Int,
    val isSecondReminder: Boolean,
    val session: ResolvedSession
)

object ScheduleEngine {

    private val weekdayLabels = arrayOf("", "周一", "周二", "周三", "周四", "周五", "周六", "周日")
    private val shortWeekday = arrayOf("", "一", "二", "三", "四", "五", "六", "日")

    fun weekdayLabel(dow: Int): String = if (dow in 1..7) weekdayLabels[dow] else ""
    fun weekdayShort(dow: Int): String = if (dow in 1..7) shortWeekday[dow] else ""

    fun parseDate(raw: String?): LocalDate? =
        if (raw.isNullOrBlank()) null else runCatching { LocalDate.parse(raw.trim()) }.getOrNull()

    fun parseTime(raw: String?): LocalTime? {
        if (raw.isNullOrBlank()) return null
        val parts = raw.trim().split(":")
        if (parts.size != 2) return null
        val h = parts[0].toIntOrNull() ?: return null
        val m = parts[1].toIntOrNull() ?: return null
        if (h !in 0..23 || m !in 0..59) return null
        return LocalTime.of(h, m)
    }

    /** 计算给定日期属于学期第几周（1 开始；未开学可能 <= 0）。若未设置起始周则默认返回 1。 */
    fun weekNumberFor(term: TermConfig, date: LocalDate): Int {
        val start = parseDate(term.startMonday) ?: return 1
        val startMon = start.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        val targetMon = date.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        val diffWeeks = ChronoUnit.WEEKS.between(startMon, targetMon).toInt()
        return diffWeeks + 1
    }

    /**
     * 解析一节课应采用的作息表（支持高二/高三错峰吃饭 + 周末独立作息 + 特殊日作息）：
     * 1. 临时调整指定的 bellId
     * 2. 当日放假/调休覆盖指定的 bellId
     * 3. 课程自身显式指定的 bellId
     * 4. 周末（周六/周日）在 weekdayBellMap 中配置的周末作息
     * 5. 年级/班级关键词错峰规则（gradeBellRules，如 高二 -> 高二作息，高三 -> 高三作息）
     * 6. 工作日在 weekdayBellMap 中配置的作息
     * 7. 全局默认 activeBellId
     */
    fun resolveBellForSession(
        schedule: TeacherSchedule,
        effectiveDow: Int,
        className: String,
        subject: String,
        courseBellId: String = "",
        dayBellId: String = "",
        overrideBellId: String = ""
    ): BellSchedule {
        schedule.bellById(overrideBellId)?.let { return it }
        schedule.bellById(dayBellId)?.let { return it }
        schedule.bellById(courseBellId)?.let { return it }
        if (effectiveDow == 6 || effectiveDow == 7) {
            schedule.bellById(schedule.weekdayBellMap[effectiveDow])?.let { return it }
        }
        val matchTarget = "$className $subject"
        for (rule in schedule.gradeBellRules) {
            if (rule.keyword.isNotBlank() && matchTarget.contains(rule.keyword)) {
                schedule.bellById(rule.bellId)?.let { return it }
            }
        }
        schedule.bellById(schedule.weekdayBellMap[effectiveDow])?.let { return it }
        return schedule.activeBell()
    }

    fun resolveDay(schedule: TeacherSchedule, date: LocalDate): ResolvedDay {
        val dateStr = date.toString()
        val dow = date.dayOfWeek.value // 1..7
        val weekNo = weekNumberFor(schedule.term, date)

        val dayOverride = schedule.dayOverrides.firstOrNull { it.date == dateStr }
        val isHoliday = dayOverride?.type == "holiday"
        val workdayAs = if (dayOverride?.type == "workday_as" && dayOverride.asDayOfWeek in 1..7) {
            dayOverride.asDayOfWeek
        } else 0
        val dayBellId = dayOverride?.bellId ?: ""

        val daySessOverrides = schedule.sessionOverrides.filter { it.date == dateStr }
        val cancelByCourseId = daySessOverrides
            .filter { it.action == "cancel" && it.targetCourseId.isNotBlank() }
            .map { it.targetCourseId }
            .toSet()
        val cancelByPeriod = daySessOverrides
            .filter { it.action == "cancel" && it.targetCourseId.isBlank() }
            .map { it.startPeriod }
            .toSet()
        val modifyByCourseId = daySessOverrides
            .filter { it.action == "modify" && it.targetCourseId.isNotBlank() }
            .associateBy { it.targetCourseId }

        val resolved = mutableListOf<ResolvedSession>()
        val effectiveDow = if (workdayAs > 0) workdayAs else dow

        // 1. 常规课程（放假整天不排常规课；调休补班则按目标星期排课）
        if (!isHoliday) {
            val inTermRange = parseDate(schedule.term.startMonday) == null || weekNo in 1..schedule.term.totalWeeks
            if (inTermRange) {
                for (c in schedule.courses) {
                    if (c.dayOfWeek != effectiveDow) continue
                    if (parseDate(schedule.term.startMonday) != null && (weekNo < c.startWeek || weekNo > c.endWeek)) continue
                    if (c.weekType == "odd" && weekNo % 2 == 0) continue
                    if (c.weekType == "even" && weekNo % 2 != 0) continue
                    if (c.id in cancelByCourseId || c.startPeriod in cancelByPeriod) continue

                    val mod = modifyByCourseId[c.id]
                    val startP = mod?.startPeriod ?: c.startPeriod
                    val span = mod?.span ?: c.span
                    val finalClassName = mod?.className?.ifBlank { c.className } ?: c.className
                    val finalSubject = mod?.subject?.ifBlank { c.subject } ?: c.subject
                    val bell = resolveBellForSession(
                        schedule, effectiveDow, finalClassName, finalSubject,
                        courseBellId = c.bellId, dayBellId = dayBellId, overrideBellId = mod?.bellId ?: ""
                    )
                    val periodMap = bell.periods.associateBy { it.index }
                    val slotStart = periodMap[startP] ?: bell.periods.firstOrNull() ?: continue
                    val slotEnd = periodMap[startP + span - 1] ?: slotStart
                    val st = parseTime(slotStart.start) ?: continue
                    val et = parseTime(slotEnd.end) ?: st.plusMinutes(40)
                    val weekBadge = when {
                        mod != null -> "调"
                        c.weekType == "odd" -> "单"
                        c.weekType == "even" -> "双"
                        else -> ""
                    }
                    resolved.add(
                        ResolvedSession(
                            uid = "$dateStr:${c.id}",
                            courseId = c.id,
                            date = date,
                            classId = mod?.classId?.ifBlank { c.classId } ?: c.classId,
                            className = finalClassName,
                            subject = finalSubject,
                            type = mod?.type?.ifBlank { c.type } ?: c.type,
                            location = mod?.location?.ifBlank { c.location } ?: c.location,
                            startPeriod = startP,
                            span = span,
                            periodLabel = slotStart.name,
                            group = slotStart.group,
                            startTime = st,
                            endTime = et,
                            color = mod?.color?.ifBlank { c.color } ?: c.color,
                            note = mod?.note?.ifBlank { c.note } ?: c.note,
                            badge = weekBadge,
                            sourceHint = mod?.sourceHint ?: "",
                            remindEnabled = mod?.remindEnabled ?: c.remindEnabled
                        )
                    )
                }
            }
        }

        // 2. 临时加课 / 调入课 / 临时活动（即便在节假日也能叠加，例如假期值班或临时补课）
        for (add in daySessOverrides.filter { it.action == "add" }) {
            val bell = resolveBellForSession(
                schedule, effectiveDow, add.className, add.subject,
                courseBellId = "", dayBellId = dayBellId, overrideBellId = add.bellId
            )
            val periodMap = bell.periods.associateBy { it.index }
            val slotStart = periodMap[add.startPeriod] ?: bell.periods.firstOrNull() ?: continue
            val slotEnd = periodMap[add.startPeriod + add.span - 1] ?: slotStart
            val st = parseTime(slotStart.start) ?: continue
            val et = parseTime(slotEnd.end) ?: st.plusMinutes(40)
            val badge = if (add.sourceHint.isNotBlank() || add.type.contains("调")) "调" else "加"
            resolved.add(
                ResolvedSession(
                    uid = "$dateStr:add:${add.id}",
                    courseId = "",
                    date = date,
                    classId = add.classId,
                    className = add.className,
                    subject = add.subject,
                    type = add.type,
                    location = add.location,
                    startPeriod = add.startPeriod,
                    span = add.span,
                    periodLabel = slotStart.name,
                    group = slotStart.group,
                    startTime = st,
                    endTime = et,
                    color = add.color,
                    note = add.note,
                    badge = badge,
                    sourceHint = add.sourceHint,
                    remindEnabled = add.remindEnabled
                )
            )
        }

        resolved.sortWith(compareBy<ResolvedSession> { it.startPeriod }.thenBy { it.startTime })
        return ResolvedDay(
            date = date,
            dayOfWeek = dow,
            weekNumber = weekNo,
            isHoliday = isHoliday,
            holidayNote = if (isHoliday) (dayOverride?.note?.ifBlank { "放假" } ?: "放假") else "",
            workdayAsDayOfWeek = workdayAs,
            workdayNote = if (workdayAs > 0) (dayOverride?.note ?: "") else "",
            sessions = resolved
        )
    }

    fun resolveWeek(
        schedule: TeacherSchedule,
        weekOffset: Int = 0,
        today: LocalDate = LocalDate.now()
    ): ResolvedWeek {
        val monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
            .plusWeeks(weekOffset.toLong())
        val days = (0..6).map { offset -> resolveDay(schedule, monday.plusDays(offset.toLong())) }
        val weekNo = weekNumberFor(schedule.term, monday)
        val hasSun = days[6].sessions.isNotEmpty() || days[6].workdayAsDayOfWeek > 0
        val hasSat = days[5].sessions.isNotEmpty() || days[5].workdayAsDayOfWeek > 0
        val visibleDays = when (schedule.term.showWeekendMode) {
            "always5" -> 5
            "always6" -> 6
            "always7" -> 7
            else -> when {
                hasSun -> 7
                hasSat -> 6
                else -> 5
            }
        }
        return ResolvedWeek(
            weekStartMonday = monday,
            weekNumber = weekNo,
            visibleDayCount = visibleDays,
            bellSchedule = schedule.activeBell(),
            days = days
        )
    }

    fun shouldRemindSession(schedule: TeacherSchedule, session: ResolvedSession): Boolean {
        val rem = schedule.reminder
        if (!rem.enabled || !session.remindEnabled) return false
        if (session.group == "morning_study" && !rem.includeMorningStudy) return false
        if (session.group == "evening" && !rem.includeEveningStudy) return false
        return true
    }

    /** 查找从 nowEpochMs 之后最近的一次课前提醒触发点（向前扫描 horizonDays 天）。 */
    fun findNextReminderTrigger(
        schedule: TeacherSchedule,
        nowEpochMs: Long,
        zone: ZoneId = ZoneId.systemDefault(),
        horizonDays: Int = 14
    ): ReminderTrigger? {
        val rem = schedule.reminder
        if (!rem.enabled) return null
        val startDate = Instant.ofEpochMilli(nowEpochMs).atZone(zone).toLocalDate()
        val leads = buildList {
            add(rem.leadMinutes to false)
            if (rem.secondReminderEnabled && rem.secondLeadMinutes != rem.leadMinutes) {
                add(rem.secondLeadMinutes to true)
            }
        }

        var best: ReminderTrigger? = null
        for (d in 0..horizonDays) {
            val date = startDate.plusDays(d.toLong())
            val day = resolveDay(schedule, date)
            for (session in day.sessions) {
                if (!shouldRemindSession(schedule, session)) continue
                val classStart = LocalDateTime.of(date, session.startTime)
                for ((leadMin, isSecond) in leads) {
                    val triggerMillis = classStart.minusMinutes(leadMin.toLong())
                        .atZone(zone).toInstant().toEpochMilli()
                    // 留 1500ms 缓冲避免同一秒重复触发
                    if (triggerMillis > nowEpochMs + 1500L) {
                        if (best == null || triggerMillis < best.triggerAtMillis) {
                            best = ReminderTrigger(triggerMillis, leadMin, isSecond, session)
                        }
                    }
                }
            }
            if (best != null && d >= 1) break
        }
        return best
    }

    /** 计算下一次桌面小工具需要刷新高亮状态的时间点（下节课开始/结束，或次日 00:01）。 */
    fun findNextWidgetRefreshMillis(
        schedule: TeacherSchedule,
        nowEpochMs: Long,
        zone: ZoneId = ZoneId.systemDefault()
    ): Long {
        val nowZoned = Instant.ofEpochMilli(nowEpochMs).atZone(zone)
        val today = nowZoned.toLocalDate()
        val candidates = mutableListOf<Long>()
        val nextMidnight = today.plusDays(1).atTime(0, 1).atZone(zone).toInstant().toEpochMilli()
        candidates.add(nextMidnight)

        val day = resolveDay(schedule, today)
        for (s in day.sessions) {
            val st = LocalDateTime.of(today, s.startTime).atZone(zone).toInstant().toEpochMilli()
            val et = LocalDateTime.of(today, s.endTime).atZone(zone).toInstant().toEpochMilli()
            if (st > nowEpochMs + 5000L) candidates.add(st)
            if (et > nowEpochMs + 5000L) candidates.add(et)
        }
        // 在校作息时段内每 10 分钟刷新一次桌面小工具，让当前时间水平线平滑下移且兼顾低耗电
        val bell = schedule.bellSchedules.firstOrNull { it.id == schedule.activeBellId }
            ?: schedule.bellSchedules.firstOrNull()
        val firstStart = bell?.periods?.firstOrNull()?.let { parseTime(it.start) }
        val lastEnd = bell?.periods?.lastOrNull()?.let { parseTime(it.end) }
        if (firstStart != null && lastEnd != null) {
            val windowStart = LocalDateTime.of(today, firstStart).minusMinutes(45).atZone(zone).toInstant().toEpochMilli()
            val windowEnd = LocalDateTime.of(today, lastEnd).plusMinutes(45).atZone(zone).toInstant().toEpochMilli()
            if (nowEpochMs in windowStart..windowEnd) {
                val stepMs = 10 * 60_000L
                val nextSlot = ((nowEpochMs / stepMs) + 1L) * stepMs
                if (nextSlot > nowEpochMs + 5000L) candidates.add(nextSlot)
            } else if (nowEpochMs < windowStart) {
                candidates.add(windowStart)
            }
        }
        return candidates.minOrNull() ?: nextMidnight
    }
}
