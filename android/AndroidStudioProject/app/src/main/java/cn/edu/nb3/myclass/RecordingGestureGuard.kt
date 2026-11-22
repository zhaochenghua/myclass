package cn.edu.nb3.myclass

import android.graphics.Rect
import android.os.Build
import android.view.MotionEvent
import android.view.View
import kotlin.math.roundToInt

/** Protect the writing surface from side-back gestures without consuming pen input.
 * Android reserves Home/notification gestures and may limit each side to 200 dp.
 * Follow pen hover/contact so that the permitted band covers the current stroke.
 */
internal class RecordingGestureGuard {
    private var target: View? = null
    private var pointerY: Int? = null
    private val location = IntArray(2)
    private val layoutListener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> update() }

    fun setTarget(view: View?) {
        if (Build.VERSION.SDK_INT < 29) return
        if (target !== view) {
            target?.let {
                it.removeOnLayoutChangeListener(layoutListener)
                it.systemGestureExclusionRects = emptyList()
            }
            target = view
            pointerY = null
            view?.addOnLayoutChangeListener(layoutListener)
        }
        update()
    }

    fun onPointerEvent(event: MotionEvent) {
        if (Build.VERSION.SDK_INT < 29 || event.pointerCount != 1) return
        if (event.actionMasked !in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE,
                MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE)) return
        val view = target ?: return
        if (!view.isShown) return
        view.getLocationOnScreen(location)
        val x = event.rawX - location[0]
        val y = event.rawY - location[1]
        if (x < 0 || x >= view.width || y < 0 || y >= view.height) return
        pointerY = y.roundToInt()
        update()
    }

    private fun update() {
        if (Build.VERSION.SDK_INT < 29) return
        val view = target ?: return
        if (view.width <= 0 || view.height <= 0) return
        val density = view.resources.displayMetrics.density
        val height = minOf(view.height, (200 * density).roundToInt())
        val top = ((pointerY ?: (view.height / 2)) - height / 2).coerceIn(0, view.height - height)
        val edge = minOf(view.width, (32 * density).roundToInt())
        val rects = listOf(Rect(0, top, edge, top + height), Rect(view.width - edge, top, view.width, top + height))
        if (view.systemGestureExclusionRects != rects) view.systemGestureExclusionRects = rects
    }
}
