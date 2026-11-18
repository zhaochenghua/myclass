package cn.edu.nb3.myclass

/** Convert the viewer's visible page interval to the shared scroll progress. */
internal object ViewerScrollSync {
    fun progress(start: Float, end: Float): Float? {
        if (!start.isFinite() || !end.isFinite() || start < 0f || end > 1f || end <= start) return null
        val travel = 1f - (end - start)
        return if (travel <= 0.0001f) 0f else (start / travel).coerceIn(0f, 1f)
    }

    fun translation(progress: Float, contentSize: Float, viewportSize: Float): Float {
        val limit = ((contentSize - viewportSize) / 2f).coerceAtLeast(0f)
        return limit * (1f - 2f * progress)
    }
}
