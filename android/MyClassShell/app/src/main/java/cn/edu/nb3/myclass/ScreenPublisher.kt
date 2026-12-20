package cn.edu.nb3.myclass

import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.util.Log
import android.util.Size
import android.view.WindowManager
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpSender
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 屏幕共享推流（WebView 没有 getDisplayMedia，只能原生采集）。
 *
 * 信令不在这里：offer / ICE 通过 [Listener] 交给网页，由网页现有的 WebSocket 发给服务器，
 * 服务器回来的 answer / ICE 再经 NativeBridge 喂回来。这样课件、板书、点名等
 * 网页功能在共享期间不受影响，信令协议也只有网页这一份实现。
 *
 * 采集尺寸、帧率、码率、VP8 优先等参数沿用原生版 CameraWebRtcClient（屏幕模式）
 * 里已经在老电视上验证过的取值，不要随意调大：1080p 以下的电视对大画面解码不稳。
 */
class ScreenPublisher(
    context: Context,
    projectionData: Intent,
    private val iceServers: List<PeerConnection.IceServer>,
    private val listener: Listener
) {
    interface Listener {
        fun onOffer(sdp: String)
        fun onIceCandidate(sdpMid: String?, sdpMLineIndex: Int, candidate: String)
        /** 横竖屏（以采集缓冲的实际宽高为准）。 */
        fun onOrientation(landscape: Boolean)
        fun onStatus(text: String)
        /** MediaProjection 被系统/用户停止，或 ICE 彻底失败。 */
        fun onStopped(reason: String)
    }

    private val appContext = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val eglBase = EglBase.create()
    private val factory: PeerConnectionFactory
    private var helper: SurfaceTextureHelper? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var source: VideoSource? = null
    private var videoTrack: VideoTrack? = null
    private var peer: PeerConnection? = null
    private var sender: RtpSender? = null
    private var remoteDescriptionSet = false
    private val pendingRemote = mutableListOf<IceCandidate>()
    private var lastSize: Size? = null
    private var displayListener: DisplayManager.DisplayListener? = null
    private var released = false

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            main.post { if (!released) listener.onStopped("系统已停止屏幕共享") }
        }
    }

    init {
        initializeFactoryOnce(appContext)
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
        val screenCapturer = ScreenCapturerAndroid(projectionData, projectionCallback)
        val textureHelper = SurfaceTextureHelper.create("MyClassScreenThread", eglBase.eglBaseContext)
        val videoSource = factory.createVideoSource(true)
        screenCapturer.initialize(textureHelper, appContext, videoSource.capturerObserver)
        val size = captureSize()
        screenCapturer.startCapture(size.width, size.height, FPS)
        lastSize = size
        capturer = screenCapturer
        helper = textureHelper
        source = videoSource
        videoTrack = factory.createVideoTrack("myclass-screen", videoSource).apply { setEnabled(true) }
        registerDisplayListener()
    }

    fun isLandscape(): Boolean = lastSize?.let { it.width > it.height } == true

    /** 建立（或重建）连接并发出 offer。服务器重连、ICE 失败后都走这里。 */
    fun startOffer() {
        if (released) return
        closePeer()
        remoteDescriptionSet = false
        pendingRemote.clear()
        val config = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
            iceCandidatePoolSize = 0
        }
        val connection = factory.createPeerConnection(config, observer())
            ?: throw IllegalStateException("无法创建 WebRTC 连接")
        peer = connection
        videoTrack?.let { track ->
            connection.addTrack(track, listOf("myclass-stream"))?.also {
                sender = it
                configureSender(it)
            }
        }
        // 与原生版一致：电视端按「手机发送音视频」处理，音轨保留但静音。
        val audioSource = factory.createAudioSource(MediaConstraints())
        val audioTrack = factory.createAudioTrack("myclass-audio", audioSource).apply { setEnabled(false) }
        connection.addTrack(audioTrack, listOf("myclass-stream"))
        // VP8 优先：屏幕共享协商到 H.264 时，部分老电视在 1080p 以上会黑屏。
        val codecs = factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO).codecs
        val preferred = codecs.sortedBy { if (it.name.equals("VP8", ignoreCase = true)) 0 else 1 }
        connection.transceivers.filter { it.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO }
            .forEach { it.setCodecPreferences(preferred) }

        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "false"))
        }
        connection.createOffer(object : SimpleSdpObserver() {
            override fun onCreateSuccess(description: SessionDescription) {
                if (peer !== connection) return
                connection.setLocalDescription(object : SimpleSdpObserver() {
                    override fun onSetSuccess() {
                        if (peer !== connection) return
                        main.post { if (!released && peer === connection) listener.onOffer(description.description) }
                    }
                }, description)
            }

            override fun onCreateFailure(error: String) {
                main.post { listener.onStatus("创建屏幕共享连接失败：$error") }
            }
        }, constraints)
        listener.onOrientation(isLandscape())
    }

    fun handleAnswer(sdp: String) {
        val connection = peer ?: return
        connection.setRemoteDescription(object : SimpleSdpObserver() {
            override fun onSetSuccess() {
                main.post {
                    if (peer !== connection) return@post
                    remoteDescriptionSet = true
                    pendingRemote.forEach { connection.addIceCandidate(it) }
                    pendingRemote.clear()
                }
            }

            override fun onSetFailure(error: String) {
                main.post { listener.onStatus("大屏应答无效：$error") }
            }
        }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
    }

    fun addRemoteIce(sdpMid: String?, sdpMLineIndex: Int, candidate: String) {
        val connection = peer ?: return
        val ice = IceCandidate(sdpMid, sdpMLineIndex, candidate)
        if (remoteDescriptionSet) connection.addIceCandidate(ice) else pendingRemote.add(ice)
    }

    fun release() {
        if (released) return
        released = true
        displayListener?.let {
            runCatching { appContext.getSystemService(DisplayManager::class.java)?.unregisterDisplayListener(it) }
        }
        displayListener = null
        closePeer()
        runCatching { capturer?.stopCapture() }
        capturer?.dispose()
        capturer = null
        helper?.dispose()
        helper = null
        videoTrack?.dispose()
        videoTrack = null
        source?.dispose()
        source = null
        factory.dispose()
        eglBase.release()
    }

    private fun closePeer() {
        sender = null
        peer?.let {
            runCatching { it.close() }
            runCatching { it.dispose() }
        }
        peer = null
    }

    private fun configureSender(sender: RtpSender) {
        val parameters = sender.parameters
        parameters.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
        parameters.encodings.forEach { encoding ->
            encoding.active = true
            encoding.minBitrateBps = MIN_BITRATE_BPS
            encoding.maxBitrateBps = MAX_BITRATE_BPS
            encoding.maxFramerate = FPS
            encoding.scaleResolutionDownBy = 1.0
        }
        sender.setParameters(parameters)
    }

    // ------------------------------------------------------------ 采集尺寸

    /**
     * 必须用「整块屏幕」的尺寸，而不是应用窗口尺寸：状态栏/导航栏/刘海会让窗口比屏幕小，
     * 与 MediaProjection 镜像出来的整屏宽高比不一致，画面会被拉伸或出现黑边。
     * 方向也必须跟当前屏幕一致（竖屏手机传成横屏尺寸会直接黑屏）。
     */
    @Suppress("DEPRECATION")
    private fun captureSize(): Size {
        val windowManager = appContext.getSystemService(WindowManager::class.java)
        val (w, h) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = windowManager.maximumWindowMetrics.bounds
            bounds.width() to bounds.height()
        } else {
            val metrics = DisplayMetrics()
            windowManager.defaultDisplay.getRealMetrics(metrics)
            metrics.widthPixels to metrics.heightPixels
        }
        if (w <= 0 || h <= 0) return Size(FALLBACK_WIDTH, FALLBACK_HEIGHT)
        val scale = min(1f, MAX_LONG_EDGE.toFloat() / max(w, h))
        return Size(even((w * scale).roundToInt()), even((h * scale).roundToInt()))
    }

    private fun even(value: Int): Int {
        val v = value.coerceAtLeast(2)
        return if (v % 2 == 0) v else v - 1
    }

    /** 共享期间手机可能横竖屏切换：按新的整屏尺寸 resize 采集，并通知大屏更新方向。 */
    private fun registerDisplayListener() {
        val manager = appContext.getSystemService(DisplayManager::class.java) ?: return
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) = Unit
            override fun onDisplayRemoved(displayId: Int) = Unit
            override fun onDisplayChanged(displayId: Int) {
                main.post { refreshCaptureSize() }
            }
        }
        displayListener = listener
        manager.registerDisplayListener(listener, main)
    }

    private fun refreshCaptureSize() {
        if (released) return
        val size = captureSize()
        if (size == lastSize) return
        runCatching { capturer?.changeCaptureFormat(size.width, size.height, FPS) }
            .onFailure { Log.w(TAG, "Screen capture resize failed: ${it.message}") }
        lastSize = size
        listener.onOrientation(isLandscape())
    }

    private fun observer() = object : PeerConnection.Observer {
        override fun onSignalingChange(newState: PeerConnection.SignalingState) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
        override fun onAddStream(stream: org.webrtc.MediaStream) = Unit
        override fun onRemoveStream(stream: org.webrtc.MediaStream) = Unit
        override fun onDataChannel(dataChannel: org.webrtc.DataChannel) = Unit
        override fun onRenegotiationNeeded() = Unit
        override fun onAddTrack(receiver: org.webrtc.RtpReceiver, streams: Array<out org.webrtc.MediaStream>) = Unit

        override fun onIceCandidate(candidate: IceCandidate) {
            main.post { if (!released) listener.onIceCandidate(candidate.sdpMid, candidate.sdpMLineIndex, candidate.sdp) }
        }

        override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState) {
            main.post {
                if (released) return@post
                when (newState) {
                    PeerConnection.IceConnectionState.CONNECTED,
                    PeerConnection.IceConnectionState.COMPLETED -> listener.onStatus("屏幕共享中")
                    PeerConnection.IceConnectionState.DISCONNECTED -> listener.onStatus("网络不稳定，正在重连…")
                    PeerConnection.IceConnectionState.FAILED -> {
                        listener.onStatus("连接失败，正在重试…")
                        runCatching { startOffer() }
                    }
                    else -> Unit
                }
            }
        }
    }

    open class SimpleSdpObserver : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) = Unit
        override fun onSetSuccess() = Unit
        override fun onCreateFailure(error: String) = Unit
        override fun onSetFailure(error: String) = Unit
    }

    companion object {
        private const val TAG = "MyClassScreen"
        private const val FALLBACK_WIDTH = 1920
        private const val FALLBACK_HEIGHT = 1080
        // 1080p 及以下的老电视对超大画面解码不稳：长边 1920、12fps、最高 8Mbps。
        private const val MAX_LONG_EDGE = 1920
        private const val FPS = 12
        private const val MIN_BITRATE_BPS = 1_500_000
        private const val MAX_BITRATE_BPS = 8_000_000

        @Volatile private var factoryInitialized = false

        private fun initializeFactoryOnce(context: Context) {
            if (factoryInitialized) return
            synchronized(ScreenPublisher::class.java) {
                if (factoryInitialized) return
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions.builder(context)
                        .setEnableInternalTracer(false)
                        .createInitializationOptions()
                )
                factoryInitialized = true
            }
        }
    }
}
