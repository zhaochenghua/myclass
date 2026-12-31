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

/**
 * 桌面小工具 3：2x2 下节课与课件进度聚焦卡（支持自由缩放到 2x1 / 3x2 / 4x2）。
 */
class NextClassWidgetProvider : AppWidgetProvider() {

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

    companion object {
        fun updateWidgets(context: Context, mgr: AppWidgetManager, appWidgetIds: IntArray) {
            val schedule = ScheduleStore.load(context)
            val bgRes = WidgetStyle.cardBackgroundRes(context)

            for (appWidgetId in appWidgetIds) {
                val (wDp, hDp) = WidgetStyle.resolveWidgetSizeDp(
                    context,
                    mgr.getAppWidgetOptions(appWidgetId),
                    defaultW = 165,
                    defaultH = 165
                )

                val views = RemoteViews(context.packageName, R.layout.widget_next_class)
                views.setInt(R.id.widgetNextRoot, "setBackgroundResource", bgRes)

                val bmp = NextClassRenderer.renderBody(context, schedule, wDp, hDp, drawBg = false)
                views.setImageViewBitmap(R.id.widgetNextImage, bmp)

                val openIntent = Intent(context, MainActivity::class.java).apply {
                    putExtra(MainActivity.EXTRA_OPEN_SCHEDULE, true)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                val openPi = PendingIntent.getActivity(
                    context,
                    63000 + appWidgetId,
                    openIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                views.setOnClickPendingIntent(R.id.widgetNextRoot, openPi)
                views.setOnClickPendingIntent(R.id.widgetNextImage, openPi)

                mgr.updateAppWidget(appWidgetId, views)
            }
        }
    }
}
