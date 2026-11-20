package cn.edu.nb3.myclass

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

// 悬停坐标的发送队列积压超过这个字节数（约 4 帧）就不再入队：
// 位置类消息只保留最新的，旧坐标没有回放价值。
private const val HOVER_MAX_QUEUED_BYTES = 512L

data class IceCandidatePayload(
    val sdpMid: String,
    val sdpMLineIndex: Int,
    val candidate: String
)

data class DeviceOrientationPayload(
    val orientation: String,
    val rotationDegrees: Int,
    val cameraFacing: String,
    val frameLocked: Boolean = false,
    val lockedFrameZoomRatio: Float = 1f,
    val lockedFrameCropX: Float = 0f,
    val lockedFrameCropY: Float = 0f,
    val lockedFrameCropWidth: Float = 1f,
    val lockedFrameCropHeight: Float = 1f
)

data class CoursewareStatePayload(
    val page: Int,
    val pageCount: Int,
    val screen: Int,
    val screenCount: Int,
    val fitMode: String,
    val url: String,
    val pages: CoursewarePages?
)

class SignalingClient(
    private val serverBaseUrl: String,
    private val roomCode: String,
    private val callback: Callback,
    private val authToken: String? = null
) : WebSocketListener() {

    interface Callback {
        fun onJoinAccepted()
        fun onViewerConnectionChanged(online: Boolean)
        fun onJoinRejected(message: String)
        fun onKicked(message: String)
        fun onServerClosed(message: String)
        fun onAnswer(sdp: String)
        fun onRemoteIceCandidate(candidate: IceCandidatePayload)
        fun onCoursewareState(state: CoursewareStatePayload)
        fun onCoursewareVideoState(playing: Boolean, position: Double, duration: Double)
        /** 大屏端音量/静音状态（随 courseware.video.state 一起上报），volumePercent 为 0~100 */
        fun onCoursewareVideoAudio(muted: Boolean, volumePercent: Int)
        fun onViewerCoursewareOpen(url: String, title: String, page: Int, screen: Int)
        fun onViewerCoursewareClose()
        /** 大屏实际课件显示区域，用于手机端准确绘制可视范围提示框 */
        fun onViewerCoursewareViewport(message: JSONObject)
        /** 大屏端黑板/白板当前状态（手机端开关后由大屏回传，保证两端一致） */
        fun onViewerBlackboardState(active: Boolean, background: String)
        fun onBoardSync(message: JSONObject)
        /** 服务器明确返回的错误（连接本身仍存活，例如旧版服务器不支持某条消息类型） */
        fun onServerError(message: String)
        fun onStudentRollResult(requestId: String, status: String, message: String)
        fun onStudentSelectionState(message: JSONObject)
        fun onSignalError(message: String)
        /** 大屏端画笔回传的标注动作（板擦、撤销、清空与大屏本地笔画） */
        fun onViewerAnnotation(payload: RemoteAnnotationPayload)
        fun onAnnotationsSnapshot(message: JSONObject)
        fun onEmbeddedVideo(message: JSONObject)
    }

    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private var webSocket: WebSocket? = null
    @Volatile private var closedByUser = false
    private var annotationUrl = ""

    fun connect() {
        val request = Request.Builder()
            .url(toWebSocketUrl(serverBaseUrl))
            .build()
        webSocket = client.newWebSocket(request, this)
    }

    fun sendOffer(sdp: String) {
        sendJson(
            JSONObject()
                .put("type", "webrtc.offer")
                .put("sdp", sdp)
        )
    }

    fun sendIceCandidate(candidate: IceCandidatePayload) {
        sendJson(
            JSONObject()
                .put("type", "webrtc.ice-candidate")
                .put(
                    "candidate",
                    JSONObject()
                        .put("sdpMid", candidate.sdpMid)
                        .put("sdpMLineIndex", candidate.sdpMLineIndex)
                        .put("candidate", candidate.candidate)
                )
        )
    }

    fun sendStop(): Boolean =
        sendJson(JSONObject().put("type", "teacher.stop"))

    fun sendStudentRoll(requestId: String): Boolean =
        sendJson(JSONObject().put("type", "student.roll").put("requestId", requestId))

    fun sendStudentSelection(requestId: String, classId: String, mode: String, count: Int): Boolean =
        sendJson(JSONObject().put("type", "student.selection.set").put("requestId", requestId)
            .put("classId", classId).put("mode", mode).put("count", count))

    fun requestStudentSelection(): Boolean =
        sendJson(JSONObject().put("type", "student.selection.get").put("requestId", ""))

    fun sendCoursewareOpen(url: String, title: String, page: Int = 1, screen: Int = 1,
                           linkUrl: String? = null, kind: String? = null): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.open")
                .put("url", url)
                .put("title", title)
                .put("page", page)
                .put("screen", screen)
                .apply {
                    linkUrl?.let { put("linkUrl", it) }
                    kind?.let { put("kind", it) }
                }
        )

    /** 网页课件：刷 new / 独立窗口 / 关闭（关闭复用 sendCoursewareClose） */
    fun sendHtmlCoursewareControl(action: String): Boolean =
        sendJson(JSONObject().put("type", "courseware.html.$action"))

    fun sendCoursewareNavigate(delta: Int): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.navigate")
                .put("delta", if (delta < 0) -1 else 1)
        )

    fun sendCoursewarePage(page: Int): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.page")
                .put("page", page)
        )

    /** 手机端开关大屏黑板/白板：active=false 关闭，background 为 dark / light */
    fun sendBlackboardState(active: Boolean, background: String): Boolean =
        sendJson(
            JSONObject()
                .put("type", "blackboard.state")
                .put("active", active)
                .put("background", if (background == "light") "light" else "dark")
        )

    /**
     * 手机端在大屏黑板上写字：begin → points（可多次增量）→ end，undo / clear 只作用于大屏黑板当前页。
     * 坐标相对固定 1600×900 文档归一化，平移后允许超出 0~1，两端共享同一文档坐标。
     */
    fun sendBoardAnnotationBegin(
        strokeId: String,
        colorHex: String,
        widthNorm: Float,
        isEraser: Boolean,
        firstPoint: AnnotationPoint
    ): Boolean =
        sendJson(
            JSONObject()
                .put("type", "board.annotation")
                .put("page", boardPage)
                .put("action", "begin")
                .put("strokeId", strokeId)
                .put("color", colorHex)
                .put("width", widthNorm.toDouble())
                .put("aspect", 1600.0 / 900.0)
                .put("isEraser", isEraser)
                .put("mode", "solid")
                .put("lineMode", false)
                .put("points", pointsArray(listOf(firstPoint)))
        )

    fun sendBoardAnnotationPoints(strokeId: String, points: List<AnnotationPoint>): Boolean {
        if (points.isEmpty()) return false
        return sendJson(
            JSONObject()
                .put("type", "board.annotation")
                .put("page", boardPage)
                .put("action", "points")
                .put("strokeId", strokeId)
                .put("points", pointsArray(points))
        )
    }

    fun sendBoardAnnotationEnd(strokeId: String): Boolean =
        sendJson(JSONObject().put("type", "board.annotation").put("page", boardPage).put("action", "end").put("strokeId", strokeId))

    fun sendBoardAnnotationUndo(): Boolean =
        sendJson(JSONObject().put("type", "board.annotation").put("page", boardPage).put("action", "undo"))

    fun sendBoardAnnotationClear(): Boolean =
        sendJson(JSONObject().put("type", "board.annotation").put("page", boardPage).put("action", "clear"))

    var boardPage = 0
    fun sendBoardControl(action: String, viewport: JSONObject? = null, reference: JSONObject? = null): Boolean =
        sendJson(JSONObject().put("type","board.control").put("action",action).put("page",boardPage)
            .apply { if(viewport!=null)put("viewport",viewport);if(reference!=null)put("reference",reference) })

    fun sendCoursewareClose(): Boolean =
        sendJson(JSONObject().put("type", "courseware.close"))

    /**
     * 远程控制大屏端视频播放：
     * action 为 play / pause / toggle / seek / volume / mute / query；
     * seek 附带 position（秒）；volume 附带 volume（0~100）；mute 附带 muted（Boolean）。
     */
    fun sendCoursewareVideoControl(
        action: String,
        position: Double? = null,
        volume: Int? = null,
        muted: Boolean? = null
    ): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.video.control")
                .put("action", action)
                .apply {
                    position?.let { put("position", it) }
                    volume?.let { put("volume", it) }
                    muted?.let { put("muted", it) }
                }
        )

    /**
     * 同步视口到大屏：scale 为相对适应屏幕的放大倍数，
     * centerX / centerY 为视口中心在内容中的归一化坐标（0~1，按旋转后的画面计算），
     * rotationDegrees 为手机端旋转角度（0/90/180/270），缺省 0 以兼容旧版大屏。
     * page 为课件页码（1 基），0 表示不区分页（图片投屏等单页场景）。
     */
    fun sendCoursewareImageViewport(
        scale: Float,
        centerX: Float,
        centerY: Float,
        rotationDegrees: Int = 0,
        page: Int = 0,
        progress: Boolean = false
    ): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.image.viewport")
                .put("scale", scale.toDouble())
                .put("centerX", centerX.toDouble())
                .put("centerY", centerY.toDouble())
                .put("rotation", rotationDegrees)
                .put("page", page)
                .put("progress", progress)
        )

    /**
     * 手机端画笔标注同步到大屏。同一笔画用 strokeId 串联 begin → points（可多次，节流增量）→ end，
     * 坐标口径与大屏端画笔一致（0~1 归一化，基准为内容变换后的 AABB）。
     * undo / clear 只作用于 page 指定的那一页；page=0 时由大屏端按当前页处理。
     */
    fun sendAnnotationBegin(
        strokeId: String,
        colorHex: String,
        width: Float,
        isEraser: Boolean,
        firstPoint: AnnotationPoint,
        page: Int = 0
    ): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.annotation")
                .put("action", "begin")
                .put("strokeId", strokeId)
                .put("color", colorHex)
                .put("width", width.toDouble())
                .put("isEraser", isEraser)
                .put("mode", "solid")
                .put("lineMode", false)
                .put("page", page)
                .put("points", pointsArray(listOf(firstPoint)))
        )

    fun sendAnnotationPoints(strokeId: String, points: List<AnnotationPoint>, page: Int = 0): Boolean {
        if (points.isEmpty()) return false
        return sendJson(
            JSONObject()
                .put("type", "courseware.annotation")
                .put("action", "points")
                .put("strokeId", strokeId)
                .put("page", page)
                .put("points", pointsArray(points))
        )
    }

    fun sendAnnotationEnd(strokeId: String, page: Int = 0): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.annotation")
                .put("action", "end")
                .put("strokeId", strokeId)
                .put("page", page)
        )

    fun sendAnnotationUndo(page: Int = 0): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.annotation")
                .put("action", "undo")
                .put("page", page)
        )

    fun sendAnnotationClear(page: Int = 0): Boolean =
        sendJson(
            JSONObject()
                .put("type", "courseware.annotation")
                .put("action", "clear")
                .put("page", page)
        )

    /**
     * 悬停坐标只保留最新位置：发送队列积压时返回 false，由调用方丢弃这一帧、
     * 下一帧再发最新坐标；隐藏（position == null）总是立刻发出。
     */
    fun sendHoverPointer(position: HoverPointerPosition?, target: String = "courseware", page: Int = 0): Boolean {
        val socket = webSocket ?: return true
        if (position != null && socket.queueSize() > HOVER_MAX_QUEUED_BYTES) return false
        val payload = JSONObject().put("type", "teacher.pointer").put("target", target).put("page", page)
            .put("visible", position != null).apply {
                if (target == "courseware") put("url", annotationUrl)
                position?.let { put("x", it.x.toDouble()); put("y", it.y.toDouble()); put("radius", it.radius.toDouble()) }
            }
        // 连接正在关闭时 send 返回 false，重试没有意义，这里仍按“已处理”返回。
        socket.send(payload.toString())
        return true
    }

    private fun pointsArray(points: List<AnnotationPoint>) = JSONArray().apply {
        points.forEach { point ->
            put(
                JSONObject()
                    .put("x", AnnotationPalette.round(point.x))
                    .put("y", AnnotationPalette.round(point.y))
                    // t：相对笔画起点的毫秒数；p：指针压力（0~1）。旧端忽略这两个字段
                    .put("t", point.t)
                    .put("p", AnnotationPalette.round(point.p))
            )
        }
    }

    fun sendOrientation(orientation: DeviceOrientationPayload) {
        sendJson(
            JSONObject()
                .put("type", "teacher.orientation")
                .put("orientation", orientation.orientation)
                .put("rotationDegrees", orientation.rotationDegrees)
                .put("cameraFacing", orientation.cameraFacing)
                .put("frameLocked", orientation.frameLocked)
                .put("lockedFrameZoomRatio", orientation.lockedFrameZoomRatio.toDouble())
                .put("lockedFrameCropX", orientation.lockedFrameCropX.toDouble())
                .put("lockedFrameCropY", orientation.lockedFrameCropY.toDouble())
                .put("lockedFrameCropWidth", orientation.lockedFrameCropWidth.toDouble())
                .put("lockedFrameCropHeight", orientation.lockedFrameCropHeight.toDouble())
        )
    }

    fun close() {
        closedByUser = true
        webSocket?.close(1000, "user closed")
        webSocket = null
        client.dispatcher.executorService.shutdown()
    }

    override fun onOpen(webSocket: WebSocket, response: Response) {
        if (closedByUser) { webSocket.close(1000, "user closed"); return }
        // 手机端连接成功后立即提交 4 位连接码。
        val joinMsg = JSONObject()
            .put("type", "teacher.join")
            .put("supportsStudentSelection", true)
            .put("code", roomCode)
        // 携带登录 token，服务端据此识别教师身份并同步登录态到大屏端
        authToken?.let { joinMsg.put("token", it) }
        sendJson(joinMsg)
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
        if (closedByUser) return
        val message = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (message.optString("type")) {
            "join.accepted" -> callback.onJoinAccepted()
            "viewer.online" -> callback.onViewerConnectionChanged(true)
            "viewer.reconnecting" -> callback.onViewerConnectionChanged(false)
            "join.rejected" -> callback.onJoinRejected(message.optString("message", "连接码错误"))
            "teacher.kicked" -> callback.onKicked(message.optString("message", "本设备已下线"))
            "viewer.disconnected",
            "room.expired" -> callback.onServerClosed(message.optString("message", "课堂已断开"))
            "webrtc.answer" -> callback.onAnswer(message.optString("sdp"))
            "webrtc.ice-candidate" -> parseIceCandidate(message)?.let(callback::onRemoteIceCandidate)
            "courseware.state" -> parseCoursewareState(message)?.let(callback::onCoursewareState)
            "courseware.video.state" -> {
                callback.onCoursewareVideoState(
                    playing = message.optBoolean("playing", false),
                    position = message.optDouble("position", 0.0).coerceAtLeast(0.0),
                    duration = message.optDouble("duration", 0.0).coerceAtLeast(0.0)
                )
                callback.onCoursewareVideoAudio(
                    muted = message.optBoolean("muted", false),
                    volumePercent = message.optInt("volume", 100).coerceIn(0, 100)
                )
            }
            "annotations.snapshot" -> callback.onAnnotationsSnapshot(message)
            "viewer.embedded-video" -> callback.onEmbeddedVideo(message)
            "viewer.courseware.open" -> { annotationUrl = message.optString("url"); callback.onViewerCoursewareOpen(
                url = message.optString("url"),
                title = message.optString("title"),
                page = message.optInt("page", 1).coerceAtLeast(1),
                screen = message.optInt("screen", 1).coerceAtLeast(1)
            ) }
            "viewer.courseware.close" -> callback.onViewerCoursewareClose()
            "viewer.courseware.viewport" -> callback.onViewerCoursewareViewport(message)
            "viewer.board.sync" -> callback.onBoardSync(message)
            "viewer.blackboard.state" -> callback.onViewerBlackboardState(
                active = message.optBoolean("active", false),
                background = if (message.optString("background") == "light") "light" else "dark"
            )
            "viewer.annotation" -> callback.onViewerAnnotation(parseViewerAnnotation(message))
            "student.roll.result" -> callback.onStudentRollResult(
                message.optString("requestId"), message.optString("status"), message.optString("message")
            )
            "student.selection.state" -> callback.onStudentSelectionState(message)
            "error" -> callback.onServerError(message.optString("message", "信令错误"))
        }
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(code, reason)
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (!closedByUser) {
            callback.onSignalError("信令连接已断开，正在重连")
        }
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (!closedByUser) {
            callback.onSignalError(readableNetworkError(t.message ?: "信令连接失败"))
        }
    }

    fun sendEmbeddedVideo(action: String, url: String, index: Int?): Boolean = sendJson(
        JSONObject().put("type", "courseware.embedded-video").put("action", action).put("url", url)
            .apply { index?.let { put("index", it) } })

    private fun sendJson(payload: JSONObject): Boolean {
        if (payload.optString("type") == "courseware.open") annotationUrl = payload.optString("url")
        if (payload.optString("type") == "courseware.annotation" && annotationUrl.isNotBlank()) payload.put("url", annotationUrl)
        return webSocket?.send(payload.toString()) == true
    }

    private fun readableNetworkError(message: String): String {
        val lowerMessage = message.lowercase()
        return if (
            lowerMessage.contains("software caused connection abort") ||
            lowerMessage.contains("connection reset") ||
            lowerMessage.contains("broken pipe") ||
            lowerMessage.contains("timeout")
        ) {
            "网络连接中断，请确认手机和服务器网络正常"
        } else {
            message
        }
    }

    private fun parseIceCandidate(message: JSONObject): IceCandidatePayload? {
        val candidate = message.optJSONObject("candidate") ?: return null
        return IceCandidatePayload(
            sdpMid = candidate.optString("sdpMid"),
            sdpMLineIndex = candidate.optInt("sdpMLineIndex"),
            candidate = candidate.optString("candidate")
        )
    }

    private fun parseCoursewareState(message: JSONObject): CoursewareStatePayload? {
        return CoursewareStatePayload(
            page = message.optInt("page", 1).coerceAtLeast(1),
            pageCount = message.optInt("pageCount", 1).coerceAtLeast(1),
            screen = message.optInt("screen", 1).coerceAtLeast(1),
            screenCount = message.optInt("screenCount", 1).coerceAtLeast(1),
            fitMode = message.optString("fitMode", "fit-page"),
            url = message.optString("url", ""),
            pages = CoursewarePages.parse(message.optJSONObject("conversion"), message.optInt("pageCount", 1))
        )
    }

    private fun parseViewerAnnotation(message: JSONObject): RemoteAnnotationPayload {
        val points = mutableListOf<AnnotationPoint>()
        val array = message.optJSONArray("points")
        if (array != null) {
            for (i in 0 until array.length()) {
                val item = array.optJSONObject(i) ?: continue
                points.add(
                    AnnotationPoint(
                        item.optDouble("x").toFloat(),
                        item.optDouble("y").toFloat(),
                        item.optInt("t", 0).coerceAtLeast(0),
                        item.optDouble("p", 0.5).toFloat().coerceIn(0f, 1f)
                    )
                )
            }
        }
        return RemoteAnnotationPayload(
            action = message.optString("action"),
            strokeId = message.optString("strokeId"),
            colorHex = message.optString("color"),
            width = message.optDouble("width", AnnotationPalette.PEN_WIDTH.toDouble()).toFloat(),
            isEraser = message.optBoolean("isEraser", false),
            mode = message.optString("mode", "solid"),
            points = points,
            page = message.optInt("page", 0),
            lineMode = message.optBoolean("lineMode"),
            url = message.optString("url")
        )
    }

    private fun toWebSocketUrl(baseUrl: String): String {
        val trimmed = baseUrl.trimEnd('/')
        return when {
            trimmed.startsWith("https://") -> trimmed.replaceFirst("https://", "wss://") + "/ws"
            trimmed.startsWith("http://") -> trimmed.replaceFirst("http://", "ws://") + "/ws"
            else -> "ws://$trimmed/ws"
        }
    }
}
