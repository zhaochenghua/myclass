package cn.edu.nb3.myclass.schedule

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.RemoteViews
import cn.edu.nb3.myclass.MainActivity
import cn.edu.nb3.myclass.R
import java.time.LocalDate

class WeekTimetableWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        updateWidgets(context, appWidgetManager, appWidgetIds)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        updateWidgets(context, appWidgetManager, intArrayOf(appWidgetId))
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        for (id in appWidgetIds) ScheduleStore.clearWidgetWeekOffset(context, id)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val appWidgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) return
        val mgr = AppWidgetManager.getInstance(context)
        when (intent.action) {
            ACTION_PREV_WEEK -> {
                val cur = ScheduleStore.getWidgetWeekOffset(context, appWidgetId)
                ScheduleStore.setWidgetWeekOffset(context, appWidgetId, cur - 1)
                updateWidgets(context, mgr, intArrayOf(appWidgetId))
            }
            ACTION_NEXT_WEEK -> {
                val cur = ScheduleStore.getWidgetWeekOffset(context, appWidgetId)
                ScheduleStore.setWidgetWeekOffset(context, appWidgetId, cur + 1)
                updateWidgets(context, mgr, intArrayOf(appWidgetId))
            }
            ACTION_THIS_WEEK -> {
                ScheduleStore.setWidgetWeekOffset(context, appWidgetId, 0)
                updateWidgets(context, mgr, intArrayOf(appWidgetId))
            }
        }
    }

    companion object {
        const val ACTION_PREV_WEEK = "cn.edu.nb3.myclass.widget.WEEK_PREV"
        const val ACTION_NEXT_WEEK = "cn.edu.nb3.myclass.widget.WEEK_NEXT"
        const val ACTION_THIS_WEEK = "cn.edu.nb3.myclass.widget.WEEK_THIS"

        fun updateWidgets(context: Context, mgr: AppWidgetManager, appWidgetIds: IntArray) {
            val schedule = ScheduleStore.load(context)
            val today = LocalDate.now()
            val pal = WidgetStyle.resolvePalette(context)
            val bgRes = WidgetStyle.cardBackgroundRes(context)
            val btnRes = WidgetStyle.btnBackgroundRes(context)

            for (appWidgetId in appWidgetIds) {
                val offset = ScheduleStore.getWidgetWeekOffset(context, appWidgetId)
                val week = ScheduleEngine.resolveWeek(schedule, offset, today)
                val (wDp, hDp) = WidgetStyle.resolveWidgetSizeDp(
                    context,
                    mgr.getAppWidgetOptions(appWidgetId),
                    defaultW = 330,
                    defaultH = 340
                )
                val bodyHeightDp = (hDp - 44).coerceAtLeast(140)

                val weekLabel = when {
                    week.weekNumber <= 0 -> "未开学（距第1周 ${1 - week.weekNumber} 周）"
                    week.weekNumber > schedule.term.totalWeeks -> "第${week.weekNumber}周 · 已超学期"
                    else -> "第${week.weekNumber}周${if (offset == 0) " · 本周" else ""}"
                }
                val startD = week.weekStartMonday
                val endD = startD.plusDays((week.visibleDayCount - 1).toLong())
                val rangeLabel = "${startD.monthValue}/${startD.dayOfMonth} - ${endD.monthValue}/${endD.dayOfMonth} · ${week.bellSchedule.name}"

                val views = RemoteViews(context.packageName, R.layout.widget_week_schedule)
                views.setInt(R.id.widgetWeekRoot, "setBackgroundResource", bgRes)
                views.setInt(R.id.widgetWeekPrev, "setBackgroundResource", btnRes)
                views.setInt(R.id.widgetWeekNext, "setBackgroundResource", btnRes)
                views.setInt(R.id.widgetWeekManage, "setBackgroundResource", btnRes)
                views.setTextColor(R.id.widgetWeekTitle, pal.headerText)
                views.setTextColor(R.id.widgetWeekSub, pal.headerSubText)
                views.setTextColor(R.id.widgetWeekPrev, pal.btnText)
                views.setTextColor(R.id.widgetWeekNext, pal.btnText)
                views.setTextColor(R.id.widgetWeekManage, pal.accent)

                views.setTextViewText(R.id.widgetWeekTitle, weekLabel)
                views.setTextViewText(R.id.widgetWeekSub, rangeLabel)

                val bmp = WeekTimetableRenderer.render(context, schedule, offset, wDp - 6, bodyHeightDp)
                views.setImageViewBitmap(R.id.widgetWeekGridImage, bmp)

                views.setOnClickPendingIntent(R.id.widgetWeekPrev, actionPi(context, ACTION_PREV_WEEK, appWidgetId, 1))
                views.setOnClickPendingIntent(R.id.widgetWeekTitleBox, actionPi(context, ACTION_THIS_WEEK, appWidgetId, 2))
                views.setOnClickPendingIntent(R.id.widgetWeekNext, actionPi(context, ACTION_NEXT_WEEK, appWidgetId, 3))

                val openPi = openSchedulePi(context, appWidgetId)
                views.setOnClickPendingIntent(R.id.widgetWeekManage, openPi)
                views.setOnClickPendingIntent(R.id.widgetWeekGridImage, openPi)

                mgr.updateAppWidget(appWidgetId, views)
            }
        }

        private fun actionPi(context: Context, action: String, appWidgetId: Int, salt: Int): PendingIntent {
            val intent = Intent(context, WeekTimetableWidgetProvider::class.java).apply {
                this.action = action
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
            return PendingIntent.getBroadcast(
                context,
                appWidgetId * 10 + salt,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        private fun openSchedulePi(context: Context, appWidgetId: Int): PendingIntent {
            val intent = Intent(context, MainActivity::class.java).apply {
                putExtra(MainActivity.EXTRA_OPEN_SCHEDULE, true)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            return PendingIntent.getActivity(
                context,
                50000 + appWidgetId,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
    }
}
