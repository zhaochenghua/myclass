package cn.edu.nb3.myclass

import android.view.MotionEvent

/** Wacom/Android barrel buttons, including drivers that use mouse button bits for a pen. */
internal class StylusShortcuts {
    private val state = StylusShortcutState()
    fun reset() = state.reset()
    fun handle(event: MotionEvent, action: ((Int) -> Unit)?): Boolean {
        if (action == null) { reset(); return false }
        if (event.pointerCount != 1 || event.getToolType(0) != MotionEvent.TOOL_TYPE_STYLUS) return false
        val mask = event.buttonState
        val buttons = (if (mask and (MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_SECONDARY) != 0) 1 else 0) or
            (if (mask and (MotionEvent.BUTTON_STYLUS_SECONDARY or MotionEvent.BUTTON_TERTIARY) != 0) 2 else 0)
        val touching = event.actionMasked == MotionEvent.ACTION_DOWN ||
            event.actionMasked == MotionEvent.ACTION_MOVE || event.pressure > 0f
        val result = state.update(buttons, touching && event.actionMasked != MotionEvent.ACTION_UP,
            event.actionMasked == MotionEvent.ACTION_CANCEL)
        if (result.action != 0) action(result.action)
        return result.consumed
    }
}
