package cn.edu.nb3.myclass

import android.content.Context
import android.graphics.*
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.widget.FrameLayout
import org.json.JSONObject

/** Independent reference window: header drag, corner resize, image pan/pinch, rotate/close. */
class BoardReferenceView(context: Context) : View(context) {
    var onChanged: ((JSONObject) -> Unit)? = null
    private var state = JSONObject()
    private var bitmap: Bitmap? = null
    private val paint=Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val density=resources.displayMetrics.density
    private val header get()=36*density
    private val handle get()=minOf(28*density,width.coerceAtLeast(6)/6f)
    private var hostWidth=1
    private var hostHeight=1
    private var mode=""
    private var lastX=0f
    private var lastY=0f
    private var moved=false
    private var pressed=-1
    private var lastSent=0L
    private val scaleDetector=ScaleGestureDetector(context,object: ScaleGestureDetector.SimpleOnScaleGestureListener(){
        override fun onScale(detector: ScaleGestureDetector): Boolean {
            if(mode=="image") { state.put("zoom",(state.optDouble("zoom",1.0)*detector.scaleFactor).coerceIn(1.0,6.0)); moved=true;changed() }
            return true
        }
    })
    init { contentDescription="插入的课件画面：拖动标题移动，拖动右下角调整大小，双指缩放图像"; isClickable=true }
    fun update(next: JSONObject, image: Bitmap? = null) {
        if(image!=null) { bitmap=image;invalidate() }
        if(mode.isNotEmpty() && next.optString("id")==state.optString("id")) return
        if(next.optString("id")!=state.optString("id")) bitmap=null
        state=JSONObject(next.toString()); if(image!=null) bitmap=image
        visibility=if(state.optBoolean("visible")) VISIBLE else GONE
        place();invalidate()
    }
    fun resizeHost(w:Int,h:Int) { hostWidth=w.coerceAtLeast(1);hostHeight=h.coerceAtLeast(1);place() }
    private fun place() {
        val w=(state.optDouble("w",.34)*hostWidth).toInt().coerceAtLeast(1)
        val h=(state.optDouble("h",.34)*hostHeight).toInt().coerceAtLeast(1)
        layoutParams=FrameLayout.LayoutParams(w,h).apply {
            leftMargin=(state.optDouble("x",.62)*hostWidth).toInt()
            topMargin=(state.optDouble("y",.04)*hostHeight).toInt()
        }
    }
    private fun changed(force:Boolean=false) {
        place();invalidate()
        val now=android.os.SystemClock.uptimeMillis()
        if(force || now-lastSent>=50) { lastSent=now;onChanged?.invoke(JSONObject(state.toString()).apply { remove("data") }) }
    }
    override fun onDraw(canvas:Canvas) {
        canvas.drawColor(Color.WHITE)
        bitmap?.let { image ->
            canvas.save();canvas.clipRect(0f,header,width.toFloat(),height.toFloat())
            val rotation=state.optInt("rotation");val rotated=rotation%180!=0
            val fit=minOf(width.toFloat()/(if(rotated) image.height else image.width),
                (height-header).coerceAtLeast(1f)/(if(rotated) image.width else image.height))*state.optDouble("zoom",1.0).toFloat()
            canvas.translate(width*(.5f+state.optDouble("offsetX").toFloat()),header+(height-header)*(.5f+state.optDouble("offsetY").toFloat()))
            canvas.rotate(rotation.toFloat());canvas.scale(fit,fit)
            paint.color=Color.WHITE;canvas.drawBitmap(image,-image.width/2f,-image.height/2f,paint);canvas.restore()
        }
        paint.color=Color.rgb(23,32,51);canvas.drawRect(0f,0f,width.toFloat(),header,paint)
        paint.color=Color.WHITE;paint.textSize=12*density;paint.textAlign=Paint.Align.LEFT
        if(width>handle*5)canvas.drawText("课件",6*density,header*.65f,paint)
        paint.textAlign=Paint.Align.CENTER;paint.textSize=18*density
        listOf("−","+","↻","×").forEachIndexed { i,label ->canvas.drawText(label,width-handle*(3.5f-i),header*.68f,paint) }
        paint.color=Color.rgb(23,32,51);canvas.drawRect(width-handle,height-handle,width.toFloat(),height.toFloat(),paint)
        paint.color=Color.WHITE;canvas.drawText("↘",width-handle/2,height-handle*.2f,paint)
        paint.style=Paint.Style.STROKE;paint.strokeWidth=2*density;paint.color=Color.rgb(56,189,248)
        canvas.drawRect(0f,0f,width.toFloat(),height.toFloat(),paint);paint.style=Paint.Style.FILL
    }
    override fun onTouchEvent(e:MotionEvent):Boolean {
        scaleDetector.onTouchEvent(e)
        when(e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                parent?.requestDisallowInterceptTouchEvent(true);lastX=e.rawX;lastY=e.rawY;moved=false
                pressed=if(e.y<header && e.x>=width-4*handle) ((e.x-(width-4*handle))/handle).toInt().coerceIn(0,3) else -1
                mode=if(pressed>=0) "button" else if(e.y<header) "move" else if(e.x>width-handle&&e.y>height-handle) "resize" else "image"
            }
            MotionEvent.ACTION_MOVE -> {
                val dx=e.rawX-lastX;val dy=e.rawY-lastY
                if(kotlin.math.abs(dx)+kotlin.math.abs(dy)>2*density)moved=true
                if(!scaleDetector.isInProgress && e.pointerCount==1) {
                    when(mode) {
                        "move" -> {
                            state.put("x",(state.optDouble("x")+dx/hostWidth).coerceIn(0.0,(1-state.optDouble("w")).coerceAtLeast(0.0)))
                            state.put("y",(state.optDouble("y")+dy/hostHeight).coerceIn(0.0,(1-state.optDouble("h")).coerceAtLeast(0.0)))
                        }
                        "resize" -> {
                            val minW=maxOf(.15,minOf(.8,144.0*density/hostWidth))
                            val minH=maxOf(.15,minOf(.8,96.0*density/hostHeight))
                            state.put("w",(state.optDouble("w")+dx/hostWidth).coerceIn(minW,(1-state.optDouble("x")).coerceAtLeast(minW)))
                            state.put("h",(state.optDouble("h")+dy/hostHeight).coerceIn(minH,(1-state.optDouble("y")).coerceAtLeast(minH)))
                            state.put("x",state.optDouble("x").coerceAtMost(1-state.optDouble("w")))
                            state.put("y",state.optDouble("y").coerceAtMost(1-state.optDouble("h")))
                        }
                        "image" -> {
                            state.put("offsetX",(state.optDouble("offsetX")+dx/width.coerceAtLeast(1)).coerceIn(-3.0,3.0))
                            state.put("offsetY",(state.optDouble("offsetY")+dy/(height-header).coerceAtLeast(1f)).coerceIn(-3.0,3.0))
                        }
                    }
                    if(mode!="button")changed()
                }
                lastX=e.rawX;lastY=e.rawY
            }
            MotionEvent.ACTION_POINTER_UP -> { val i=if(e.actionIndex==0)1 else 0;lastX=e.rawX+e.getX(i)-e.x;lastY=e.rawY+e.getY(i)-e.y }
            MotionEvent.ACTION_UP,MotionEvent.ACTION_CANCEL -> {
                if(e.actionMasked==MotionEvent.ACTION_UP && mode=="button" && !moved) {
                    when(pressed) {
                        0 -> state.put("zoom",(state.optDouble("zoom",1.0)/1.2).coerceAtLeast(1.0))
                        1 -> state.put("zoom",(state.optDouble("zoom",1.0)*1.2).coerceAtMost(6.0))
                        2 -> state.put("rotation",(state.optInt("rotation")+90)%360)
                        3 -> { state.put("visible",false); visibility=GONE }
                    }
                }
                mode="";changed(true);parent?.requestDisallowInterceptTouchEvent(false);performClick()
            }
        }
        return true
    }
    override fun performClick():Boolean { super.performClick();return true }
}
