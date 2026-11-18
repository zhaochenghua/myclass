package cn.edu.nb3.myclass

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ViewerScrollSyncTest {
    @Test fun landscapeLongDocumentFollowsTopMiddleAndBottom() {
        // Viewer: 1600 x 900 displaying a 1600 x 2400 page.
        // Phone: 1000 x 500 displaying the same page at 1000 x 1500.
        for ((top, expectedTranslation) in listOf(0f to 500f, 0.3125f to 0f, 0.625f to -500f)) {
            val progress = ViewerScrollSync.progress(top, top + 0.375f)!!
            assertEquals(expectedTranslation, ViewerScrollSync.translation(progress, 1500f, 500f), 0.001f)
        }
    }

    @Test fun zoomedHorizontalAndVerticalScrollingUsePageProgress() {
        // From the browser regression fixture: visible x=.25..75, y=.25..5.
        val x = ViewerScrollSync.progress(0.25f, 0.75f)!!
        val y = ViewerScrollSync.progress(0.25f, 0.5f)!!
        assertEquals(0f, ViewerScrollSync.translation(x, 2000f, 1000f), 0.001f)
        assertEquals(400f, ViewerScrollSync.translation(y, 3000f, 600f), 0.001f)
    }

    @Test fun wholePageHasNoScrollAndSmallContentStaysCentered() {
        assertEquals(0f, ViewerScrollSync.progress(0f, 1f)!!, 0f)
        assertEquals(0f, ViewerScrollSync.translation(0.8f, 400f, 600f), 0f)
    }

    @Test fun malformedReportsAreRejected() {
        for ((start, end) in listOf(-0.1f to 0.5f, 0.5f to 1.1f, 0.5f to 0.5f,
            0.8f to 0.2f, Float.NaN to 1f, 0f to Float.POSITIVE_INFINITY)) {
            assertNull(ViewerScrollSync.progress(start, end))
        }
    }
}
