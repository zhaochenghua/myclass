package cn.edu.nb3.myclass

import org.junit.Assert.*
import org.junit.Test

class StylusShortcutStateTest {
    @Test fun heldUndoFiresOnceAndReleaseAllowsNextPress() {
        val s = StylusShortcutState()
        assertEquals(1, s.update(1, false).action)
        repeat(30) { assertEquals(0, s.update(1, false).action) }
        assertTrue(s.update(0, false).consumed)
        assertFalse(s.update(0, false).consumed)
        assertEquals(1, s.update(1, false).action)
    }
    @Test fun sideButtonDuringStrokeSuppressesInkUntilTipLifts() {
        val s = StylusShortcutState()
        assertFalse(s.update(0, true).consumed)
        assertEquals(2, s.update(2, true).action)
        repeat(10) { assertTrue(s.update(0, true).consumed) }
        assertTrue(s.update(0, false).consumed)
        assertFalse(s.update(0, true).consumed)
    }
    @Test fun cancelAndFocusResetDoNotTriggerActions() {
        val s = StylusShortcutState()
        s.update(1, true)
        assertEquals(0, s.update(1, false, true).action)
        assertFalse(s.update(0, true).consumed)
        s.update(2, false); s.reset()
        assertEquals(2, s.update(2, false).action)
    }
    @Test fun simultaneousButtonsPreferColorAndNormalTipIsUnaffected() {
        val s = StylusShortcutState()
        assertEquals(2, s.update(3, false).action)
        assertEquals(0, s.update(1, false).action)
        s.update(0, false)
        repeat(20) { assertFalse(s.update(0, true).consumed) }
    }
}
