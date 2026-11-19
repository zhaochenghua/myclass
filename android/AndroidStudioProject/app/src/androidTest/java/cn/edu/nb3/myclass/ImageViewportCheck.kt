package cn.edu.nb3.myclass

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Bundle
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs

/** Real Android View input/layout/rendering; isolated from classroom accounts. */
object ImageViewportCheck {
    fun run(test: Instrumentation) {
        val result=Bundle()
        try {
            val activity=test.startActivitySync(Intent(test.targetContext,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
            test.waitForIdleSync()
            var evidence: ZoomableImageView?=null
            for((iw,ih) in listOf(600 to 900,1600 to 400,600 to 600)) {
                lateinit var view: ZoomableImageView
                test.runOnMainSync {
                    view=ZoomableImageView(activity).apply {matchViewerAspect=true}
                    fun layout(w:Int,h:Int) {view.measure(View.MeasureSpec.makeMeasureSpec(w,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(h,View.MeasureSpec.EXACTLY));view.layout(0,0,w,h)}
                    layout(1000,600)
                    val bmp=Bitmap.createBitmap(iw,ih,Bitmap.Config.ARGB_8888).apply {eraseColor(Color.WHITE)}
                    val c=Canvas(bmp);val paint=android.graphics.Paint().apply {color=Color.BLUE;textSize=40f}
                    for(y in 50 until ih step 100)for(x in 20 until iw step 100)c.drawText("$x,$y",x.toFloat(),y.toFloat(),paint)
                    view.setImage(bmp)
                }
                SystemClock.sleep(550)
                test.runOnMainSync {
                    var sent=floatArrayOf()
                    view.onViewportChanged={s,x,y,_->sent=floatArrayOf(s,x,y)}
                    view.followImageViewport(1.6f,4f,.5f,.5f,0)
                    val before=view.visiblePageRect()!!
                    // Same zoom and center must expose the same content regardless of phone shape.
                    view.measure(View.MeasureSpec.makeMeasureSpec(390,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(844,View.MeasureSpec.EXACTLY));view.layout(0,0,390,844)
                    val portrait=view.visiblePageRect()!!
                    check(abs(before.left-portrait.left)<.001 && abs(before.top-portrait.top)<.001 && abs(before.right-portrait.right)<.001 && abs(before.bottom-portrait.bottom)<.001) {"Rotation changed visible region: $before $portrait"}
                    val start=SystemClock.uptimeMillis();var t=start
                    fun touch(action:Int,coords:List<Pair<Float,Float>>) {
                        val properties=coords.indices.map { MotionEvent.PointerProperties().apply {id=it;toolType=MotionEvent.TOOL_TYPE_FINGER} }.toTypedArray()
                        val points=coords.map { (px,py)->MotionEvent.PointerCoords().apply {x=px;y=py;pressure=1f;size=1f} }.toTypedArray()
                        val event=MotionEvent.obtain(start,t,action,coords.size,properties,points,0,0,1f,1f,0,0,android.view.InputDevice.SOURCE_TOUCHSCREEN,0)
                        view.dispatchTouchEvent(event);event.recycle();t+=40
                    }
                    val center=195f;val cy=422f
                    val old=view.contentRectInView()!!
                    val px=(center-old.left)/old.width();val py=(cy-old.top)/old.height()
                    touch(MotionEvent.ACTION_DOWN,listOf((center-40) to cy))
                    touch(MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),listOf((center-40) to cy,(center+40) to cy))
                    touch(MotionEvent.ACTION_MOVE,listOf((center-52+10) to (cy+4),(center+52+10) to (cy+4)))
                    val next=view.contentRectInView()!!
                    check(abs((center+10-next.left)/next.width()-px)<.003) {"Pinch shifted X focal point"}
                    if(next.height()>244)check(abs((cy+4-next.top)/next.height()-py)<.003) {"Pinch shifted Y focal point"}
                    touch(MotionEvent.ACTION_POINTER_UP or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),listOf((center-42) to (cy+4),(center+62) to (cy+4)))
                    touch(MotionEvent.ACTION_UP,listOf((center-42) to (cy+4)))
                    view.resendViewport()
                    val rect=view.contentRectInView()!!
                    check(abs(sent[1]-(195-rect.left)/rect.width())<.002 && abs(sent[2]-(422-rect.top)/rect.height())<.002) {"Protocol sent progress instead of center"}
                    for(delta in listOf(10000f,-20000f)) {
                        touch(MotionEvent.ACTION_DOWN,listOf(center to cy));touch(MotionEvent.ACTION_MOVE,listOf((center+delta) to (cy+delta)));touch(MotionEvent.ACTION_UP,listOf((center+delta) to (cy+delta)))
                        val edge=view.visiblePageRect()!!
                        if(delta>0)check(edge.left<.002 && edge.top<.002) {"Cannot reach top left $edge"}
                        else check(edge.right>.998 && edge.bottom>.998) {"Cannot reach bottom right $edge"}
                    }
                    evidence=view
                }
            }
            test.runOnMainSync {
                val root=LinearLayout(activity).apply {orientation=LinearLayout.VERTICAL;setBackgroundColor(Color.DKGRAY)}
                root.addView(TextView(activity).apply {text="图片缩放同步测试通过";setTextColor(Color.WHITE);textSize=20f})
                root.addView(evidence,LinearLayout.LayoutParams(-1,0,1f));activity.setContentView(root)
            }
            test.waitForIdleSync()
            test.sendStatus(0,Bundle().apply {putString("stream","IMAGE_VIEWPORT_READY\n")})
            SystemClock.sleep(8000)
            result.putString("stream","PASS: native image focal pinch, pan to all edges, matching visible bounds after orientation, normalized center protocol")
            test.finish(Activity.RESULT_OK,result)
        }catch(error:Throwable) {result.putString("stream","FAIL: ${android.util.Log.getStackTraceString(error)}");test.finish(Activity.RESULT_CANCELED,result)}
    }
}
