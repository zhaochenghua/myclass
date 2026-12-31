package cn.edu.nb3.myclass.schedule

import android.app.AlarmManager
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/**
 * 接收上课提醒闹钟、5分钟贪睡、关闭通知、桌面小工具定时刷新，以及系统重启/改时区/改时间/升级包后的自动重排。
 */
class ClassReminderReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val app = context.applicationContext

        when (action) {
            ClassAlarmScheduler.ACTION_CLASS_REMINDER -> {
                val pending = goAsync()
                thread(name = "myclass-reminder-fire") {
                    try {
                        val schedule = ScheduleStore.load(app)
                        val classId = intent.getStringExtra(ClassAlarmScheduler.EXTRA_CLASS_ID).orEmpty()
                        val className = intent.getStringExtra(ClassAlarmScheduler.EXTRA_CLASS_NAME).orEmpty()
                        var progress: ClassProgressInfo? = null
                        if (schedule.reminder.showLastProgress && (classId.isNotBlank() || className.isNotBlank())) {
                            // 优先在线拉取最新课件页码（兼容电脑/iPad 上刚讲完课），离线/超时自动兜底本地缓存
                            ScheduleStore.refreshLiveClassProgress(app, timeoutMs = 2800L)
                            progress = ScheduleStore.lookupClassProgress(app, classId, className)
                        }
                        ClassAlarmScheduler.showReminderNotification(app, intent, progress)
                        ClassAlarmScheduler.rescheduleAll(app)
                        ClassAlarmScheduler.refreshAllWidgets(app)
                    } finally {
                        pending.finish()
                    }
                }
            }

            ClassAlarmScheduler.ACTION_SNOOZE_REMINDER -> {
                val notifId = intent.getIntExtra(ClassAlarmScheduler.EXTRA_NOTIF_ID, -1)
                if (notifId > 0) {
                    app.getSystemService(NotificationManager::class.java)?.cancel(notifId)
                }
                ClassAlarmScheduler.scheduleSnooze(app, intent, minutes = 5)
            }

            ClassAlarmScheduler.ACTION_DISMISS_REMINDER -> {
                val notifId = intent.getIntExtra(ClassAlarmScheduler.EXTRA_NOTIF_ID, -1)
                if (notifId > 0) {
                    app.getSystemService(NotificationManager::class.java)?.cancel(notifId)
                }
            }

            ClassAlarmScheduler.ACTION_WIDGET_TICK -> {
                val pending = goAsync()
                thread(name = "myclass-widget-tick") {
                    try {
                        ScheduleStore.refreshLiveClassProgress(app, timeoutMs = 2000L)
                        ClassAlarmScheduler.refreshAllWidgets(app)
                        ClassAlarmScheduler.rescheduleAll(app)
                    } finally {
                        pending.finish()
                    }
                }
            }

            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_DATE_CHANGED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> {
                ClassAlarmScheduler.rescheduleAll(app)
                ClassAlarmScheduler.refreshAllWidgets(app)
            }
        }
    }
}
