package cn.edu.nb3.myclass

/** Platform-independent edge detection; a held button must never repeat undo. */
internal class StylusShortcutState {
    data class Result(val consumed: Boolean, val action: Int = 0)
    private var buttons = 0
    private var blocked = false
    fun reset() { buttons = 0; blocked = false }
    fun update(next: Int, touching: Boolean, cancelled: Boolean = false): Result {
        if (cancelled) { val consumed = blocked || buttons != 0; reset(); return Result(consumed) }
        val pressed = next and buttons.inv()
        val consumed = next != 0 || buttons != 0 || blocked
        buttons = next
        blocked = consumed && (touching || next != 0)
        return Result(consumed, if (pressed and 2 != 0) 2 else if (pressed and 1 != 0) 1 else 0)
    }
}
