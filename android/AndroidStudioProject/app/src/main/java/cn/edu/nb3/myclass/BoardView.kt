package cn.edu.nb3.myclass

import android.content.Context
import android.graphics.*
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import org.json.JSONObject

/**
 * Infinite lesson board. 1600 x 900 is the initial viewport's logical size;
 * stored points may extend beyond it after the user pans the board.
 */
class BoardInkView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    class Stroke(val points: MutableList<AnnotationPoint>, val color: Int, val widthPx: Float, val isEraser: Boolean,
                 val id: String = "", val mode: String = "solid", val lineMode: Boolean = false,
                 val squareEraser: Boolean = false)
    var penColor = Color.rgb(208, 0, 0)
    var penEraser = false
    var panMode = false
    /** Recording uses the same infinite board locally, without classroom sync. */
    var localDocument = false
    var editImages = false
    data class Picture(val bitmap: Bitmap, var x: Float, var y: Float, var w: Float, var h: Float)
    private val pictures = mutableListOf<Picture>()
    private var selectedPicture: Picture? = null
    val pictureCount get() = pictures.size
    fun insertPicture(bitmap: Bitmap) {
        finish()
        val factor = minOf(width * .7f / bitmap.width, height * .7f / bitmap.height) / scale
        val w = bitmap.width * factor; val h = bitmap.height * factor
        val center = point(width / 2f, height / 2f)
        selectedPicture = Picture(bitmap, center.x - w / 2, center.y - h / 2, w, h)
        pictures.add(selectedPicture!!); editImages = true; invalidate(); onStrokeCountChanged?.invoke()
    }
    fun resizePicture(factor: Float) {
        val p = selectedPicture ?: return
        val next = (p.w * factor).coerceIn(24f, 20000f); val ratio = next / p.w
        p.x -= (next - p.w) / 2; p.y -= (p.h * ratio - p.h) / 2; p.w = next; p.h *= ratio
        invalidate()
    }
    fun removePicture() {
        selectedPicture?.let { pictures.remove(it); it.bitmap.recycle() }
        selectedPicture = null; invalidate(); onStrokeCountChanged?.invoke()
    }
    fun releasePictures() { pictures.forEach { it.bitmap.recycle() }; pictures.clear(); selectedPicture = null }
    /** When enabled, fingers only navigate; a stylus is required to draw. */
    var stylusOnly = false
    var penWidthPx = 6f
    var light = false
        set(value) { field = value; invalidate() }
    private val strokes = mutableListOf<Stroke>()
    private var active: Stroke? = null
    private val remoteLive = mutableListOf<Stroke>()
    private val pendingLocal = linkedMapOf<String, Stroke>()
    private var remoteCompleted = listOf<Stroke>()
    private var incoming = linkedMapOf<String, Stroke>()
    private val incomingLive = mutableSetOf<String>()
    private var incomingBatch = -1L
    private var incomingPage = -1
    var boardPage = 0
        private set
    var syncReady = false
    private var remoteViewport: JSONObject? = null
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
            if (editImages) { resizePicture(d.scaleFactor); return true }
            val x = (d.focusX - left) / scale
            val y = (d.focusY - top) / scale
            zoom = (zoom * d.scaleFactor).coerceIn(.1f, 8f)
            panX = d.focusX - (width - 1600f * scale) / 2f - x * scale
            panY = d.focusY - (height - 900f * scale) / 2f - y * scale
            invalidate()
            notifyViewport()
            return true
        }
    })
    var onStrokeBegin: ((Long, String, Float, Boolean, AnnotationPoint) -> Unit)? = null
    var onStrokePoints: ((Long, List<AnnotationPoint>) -> Unit)? = null
    var onStrokeEnd: ((Long) -> Unit)? = null
    var onStrokeCountChanged: (() -> Unit)? = null
    var onViewportChanged: ((JSONObject) -> Unit)? = null
    var onHoverPointerChanged: ((HoverPointerPosition?) -> Boolean)? = null
        set(value) { field = value; hoverPointer.onChanged = value }
    private val hoverPointer = StylusHoverPointer(this) { x, y, radius ->
        if (!syncReady) null else HoverPointerPosition(
            (x - left) / (1600f * scale), (y - top) / (900f * scale), radius / (1600f * scale))
    }.apply { enabled = true }
    override fun onHoverEvent(event: MotionEvent): Boolean =
        if (hoverPointer.handle(event, pointerId != -1)) true else super.onHoverEvent(event)
    var onStylusShortcut: ((Int) -> Unit)? = null
    private val stylusShortcuts = StylusShortcuts()
    private fun handleStylusShortcut(event: MotionEvent): Boolean = stylusShortcuts.handle(event,
        if (!syncReady) null else onStylusShortcut?.let { callback -> { action ->
            finish(); pointerId = -1; callback(action)
        } })
    override fun dispatchTouchEvent(event: MotionEvent): Boolean =
        if (handleStylusShortcut(event)) true else super.dispatchTouchEvent(event)
    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean =
        if (handleStylusShortcut(event)) true else super.dispatchGenericMotionEvent(event)
    override fun onDetachedFromWindow() { hoverPointer.clear(); stylusShortcuts.reset(); super.onDetachedFromWindow() }
    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (!hasWindowFocus) { hoverPointer.clear(); stylusShortcuts.reset() }
    }
    val strokeCount get() = strokes.size + if (active != null) 1 else 0
    init { contentDescription = "板书画布，手写笔书写，手指移动缩放" }
    fun resetViewport() { finish(); zoom = 1f; panX = 0f; panY = 0f; invalidate(); notifyViewport() }
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        finish()
        val oldScale = minOf(oldw / 1600f, oldh / 900f) * zoom
        if (oldScale > 0f) { val ratio = scale / oldScale; panX *= ratio; panY *= ratio }
        remoteViewport?.let { applyViewport(it) }
    }

    private fun notifyViewport() {
        if (!syncReady) return
        remoteViewport = null
        onViewportChanged?.invoke(JSONObject().put("x", .5 - panX / (1600.0 * scale))
            .put("y", .5 - panY / (900.0 * scale)).put("zoom", zoom.toDouble()))
    }

    fun applyViewport(viewport: JSONObject) {
        if (pointerId != -1) return
        remoteViewport = viewport
        val x=viewport.optDouble("x", .5); val y=viewport.optDouble("y", .5)
        val next=viewport.optDouble("zoom", 1.0)
        if (!x.isFinite() || !y.isFinite() || !next.isFinite()) return
        zoom=next.toFloat().coerceIn(.1f,8f)
        panX=((.5-x)*1600*scale).toFloat(); panY=((.5-y)*900*scale).toFloat()
        invalidate()
    }

    fun receiveSync(message: JSONObject) {
        val batch=message.optLong("batch",-1)
        when(message.optString("action")) {
            "reset" -> {
                incomingBatch=batch; incomingPage=message.optInt("page")
                incoming.clear(); incomingLive.clear()
                message.optJSONArray("acknowledged")?.let { ids ->
                    for (i in 0 until ids.length()) pendingLocal.remove(ids.optString(i))
                }
                if (message.optBoolean("keep") && incomingPage==boardPage) remoteCompleted.forEach { incoming[it.id]=it }
            }
            "ink" -> {
                if (batch!=incomingBatch) return
                val id=message.optString("id")
                if (message.optBoolean("start")) incoming[id]=Stroke(mutableListOf(),
                    runCatching { Color.parseColor(message.optString("color")) }.getOrDefault(Color.RED),
                    (message.optDouble("width",.006)*900).toFloat(),message.optBoolean("isEraser"),id,
                    message.optString("mode","solid"),message.optBoolean("lineMode"),message.optBoolean("squareEraser"))
                val stroke=incoming[id] ?: return
                if(message.optBoolean("live")) incomingLive.add(id)
                val points=message.optJSONArray("points") ?: return
                for(i in 0 until points.length()) {
                    val p=points.getJSONObject(i)
                    stroke.points.add(AnnotationPoint(p.getDouble("x").toFloat(),p.getDouble("y").toFloat(),p.optInt("t"),p.optDouble("p",.5).toFloat()))
                }
            }
            "commit" -> {
                if(batch!=incomingBatch) return
                if(boardPage!=incomingPage) {
                    hoverPointer.clear()
                    // A page switch invalidates a locally unfinished stroke from the old page.
                    active=null; pending.clear(); pendingLocal.clear(); pointerId=-1
                }
                boardPage=incomingPage
                remoteCompleted=incoming.values.filter { it.id !in incomingLive }
                remoteCompleted.forEach { pendingLocal.remove(it.id) }
                strokes.clear(); strokes.addAll(remoteCompleted); strokes.addAll(pendingLocal.values)
                remoteLive.clear()
                remoteLive.addAll(incoming.values.filter { it.id in incomingLive && it.id!=active?.id && it.id !in pendingLocal })
                syncReady=true; onStrokeCountChanged?.invoke(); invalidate()
            }
        }
    }
    override fun onDraw(canvas: Canvas) {
        // Fill the whole viewport first. This makes the logical board infinite:
        // panning beyond the initial 16:9 area still shows a writable surface.
        canvas.drawColor(if (light) Color.WHITE else Color.rgb(44, 47, 54))
        canvas.save()
        canvas.translate(left, top)
        canvas.scale(scale, scale)
        for (p in pictures) canvas.drawBitmap(p.bitmap, null, RectF(p.x, p.y, p.x + p.w, p.y + p.h), null)
        // Erasing affects only ink, so switching background cannot reveal colored erase marks.
        val layer = canvas.saveLayer(null, null)
        for (stroke in strokes) drawStroke(canvas, stroke)
        for (stroke in remoteLive) drawStroke(canvas, stroke)
        active?.let { drawStroke(canvas, it) }
        canvas.restoreToCount(layer)
        canvas.restore()
        hoverPointer.draw(canvas)
    }
    private fun drawStroke(canvas: Canvas, stroke: Stroke) {
        if (stroke.points.isEmpty()) return
        paint.color = stroke.color
        paint.xfermode = if (stroke.isEraser) PorterDuffXfermode(PorterDuff.Mode.CLEAR) else null
        val source = stroke.points.map { point ->
            InkRenderer.Point(point.x * 1600f, point.y * 900f, point.p, point.t.toFloat())
        }
        if(stroke.isEraser && stroke.squareEraser) {
            paint.style=Paint.Style.FILL
            val half=stroke.widthPx/2f
            source.forEachIndexed { index,p ->
                val previous=source[maxOf(0,index-1)]
                val distance=kotlin.math.hypot(p.x-previous.x,p.y-previous.y)
                val steps=kotlin.math.ceil(distance/maxOf(1f,stroke.widthPx*.4f)).toInt().coerceIn(1,10000)
                for(i in 1..steps) {
                    val x=previous.x+(p.x-previous.x)*i/steps
                    val y=previous.y+(p.y-previous.y)*i/steps
                    canvas.drawRect(x-half,y-half,x+half,y+half,paint)
                }
            }
            paint.xfermode=null;return
        }
        if (stroke.isEraser || stroke.lineMode || stroke.mode != "solid") {
            paint.style=Paint.Style.STROKE; paint.strokeWidth=stroke.widthPx * if(stroke.mode=="highlighter") 5f else 1f
            paint.strokeCap=if(stroke.mode=="dashed" || stroke.mode=="dashdot") Paint.Cap.BUTT else Paint.Cap.ROUND
            paint.strokeJoin=Paint.Join.ROUND
            paint.alpha=if(stroke.mode=="highlighter") 115 else 255
            paint.pathEffect=when(stroke.mode) {
                "dashed" -> DashPathEffect(floatArrayOf(stroke.widthPx*3.4f,stroke.widthPx*2.2f),0f)
                "dashdot" -> DashPathEffect(floatArrayOf(stroke.widthPx*6.5f,stroke.widthPx*2.2f,stroke.widthPx*1.1f,stroke.widthPx*2.2f),0f)
                else -> null
            }
            outlinePath.rewind(); source.forEachIndexed { i,p -> if(i==0) outlinePath.moveTo(p.x,p.y) else outlinePath.lineTo(p.x,p.y) }
            if(source.size==1) { paint.style=Paint.Style.FILL; canvas.drawCircle(source[0].x,source[0].y,paint.strokeWidth/2,paint) }
            else canvas.drawPath(outlinePath,paint)
            paint.alpha=255;paint.pathEffect=null;paint.xfermode=null;return
        }
        val prepared = InkRenderer.prepare(source, stroke.widthPx) ?: run {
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
    private fun point(x: Float, y: Float) = PointF((x - left) / scale, (y - top) / scale)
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
        if (!localDocument) pendingLocal[stroke.id]=stroke
        onStrokeEnd?.invoke(activeId); onStrokeCountChanged?.invoke(); invalidate()
    }
    override fun onTouchEvent(e: MotionEvent): Boolean {
        if (!syncReady) return true
        if (editImages) {
            detector.onTouchEvent(e)
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    finish(); parent?.requestDisallowInterceptTouchEvent(true)
                    val p = point(e.x, e.y)
                    selectedPicture = pictures.asReversed().firstOrNull { p.x >= it.x && p.x <= it.x + it.w && p.y >= it.y && p.y <= it.y + it.h }
                    lastX = e.x; lastY = e.y
                }
                MotionEvent.ACTION_MOVE -> {
                    if (e.pointerCount == 1 && !detector.isInProgress) selectedPicture?.let {
                        it.x += (e.x - lastX) / scale; it.y += (e.y - lastY) / scale
                    }
                    lastX = e.x; lastY = e.y
                }
                MotionEvent.ACTION_POINTER_UP -> {
                    val remaining = if (e.actionIndex == 0) 1 else 0
                    lastX = e.getX(remaining); lastY = e.getY(remaining)
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> parent?.requestDisallowInterceptTouchEvent(false)
            }
            invalidate(); return true
        }
        // A palm touching while the stylus writes must not turn ink into a gesture.
        if (stylus && active != null && (e.actionMasked == MotionEvent.ACTION_POINTER_DOWN || e.actionMasked == MotionEvent.ACTION_POINTER_UP)) return true
        if (!panMode) hoverPointer.handleTouch(e, if (pointerId == -1) 0 else e.findPointerIndex(pointerId))
        else hoverPointer.clear()
        if (!stylus || active == null) detector.onTouchEvent(e)
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                parent?.requestDisallowInterceptTouchEvent(true)
                pointerId = e.getPointerId(0); navigating = panMode
                stylus = e.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS || e.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER
                if (stylusOnly && !stylus) navigating = true
                lastX = e.x; lastY = e.y
                if (!navigating) {
                    startedAt = e.eventTime; lastSentAt = e.eventTime; activeId++
                    val p = point(e.x, e.y)
                    val width = if (penEraser) AnnotationPalette.ERASER_WIDTH else penWidthPx / resources.displayMetrics.density
                    active = Stroke(mutableListOf(normalized(p, startedAt, if (stylus) e.pressure else 0.5f)), penColor, width, penEraser,"phone:$activeId")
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
                        if (!detector.isInProgress) { panX += x - lastX; panY += y - lastY; notifyViewport() }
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
                if(navigating) notifyViewport()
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
