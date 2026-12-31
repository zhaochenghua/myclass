package cn.edu.nb3.myclass.schedule

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

class ScheduleEngineTest {

    private fun sampleSchedule(): TeacherSchedule {
        return TeacherSchedule(
            term = TermConfig(
                name = "2026学年第二学期",
                startMonday = "2026-02-23",
                totalWeeks = 20,
                showWeekendMode = "auto"
            ),
            activeBellId = "zj-summer",
            bellSchedules = defaultZhejiangBells(),
            courses = listOf(
                CourseRule(
                    id = "c-mon-1",
                    classId = "cls-1",
                    className = "高三通选1",
                    subject = "通用技术",
                    location = "实验室2",
                    dayOfWeek = 1,
                    startPeriod = 2, // 第1节 08:00-08:40
                    span = 2,        // 连堂至第2节 09:30
                    weekType = "all",
                    startWeek = 1,
                    endWeek = 18
                ),
                CourseRule(
                    id = "c-mon-odd",
                    classId = "cls-2",
                    className = "高二技学3",
                    subject = "通用技术",
                    dayOfWeek = 1,
                    startPeriod = 6, // 第5节 13:30
                    span = 1,
                    weekType = "odd",
                    startWeek = 1,
                    endWeek = 20
                ),
                CourseRule(
                    id = "c-thu-eve",
                    classId = "cls-1",
                    className = "高三通选1",
                    subject = "晚自修坐班",
                    type = "晚自修",
                    dayOfWeek = 4,
                    startPeriod = 10, // 晚1节 18:30
                    span = 2,
                    weekType = "all",
                    startWeek = 1,
                    endWeek = 20
                )
            ),
            dayOverrides = listOf(
                DayOverride(date = "2026-03-09", type = "holiday", note = "学考停课"),
                DayOverride(date = "2026-03-08", type = "workday_as", asDayOfWeek = 4, note = "周日按周四补课")
            ),
            sessionOverrides = listOf(
                SessionOverride(
                    id = "so-cancel",
                    date = "2026-03-02", // 第2周周一
                    action = "cancel",
                    targetCourseId = "c-mon-1"
                ),
                SessionOverride(
                    id = "so-add",
                    date = "2026-03-02",
                    action = "add",
                    classId = "cls-3",
                    className = "高三通选2",
                    subject = "临时加课",
                    location = "1号楼405",
                    startPeriod = 4, // 第3节 09:55
                    span = 1,
                    sourceHint = "调自周三第2节"
                )
            ),
            reminder = ReminderConfig(
                enabled = true,
                leadMinutes = 10,
                secondReminderEnabled = true,
                secondLeadMinutes = 5,
                includeMorningStudy = true,
                includeEveningStudy = true
            )
        )
    }

    @Test
    fun weekNumberAndOddEvenWeekFiltering() {
        val s = sampleSchedule()
        assertEquals(1, ScheduleEngine.weekNumberFor(s.term, LocalDate.of(2026, 2, 23)))
        assertEquals(2, ScheduleEngine.weekNumberFor(s.term, LocalDate.of(2026, 3, 2)))
        assertEquals(0, ScheduleEngine.weekNumberFor(s.term, LocalDate.of(2026, 2, 16)))

        // Week 1 Monday (odd): both c-mon-1 (span 2) and c-mon-odd appear
        val w1Mon = ScheduleEngine.resolveDay(s, LocalDate.of(2026, 2, 23))
        assertEquals(2, w1Mon.sessions.size)
        assertEquals("08:00", w1Mon.sessions[0].startTime.toString())
        assertEquals("09:30", w1Mon.sessions[0].endTime.toString())
        assertEquals("单", w1Mon.sessions[1].badge)

        // Week 2 Monday (even): c-mon-1 cancelled, c-mon-odd skipped (even week), so-add added with badge "调"
        val w2Mon = ScheduleEngine.resolveDay(s, LocalDate.of(2026, 3, 2))
        assertEquals(1, w2Mon.sessions.size)
        assertEquals("高三通选2", w2Mon.sessions[0].className)
        assertEquals("调", w2Mon.sessions[0].badge)
    }

    @Test
    fun holidayAndMakeupWorkdayAndAutoWeekendColumns() {
        val s = sampleSchedule()
        // 2026-03-09 is marked holiday
        val holiday = ScheduleEngine.resolveDay(s, LocalDate.of(2026, 3, 9))
        assertTrue(holiday.isHoliday)
        assertTrue(holiday.sessions.isEmpty())

        // 2026-03-08 (Sunday of Week 2) is makeup workday following Thursday schedule
        val sunMakeup = ScheduleEngine.resolveDay(s, LocalDate.of(2026, 3, 8))
        assertFalse(sunMakeup.isHoliday)
        assertEquals(4, sunMakeup.workdayAsDayOfWeek)
        assertEquals(1, sunMakeup.sessions.size)
        assertEquals("晚自修坐班", sunMakeup.sessions[0].subject)

        // Week 2 has Sunday makeup -> visibleDayCount auto-expands to 7; Week 1 has no Sat/Sun -> 5
        val w1 = ScheduleEngine.resolveWeek(s, 0, LocalDate.of(2026, 2, 23))
        assertEquals(5, w1.visibleDayCount)
        val w2 = ScheduleEngine.resolveWeek(s, 0, LocalDate.of(2026, 3, 2))
        assertEquals(7, w2.visibleDayCount)
    }

    @Test
    fun reminderTriggerFindsLeadAndSecondReminderAndRespectsEveningToggle() {
        val s = sampleSchedule()
        val zone = ZoneId.of("Asia/Shanghai")
        // Week 1 Monday 07:45 -> 07:50 (10 min before 08:00)
        val t1 = ScheduleEngine.findNextReminderTrigger(
            s,
            LocalDateTime.of(2026, 2, 23, 7, 45).atZone(zone).toInstant().toEpochMilli(),
            zone
        )
        assertNotNull(t1)
        assertEquals(10, t1!!.leadMinutes)
        assertFalse(t1.isSecondReminder)
        assertEquals("高三通选1", t1.session.className)

        // At 07:52 -> second reminder at 07:55 (5 min before 08:00)
        val t2 = ScheduleEngine.findNextReminderTrigger(
            s,
            LocalDateTime.of(2026, 2, 23, 7, 52).atZone(zone).toInstant().toEpochMilli(),
            zone
        )
        assertNotNull(t2)
        assertEquals(5, t2!!.leadMinutes)
        assertTrue(t2.isSecondReminder)

        // Disable evening study reminders -> Thursday evening study should be skipped
        val noEve = s.copy(reminder = s.reminder.copy(includeEveningStudy = false))
        val thuMorning = LocalDateTime.of(2026, 2, 26, 17, 0).atZone(zone).toInstant().toEpochMilli()
        val nextNoEve = ScheduleEngine.findNextReminderTrigger(noEve, thuMorning, zone)
        assertNotNull(nextNoEve)
        assertEquals(LocalDate.of(2026, 3, 2), nextNoEve!!.session.date)

        // Disable reminders globally -> null
        val disabled = s.copy(reminder = s.reminder.copy(enabled = false))
        assertNull(ScheduleEngine.findNextReminderTrigger(disabled, thuMorning, zone))
    }

    @Test
    fun jsonRoundTripPreservesSchedule() {
        val original = sampleSchedule()
        val json = ScheduleJson.toJson(original)
        val parsed = ScheduleJson.parseSchedule(json)
        assertEquals(original.term, parsed.term)
        assertEquals(original.activeBellId, parsed.activeBellId)
        assertEquals(original.courses.size, parsed.courses.size)
        assertEquals(original.dayOverrides.size, parsed.dayOverrides.size)
        assertEquals(original.sessionOverrides.size, parsed.sessionOverrides.size)
        assertEquals(original.reminder, parsed.reminder)
    }

    @Test
    fun classProgressFormattingHandlesRemainingAndFinished() {
        val mid = ClassProgressInfo("c1", "高三通选1", "cw1", "555芯片讲评", "555.pdf", 14, 22, 8, "")
        assertEquals("《555芯片讲评》第 14/22 页，还剩 8 页", mid.formatSummary())
        val done = ClassProgressInfo("c1", "高三通选1", "cw1", "555芯片讲评", "555.pdf", 22, 22, 0, "")
        assertEquals("《555芯片讲评》已讲完（共 22 页）", done.formatSummary())
    }

    @Test
    fun staggeredGradeLunchAndDifferentWeekendBellsResolveExactTimes() {
        val g2Bell = BellSchedule(
            id = "g2-bell",
            name = "高二作息",
            periods = listOf(
                PeriodSlot(5, "第4节", "morning", "10:40", "11:20"),
                PeriodSlot(6, "第5节", "afternoon", "13:15", "13:55")
            )
        )
        val g3Bell = BellSchedule(
            id = "g3-bell",
            name = "高三作息",
            periods = listOf(
                PeriodSlot(5, "第4节", "morning", "10:50", "11:30"),
                PeriodSlot(6, "第5节", "afternoon", "13:30", "14:10")
            )
        )
        val satBell = BellSchedule(
            id = "sat-bell",
            name = "周六补课作息",
            periods = listOf(
                PeriodSlot(5, "第4节", "morning", "11:05", "11:50"),
                PeriodSlot(6, "第5节", "afternoon", "13:45", "14:30")
            )
        )
        val sched = TeacherSchedule(
            term = TermConfig(startMonday = "2026-02-23", totalWeeks = 20),
            activeBellId = "g3-bell",
            weekdayBellMap = mapOf(6 to "sat-bell"),
            gradeBellRules = listOf(
                GradeBellRule("高二", "g2-bell"),
                GradeBellRule("高三", "g3-bell")
            ),
            bellSchedules = listOf(g2Bell, g3Bell, satBell),
            courses = listOf(
                CourseRule(id = "c1", className = "高二2804", subject = "通用技术", dayOfWeek = 1, startPeriod = 5),
                CourseRule(id = "c2", className = "高三通选1", subject = "通用技术", dayOfWeek = 1, startPeriod = 6),
                CourseRule(id = "c3", className = "高三通选1", subject = "通用技术", dayOfWeek = 6, startPeriod = 6)
            )
        )

        // Monday: 高二 uses g2-bell (10:40), 高三 uses g3-bell (13:30)
        val mon = ScheduleEngine.resolveDay(sched, LocalDate.of(2026, 2, 23))
        assertEquals("10:40", mon.sessions[0].startTime.toString())
        assertEquals("13:30", mon.sessions[1].startTime.toString())

        // Saturday: 高三 Saturday class uses sat-bell (13:45) instead of weekday g3-bell!
        val sat = ScheduleEngine.resolveDay(sched, LocalDate.of(2026, 2, 28))
        assertEquals("13:45", sat.sessions[0].startTime.toString())

        // JSON round-trip preserves weekdayBellMap & gradeBellRules
        val parsed = ScheduleJson.parseSchedule(ScheduleJson.toJson(sched))
        assertEquals("sat-bell", parsed.weekdayBellMap[6])
        assertEquals(2, parsed.gradeBellRules.size)
    }
}
