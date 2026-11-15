package cn.edu.nb3.myclass

import android.content.Context
import android.graphics.*
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View

/** A fixed 1600 x 900 lesson sheet. Screen coordinates never enter stored strokes. */
class BoardInkView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    class Stroke(val points: MutableList<AnnotationPoint>, val color: Int, val widthPx: Float, val isEraser: Boolean)
    var penColor = Color.rgb(208, 0, 0)
    var penEraser = false
    var panMode = false
    var penWidthPx = 6f
    var light = false
        set(value) { field = value; invalidate() }
    private val strokes = mutableListOf<Stroke>()
    private var active: Stroke? = null
    private var begun = false
    private var stylus = false
    private var activeId = System.currentTimeMillis()
    private var pointerId = -1
    private var navigating = false
    private var lastX = 0f
    private var lastY = 0f
    private var zoom = 1f
    private var panX = 0f
    private var panY = 0f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val outlinePath = Path()
    private val pending = mutableListOf<AnnotationPoint>()
    private var lastSentAt = 0L
    private var startedAt = 0L
    private val fit get() = minOf(width / 1600f, height / 900f).coerceAtLeast(0.001f)
    private val scale get() = fit * zoom
    private val left get() = (width - 1600f * scale) / 2f + panX
    private val top get() = (height - 900f * scale) / 2f + panY
    private val detector = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(d: ScaleGestureDetector): Boolean {
            val x = (d.focusX - left) / scale
            val y = (d.focusY - top) / scale
            zoom = (zoom * d.scaleFactor).coerceIn(1f, 6f)
            panX = d.focusX - (width - 1600f * scale) / 2f - x * scale
            panY = d.focusY - (height - 900f * scale) / 2f - y * scale
            invalidate()
            return true
        }
    })
    var onStrokeBegin: ((Long, String, Float, Boolean, AnnotationPoint) -> Unit)? = null
    var onStrokePoints: ((Long, List<AnnotationPoint>) -> Unit)? = null
    var onStrokeEnd: ((Long) -> Unit)? = null
    var onStrokeCountChanged: (() -> Unit)? = null
    val strokeCount get() = strokes.size + if (active != null) 1 else 0
    init { contentDescription = "板书画布，单指书写，双指移动缩放" }
    fun resetViewport() { finish(); zoom = 1f; panX = 0f; panY = 0f; invalidate() }
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) { finish(); panX = 0f; panY = 0f }
    override fun onDraw(canvas: Canvas) {
        canvas.drawColor(Color.rgb(26, 29, 35))
        canvas.save()
        canvas.translate(left, top)
        canvas.scale(scale, scale)
        canvas.clipRect(0f, 0f, 1600f, 900f)
        canvas.drawColor(if (light) Color.WHITE else Color.rgb(44, 47, 54))
        // Erasing affects only ink, so switching background cannot reveal colored erase marks.
        val layer = canvas.saveLayer(0f, 0f, 1600f, 900f, null)
        for (stroke in strokes) drawStroke(canvas, stroke)
        active?.let { drawStroke(canvas, it) }
        canvas.restoreToCount(layer)
        canvas.restore()
    }
    private fun drawStroke(canvas: Canvas, stroke: Stroke) {
        if (stroke.points.isEmpty()) return
        paint.color = stroke.color
        paint.xfermode = if (stroke.isEraser) PorterDuffXfermode(PorterDuff.Mode.CLEAR) else null
        val source = stroke.points.map { point ->
            InkRenderer.Point(point.x * 1600f, point.y * 900f, point.p, point.t.toFloat())
        }
        val prepared = InkRenderer.prepare(source, stroke.widthPx * (1600f / 1500f)) ?: run {
            paint.xfermode = null
            return
        }
        val points = prepared.source
        val widths = prepared.widths
        paint.style = Paint.Style.FILL
        if (points.size == 1) {
            val only = points.first()
            canvas.drawCircle(only.x, only.y, widths.first() / 2f, paint)
        } else {
            outlinePath.rewind()
            for (i in points.indices) {
                val previous = points[if (i == 0) 0 else i - 1]
                val next = points[if (i == points.lastIndex) points.lastIndex else i + 1]
                val half = widths[i] / 2f
                var nx = -(next.y - previous.y)
                var ny = next.x - previous.x
                val length = kotlin.math.hypot(nx.toDouble(), ny.toDouble()).toFloat().coerceAtLeast(0.0001f)
                nx /= length
                ny /= length
                val x = points[i].x + nx * half
                val y = points[i].y + ny * half
                if (i == 0) outlinePath.moveTo(x, y) else outlinePath.lineTo(x, y)
            }
            for (i in points.lastIndex downTo 0) {
                val previous = points[if (i == 0) 0 else i - 1]
                val next = points[if (i == points.lastIndex) points.lastIndex else i + 1]
                val half = widths[i] / 2f
                var nx = -(next.y - previous.y)
                var ny = next.x - previous.x
                val length = kotlin.math.hypot(nx.toDouble(), ny.toDouble()).toFloat().coerceAtLeast(0.0001f)
                nx /= length
                ny /= length
                outlinePath.lineTo(points[i].x - nx * half, points[i].y - ny * half)
            }
            outlinePath.close()
            canvas.drawPath(outlinePath, paint)
            canvas.drawCircle(points.first().x, points.first().y, widths.first() / 2f, paint)
            canvas.drawCircle(points.last().x, points.last().y, widths.last() / 2f, paint)
        }
        paint.style = Paint.Style.STROKE
        paint.xfermode = null
    }
    private fun point(x: Float, y: Float) = PointF(((x - left) / scale).coerceIn(0f, 1600f), ((y - top) / scale).coerceIn(0f, 900f))
    private fun normalized(p: PointF, time: Long, pressure: Float = 0.5f) = AnnotationPoint(
        p.x / 1600f,
        p.y / 900f,
        (time - startedAt).toInt().coerceAtLeast(0),
        pressure.coerceIn(0f, 1f)
    )
    private fun append(x: Float, y: Float, time: Long, pressure: Float = 0.5f) {
        val stroke = active ?: return
        val p = point(x, y)
        val previous = stroke.points.last()
        if (kotlin.math.hypot(p.x - previous.x * 1600f, p.y - previous.y * 900f) < 0.2f) return
        begin()
        val normalized = normalized(p, time, pressure)
        stroke.points.add(normalized); pending.add(normalized)
        if (time - lastSentAt >= 40 || pending.size >= 64) flush(time)
    }
    private fun begin() {
        val stroke = active ?: return
        if (begun) return
        begun = true
        onStrokeBegin?.invoke(activeId, String.format("#%06X", stroke.color and 0xffffff), stroke.widthPx / 900f, stroke.isEraser, stroke.points.first())
    }
    private fun flush(time: Long) {
        if (pending.isNotEmpty()) onStrokePoints?.invoke(activeId, pending.toList())
        pending.clear(); lastSentAt = time
    }
    fun finish() {
        val stroke = active ?: return
        begin(); flush(lastSentAt); active = null; strokes.add(stroke)
        onStrokeEnd?.invoke(activeId); onStrokeCountChanged?.invoke(); invalidate()
    }
    override fun onTouchEvent(e: MotionEvent): Boolean {
        // A palm touching while the stylus writes must not turn ink into a gesture.
        if (stylus && active != null && (e.actionMasked == MotionEvent.ACTION_POINTER_DOWN || e.actionMasked == MotionEvent.ACTION_POINTER_UP)) return true
        if (!stylus || active == null) detector.onTouchEvent(e)
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                parent?.requestDisallowInterceptTouchEvent(true)
                pointerId = e.getPointerId(0); navigating = panMode
                stylus = e.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS || e.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER
                lastX = e.x; lastY = e.y
                if (!panMode && e.x >= left && e.x <= left + 1600 * scale && e.y >= top && e.y <= top + 900 * scale) {
                    startedAt = e.eventTime; lastSentAt = e.eventTime; activeId++
                    val p = point(e.x, e.y)
                    val width = if (penEraser) AnnotationPalette.ERASER_WIDTH else penWidthPx / resources.displayMetrics.density
                    active = Stroke(mutableListOf(normalized(p, startedAt, if (stylus) e.pressure else 0.5f)), penColor, width, penEraser)
                    begun = false
                }
            }
            MotionEvent.ACTION_POINTER_DOWN -> { if (!begun) active = null; finish(); navigating = true }
            MotionEvent.ACTION_MOVE -> {
                if (stylus && active != null) {
                    val i = e.findPointerIndex(pointerId)
                    if (i >= 0) {
                        val historyIndex = (0 until e.historySize).maxByOrNull { e.getHistoricalEventTime(it) }
                        if (historyIndex != null) append(e.getHistoricalX(i, historyIndex), e.getHistoricalY(i, historyIndex), e.getHistoricalEventTime(historyIndex), if (stylus) e.getHistoricalPressure(i, historyIndex) else 0.5f)
                        append(e.getX(i), e.getY(i), e.eventTime, if (stylus) e.getPressure(i) else 0.5f)
                    }
                    invalidate(); return true
                }
                val i = e.findPointerIndex(pointerId)
                if (i >= 0) {
                    val x = e.getX(i); val y = e.getY(i)
                    if (navigating) {
                        if (!detector.isInProgress) { panX += x - lastX; panY += y - lastY }
                    } else {
                        for (h in 0 until e.historySize) append(e.getHistoricalX(i, h), e.getHistoricalY(i, h), e.getHistoricalEventTime(h), if (stylus) e.getHistoricalPressure(i, h) else 0.5f)
                        append(x, y, e.eventTime, if (stylus) e.getPressure(i) else 0.5f)
                    }
                    lastX = x; lastY = y
                }
            }
            MotionEvent.ACTION_POINTER_UP -> {
                if (stylus && active != null) return true
                val i = if (e.actionIndex == 0) 1 else 0
                pointerId = e.getPointerId(i); lastX = e.getX(i); lastY = e.getY(i)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (e.actionMasked == MotionEvent.ACTION_UP) append(e.x, e.y, e.eventTime, if (stylus) e.pressure else 0.5f)
                finish(); pointerId = -1; parent?.requestDisallowInterceptTouchEvent(false); performClick()
            }
        }
        invalidate(); return true
    }
    override fun performClick(): Boolean = super.performClick()
    fun restore(previous: List<Stroke>) { strokes.clear(); strokes.addAll(previous); invalidate() }
    fun snapshot(): List<Stroke> { finish(); return strokes.toList() }
    fun undo(): Boolean { finish(); if (strokes.isEmpty()) return false; strokes.removeAt(strokes.lastIndex); onStrokeCountChanged?.invoke(); invalidate(); return true }
    fun clear(): Boolean { finish(); if (strokes.isEmpty()) return false; strokes.clear(); onStrokeCountChanged?.invoke(); invalidate(); return true }
}
