package cn.edu.nb3.myclass.schedule

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import cn.edu.nb3.myclass.R
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter

/**
 * 「今日课程」桌面小工具的原生可滚动列表适配器：
 * 采用矢量字体与原生 ProgressBar，支持全天课程上下滑动浏览，不截断、不发虚。
 */
class TodayScheduleRemoteViewsService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory =
        TodayListFactory(applicationContext)
}

private class TodayListFactory(private val context: Context) : RemoteViewsService.RemoteViewsFactory {

    private val timeFmt = DateTimeFormatter.ofPattern("HH:mm")
    private var schedule: TeacherSchedule = defaultZhejiangSchedule()
    private var sessions: List<ResolvedSession> = emptyList()
    private var activeUid: String? = null
    private var nextUid: String? = null
    private var nowTime: LocalTime = LocalTime.now()

    override fun onCreate() {
        reload()
    }

    override fun onDataSetChanged() {
        reload()
    }

    private fun reload() {
        schedule = ScheduleStore.load(context)
        val today = LocalDate.now()
        nowTime = LocalTime.now()
        val day = ScheduleEngine.resolveDay(schedule, today)
        val all = day.sessions
        activeUid = all.firstOrNull { nowTime >= it.startTime && nowTime <= it.endTime }?.uid
        nextUid = all.firstOrNull { nowTime < it.startTime }?.uid
        // 未结束的课程排在前面，已上完的课程排在后面供老师随时回看
        val upcoming = all.filter { nowTime <= it.endTime }
        val finished = all.filter { nowTime > it.endTime }
        sessions = upcoming + finished
    }

    override fun onDestroy() {
        sessions = emptyList()
    }

    override fun getCount(): Int = sessions.size

    override fun getViewAt(position: Int): RemoteViews {
        val rv = RemoteViews(context.packageName, R.layout.widget_today_item)
        val s = sessions.getOrNull(position) ?: return rv
        val pal = WidgetStyle.resolvePalette(context)

        val isNow = s.uid == activeUid
        val isNext = s.uid == nextUid
        val isFinished = nowTime.isAfter(s.endTime)
        val accent = WidgetStyle.parseSafeColor(s.color, s.displayTitle())

        val itemBg = when {
            isNow || isNext -> if (pal.isLight) R.drawable.bg_widget_item_highlight_light else R.drawable.bg_widget_item_highlight_dark
            else -> if (pal.isLight) R.drawable.bg_widget_item_light else R.drawable.bg_widget_item_dark
        }
        rv.setInt(R.id.widgetItemRoot, "setBackgroundResource", itemBg)
        rv.setInt(R.id.widgetItemAccentBar, "setBackgroundColor", if (isFinished && !isNow) WidgetStyle.withAlpha(accent, 0x80) else accent)

        rv.setTextViewText(R.id.widgetItemTime, s.startTime.format(timeFmt))
        rv.setTextColor(R.id.widgetItemTime, if (isNow || isNext) pal.accent else if (isFinished) pal.textMuted else pal.textPrimary)

        rv.setTextViewText(R.id.widgetItemPeriod, s.periodLabel.take(4))
        rv.setTextColor(R.id.widgetItemPeriod, pal.textMuted)

        val locSuffix = s.location.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""
        val subjSuffix = s.subject.takeIf { it.isNotBlank() && it != s.displayTitle() && locSuffix.isEmpty() }?.let { " · $it" } ?: ""
        rv.setTextViewText(R.id.widgetItemTitle, "${s.displayTitle()}$locSuffix$subjSuffix")
        rv.setTextColor(R.id.widgetItemTitle, if (isFinished && !isNow) pal.textSecondary else pal.textPrimary)

        val badgeText = when {
            isNow -> "上课中"
            isNext -> "下节"
            s.badge == "加" -> "加课"
            s.badge == "调" -> "调课"
            isFinished -> "已完"
            else -> ""
        }
        if (badgeText.isNotEmpty()) {
            rv.setViewVisibility(R.id.widgetItemBadge, View.VISIBLE)
            rv.setTextViewText(R.id.widgetItemBadge, badgeText)
            val pillBg = if (isNow) R.drawable.bg_widget_pill_green else R.drawable.bg_widget_pill_accent
            rv.setInt(R.id.widgetItemBadge, "setBackgroundResource", pillBg)
            val pillColor = when {
                isNow -> pal.activeGreen
                s.badge == "加" -> Color.parseColor("#F97316")
                s.badge == "调" -> Color.parseColor("#F43F5E")
                isFinished -> pal.textMuted
                else -> pal.accent
            }
            rv.setTextColor(R.id.widgetItemBadge, pillColor)
        } else {
            rv.setViewVisibility(R.id.widgetItemBadge, View.GONE)
        }

        val prog = if (schedule.reminder.showLastProgress) {
            ScheduleStore.lookupClassProgress(context, s.classId, s.className)
        } else null
        if (prog != null) {
            rv.setTextViewText(R.id.widgetItemSub, "上节：${prog.formatSummary()}")
            rv.setTextColor(R.id.widgetItemSub, if (isNow || isNext) pal.accent else pal.textSecondary)
            if (prog.pageCount > 0) {
                val pct = ((prog.page * 100) / prog.pageCount).coerceIn(1, 100)
                rv.setViewVisibility(R.id.widgetItemProgress, View.VISIBLE)
                rv.setProgressBar(R.id.widgetItemProgress, 100, pct, false)
            } else {
                rv.setViewVisibility(R.id.widgetItemProgress, View.GONE)
            }
        } else {
            val subText = when {
                s.note.isNotBlank() -> s.note
                s.sourceHint.isNotBlank() -> s.sourceHint
                else -> "${s.startTime.format(timeFmt)} - ${s.endTime.format(timeFmt)}"
            }
            rv.setTextViewText(R.id.widgetItemSub, subText)
            rv.setTextColor(R.id.widgetItemSub, pal.textMuted)
            rv.setViewVisibility(R.id.widgetItemProgress, View.GONE)
        }

        // 点击列表项打开课表详情
        rv.setOnClickFillInIntent(R.id.widgetItemRoot, Intent())
        return rv
    }

    override fun getLoadingView(): RemoteViews? = null
    override fun getViewTypeCount(): Int = 1
    override fun getItemId(position: Int): Long = position.toLong()
    override fun hasStableIds(): Boolean = false
}
