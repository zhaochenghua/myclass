package cn.edu.nb3.myclass

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.media.MediaMetadataRetriever
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Real stylus events and codec checks; no physical pen or classroom account needed. */
object MicroLessonCheck {
    private fun event(view: View, action: Int, x: Float, y: Float, tool: Int = MotionEvent.TOOL_TYPE_STYLUS) {
        val time = SystemClock.uptimeMillis()
        val hover = action in listOf(MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE, MotionEvent.ACTION_HOVER_EXIT)
        val motion = MotionEvent.obtain(time - 16, time, action, 1,
            arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = tool }),
            arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = if (hover) 0f else .6f }),
            0, 0, 1f, 1f, 0, 0, if (tool == MotionEvent.TOOL_TYPE_MOUSE) InputDevice.SOURCE_MOUSE else InputDevice.SOURCE_STYLUS, 0)
        if (hover) view.dispatchGenericMotionEvent(motion) else view.dispatchTouchEvent(motion)
        motion.recycle()
    }

    private fun main(test: Instrumentation, block: () -> Unit) {
        var failure: Throwable? = null
        test.runOnMainSync { try { block() } catch (e: Throwable) { failure = e } }
        failure?.let { throw it }
    }

    private fun layout(view: View, width: Int, height: Int) {
        view.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, width, height)
    }

    private fun render(view: View): Bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        .also { view.draw(Canvas(it)) }

    private fun assertDot(view: View, x: Int, y: Int, visible: Boolean) {
        val bitmap = render(view)
        val color = bitmap.getPixel(x, y)
        if (visible) {
            check(Color.red(color) > 240 && Color.green(color) in 180..215) { "Expected translucent red dot: $color" }
            check(bitmap.getPixel(x + 5, y + 5) == color) { "Pointer must be a flat color without an opaque center" }
        } else check(color == Color.WHITE) { "Pointer remained after exit/contact: $color" }
        bitmap.recycle()
    }

    fun showUi(test: Instrumentation, holdMs: Long) {
        val activity = test.startActivitySync(Intent(test.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        main(test) {
            MainActivity::class.java.declaredMethods.single { it.name == "startMicroLesson" }
                .apply { isAccessible = true }.invoke(activity, null)
        }
        test.waitForIdleSync()
        main(test) {
            val stage = MainActivity::class.java.getDeclaredField("microLessonStage")
                .apply { isAccessible = true }.get(activity) as ZoomableImageView
            fun checkButtons(view: View) {
                check(view !is TextView || view.text.toString() != "激光笔") { "Laser button remains" }
                if (view is ViewGroup) for (i in 0 until view.childCount) checkButtons(view.getChildAt(i))
            }
            checkButtons(activity.window.decorView)
            val image = Bitmap.createBitmap(stage.width, stage.height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }
            val canvas = Canvas(image)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; textSize = stage.width / 20f }
            canvas.drawText("悬停显示提示，落笔正常书写", stage.width * .1f, stage.height * .5f, paint)
            stage.setImage(image)
            event(stage, MotionEvent.ACTION_HOVER_ENTER, stage.width * .45f, stage.height * .49f)
        }
        Thread.sleep(holdMs)
        test.finish(Activity.RESULT_OK, Bundle())
    }

    fun run(test: Instrumentation) {
        val result = Bundle()
        try {
            val output = File(test.targetContext.getExternalFilesDir(null), "micro-lesson-check").apply { mkdirs() }
            for ((width, height) in listOf(720 to 960, 960 to 540)) {
                lateinit var stage: ZoomableImageView
                lateinit var recorder: MicroLessonRecorder
                val published = mutableListOf<HoverPointerPosition?>()
                val file = File(output, "lesson-${width}x$height.mp4")
                val x = width / 2f
                val y = height / 2f
                fun send(action: Int, px: Float = x) = main(test) { event(stage, action, px, y) }
                main(test) {
                    stage = ZoomableImageView(test.targetContext)
                    layout(stage, width, height)
                    stage.setImage(Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) })
                    stage.mode = ImageCastMode.Pen
                    stage.penColorHex = "#0057B8"
                    stage.stylusHoverPointerEnabled = true
                    stage.onHoverPointerChanged = { published.add(it) }
                    recorder = MicroLessonRecorder(file, width, height, Color.BLACK)
                    recorder.drawFrame = { stage.draw(it) }
                    check(recorder.start()) { recorder.takeFailure() ?: "Recorder failed to start" }
                    event(stage, MotionEvent.ACTION_HOVER_ENTER, x - 80, y)
                    assertDot(stage, x.toInt() - 80, y.toInt(), true)
                }
                Thread.sleep(60)
                send(MotionEvent.ACTION_HOVER_MOVE)
                main(test) {
                    assertDot(stage, x.toInt(), y.toInt(), true)
                    assertDot(stage, x.toInt() - 80, y.toInt(), false)
                    val point = checkNotNull(published.last())
                    check(kotlin.math.abs(point.x - .5f) < .001f && kotlin.math.abs(point.y - .5f) < .001f)
                    check(stage.annotationCount == 0) { "Hover created ink" }
                }
                Thread.sleep(1000)
                main(test) { recorder.pause() }
                val pausedDuration = recorder.durationMs
                Thread.sleep(250)
                check(kotlin.math.abs(recorder.durationMs - pausedDuration) < 30) { "Pause advanced clock" }
                main(test) { recorder.resume() }
                send(MotionEvent.ACTION_DOWN)
                main(test) {
                    check(published.last() != null) { "Contact hid remote pointer" }
                    assertDot(stage, x.toInt(), y.toInt(), true)
                    event(stage, MotionEvent.ACTION_HOVER_EXIT, x, y)
                    assertDot(stage, x.toInt(), y.toInt(), true)
                }
                send(MotionEvent.ACTION_MOVE, x + 40)
                send(MotionEvent.ACTION_MOVE, x + 80)
                send(MotionEvent.ACTION_UP, x + 80)
                main(test) { check(stage.annotationCount == 1) { "Stylus contact did not create normal ink" } }
                Thread.sleep(1000)
                val done = CountDownLatch(1)
                var saved: File? = null
                main(test) { recorder.stop { saved = it; done.countDown() } }
                check(done.await(20, TimeUnit.SECONDS)) { "MP4 finalization timeout" }
                check(saved != null) { recorder.takeFailure() ?: "MP4 save failed" }
                val retriever = MediaMetadataRetriever()
                try {
                    retriever.setDataSource(file.absolutePath)
                    check(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes")
                    fun frame(timeUs: Long, name: String): Bitmap {
                        val bitmap = checkNotNull(retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST))
                        File(output, "$name-${width}x$height.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                        return bitmap
                    }
                    val cover = frame(0, "cover")
                    check(Color.red(cover.getPixel(0, 0)) < 40) { "Cover missing dark background" }
                    cover.recycle()
                    val pointer = frame(500_000, "hover")
                    val color = pointer.getPixel(x.toInt(), y.toInt())
                    check(Color.red(color) > 230 && Color.green(color) in 170..220) { "Translucent hover not encoded: $color" }
                    pointer.recycle()
                    val ink = frame(1_800_000, "ink")
                    check(Color.green(ink.getPixel(x.toInt(), y.toInt() + 15)) > 240) { "Old pointer position left a trail" }
                    val contactDot = ink.getPixel(x.toInt() + 80, y.toInt() + 15)
                    check(Color.red(contactDot) > 230 && Color.green(contactDot) in 170..220) { "Contact pointer missing in MP4" }
                    val blue = ink.getPixel(x.toInt() + 40, y.toInt())
                    check(Color.blue(blue) > Color.red(blue) + 60) { "Ordinary blue ink missing in MP4" }
                    ink.recycle()
                } finally { retriever.release() }
                main(test) {
                    stage.clearAnnotations()
                    event(stage, MotionEvent.ACTION_HOVER_ENTER, x, y)
                    assertDot(stage, x.toInt(), y.toInt(), true)
                    event(stage, MotionEvent.ACTION_HOVER_EXIT, x, y)
                    assertDot(stage, x.toInt(), y.toInt(), false)
                    event(stage, MotionEvent.ACTION_HOVER_ENTER, x, y, MotionEvent.TOOL_TYPE_MOUSE)
                    assertDot(stage, x.toInt(), y.toInt(), false)
                    event(stage, MotionEvent.ACTION_HOVER_ENTER, x, y)
                    stage.onWindowFocusChanged(false)
                    assertDot(stage, x.toInt(), y.toInt(), false)
                    stage.rotateBy(90)
                    stage.setZoom(2f)
                    event(stage, MotionEvent.ACTION_HOVER_ENTER, x + 30, y)
                    val hover = checkNotNull(published.last())
                    event(stage, MotionEvent.ACTION_DOWN, x + 30, y)
                    event(stage, MotionEvent.ACTION_UP, x + 30, y)
                    val pen = stage.currentStrokes().single().points.first()
                    check(hover.x == pen.x && hover.y == pen.y) { "Hover and ink differ after zoom/rotation" }
                    stage.releaseAnnotationLayer()
                }
            }
            main(test) {
                val board = BoardInkView(test.targetContext).apply { syncReady = true; light = true }
                layout(board, 960, 540)
                board.applyViewport(JSONObject().put("x", 2.0).put("y", 1.2).put("zoom", 2.0))
                var hover: HoverPointerPosition? = null
                board.onHoverPointerChanged = { hover = it; true }
                event(board, MotionEvent.ACTION_HOVER_ENTER, 480f, 270f)
                val position = checkNotNull(hover)
                check(kotlin.math.abs(position.x - 2f) < .001f && kotlin.math.abs(position.y - 1.2f) < .001f)
                assertDot(board, 480, 270, true)
                event(board, MotionEvent.ACTION_DOWN, 480f, 270f)
                check(hover != null)
                assertDot(board, 480, 270, true)
                event(board, MotionEvent.ACTION_UP, 480f, 270f)
                val point = board.snapshot().single().points.first()
                check(point.x == position.x && point.y == position.y) { "Board hover and ink coordinates differ" }
            }
            result.putString("stream", "PASS: portrait/landscape MP4 cover/audio, translucent stylus hover/move/exit, persistent contact pointer and ink, mouse ignored, focus loss, zoom/rotation and infinite board coordinates. Evidence: $output\n")
            test.finish(Activity.RESULT_OK, result)
        } catch (error: Throwable) {
            result.putString("stream", "FAIL: ${android.util.Log.getStackTraceString(error)}")
            test.finish(Activity.RESULT_CANCELED, result)
        }
    }
}
