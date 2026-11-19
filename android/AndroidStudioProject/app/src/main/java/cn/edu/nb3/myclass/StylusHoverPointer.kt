package cn.edu.nb3.myclass

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View

/** Position and radius use the same document coordinates as the surface's ink. */
data class HoverPointerPosition(val x: Float, val y: Float, val radius: Float)

/** Transient overlay shared by recording, courseware and the infinite board. */
internal class StylusHoverPointer(
    private val view: View,
    private val normalize: (Float, Float, Float) -> HoverPointerPosition?
) {
    var onChanged: ((HoverPointerPosition?) -> Unit)? = null
    var enabled = false
        set(value) { field = value; if (!value) clear() }
    private val radius = 10f * view.resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(64, 239, 35, 60) }
    private var visible = false
    private var x = 0f
    private var y = 0f
    private var lastSentAt = 0L

    /** 大屏上的光点要跟着笔走：50ms（20Hz）一条会明显跳格，16ms ≈ 每帧一次才顺。 */
    private companion object { const val MIN_SEND_INTERVAL_MS = 16L }
    private val heartbeat = object : Runnable {
        override fun run() {
            if (!visible) return
            publish()
            if (visible) view.postDelayed(this, 400L)
        }
    }

    fun clear() {
        if (!visible) return
        visible = false
        view.removeCallbacks(heartbeat)
        onChanged?.invoke(null)
        view.invalidate()
    }

    fun handle(event: MotionEvent, touching: Boolean): Boolean {
        val tool = event.getToolType(0)
        if (!enabled || (tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_ERASER)) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE -> {
                if (touching || normalize(event.x, event.y, radius) == null) { clear(); return true }
                val first = !visible
                visible = true
                x = event.x
                y = event.y
                if (first || SystemClock.uptimeMillis() - lastSentAt >= MIN_SEND_INTERVAL_MS) publish()
                if (first) view.postDelayed(heartbeat, 400L)
                view.invalidate()
            }
            MotionEvent.ACTION_HOVER_EXIT -> clear()
        }
        return true
    }

    private fun publish() {
        val position = normalize(x, y, radius) ?: run { clear(); return }
        lastSentAt = SystemClock.uptimeMillis()
        onChanged?.invoke(position)
    }

    fun draw(canvas: Canvas) {
        // One flat color at 25% opacity; no outline or opaque center to cover text.
        if (visible) canvas.drawCircle(x, y, radius, paint)
    }
}
