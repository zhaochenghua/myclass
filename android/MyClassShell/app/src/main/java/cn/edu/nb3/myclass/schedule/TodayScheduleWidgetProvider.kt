package cn.edu.nb3.myclass.schedule

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.RemoteViews
import cn.edu.nb3.myclass.MainActivity
import cn.edu.nb3.myclass.R
import java.time.Duration
import java.time.LocalDate
import java.time.LocalTime

/**
 * 桌面小工具 2：「今日课程与进度」（原生可上下滚动列表 + 实时倒计时胶囊 + Material You 动态取色）。
 */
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
            val now = LocalTime.now()
            val day = ScheduleEngine.resolveDay(schedule, today)
            val pal = WidgetStyle.resolvePalette(context)
            val bgRes = WidgetStyle.cardBackgroundRes(context)
            val btnRes = WidgetStyle.btnBackgroundRes(context)

            val dateTitle = "${today.monthValue}月${today.dayOfMonth}日 ${ScheduleEngine.weekdayLabel(day.dayOfWeek)}"
            val weekPart = if (day.weekNumber in 1..schedule.term.totalWeeks) "第${day.weekNumber}周" else if (day.weekNumber <= 0) "未开学" else "第${day.weekNumber}周"
            val tagPart = when {
                day.isHoliday -> " · ${day.holidayNote}"
                day.workdayAsDayOfWeek > 0 -> " · 补${ScheduleEngine.weekdayLabel(day.workdayAsDayOfWeek)}"
                else -> " · ${day.sessions.size}节"
            }

            val activeSession = day.sessions.firstOrNull { now >= it.startTime && now <= it.endTime }
            val nextSession = day.sessions.firstOrNull { now < it.startTime }
            val (pillText, pillBg, pillColor) = when {
                day.isHoliday && day.sessions.isEmpty() -> Triple("放假", R.drawable.bg_widget_pill_accent, pal.accent)
                activeSession != null -> Triple("上课中", R.drawable.bg_widget_pill_green, pal.activeGreen)
                nextSession != null -> {
                    val mins = Duration.between(now, nextSession.startTime).toMinutes().coerceAtLeast(1)
                    val durStr = if (mins >= 60) "${mins / 60}h${mins % 60}m后" else "${mins}分钟后"
                    Triple(durStr, R.drawable.bg_widget_pill_accent, pal.accent)
                }
                day.sessions.isEmpty() -> Triple("无课", R.drawable.bg_widget_pill_accent, pal.textMuted)
                else -> Triple("已结课", R.drawable.bg_widget_pill_green, pal.activeGreen)
            }

            val outOfTerm = !day.isHoliday && schedule.courses.isNotEmpty() &&
                (day.weekNumber < 1 || day.weekNumber > schedule.term.totalWeeks)
            val emptyText = when {
                day.isHoliday -> "今日已标记「${day.holidayNote}」，点击进入课表管理"
                outOfTerm -> "第${day.weekNumber}周已超出学期（共${schedule.term.totalWeeks}周），点击调整起始周"
                else -> "今日暂无排课，点击进入课表或临时加课"
            }

            for (appWidgetId in appWidgetIds) {
                val views = RemoteViews(context.packageName, R.layout.widget_today_schedule)
                views.setInt(R.id.widgetTodayRoot, "setBackgroundResource", bgRes)
                views.setInt(R.id.widgetTodayRefresh, "setBackgroundResource", btnRes)
                views.setTextColor(R.id.widgetTodayTitle, pal.headerText)
                views.setTextColor(R.id.widgetTodayRefresh, pal.accent)
                views.setTextViewText(R.id.widgetTodayTitle, "$dateTitle · $weekPart$tagPart")

                views.setTextViewText(R.id.widgetTodayStatusPill, pillText)
                views.setInt(R.id.widgetTodayStatusPill, "setBackgroundResource", pillBg)
                views.setTextColor(R.id.widgetTodayStatusPill, pillColor)

                val emptyBg = if (pal.isLight) R.drawable.bg_widget_item_light else R.drawable.bg_widget_item_dark
                views.setInt(R.id.widgetTodayEmpty, "setBackgroundResource", emptyBg)
                views.setTextColor(R.id.widgetTodayEmpty, pal.textSecondary)
                views.setTextViewText(R.id.widgetTodayEmpty, emptyText)

                // 绑定原生可滚动 ListView 适配器
                val svcIntent = Intent(context, TodayScheduleRemoteViewsService::class.java).apply {
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                    data = Uri.parse(toUri(Intent.URI_INTENT_SCHEME))
                }
                views.setRemoteAdapter(R.id.widgetTodayList, svcIntent)
                views.setEmptyView(R.id.widgetTodayList, R.id.widgetTodayEmpty)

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
                views.setOnClickPendingIntent(R.id.widgetTodayStatusPill, openPi)
                views.setOnClickPendingIntent(R.id.widgetTodayEmpty, openPi)
                views.setPendingIntentTemplate(R.id.widgetTodayList, openPi)

                mgr.updateAppWidget(appWidgetId, views)
            }
            if (appWidgetIds.isNotEmpty()) {
                mgr.notifyAppWidgetViewDataChanged(appWidgetIds, R.id.widgetTodayList)
            }
        }
    }
}
