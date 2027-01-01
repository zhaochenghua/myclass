package cn.edu.nb3.myclass.schedule

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import cn.edu.nb3.myclass.MainActivity
import cn.edu.nb3.myclass.R
import java.time.LocalDate
import java.time.format.DateTimeFormatter

object ClassAlarmScheduler {

    const val ACTION_CLASS_REMINDER = "cn.edu.nb3.myclass.action.CLASS_REMINDER"
    const val ACTION_SNOOZE_REMINDER = "cn.edu.nb3.myclass.action.SNOOZE_REMINDER"
    const val ACTION_DISMISS_REMINDER = "cn.edu.nb3.myclass.action.DISMISS_REMINDER"
    const val ACTION_WIDGET_TICK = "cn.edu.nb3.myclass.action.SCHEDULE_WIDGET_TICK"

    const val EXTRA_UID = "uid"
    const val EXTRA_CLASS_ID = "class_id"
    const val EXTRA_CLASS_NAME = "class_name"
    const val EXTRA_SUBJECT = "subject"
    const val EXTRA_TYPE = "type"
    const val EXTRA_LOCATION = "location"
    const val EXTRA_PERIOD_RANGE = "period_range"
    const val EXTRA_START_TIME = "start_time"
    const val EXTRA_END_TIME = "end_time"
    const val EXTRA_LEAD_MINUTES = "lead_minutes"
    const val EXTRA_BADGE = "badge"
    const val EXTRA_NOTE = "note"
    const val EXTRA_SOURCE_HINT = "source_hint"
    const val EXTRA_IS_SNOOZE = "is_snooze"
    const val EXTRA_NOTIF_ID = "notif_id"

    const val CHANNEL_SOUND = "myclass_class_reminder_sound_v1"
    const val CHANNEL_SILENT = "myclass_class_reminder_silent_v1"

    private const val REQ_NEXT_REMINDER = 41001
    private const val REQ_WIDGET_TICK = 41002
    private const val REQ_SNOOZE_BASE = 41100
    private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return

        val soundCh = NotificationChannel(
            CHANNEL_SOUND,
            "上课前提醒（响铃+震动）",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "提前提醒即将开始的课程、教室以及该班上节课课件进度"
            enableVibration(true)
            vibrationPattern = longArrayOf(0L, 260L, 140L, 260L)
        }
        val silentCh = NotificationChannel(
            CHANNEL_SILENT,
            "上课前提醒（静音震动模式）",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "课间安静提醒（不响铃，仅横幅与轻震动）"
            setSound(null, null)
            enableVibration(true)
            vibrationPattern = longArrayOf(0L, 200L, 120L, 200L)
        }
        nm.createNotificationChannel(soundCh)
        nm.createNotificationChannel(silentCh)
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun canScheduleExactAlarms(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val am = context.getSystemService(AlarmManager::class.java) ?: return false
        return am.canScheduleExactAlarms()
    }

    fun isIgnoringBatteryOptimizations(context: Context): Boolean {
        val pm = context.getSystemService(PowerManager::class.java) ?: return true
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    fun rescheduleAll(context: Context) {
        val app = context.applicationContext
        ensureChannels(app)
        val schedule = ScheduleStore.load(app)
        val am = app.getSystemService(AlarmManager::class.java) ?: return
        val now = System.currentTimeMillis()

        // 1. 取消旧的课前提醒闹钟
        val cancelIntent = Intent(app, ClassReminderReceiver::class.java).setAction(ACTION_CLASS_REMINDER)
        val oldPi = PendingIntent.getBroadcast(
            app,
            REQ_NEXT_REMINDER,
            cancelIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        if (oldPi != null) {
            am.cancel(oldPi)
            oldPi.cancel()
        }

        // 2. 预约下一次课前提醒
        val next = ScheduleEngine.findNextReminderTrigger(schedule, now)
        if (next != null) {
            val s = next.session
            val fireIntent = Intent(app, ClassReminderReceiver::class.java).apply {
                action = ACTION_CLASS_REMINDER
                putExtra(EXTRA_UID, s.uid)
                putExtra(EXTRA_CLASS_ID, s.classId)
                putExtra(EXTRA_CLASS_NAME, s.className)
                putExtra(EXTRA_SUBJECT, s.subject)
                putExtra(EXTRA_TYPE, s.type)
                putExtra(EXTRA_LOCATION, s.location)
                putExtra(EXTRA_PERIOD_RANGE, s.periodRangeText())
                putExtra(EXTRA_START_TIME, s.startTime.format(TIME_FMT))
                putExtra(EXTRA_END_TIME, s.endTime.format(TIME_FMT))
                putExtra(EXTRA_LEAD_MINUTES, next.leadMinutes)
                putExtra(EXTRA_BADGE, s.badge)
                putExtra(EXTRA_NOTE, s.note)
                putExtra(EXTRA_SOURCE_HINT, s.sourceHint)
                putExtra(EXTRA_IS_SNOOZE, false)
            }
            val pi = PendingIntent.getBroadcast(
                app,
                REQ_NEXT_REMINDER,
                fireIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            scheduleExactAlarmCompat(app, am, next.triggerAtMillis, pi, useAlarmClock = true)
        }

        // 3. 预约下一次桌面小工具刷新（上课/下课切换或次日零点）
        val nextTick = ScheduleEngine.findNextWidgetRefreshMillis(schedule, now)
        val tickIntent = Intent(app, ClassReminderReceiver::class.java).setAction(ACTION_WIDGET_TICK)
        val tickPi = PendingIntent.getBroadcast(
            app,
            REQ_WIDGET_TICK,
            tickIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        scheduleExactAlarmCompat(app, am, nextTick, tickPi, useAlarmClock = false)
    }

    fun scheduleSnooze(context: Context, sourceIntent: Intent, minutes: Int = 5) {
        val app = context.applicationContext
        val am = app.getSystemService(AlarmManager::class.java) ?: return
        val fireAt = System.currentTimeMillis() + minutes * 60_000L
        val snoozeIntent = Intent(app, ClassReminderReceiver::class.java).apply {
            action = ACTION_CLASS_REMINDER
            putExtra(EXTRA_UID, sourceIntent.getStringExtra(EXTRA_UID) ?: "")
            putExtra(EXTRA_CLASS_ID, sourceIntent.getStringExtra(EXTRA_CLASS_ID) ?: "")
            putExtra(EXTRA_CLASS_NAME, sourceIntent.getStringExtra(EXTRA_CLASS_NAME) ?: "")
            putExtra(EXTRA_SUBJECT, sourceIntent.getStringExtra(EXTRA_SUBJECT) ?: "")
            putExtra(EXTRA_TYPE, sourceIntent.getStringExtra(EXTRA_TYPE) ?: "")
            putExtra(EXTRA_LOCATION, sourceIntent.getStringExtra(EXTRA_LOCATION) ?: "")
            putExtra(EXTRA_PERIOD_RANGE, sourceIntent.getStringExtra(EXTRA_PERIOD_RANGE) ?: "")
            putExtra(EXTRA_START_TIME, sourceIntent.getStringExtra(EXTRA_START_TIME) ?: "")
            putExtra(EXTRA_END_TIME, sourceIntent.getStringExtra(EXTRA_END_TIME) ?: "")
            putExtra(EXTRA_LEAD_MINUTES, minutes)
            putExtra(EXTRA_BADGE, sourceIntent.getStringExtra(EXTRA_BADGE) ?: "")
            putExtra(EXTRA_NOTE, sourceIntent.getStringExtra(EXTRA_NOTE) ?: "")
            putExtra(EXTRA_SOURCE_HINT, sourceIntent.getStringExtra(EXTRA_SOURCE_HINT) ?: "")
            putExtra(EXTRA_IS_SNOOZE, true)
        }
        val reqCode = REQ_SNOOZE_BASE + ((System.currentTimeMillis() / 1000L) % 500).toInt()
        val pi = PendingIntent.getBroadcast(
            app,
            reqCode,
            snoozeIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        scheduleExactAlarmCompat(app, am, fireAt, pi, useAlarmClock = true)
    }

    private fun scheduleExactAlarmCompat(
        context: Context,
        am: AlarmManager,
        triggerAtMillis: Long,
        pi: PendingIntent,
        useAlarmClock: Boolean
    ) {
        val exactOk = canScheduleExactAlarms(context)
        try {
            if (exactOk && useAlarmClock) {
                val showIntent = Intent(context, MainActivity::class.java).apply {
                    putExtra(MainActivity.EXTRA_OPEN_SCHEDULE, true)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                val showPi = PendingIntent.getActivity(
                    context,
                    41009,
                    showIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                am.setAlarmClock(AlarmManager.AlarmClockInfo(triggerAtMillis, showPi), pi)
            } else if (exactOk) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            }
        } catch (_: SecurityException) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
        }
    }

    fun showReminderNotification(context: Context, intent: Intent, progress: ClassProgressInfo?) {
        val app = context.applicationContext
        ensureChannels(app)
        if (!hasNotificationPermission(app)) return

        val schedule = ScheduleStore.load(app)
        val rem = schedule.reminder
        val className = intent.getStringExtra(EXTRA_CLASS_NAME).orEmpty()
        val subject = intent.getStringExtra(EXTRA_SUBJECT).orEmpty()
        val type = intent.getStringExtra(EXTRA_TYPE).orEmpty()
        val location = intent.getStringExtra(EXTRA_LOCATION).orEmpty()
        val periodRange = intent.getStringExtra(EXTRA_PERIOD_RANGE).orEmpty()
        val startTime = intent.getStringExtra(EXTRA_START_TIME).orEmpty()
        val endTime = intent.getStringExtra(EXTRA_END_TIME).orEmpty()
        val leadMin = intent.getIntExtra(EXTRA_LEAD_MINUTES, rem.leadMinutes)
        val badge = intent.getStringExtra(EXTRA_BADGE).orEmpty()
        val note = intent.getStringExtra(EXTRA_NOTE).orEmpty()
        val sourceHint = intent.getStringExtra(EXTRA_SOURCE_HINT).orEmpty()
        val isSnooze = intent.getBooleanExtra(EXTRA_IS_SNOOZE, false)

        val targetTitle = className.ifBlank { subject }.ifBlank { type }.ifBlank { "课程" }
        val prefix = if (isSnooze) "再次提醒" else "${leadMin}分钟后上课"
        val badgePrefix = when (badge) {
            "加" -> "[临时加课] "
            "调" -> "[调课] "
            else -> ""
        }
        val title = "$prefix · $badgePrefix$targetTitle（$periodRange $startTime）"

        val metaParts = mutableListOf<String>()
        if (subject.isNotBlank() && subject != targetTitle) metaParts.add(subject)
        if (location.isNotBlank()) metaParts.add("地点：$location")
        if (startTime.isNotBlank() && endTime.isNotBlank()) metaParts.add("$startTime-$endTime")
        if (sourceHint.isNotBlank()) metaParts.add(sourceHint)
        val line1 = metaParts.joinToString(" · ").ifBlank { "请提前做好上课准备" }

        val progressLine = if (rem.showLastProgress) {
            if (progress != null) {
                "上节进度：${progress.formatSummary()}"
            } else if (className.isNotBlank()) {
                "上节进度：暂无「$className」的课件播放记录"
            } else ""
        } else ""

        val lines = mutableListOf(line1)
        if (progressLine.isNotBlank()) lines.add(progressLine)
        if (note.isNotBlank()) lines.add("备注：$note")
        val bigText = lines.joinToString("\n")
        val shortText = if (progressLine.isNotBlank()) progressLine else line1

        val notifId = 42000 + ((intent.getStringExtra(EXTRA_UID) ?: title).hashCode() and 0x0FFF)

        val openIntent = Intent(app, MainActivity::class.java).apply {
            putExtra(MainActivity.EXTRA_OPEN_SCHEDULE, false)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val openPi = PendingIntent.getActivity(
            app,
            notifId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val snoozeIntent = Intent(app, ClassReminderReceiver::class.java).apply {
            action = ACTION_SNOOZE_REMINDER
            putExtras(intent)
            putExtra(EXTRA_NOTIF_ID, notifId)
        }
        val snoozePi = PendingIntent.getBroadcast(
            app,
            notifId + 10000,
            snoozeIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val dismissIntent = Intent(app, ClassReminderReceiver::class.java).apply {
            action = ACTION_DISMISS_REMINDER
            putExtra(EXTRA_NOTIF_ID, notifId)
        }
        val dismissPi = PendingIntent.getBroadcast(
            app,
            notifId + 20000,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val useSilent = rem.silentMode || !rem.sound
        val channelId = if (useSilent) CHANNEL_SILENT else CHANNEL_SOUND
        val builder = NotificationCompat.Builder(app, channelId)
            .setSmallIcon(R.drawable.ic_stat_screen_share)
            .setContentTitle(title)
            .setContentText(shortText)
            .setStyle(NotificationCompat.BigTextStyle().bigText(bigText).setBigContentTitle(title))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(openPi)
            .addAction(0, "5分钟后再提醒", snoozePi)
            .addAction(0, "知道了", dismissPi)

        if (!rem.vibrate) {
            builder.setVibrate(longArrayOf(0L))
        }

        val nm = app.getSystemService(NotificationManager::class.java) ?: return
        nm.notify(notifId, builder.build())
    }

    /** 在设置页点击「测试提醒」时立即发送一条真实效果的通知（优先使用下一节课与真实进度）。 */
    fun sendTestNotification(context: Context): Boolean {
        val app = context.applicationContext
        if (!hasNotificationPermission(app)) return false
        val schedule = ScheduleStore.load(app)
        val next = ScheduleEngine.findNextReminderTrigger(schedule, System.currentTimeMillis())
        val sampleSession = next?.session
            ?: ScheduleEngine.resolveDay(schedule, LocalDate.now()).sessions.firstOrNull()

        val testIntent = Intent(ACTION_CLASS_REMINDER).apply {
            putExtra(EXTRA_UID, "test-preview")
            putExtra(EXTRA_CLASS_ID, sampleSession?.classId ?: "")
            putExtra(EXTRA_CLASS_NAME, sampleSession?.className?.ifBlank { "高三通选1" } ?: "高三通选1")
            putExtra(EXTRA_SUBJECT, sampleSession?.subject?.ifBlank { "通用技术" } ?: "通用技术")
            putExtra(EXTRA_TYPE, sampleSession?.type ?: "正课")
            putExtra(EXTRA_LOCATION, sampleSession?.location?.ifBlank { "通用技术实验室2" } ?: "通用技术实验室2")
            putExtra(EXTRA_PERIOD_RANGE, sampleSession?.periodRangeText() ?: "第3节")
            putExtra(EXTRA_START_TIME, sampleSession?.startTime?.format(TIME_FMT) ?: "09:55")
            putExtra(EXTRA_END_TIME, sampleSession?.endTime?.format(TIME_FMT) ?: "10:35")
            putExtra(EXTRA_LEAD_MINUTES, schedule.reminder.leadMinutes)
            putExtra(EXTRA_BADGE, sampleSession?.badge ?: "")
            putExtra(EXTRA_NOTE, sampleSession?.note?.ifBlank { "测试提醒（实际将按课表准时弹出）" } ?: "测试提醒（实际将按课表准时弹出）")
            putExtra(EXTRA_SOURCE_HINT, sampleSession?.sourceHint ?: "")
            putExtra(EXTRA_IS_SNOOZE, false)
        }
        val realProgress = sampleSession?.let {
            ScheduleStore.lookupClassProgress(app, it.classId, it.className)
        } ?: ClassProgressInfo(
            classId = "",
            className = testIntent.getStringExtra(EXTRA_CLASS_NAME) ?: "",
            coursewareId = "demo",
            title = "555芯片综合电路讲评（示例）",
            fileName = "555芯片综合电路讲评.pdf",
            page = 14,
            pageCount = 22,
            remaining = 8,
            updatedAt = ""
        )
        showReminderNotification(app, testIntent, realProgress)
        return true
    }

    fun refreshAllWidgets(context: Context) {
        val app = context.applicationContext
        val mgr = AppWidgetManager.getInstance(app)
        val weekIds = mgr.getAppWidgetIds(ComponentName(app, WeekTimetableWidgetProvider::class.java))
        if (weekIds.isNotEmpty()) {
            WeekTimetableWidgetProvider.updateWidgets(app, mgr, weekIds)
        }
        val todayIds = mgr.getAppWidgetIds(ComponentName(app, TodayScheduleWidgetProvider::class.java))
        if (todayIds.isNotEmpty()) {
            TodayScheduleWidgetProvider.updateWidgets(app, mgr, todayIds)
            mgr.notifyAppWidgetViewDataChanged(todayIds, cn.edu.nb3.myclass.R.id.widgetTodayList)
        }
        val nextIds = mgr.getAppWidgetIds(ComponentName(app, NextClassWidgetProvider::class.java))
        if (nextIds.isNotEmpty()) {
            NextClassWidgetProvider.updateWidgets(app, mgr, nextIds)
        }
        val compactIds = mgr.getAppWidgetIds(ComponentName(app, CompactWeekWidgetProvider::class.java))
        if (compactIds.isNotEmpty()) {
            CompactWeekWidgetProvider.updateWidgets(app, mgr, compactIds)
        }
    }
}
