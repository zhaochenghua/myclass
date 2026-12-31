package cn.edu.nb3.myclass.schedule

import org.json.JSONArray
import org.json.JSONObject
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters

data class TermConfig(
    val name: String = "新学期",
    val startMonday: String = "",
    val totalWeeks: Int = 22,
    val showWeekendMode: String = "auto" // auto | always5 | always6 | always7
)

data class PeriodSlot(
    val index: Int,
    val name: String,
    val group: String, // morning_study | morning | afternoon | evening
    val start: String, // HH:mm
    val end: String    // HH:mm
)

data class BellSchedule(
    val id: String,
    val name: String,
    val periods: List<PeriodSlot>
)

data class GradeBellRule(
    val keyword: String,
    val bellId: String
)

data class CourseRule(
    val id: String,
    val classId: String = "",
    val className: String = "",
    val subject: String = "",
    val type: String = "正课",
    val location: String = "",
    val dayOfWeek: Int = 1, // 1=Mon .. 7=Sun
    val startPeriod: Int = 1,
    val span: Int = 1,
    val weekType: String = "all", // all | odd | even
    val startWeek: Int = 1,
    val endWeek: Int = 22,
    val bellId: String = "", // 可选：单门课独立作息（如高二/高三错峰）
    val color: String = "#1d6fe8",
    val note: String = "",
    val remindEnabled: Boolean = true
)

data class DayOverride(
    val date: String, // YYYY-MM-DD
    val type: String, // holiday | workday_as
    val asDayOfWeek: Int = 0, // 1..7 when workday_as
    val bellId: String = "", // 可选：该日单独使用的作息表
    val note: String = ""
)

data class SessionOverride(
    val id: String,
    val date: String, // YYYY-MM-DD
    val action: String, // add | cancel | modify
    val targetCourseId: String = "",
    val classId: String = "",
    val className: String = "",
    val subject: String = "",
    val type: String = "加课",
    val location: String = "",
    val startPeriod: Int = 1,
    val span: Int = 1,
    val bellId: String = "",
    val color: String = "#0ea5e9",
    val note: String = "",
    val sourceHint: String = "",
    val remindEnabled: Boolean = true
)

data class ReminderConfig(
    val enabled: Boolean = true,
    val leadMinutes: Int = 10,
    val secondReminderEnabled: Boolean = false,
    val secondLeadMinutes: Int = 5,
    val includeMorningStudy: Boolean = true,
    val includeEveningStudy: Boolean = true,
    val vibrate: Boolean = true,
    val sound: Boolean = true,
    val silentMode: Boolean = false,
    val showLastProgress: Boolean = true
)

data class TeacherSchedule(
    val version: Int = 1,
    val updatedAt: Long = 0L,
    val term: TermConfig = TermConfig(),
    val activeBellId: String = "zj-summer",
    val weekdayBellMap: Map<Int, String> = emptyMap(), // 1..7 -> bellId（如周六/周日不同作息）
    val gradeBellRules: List<GradeBellRule> = emptyList(), // 错峰作息（如 高二 -> g2, 高三 -> g3）
    val bellSchedules: List<BellSchedule> = defaultZhejiangBells(),
    val courses: List<CourseRule> = emptyList(),
    val dayOverrides: List<DayOverride> = emptyList(),
    val sessionOverrides: List<SessionOverride> = emptyList(),
    val reminder: ReminderConfig = ReminderConfig()
) {
    fun activeBell(): BellSchedule =
        bellSchedules.firstOrNull { it.id == activeBellId }
            ?: bellSchedules.firstOrNull()
            ?: defaultZhejiangBells().first()

    fun bellById(id: String?): BellSchedule? =
        if (id.isNullOrBlank()) null else bellSchedules.firstOrNull { it.id == id }
}

data class ClassProgressInfo(
    val classId: String,
    val className: String,
    val coursewareId: String,
    val title: String,
    val fileName: String,
    val page: Int,
    val pageCount: Int,
    val remaining: Int?,
    val updatedAt: String
) {
    fun formatSummary(): String {
        val docName = title.ifBlank { fileName }.ifBlank { "课件" }
        return when {
            pageCount > 0 && remaining != null && remaining == 0 ->
                "《$docName》已讲完（共 $pageCount 页）"
            pageCount > 0 && remaining != null ->
                "《$docName》第 $page/$pageCount 页，还剩 $remaining 页"
            else ->
                "《$docName》第 $page 页"
        }
    }
}

fun defaultZhejiangBells(): List<BellSchedule> = listOf(
    BellSchedule(
        id = "zj-summer",
        name = "浙江高中常规夏令时",
        periods = listOf(
            PeriodSlot(1, "早自修", "morning_study", "07:20", "07:50"),
            PeriodSlot(2, "第1节", "morning", "08:00", "08:40"),
            PeriodSlot(3, "第2节", "morning", "08:50", "09:30"),
            PeriodSlot(4, "第3节", "morning", "09:55", "10:35"),
            PeriodSlot(5, "第4节", "morning", "10:45", "11:25"),
            PeriodSlot(6, "第5节", "afternoon", "13:30", "14:10"),
            PeriodSlot(7, "第6节", "afternoon", "14:20", "15:00"),
            PeriodSlot(8, "第7节", "afternoon", "15:15", "15:55"),
            PeriodSlot(9, "第8节", "afternoon", "16:05", "16:45"),
            PeriodSlot(10, "晚1节", "evening", "18:30", "19:20"),
            PeriodSlot(11, "晚2节", "evening", "19:30", "20:20"),
            PeriodSlot(12, "晚3节", "evening", "20:30", "21:20")
        )
    ),
    BellSchedule(
        id = "zj-winter",
        name = "浙江高中常规冬令时",
        periods = listOf(
            PeriodSlot(1, "早自修", "morning_study", "07:25", "07:55"),
            PeriodSlot(2, "第1节", "morning", "08:05", "08:45"),
            PeriodSlot(3, "第2节", "morning", "08:55", "09:35"),
            PeriodSlot(4, "第3节", "morning", "10:00", "10:40"),
            PeriodSlot(5, "第4节", "morning", "10:50", "11:30"),
            PeriodSlot(6, "第5节", "afternoon", "13:15", "13:55"),
            PeriodSlot(7, "第6节", "afternoon", "14:05", "14:45"),
            PeriodSlot(8, "第7节", "afternoon", "15:00", "15:40"),
            PeriodSlot(9, "第8节", "afternoon", "15:50", "16:30"),
            PeriodSlot(10, "晚1节", "evening", "18:20", "19:10"),
            PeriodSlot(11, "晚2节", "evening", "19:20", "20:10"),
            PeriodSlot(12, "晚3节", "evening", "20:20", "21:10")
        )
    ),
    BellSchedule(
        id = "zj-weekend",
        name = "周末/周六补课作息",
        periods = listOf(
            PeriodSlot(1, "早自修", "morning_study", "07:30", "08:00"),
            PeriodSlot(2, "第1节", "morning", "08:10", "08:55"),
            PeriodSlot(3, "第2节", "morning", "09:05", "09:50"),
            PeriodSlot(4, "第3节", "morning", "10:10", "10:55"),
            PeriodSlot(5, "第4节", "morning", "11:05", "11:50"),
            PeriodSlot(6, "第5节", "afternoon", "13:30", "14:15"),
            PeriodSlot(7, "第6节", "afternoon", "14:25", "15:10"),
            PeriodSlot(8, "第7节", "afternoon", "15:25", "16:10"),
            PeriodSlot(9, "第8节", "afternoon", "16:20", "17:05"),
            PeriodSlot(10, "晚1节", "evening", "18:30", "19:20"),
            PeriodSlot(11, "晚2节", "evening", "19:30", "20:20"),
            PeriodSlot(12, "晚3节", "evening", "20:30", "21:20")
        )
    )
)

fun defaultZhejiangSchedule(today: LocalDate = LocalDate.now()): TeacherSchedule {
    val monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
    val bells = defaultZhejiangBells()
    return TeacherSchedule(
        version = 1,
        updatedAt = System.currentTimeMillis(),
        term = TermConfig(
            name = "${today.year}学年学期",
            startMonday = monday.toString(),
            totalWeeks = 22,
            showWeekendMode = "auto"
        ),
        activeBellId = bells.first().id,
        bellSchedules = bells,
        courses = emptyList(),
        dayOverrides = emptyList(),
        sessionOverrides = emptyList(),
        reminder = ReminderConfig()
    )
}

object ScheduleJson {
    fun parseSchedule(raw: String?): TeacherSchedule {
        if (raw.isNullOrBlank()) return defaultZhejiangSchedule()
        val root = runCatching { JSONObject(raw) }.getOrNull() ?: return defaultZhejiangSchedule()
        val termObj = root.optJSONObject("term")
        val term = TermConfig(
            name = termObj?.optString("name", "新学期")?.ifBlank { "新学期" } ?: "新学期",
            startMonday = termObj?.optString("startMonday", "") ?: "",
            totalWeeks = (termObj?.optInt("totalWeeks", 22) ?: 22).coerceIn(1, 36),
            showWeekendMode = termObj?.optString("showWeekendMode", "auto")
                ?.takeIf { it in setOf("auto", "always5", "always6", "always7") } ?: "auto"
        )

        val bellsArr = root.optJSONArray("bellSchedules")
        val bells = mutableListOf<BellSchedule>()
        if (bellsArr != null) {
            for (i in 0 until bellsArr.length()) {
                val bo = bellsArr.optJSONObject(i) ?: continue
                val pArr = bo.optJSONArray("periods") ?: continue
                val periods = mutableListOf<PeriodSlot>()
                for (j in 0 until pArr.length()) {
                    val po = pArr.optJSONObject(j) ?: continue
                    val start = po.optString("start", "")
                    val end = po.optString("end", "")
                    if (start.length < 4 || end.length < 4) continue
                    val idx = po.optInt("index", j + 1).coerceIn(1, 30)
                    periods.add(
                        PeriodSlot(
                            index = idx,
                            name = po.optString("name", "第${idx}节").ifBlank { "第${idx}节" },
                            group = po.optString("group", "morning").ifBlank { "morning" },
                            start = start,
                            end = end
                        )
                    )
                }
                if (periods.isNotEmpty()) {
                    bells.add(
                        BellSchedule(
                            id = bo.optString("id", "bell-${i + 1}").ifBlank { "bell-${i + 1}" },
                            name = bo.optString("name", "作息方案 ${i + 1}").ifBlank { "作息方案 ${i + 1}" },
                            periods = periods.sortedBy { it.index }
                        )
                    )
                }
            }
        }
        val finalBells = if (bells.isEmpty()) defaultZhejiangBells() else bells
        val activeBellId = root.optString("activeBellId", "")
            .takeIf { id -> finalBells.any { it.id == id } } ?: finalBells.first().id
        val validBellIds = finalBells.map { it.id }.toSet()

        val weekdayBellMap = mutableMapOf<Int, String>()
        val wbObj = root.optJSONObject("weekdayBellMap")
        if (wbObj != null) {
            for (d in 1..7) {
                val bid = wbObj.optString(d.toString(), "").trim()
                if (bid in validBellIds) weekdayBellMap[d] = bid
            }
        }

        val gradeBellRules = mutableListOf<GradeBellRule>()
        val gbArr = root.optJSONArray("gradeBellRules")
        if (gbArr != null) {
            for (i in 0 until gbArr.length()) {
                val o = gbArr.optJSONObject(i) ?: continue
                val kw = o.optString("keyword", "").trim()
                val bid = o.optString("bellId", "").trim()
                if (kw.isNotEmpty() && bid in validBellIds) {
                    gradeBellRules.add(GradeBellRule(kw, bid))
                }
            }
        }

        val coursesArr = root.optJSONArray("courses")
        val courses = mutableListOf<CourseRule>()
        if (coursesArr != null) {
            for (i in 0 until coursesArr.length()) {
                val co = coursesArr.optJSONObject(i) ?: continue
                val cls = co.optString("className", "").trim()
                val subj = co.optString("subject", "").trim()
                if (cls.isEmpty() && subj.isEmpty()) continue
                val sw = co.optInt("startWeek", 1).coerceIn(1, 36)
                val ew = co.optInt("endWeek", term.totalWeeks).coerceIn(sw, 36)
                val cBell = co.optString("bellId", "").trim().takeIf { it in validBellIds } ?: ""
                courses.add(
                    CourseRule(
                        id = co.optString("id", "c-$i").ifBlank { "c-$i" },
                        classId = co.optString("classId", "").trim(),
                        className = cls,
                        subject = subj,
                        type = co.optString("type", "正课").ifBlank { "正课" },
                        location = co.optString("location", "").trim(),
                        dayOfWeek = co.optInt("dayOfWeek", 1).coerceIn(1, 7),
                        startPeriod = co.optInt("startPeriod", 1).coerceIn(1, 30),
                        span = co.optInt("span", 1).coerceIn(1, 6),
                        weekType = co.optString("weekType", "all")
                            .takeIf { it in setOf("all", "odd", "even") } ?: "all",
                        startWeek = sw,
                        endWeek = ew,
                        bellId = cBell,
                        color = co.optString("color", "#1d6fe8").ifBlank { "#1d6fe8" },
                        note = co.optString("note", "").trim(),
                        remindEnabled = co.optBoolean("remindEnabled", true)
                    )
                )
            }
        }

        val dayArr = root.optJSONArray("dayOverrides")
        val dayOverrides = mutableListOf<DayOverride>()
        if (dayArr != null) {
            for (i in 0 until dayArr.length()) {
                val o = dayArr.optJSONObject(i) ?: continue
                val date = o.optString("date", "").trim()
                if (date.length != 10) continue
                val type = if (o.optString("type") == "workday_as") "workday_as" else "holiday"
                val dBell = o.optString("bellId", "").trim().takeIf { it in validBellIds } ?: ""
                dayOverrides.add(
                    DayOverride(
                        date = date,
                        type = type,
                        asDayOfWeek = if (type == "workday_as") o.optInt("asDayOfWeek", 1).coerceIn(1, 7) else 0,
                        bellId = dBell,
                        note = o.optString("note", "").trim()
                    )
                )
            }
        }

        val sessArr = root.optJSONArray("sessionOverrides")
        val sessionOverrides = mutableListOf<SessionOverride>()
        if (sessArr != null) {
            for (i in 0 until sessArr.length()) {
                val o = sessArr.optJSONObject(i) ?: continue
                val date = o.optString("date", "").trim()
                if (date.length != 10) continue
                val action = o.optString("action", "add")
                    .takeIf { it in setOf("add", "cancel", "modify") } ?: "add"
                val sBell = o.optString("bellId", "").trim().takeIf { it in validBellIds } ?: ""
                sessionOverrides.add(
                    SessionOverride(
                        id = o.optString("id", "so-$i").ifBlank { "so-$i" },
                        date = date,
                        action = action,
                        targetCourseId = o.optString("targetCourseId", "").trim(),
                        classId = o.optString("classId", "").trim(),
                        className = o.optString("className", "").trim(),
                        subject = o.optString("subject", "").trim(),
                        type = o.optString("type", if (action == "add") "加课" else "调课").ifBlank { "加课" },
                        location = o.optString("location", "").trim(),
                        startPeriod = o.optInt("startPeriod", 1).coerceIn(1, 30),
                        span = o.optInt("span", 1).coerceIn(1, 6),
                        bellId = sBell,
                        color = o.optString("color", "#0ea5e9").ifBlank { "#0ea5e9" },
                        note = o.optString("note", "").trim(),
                        sourceHint = o.optString("sourceHint", "").trim(),
                        remindEnabled = o.optBoolean("remindEnabled", true)
                    )
                )
            }
        }

        val remObj = root.optJSONObject("reminder")
        val reminder = ReminderConfig(
            enabled = remObj?.optBoolean("enabled", true) ?: true,
            leadMinutes = (remObj?.optInt("leadMinutes", 10) ?: 10).coerceIn(1, 60),
            secondReminderEnabled = remObj?.optBoolean("secondReminderEnabled", false) ?: false,
            secondLeadMinutes = (remObj?.optInt("secondLeadMinutes", 5) ?: 5).coerceIn(1, 30),
            includeMorningStudy = remObj?.optBoolean("includeMorningStudy", true) ?: true,
            includeEveningStudy = remObj?.optBoolean("includeEveningStudy", true) ?: true,
            vibrate = remObj?.optBoolean("vibrate", true) ?: true,
            sound = remObj?.optBoolean("sound", true) ?: true,
            silentMode = remObj?.optBoolean("silentMode", false) ?: false,
            showLastProgress = remObj?.optBoolean("showLastProgress", true) ?: true
        )

        return TeacherSchedule(
            version = root.optInt("version", 1),
            updatedAt = root.optLong("updatedAt", 0L),
            term = term,
            activeBellId = activeBellId,
            weekdayBellMap = weekdayBellMap,
            gradeBellRules = gradeBellRules,
            bellSchedules = finalBells,
            courses = courses,
            dayOverrides = dayOverrides,
            sessionOverrides = sessionOverrides,
            reminder = reminder
        )
    }

    fun toJson(schedule: TeacherSchedule): String {
        val root = JSONObject()
            .put("version", schedule.version)
            .put("updatedAt", schedule.updatedAt)
            .put("activeBellId", schedule.activeBellId)
            .put(
                "term",
                JSONObject()
                    .put("name", schedule.term.name)
                    .put("startMonday", schedule.term.startMonday)
                    .put("totalWeeks", schedule.term.totalWeeks)
                    .put("showWeekendMode", schedule.term.showWeekendMode)
            )
            .put(
                "reminder",
                JSONObject()
                    .put("enabled", schedule.reminder.enabled)
                    .put("leadMinutes", schedule.reminder.leadMinutes)
                    .put("secondReminderEnabled", schedule.reminder.secondReminderEnabled)
                    .put("secondLeadMinutes", schedule.reminder.secondLeadMinutes)
                    .put("includeMorningStudy", schedule.reminder.includeMorningStudy)
                    .put("includeEveningStudy", schedule.reminder.includeEveningStudy)
                    .put("vibrate", schedule.reminder.vibrate)
                    .put("sound", schedule.reminder.sound)
                    .put("silentMode", schedule.reminder.silentMode)
                    .put("showLastProgress", schedule.reminder.showLastProgress)
            )

        val bellsArr = JSONArray()
        for (b in schedule.bellSchedules) {
            val pArr = JSONArray()
            for (p in b.periods) {
                pArr.put(
                    JSONObject()
                        .put("index", p.index)
                        .put("name", p.name)
                        .put("group", p.group)
                        .put("start", p.start)
                        .put("end", p.end)
                )
            }
            bellsArr.put(JSONObject().put("id", b.id).put("name", b.name).put("periods", pArr))
        }
        root.put("bellSchedules", bellsArr)

        val wbObj = JSONObject()
        for ((d, bid) in schedule.weekdayBellMap) {
            wbObj.put(d.toString(), bid)
        }
        root.put("weekdayBellMap", wbObj)

        val gbArr = JSONArray()
        for (r in schedule.gradeBellRules) {
            gbArr.put(JSONObject().put("keyword", r.keyword).put("bellId", r.bellId))
        }
        root.put("gradeBellRules", gbArr)

        val coursesArr = JSONArray()
        for (c in schedule.courses) {
            coursesArr.put(
                JSONObject()
                    .put("id", c.id)
                    .put("classId", c.classId)
                    .put("className", c.className)
                    .put("subject", c.subject)
                    .put("type", c.type)
                    .put("location", c.location)
                    .put("dayOfWeek", c.dayOfWeek)
                    .put("startPeriod", c.startPeriod)
                    .put("span", c.span)
                    .put("weekType", c.weekType)
                    .put("startWeek", c.startWeek)
                    .put("endWeek", c.endWeek)
                    .put("bellId", c.bellId)
                    .put("color", c.color)
                    .put("note", c.note)
                    .put("remindEnabled", c.remindEnabled)
            )
        }
        root.put("courses", coursesArr)

        val dayArr = JSONArray()
        for (d in schedule.dayOverrides) {
            dayArr.put(
                JSONObject()
                    .put("date", d.date)
                    .put("type", d.type)
                    .put("asDayOfWeek", d.asDayOfWeek)
                    .put("bellId", d.bellId)
                    .put("note", d.note)
            )
        }
        root.put("dayOverrides", dayArr)

        val sessArr = JSONArray()
        for (s in schedule.sessionOverrides) {
            sessArr.put(
                JSONObject()
                    .put("id", s.id)
                    .put("date", s.date)
                    .put("action", s.action)
                    .put("targetCourseId", s.targetCourseId)
                    .put("classId", s.classId)
                    .put("className", s.className)
                    .put("subject", s.subject)
                    .put("type", s.type)
                    .put("location", s.location)
                    .put("startPeriod", s.startPeriod)
                    .put("span", s.span)
                    .put("bellId", s.bellId)
                    .put("color", s.color)
                    .put("note", s.note)
                    .put("sourceHint", s.sourceHint)
                    .put("remindEnabled", s.remindEnabled)
            )
        }
        root.put("sessionOverrides", sessArr)
        return root.toString()
    }
}
