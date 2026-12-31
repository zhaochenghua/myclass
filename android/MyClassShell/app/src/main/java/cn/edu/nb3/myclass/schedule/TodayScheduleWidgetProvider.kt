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

class TodayScheduleWidgetProvider : AppWidgetProvider() {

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

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_REFRESH) {
            val mgr = AppWidgetManager.getInstance(context)
            val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            if (id != AppWidgetManager.INVALID_APPWIDGET_ID) {
                updateWidgets(context, mgr, intArrayOf(id))
            }
        }
    }

    companion object {
        const val ACTION_REFRESH = "cn.edu.nb3.myclass.widget.TODAY_REFRESH"

        fun updateWidgets(context: Context, mgr: AppWidgetManager, appWidgetIds: IntArray) {
            val schedule = ScheduleStore.load(context)
            val today = LocalDate.now()
            val day = ScheduleEngine.resolveDay(schedule, today)
            val pal = WidgetStyle.resolvePalette(context)
            val bgRes = WidgetStyle.cardBackgroundRes(context)
            val btnRes = WidgetStyle.btnBackgroundRes(context)

            val dateTitle = "${today.monthValue}月${today.dayOfMonth}日 ${ScheduleEngine.weekdayLabel(day.dayOfWeek)}"
            val weekPart = if (day.weekNumber in 1..schedule.term.totalWeeks) "第${day.weekNumber}周" else if (day.weekNumber <= 0) "未开学" else "第${day.weekNumber}周"
            val tagPart = when {
                day.isHoliday -> " · ${day.holidayNote}"
                day.workdayAsDayOfWeek > 0 -> " · 补${ScheduleEngine.weekdayLabel(day.workdayAsDayOfWeek)}"
                else -> " · ${day.sessions.size}节课"
            }

            for (appWidgetId in appWidgetIds) {
                val (wDp, hDp) = WidgetStyle.resolveWidgetSizeDp(
                    context,
                    mgr.getAppWidgetOptions(appWidgetId),
                    defaultW = 320,
                    defaultH = 165
                )
                val bodyH = (hDp - 38).coerceAtLeast(88)

                val views = RemoteViews(context.packageName, R.layout.widget_today_schedule)
                views.setInt(R.id.widgetTodayRoot, "setBackgroundResource", bgRes)
                views.setInt(R.id.widgetTodayRefresh, "setBackgroundResource", btnRes)
                views.setTextColor(R.id.widgetTodayTitle, pal.headerText)
                views.setTextColor(R.id.widgetTodayRefresh, pal.accent)
                views.setTextViewText(R.id.widgetTodayTitle, "$dateTitle · $weekPart$tagPart")

                val bmp = TodayScheduleRenderer.render(context, schedule, wDp - 4, bodyH)
                views.setImageViewBitmap(R.id.widgetTodayImage, bmp)

                val refreshIntent = Intent(context, TodayScheduleWidgetProvider::class.java).apply {
                    action = ACTION_REFRESH
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                }
                val refreshPi = PendingIntent.getBroadcast(
                    context,
                    60000 + appWidgetId,
                    refreshIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widgetTodayRefresh, refreshPi)

                val openIntent = Intent(context, MainActivity::class.java).apply {
                    putExtra(MainActivity.EXTRA_OPEN_SCHEDULE, true)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                val openPi = PendingIntent.getActivity(
                    context,
                    61000 + appWidgetId,
                    openIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widgetTodayTitle, openPi)
                views.setOnClickPendingIntent(R.id.widgetTodayImage, openPi)

                mgr.updateAppWidget(appWidgetId, views)
            }
        }
    }
}
