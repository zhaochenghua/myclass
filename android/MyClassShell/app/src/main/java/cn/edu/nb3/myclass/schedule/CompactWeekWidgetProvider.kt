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

/**
 * 桌面小工具 4：4x2 紧凑周课表（支持 3x2 / 4x2 / 5x2 / 4x3 缩放与上下周切换）。
 */
class CompactWeekWidgetProvider : AppWidgetProvider() {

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
        const val ACTION_PREV_WEEK = "cn.edu.nb3.myclass.widget.COMPACT_WEEK_PREV"
        const val ACTION_NEXT_WEEK = "cn.edu.nb3.myclass.widget.COMPACT_WEEK_NEXT"
        const val ACTION_THIS_WEEK = "cn.edu.nb3.myclass.widget.COMPACT_WEEK_THIS"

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
                    defaultH = 165
                )
                val bodyH = (hDp - 36).coerceAtLeast(88)

                val startD = week.weekStartMonday
                val endD = startD.plusDays((week.visibleDayCount - 1).toLong())
                val title = when {
                    week.weekNumber <= 0 -> "未开学"
                    week.weekNumber > schedule.term.totalWeeks -> "第${week.weekNumber}周（超期）"
                    else -> "第${week.weekNumber}周${if (offset == 0) " · 本周" else ""}"
                }
                val sub = "${startD.monthValue}/${startD.dayOfMonth}-${endD.monthValue}/${endD.dayOfMonth}"

                val views = RemoteViews(context.packageName, R.layout.widget_compact_week)
                views.setInt(R.id.widgetCompactRoot, "setBackgroundResource", bgRes)
                views.setInt(R.id.widgetCompactPrev, "setBackgroundResource", btnRes)
                views.setInt(R.id.widgetCompactNext, "setBackgroundResource", btnRes)
                views.setTextColor(R.id.widgetCompactTitle, pal.headerText)
                views.setTextColor(R.id.widgetCompactSub, pal.headerSubText)
                views.setTextColor(R.id.widgetCompactPrev, pal.btnText)
                views.setTextColor(R.id.widgetCompactNext, pal.btnText)
                views.setTextViewText(R.id.widgetCompactTitle, title)
                views.setTextViewText(R.id.widgetCompactSub, sub)

                val bmp = CompactWeekRenderer.render(context, schedule, offset, wDp - 4, bodyH)
                views.setImageViewBitmap(R.id.widgetCompactImage, bmp)

                views.setOnClickPendingIntent(R.id.widgetCompactPrev, actionPi(context, ACTION_PREV_WEEK, appWidgetId, 1))
                views.setOnClickPendingIntent(R.id.widgetCompactTitleBox, actionPi(context, ACTION_THIS_WEEK, appWidgetId, 2))
                views.setOnClickPendingIntent(R.id.widgetCompactNext, actionPi(context, ACTION_NEXT_WEEK, appWidgetId, 3))

                val openIntent = Intent(context, MainActivity::class.java).apply {
                    putExtra(MainActivity.EXTRA_OPEN_SCHEDULE, true)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                val openPi = PendingIntent.getActivity(
                    context,
                    65000 + appWidgetId,
                    openIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widgetCompactImage, openPi)

                mgr.updateAppWidget(appWidgetId, views)
            }
        }

        private fun actionPi(context: Context, action: String, appWidgetId: Int, salt: Int): PendingIntent {
            val intent = Intent(context, CompactWeekWidgetProvider::class.java).apply {
                this.action = action
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
            return PendingIntent.getBroadcast(
                context,
                70000 + appWidgetId * 10 + salt,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
    }
}
