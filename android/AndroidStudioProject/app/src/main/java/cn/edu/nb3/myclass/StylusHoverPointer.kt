package cn.edu.nb3.myclass

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View

/** Position and radius use the same document coordinates as the surface's ink. */
data class HoverPointerPosition(val x: Float, val y: Float, val radius: Float)

/**
 * Transient overlay shared by recording, courseware and the infinite board.
 *
 * 悬停位置只保留“最新一帧”：手写笔每帧可能送来多个事件，旧坐标没有回放价值。
 * 每个动画帧最多发一次；如果链路积压（[onChanged] 返回 false），这一帧直接丢弃，
 * 只把最新位置留到下一帧补发，避免网络卡顿恢复后大屏补放一段滞后轨迹。
 */
internal class StylusHoverPointer(
    private val view: View,
    private val normalize: (Float, Float, Float) -> HoverPointerPosition?
) {
    /** 返回 false 表示这一帧没发出去（发送队列积压），调用方会保留最新位置下一帧再试。 */
    var onChanged: ((HoverPointerPosition?) -> Boolean)? = null
    var enabled = false
        set(value) { field = value; if (!value) clear() }
    private val radius = 10f * view.resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(64, 239, 35, 60) }
    private var visible = false
    private var x = 0f
    private var y = 0f
    /** 单槽“最新位置”，永远只有一份，旧的直接覆盖。 */
    private var latest: HoverPointerPosition? = null
    private var flushPending = false

    private val flush = object : Runnable {
        override fun run() {
            flushPending = false
            val position = latest ?: return
            latest = null
            if (!visible) return
            if (onChanged?.invoke(position) == false && visible) {
                latest = position
                schedule()
            }
        }
    }

    private val heartbeat = object : Runnable {
        override fun run() {
            if (!visible) return
            // 笔停住时不再有移动事件：定期补发当前坐标，防止丢一条就留个残影。
            latest = normalize(x, y, radius)
            schedule()
            if (visible) view.postDelayed(this, 400L)
        }
    }

    fun clear() {
        latest = null
        // 视图可能在任何时候被摘下（换课件/关弹窗）：清掉待发的帧，避免 flushPending
        // 卡在 true 导致重新挂上后不再调度。
        flushPending = false
        view.removeCallbacks(flush)
        if (!visible) return
        visible = false
        view.removeCallbacks(heartbeat)
        // 隐藏要立刻发出，不经过合并，避免大屏留下一个擦不掉的光点。
        onChanged?.invoke(null)
        view.invalidate()
    }

    fun handle(event: MotionEvent, touching: Boolean): Boolean {
        val tool = event.getToolType(0)
        if (!enabled || (tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_ERASER)) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE -> {
                if (!touching) update(event.x, event.y)
            }
            // Some pens send a delayed hover-exit after contact begins.
            MotionEvent.ACTION_HOVER_EXIT -> if (!touching) clear()
        }
        return true
    }

    /** Contact uses the same transient overlay; it never becomes a saved ink stroke. */
    fun handleTouch(event: MotionEvent, pointerIndex: Int = 0) {
        if (event.actionMasked == MotionEvent.ACTION_CANCEL) { clear(); return }
        if (!enabled || pointerIndex !in 0 until event.pointerCount) return
        val tool = event.getToolType(pointerIndex)
        if (tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_ERASER) {
            if (event.actionMasked == MotionEvent.ACTION_DOWN) clear()
            return
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP ->
                update(event.getX(pointerIndex), event.getY(pointerIndex))
        }
    }

    private fun update(nextX: Float, nextY: Float) {
        val position = normalize(nextX, nextY, radius)
        if (position == null) { clear(); return }
        val first = !visible
        visible = true
        x = nextX
        y = nextY
        latest = position
        if (first) view.postDelayed(heartbeat, 400L)
        schedule()
        view.invalidate()
    }

    private fun schedule() {
        if (flushPending || latest == null) return
        flushPending = true
        view.postOnAnimation(flush)
    }

    fun draw(canvas: Canvas) {
        // One flat color at 25% opacity; no outline or opaque center to cover text.
        if (visible) canvas.drawCircle(x, y, radius, paint)
    }
}
