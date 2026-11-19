package cn.edu.nb3.myclass

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 微课录制的媒体管线（Android）。
 *
 * 不抓屏幕（不用 MediaProjection）：调用方把「课件位图 + 笔迹层」按固定帧率重新画进一块画布，
 * 这里负责把画布转成 YUV 交给系统 H.264 编码器；麦克风声音走独立的 AudioRecord → AAC 编码器。
 * 两路都用同一个"有效录制时长"打时间戳（暂停不计时），最后由系统 MediaMuxer 合成一个 MP4。
 * 全部使用系统自带能力，不引入第三方库。
 */
internal class MicroLessonRecorder(
    private val outputFile: File,
    sourceWidth: Int,
    sourceHeight: Int,
    private val background: Int,
    private val fps: Int = DEFAULT_FPS
) {
    companion object {
        private const val TAG = "MicroLesson"
        const val DEFAULT_FPS = 15
        const val SAMPLE_RATE = 44100
        private const val MAX_FRAME_EDGE = 1280
        private const val AUDIO_BIT_RATE = 64000
        private const val AUDIO_CHUNK_SAMPLES = 1024
        private const val DEQUEUE_TIMEOUT_US = 10_000L
        private const val FRAME_QUEUE_LIMIT = 2
        private const val MAX_VIDEO_BIT_RATE = 4_000_000
        private const val MIN_VIDEO_BIT_RATE = 1_000_000

        /** 按来源尺寸算出编码尺寸：长边不超过 1280，宽高都对齐到 16 以兼容各厂商编码器 */
        private fun fitFrame(width: Int, height: Int): IntArray {
            val safeWidth = max(16, width)
            val safeHeight = max(16, height)
            val longest = max(safeWidth, safeHeight)
            val scale = min(1f, MAX_FRAME_EDGE.toFloat() / longest.toFloat())
            val w = max(16, ((safeWidth * scale).roundToInt() / 16) * 16)
            val h = max(16, ((safeHeight * scale).roundToInt() / 16) * 16)
            return intArrayOf(w, h)
        }

        /**
         * 给定画板像素尺寸，返回录制帧尺寸（[w, h]）。
         * 白板位图按这个尺寸创建，比例和成片完全一致，缩放后正好铺满录制画面。
         */
        fun frameSizeFor(width: Int, height: Int): IntArray = fitFrame(width, height)
    }

    /** 调用方把一帧画到画布上（画布已经是编码尺寸，坐标系从 0,0 开始） */
    var drawFrame: ((Canvas) -> Unit)? = null

    private enum class State { Idle, Recording, Paused, Stopping }
    private enum class VideoInput { Nv12, I420, Flexible }

    private val frameSize = fitFrame(sourceWidth, sourceHeight)
    val frameWidth: Int get() = frameSize[0]
    val frameHeight: Int get() = frameSize[1]

    private val frameBitmap: Bitmap = Bitmap.createBitmap(frameWidth, frameHeight, Bitmap.Config.ARGB_8888)
    private val frameCanvas = Canvas(frameBitmap)
    private var recordingStartedAt = 0L
    private val yuvSize = frameWidth * frameHeight * 3 / 2
    private val videoBytes = ByteArray(yuvSize)
    private val pixelBufferPool = ArrayDeque<IntArray>().apply {
        repeat(FRAME_QUEUE_LIMIT) { addLast(IntArray(frameWidth * frameHeight)) }
    }
    private val frameQueue = ArrayDeque<Frame>()
    private val frameLock = Object()

    private data class Frame(val pixels: IntArray, val ptsUs: Long)
    private data class PendingSample(val ptsUs: Long, val flags: Int, val bytes: ByteArray)

    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile private var state = State.Idle
    private var startedAtNs = 0L
    private var pausedAtNs = 0L
    private var pausedTotalNs = 0L
    private val clockLock = Object()

    private var videoEncoder: MediaCodec? = null
    private var audioEncoder: MediaCodec? = null
    private var videoInput = VideoInput.Nv12
    private var videoThread: Thread? = null
    private var audioThread: Thread? = null
    private var audioRecord: AudioRecord? = null
    @Volatile private var failure: String? = null

    private var muxer: MediaMuxer? = null
    private val muxerLock = Object()
    private var videoTrackIndex = -1
    private var audioTrackIndex = -1
    private var muxerStarted = false
    private val pendingVideo = mutableListOf<PendingSample>()
    private val pendingAudio = mutableListOf<PendingSample>()
    /** 实际写进 muxer 的画面 / 声音样本数：用来判断成片是不是"只有声音没有画面" */
    @Volatile private var videoSampleCount = 0
    @Volatile private var audioSampleCount = 0

    val isRecording: Boolean get() = state == State.Recording
    val isPaused: Boolean get() = state == State.Paused
    val isActive: Boolean get() = state == State.Recording || state == State.Paused

    /** 已录制的有效时长（不含暂停） */
    val durationMs: Long get() = elapsedUs() / 1000L

    private fun elapsedUs(): Long {
        synchronized(clockLock) {
            if (startedAtNs == 0L) return 0
            var paused = pausedTotalNs
            if (state == State.Paused && pausedAtNs > 0L) {
                paused += SystemClock.elapsedRealtimeNanos() - pausedAtNs
            }
            return max(0L, (SystemClock.elapsedRealtimeNanos() - startedAtNs - paused) / 1000L)
        }
    }

    /** @return 启动成功；失败时调用方提示用户 */
    fun start(): Boolean {
        if (isActive) return true
        recordingStartedAt = System.currentTimeMillis()
        // 同一个实例只能录一次（复用期间位图会被回收），需要重录时由界面新建实例
        if (frameBitmap.isRecycled) {
            failure = "录制器已释放，请重新开始"
            return false
        }
        // muxer 必须先建好：视频编码器的"输出格式"事件只有一次，探测编码器时会立刻收到，
        // 那时如果没有 muxer 就会把这个事件丢掉，后面的画面永远加不进成片（只有声音没有画面）。
        val targetMuxer = runCatching {
            MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        }.getOrNull()
        if (targetMuxer == null) {
            failure = "无法创建录制文件"
            return false
        }
        muxer = targetMuxer
        val videoResult = runCatching { createVideoEncoder() }
        val video = videoResult.getOrNull()
        if (video == null) {
            failure = videoResult.exceptionOrNull()?.message
                ?: "当前设备不支持 H.264 编码，无法录制微课"
            runCatching { muxer?.release() }
            muxer = null
            outputFile.delete()
            return false
        }
        val audio = runCatching { createAudioEncoder() }.getOrNull()
        videoEncoder = video
        audioEncoder = audio
        synchronized(clockLock) {
            startedAtNs = SystemClock.elapsedRealtimeNanos()
            pausedAtNs = 0L
            pausedTotalNs = 0L
        }
        state = State.Recording
        startVideoLoop()
        startAudioLoop()
        mainHandler.post(ticker)
        return true
    }

    fun pause() {
        if (state != State.Recording) return
        synchronized(clockLock) {
            state = State.Paused
            pausedAtNs = SystemClock.elapsedRealtimeNanos()
        }
        mainHandler.removeCallbacks(ticker)
        stopAudioCapture()
    }

    fun resume() {
        if (state != State.Paused) return
        synchronized(clockLock) {
            if (pausedAtNs > 0L) pausedTotalNs += SystemClock.elapsedRealtimeNanos() - pausedAtNs
            pausedAtNs = 0L
            state = State.Recording
        }
        startAudioCapture()
        mainHandler.post(ticker)
    }

    /**
     * 结束录制并合成 MP4。
     * @param onFinished 主线程回调：成功返回文件，失败返回 null
     */
    fun stop(onFinished: (File?) -> Unit) {
        if (state == State.Idle) {
            onFinished(null)
            return
        }
        synchronized(clockLock) {
            // 先把暂停时长结算掉，再进入 Stopping：否则 elapsedUs() 会把暂停的那段算进来，
            // 末尾的 EOS 时间戳会被推到很久之后，成片时长莫名变长。
            if (state == State.Paused && pausedAtNs > 0L) {
                pausedTotalNs += SystemClock.elapsedRealtimeNanos() - pausedAtNs
            }
            pausedAtNs = 0L
            state = State.Stopping
        }
        mainHandler.removeCallbacks(ticker)
        Thread {
            var ok = false
            try {
                joinLoop(videoThread)
                joinLoop(audioThread)
                ok = finishEncoders()
            } catch (error: Throwable) {
                failure = error.message
                ok = false
            } finally {
                releaseAll()
            }
            val file = if (ok && outputFile.length() > 0L) outputFile else null
            if (file == null) outputFile.delete()
            mainHandler.post { onFinished(file) }
        }.start()
    }

    /** 丢弃当前录制（重新录制 / 不保存） */
    fun cancel() {
        if (state == State.Idle) {
            outputFile.delete()
            return
        }
        synchronized(clockLock) {
            if (state == State.Paused && pausedAtNs > 0L) {
                pausedTotalNs += SystemClock.elapsedRealtimeNanos() - pausedAtNs
            }
            pausedAtNs = 0L
            state = State.Stopping
        }
        mainHandler.removeCallbacks(ticker)
        Thread {
            joinLoop(videoThread)
            joinLoop(audioThread)
            releaseAll()
            outputFile.delete()
        }.start()
    }

    /** 录制过程中出现的错误（编码失败等），由界面读取后提示 */
    fun takeFailure(): String? = failure.also { failure = null }

    // ---------------------------------------------------------------- 视频

    /**
     * 试一个颜色格式：真的塞一帧进去，看编码器能不能吐出画面。
     *
     * 有的设备（三星平板最常见）声明支持 YUV420Flexible，但 `getInputImage` 返回 null，
     * 于是每帧都写不进去、编码器一帧画面都不产出，成片就只有声音没有画面。
     * 这里在开录前先验证一次，不行就换下一种格式。
     */
    private fun probeVideoInput(encoder: MediaCodec): Boolean {
        val pixels = synchronized(frameLock) { pixelBufferPool.removeFirstOrNull() }
            ?: IntArray(frameWidth * frameHeight)
        try {
            // 探测帧会保留为成片第 0 帧，直接绘制封面，避免黑色缩略图。
            drawCover(frameCanvas)
            frameBitmap.getPixels(pixels, 0, frameWidth, 0, 0, frameWidth, frameHeight)
            val index = encoder.dequeueInputBuffer(300_000)
            if (index < 0) {
                android.util.Log.w(TAG, "probe: no input buffer within 300ms")
                return false
            }
            val size = fillVideoInput(encoder, index, pixels)
            if (size <= 0) {
                android.util.Log.w(TAG, "probe: cannot fill input buffer")
                return false
            }
            encoder.queueInputBuffer(index, 0, size, 0L, MediaCodec.BUFFER_FLAG_KEY_FRAME)
            val deadline = SystemClock.elapsedRealtime() + 2000
            while (SystemClock.elapsedRealtime() < deadline) {
                drainEncoder(encoder, isVideo = true, endOfStream = false)
                if (videoSampleCount > 0) return true
                Thread.sleep(20)
            }
            android.util.Log.w(TAG, "probe: encoder produced no frame")
            return false
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "probe failed: ${error.message}")
            return false
        } finally {
            synchronized(frameLock) { pixelBufferPool.addLast(pixels) }
        }
    }

    private fun createVideoEncoder(): MediaCodec {
        val type = MediaFormat.MIMETYPE_VIDEO_AVC
        val candidates = videoInputCandidates(type)
        var lastError: Throwable? = null
        for (candidate in candidates) {
            val encoder = runCatching { buildVideoEncoder(type, candidate) }
                .onFailure { lastError = it }
                .getOrNull() ?: continue
            videoInput = candidate
            if (probeVideoInput(encoder)) {
                android.util.Log.i(TAG, "video encoder ready: $candidate $frameWidth x $frameHeight")
                return encoder
            }
            android.util.Log.w(TAG, "video probe failed for $candidate, trying next")
            runCatching { encoder.stop() }
            runCatching { encoder.release() }
            // 探测过程中可能已经往 muxer 里加过轨道：MediaMuxer 不能删轨道，只能重建
            resetMuxer()
        }
        throw IllegalStateException(
            lastError?.message ?: "视频编码器无法接收画面（当前设备颜色格式不兼容）"
        )
    }

    private fun drawCover(canvas: Canvas) {
        canvas.drawColor(Color.rgb(17, 24, 39))
        val title = "宁波三中Myclass微课"
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textAlign = Paint.Align.CENTER
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textSize = min(frameWidth * 0.065f, frameHeight * 0.12f)
        }
        // 横竖画幅都按实际文字宽度留出两侧边距。
        paint.textSize *= min(1f, frameWidth * 0.84f / paint.measureText(title))
        val titleSize = paint.textSize
        val centerX = frameWidth / 2f
        val centerY = frameHeight / 2f
        canvas.drawText(title, centerX, centerY - titleSize * 0.25f, paint)
        paint.typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
        paint.textSize = titleSize * 0.46f
        paint.color = Color.rgb(203, 213, 225)
        val time = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.CHINA)
            .format(java.util.Date(recordingStartedAt))
        canvas.drawText("录制时间：$time", centerX, centerY + titleSize * 0.95f, paint)
    }

    /** 丢掉当前 muxer 和已写入的片段，重新开一个（尝试下一种颜色格式时用） */
    private fun resetMuxer() {
        synchronized(muxerLock) {
            runCatching { muxer?.release() }
            muxer = null
            muxerStarted = false
            videoTrackIndex = -1
            audioTrackIndex = -1
            pendingVideo.clear()
            pendingAudio.clear()
            videoSampleCount = 0
            audioSampleCount = 0
        }
        outputFile.delete()
        muxer = runCatching {
            MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        }.getOrNull()
    }

    /** 按设备支持情况给出颜色格式优先级：NV12 最通用，其次 I420，最后 Flexible */
    private fun videoInputCandidates(type: String): List<VideoInput> {
        val formats: Set<Int> = runCatching {
            val probe = MediaCodec.createEncoderByType(type)
            try {
                probe.codecInfo.getCapabilitiesForType(type).colorFormats.toSet()
            } finally {
                runCatching { probe.release() }
            }
        }.getOrDefault(emptySet<Int>())
        val list = mutableListOf<VideoInput>()
        if (formats.isEmpty() || formats.contains(MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar)) {
            list.add(VideoInput.Nv12)
        }
        if (formats.isEmpty() || formats.contains(MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar)) {
            list.add(VideoInput.I420)
        }
        if (formats.isEmpty() || formats.contains(MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)) {
            list.add(VideoInput.Flexible)
        }
        if (list.isEmpty()) list.add(VideoInput.Flexible)
        return list
    }

    /**
     * 建视频编码器。
     *
     * 优先 Baseline profile（老设备的硬解基本都支持，也不会产生 B 帧），
     * 个别编码器不认这个组合就退回默认 profile —— 兼容性优先，画质对板书够用。
     */
    private fun buildVideoEncoder(type: String, input: VideoInput): MediaCodec {
        return try {
            prepareVideoEncoder(type, input, baseline = true)
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "baseline profile rejected (${error.message}), retry default")
            prepareVideoEncoder(type, input, baseline = false)
        }
    }

    private fun prepareVideoEncoder(type: String, input: VideoInput, baseline: Boolean): MediaCodec {
        val encoder = MediaCodec.createEncoderByType(type)
        val format = MediaFormat.createVideoFormat(type, frameWidth, frameHeight).apply {
            setInteger(
                MediaFormat.KEY_COLOR_FORMAT,
                when (input) {
                    VideoInput.Nv12 -> MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar
                    VideoInput.I420 -> MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar
                    VideoInput.Flexible -> MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible
                }
            )
            setInteger(MediaFormat.KEY_BIT_RATE, videoBitRate())
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            if (baseline) {
                setInteger(
                    MediaFormat.KEY_PROFILE,
                    MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline
                )
                // Level 3.1：1280x720@30 够用，老解码器都能吃
                setInteger(
                    MediaFormat.KEY_LEVEL,
                    MediaCodecInfo.CodecProfileLevel.AVCLevel31
                )
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // 避免 B 帧导致 muxer 收到非单调时间戳
                setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            }
        }
        try {
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            encoder.start()
        } catch (error: Throwable) {
            runCatching { encoder.release() }
            throw error
        }
        return encoder
    }

    private fun videoBitRate(): Int {
        val estimate = frameWidth * frameHeight * fps / 6
        return estimate.coerceIn(MIN_VIDEO_BIT_RATE, MAX_VIDEO_BIT_RATE)
    }

    private fun startVideoLoop() {
        videoThread = Thread {
            while (true) {
                val frame = synchronized(frameLock) {
                    while (frameQueue.isEmpty()) {
                        if (state == State.Stopping) return@synchronized null
                        frameLock.wait(50)
                    }
                    frameQueue.removeFirst()
                } ?: break
                encodeVideoFrame(frame)
                synchronized(frameLock) { pixelBufferPool.addLast(frame.pixels) }
            }
        }.apply { name = "micro-lesson-video"; isDaemon = true; start() }
    }

    private val ticker = object : Runnable {
        override fun run() {
            if (state != State.Recording) return
            captureFrame()
            mainHandler.postDelayed(this, (1000L / fps).coerceAtLeast(1L))
        }
    }

    /** 主线程：把当前画面画进复用位图，转交给编码线程（队列满时丢帧，不影响时长） */
    private fun captureFrame() {
        val pixels = synchronized(frameLock) {
            if (frameQueue.size >= FRAME_QUEUE_LIMIT) null else pixelBufferPool.removeFirstOrNull()
        } ?: return
        frameCanvas.drawColor(background)
        drawFrame?.invoke(frameCanvas)
        frameBitmap.getPixels(pixels, 0, frameWidth, 0, 0, frameWidth, frameHeight)
        val ptsUs = elapsedUs()
        synchronized(frameLock) {
            frameQueue.addLast(Frame(pixels, ptsUs))
            frameLock.notifyAll()
        }
    }

    private fun encodeVideoFrame(frame: Frame) {
        val encoder = videoEncoder ?: return
        try {
            drainEncoder(encoder, isVideo = true, endOfStream = false)
            val index = encoder.dequeueInputBuffer(DEQUEUE_TIMEOUT_US)
            if (index < 0) return
            val size = fillVideoInput(encoder, index, frame.pixels)
            if (size <= 0) {
                // 写不进画面就别塞空帧：空帧会让编码器一帧画面都不产出（成片只剩声音）。
                // 这里把缓冲区原样还回去（0 长度），下一帧再试。
                android.util.Log.w(TAG, "video input not writable, skip frame")
                runCatching { encoder.queueInputBuffer(index, 0, 0, 0L, 0) }
                return
            }
            encoder.queueInputBuffer(index, 0, size, frame.ptsUs, 0)
        } catch (error: Throwable) {
            failure = error.message ?: "视频编码失败"
            android.util.Log.w(TAG, "encode frame failed: ${error.message}", error)
        }
    }

    private fun fillVideoInput(encoder: MediaCodec, index: Int, pixels: IntArray): Int {
        when (videoInput) {
            VideoInput.Nv12 -> {
                argbToNv12(pixels, frameWidth, frameHeight, videoBytes)
                return putYuvBuffer(encoder, index)
            }
            VideoInput.I420 -> {
                argbToI420(pixels, frameWidth, frameHeight, videoBytes)
                return putYuvBuffer(encoder, index)
            }
            VideoInput.Flexible -> {
                val image = encoder.getInputImage(index)
                if (image != null) {
                    runCatching { argbToImage(pixels, frameWidth, frameHeight, image) }
                        .onSuccess { return yuvSize }
                        .onFailure { android.util.Log.w(TAG, "argbToImage failed: ${it.message}") }
                }
                // 有些设备声明 Flexible 却给不出 Image：按 NV12 直接写字节缓冲区
                argbToNv12(pixels, frameWidth, frameHeight, videoBytes)
                return putYuvBuffer(encoder, index)
            }
        }
    }

    private fun putYuvBuffer(encoder: MediaCodec, index: Int): Int {
        val buffer = runCatching { encoder.getInputBuffer(index) }.getOrNull() ?: return -1
        val capacity = buffer.capacity()
        if (capacity < yuvSize) {
            android.util.Log.w(TAG, "input buffer too small: $capacity < $yuvSize")
            return -1
        }
        buffer.clear()
        buffer.put(videoBytes, 0, yuvSize)
        return yuvSize
    }

    // ---------------------------------------------------------------- 音频

    private fun createAudioEncoder(): MediaCodec {
        val type = MediaFormat.MIMETYPE_AUDIO_AAC
        val encoder = MediaCodec.createEncoderByType(type)
        val format = MediaFormat.createAudioFormat(type, SAMPLE_RATE, 1).apply {
            setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
            setInteger(MediaFormat.KEY_BIT_RATE, AUDIO_BIT_RATE)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
        }
        encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        encoder.start()
        return encoder
    }

    private fun startAudioLoop() {
        if (audioEncoder == null) return
        startAudioCapture()
        audioThread = Thread {
            val pcm = ShortArray(AUDIO_CHUNK_SAMPLES)
            while (state == State.Recording || state == State.Paused) {
                val record = audioRecord
                if (record == null || state != State.Recording) {
                    Thread.sleep(20)
                    continue
                }
                val read = runCatching { record.read(pcm, 0, pcm.size) }.getOrDefault(-1)
                if (read <= 0) {
                    Thread.sleep(5)
                    continue
                }
                val capturedUs = elapsedUs() - read * 1_000_000L / SAMPLE_RATE
                feedAudioEncoder(pcm, read, max(0L, capturedUs))
            }
        }.apply { name = "micro-lesson-audio"; isDaemon = true; start() }
    }

    private fun startAudioCapture() {
        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT
        )
        val bufferSize = max(minBuffer, SAMPLE_RATE / 2)
        val record = runCatching {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize
            )
        }.getOrNull() ?: return
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { record.release() }
            return
        }
        runCatching { record.startRecording() }
        audioRecord = record
    }

    private fun stopAudioCapture() {
        val record = audioRecord ?: return
        audioRecord = null
        runCatching { record.stop() }
        runCatching { record.release() }
    }

    private fun feedAudioEncoder(pcm: ShortArray, samples: Int, ptsUs: Long) {
        val encoder = audioEncoder ?: return
        var offset = 0
        var pts = ptsUs
        while (offset < samples) {
            if (state != State.Recording) return
            runCatching { drainEncoder(encoder, isVideo = false, endOfStream = false) }
            val index = runCatching { encoder.dequeueInputBuffer(DEQUEUE_TIMEOUT_US) }.getOrDefault(-1)
            if (index < 0) continue
            val buffer = encoder.getInputBuffer(index) ?: continue
            buffer.clear()
            val capacityShorts = max(1, buffer.remaining() / 2)
            val count = min(capacityShorts, samples - offset)
            for (i in 0 until count) {
                val sample = pcm[offset + i].toInt()
                buffer.put((sample and 0xFF).toByte())
                buffer.put(((sample shr 8) and 0xFF).toByte())
            }
            encoder.queueInputBuffer(index, 0, count * 2, pts, 0)
            offset += count
            pts += count * 1_000_000L / SAMPLE_RATE
        }
    }

    // ---------------------------------------------------------------- 编码 / 封装

    private fun drainEncoder(encoder: MediaCodec, isVideo: Boolean, endOfStream: Boolean) {
        val info = MediaCodec.BufferInfo()
        while (true) {
            val index = encoder.dequeueOutputBuffer(info, if (endOfStream) DEQUEUE_TIMEOUT_US else 0L)
            when {
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                    if (!endOfStream) return
                }
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> onOutputFormat(isVideo, encoder.outputFormat)
                index >= 0 -> {
                    val buffer = encoder.getOutputBuffer(index)
                    if (buffer != null && info.size > 0) {
                        buffer.position(info.offset)
                        buffer.limit(info.offset + info.size)
                        writeSample(isVideo, buffer, info.presentationTimeUs, info.flags)
                    }
                    encoder.releaseOutputBuffer(index, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
                }
            }
            if (endOfStream && index < 0) return
        }
    }

    private fun onOutputFormat(isVideo: Boolean, format: MediaFormat) {
        synchronized(muxerLock) {
            val target = muxer ?: return
            if (isVideo) {
                if (videoTrackIndex >= 0) return
                videoTrackIndex = runCatching { target.addTrack(format) }
                    .onFailure { android.util.Log.w(TAG, "add video track failed: ${it.message}") }
                    .getOrDefault(-1)
            } else {
                if (audioTrackIndex >= 0) return
                audioTrackIndex = runCatching { target.addTrack(format) }
                    .onFailure { android.util.Log.w(TAG, "add audio track failed: ${it.message}") }
                    .getOrDefault(-1)
            }
            android.util.Log.i(
                TAG,
                "output format video=$isVideo tracks=$videoTrackIndex/$audioTrackIndex"
            )
            if (videoTrackIndex < 0 || audioTrackIndex < 0 || muxerStarted) return
            runCatching { target.start() }.onSuccess {
                muxerStarted = true
                flushPendingLocked()
            }.onFailure {
                android.util.Log.w(TAG, "muxer start failed: ${it.message}")
            }
        }
    }

    private fun writeSample(isVideo: Boolean, buffer: ByteBuffer, ptsUs: Long, flags: Int) {
        if (isVideo) videoSampleCount += 1 else audioSampleCount += 1
        synchronized(muxerLock) {
            val track = if (isVideo) videoTrackIndex else audioTrackIndex
            if (!muxerStarted || track < 0) {
                // 另一路还没送出输出格式：先缓存少量样本，等 muxer 启动后一起写入
                val pending = if (isVideo) pendingVideo else pendingAudio
                if (pending.size < 120) {
                    val copy = ByteArray(buffer.remaining())
                    buffer.duplicate().get(copy)
                    pending.add(PendingSample(ptsUs, flags, copy))
                }
                return
            }
            writeNowLocked(track, buffer, ptsUs, flags)
        }
    }

    private fun writeNowLocked(track: Int, buffer: ByteBuffer, ptsUs: Long, flags: Int) {
        val target = muxer ?: return
        val info = MediaCodec.BufferInfo().apply { set(0, buffer.remaining(), ptsUs, flags) }
        runCatching { target.writeSampleData(track, buffer, info) }
    }

    private fun flushPendingLocked() {
        val target = muxer ?: return
        for (sample in pendingVideo) {
            val info = MediaCodec.BufferInfo().apply {
                set(0, sample.bytes.size, sample.ptsUs, sample.flags)
            }
            runCatching { target.writeSampleData(videoTrackIndex, ByteBuffer.wrap(sample.bytes), info) }
        }
        pendingVideo.clear()
        for (sample in pendingAudio) {
            val info = MediaCodec.BufferInfo().apply {
                set(0, sample.bytes.size, sample.ptsUs, sample.flags)
            }
            runCatching { target.writeSampleData(audioTrackIndex, ByteBuffer.wrap(sample.bytes), info) }
        }
        pendingAudio.clear()
    }

    private fun finishEncoders(): Boolean {
        val video = videoEncoder
        val audio = audioEncoder
        var wroteSomething = false
        if (video != null) {
            wroteSomething = signalEndOfStream(video, true) || wroteSomething
        }
        if (audio != null) {
            wroteSomething = signalEndOfStream(audio, false) || wroteSomething
        }
        if (videoSampleCount < 2) {
            // 只有声音没有画面的成片对老师没有任何用，宁可明确报错也不交出去
            // （第 0 帧是开录前的探测帧，所以至少要 2 帧才算真的出了画面）
            failure = "这台设备没有输出视频画面（编码器不支持当前画幅），请换个方向或换一台设备再试"
            android.util.Log.w(TAG, "no video sample written: $videoSampleCount")
            synchronized(muxerLock) { runCatching { muxer?.stop() } }
            return false
        }
        android.util.Log.i(TAG, "recorded frames=$videoSampleCount samples, audio=$audioSampleCount")
        synchronized(muxerLock) {
            if (!muxerStarted) return false
            runCatching { muxer?.stop() }.onFailure { return false }
            return wroteSomething
        }
    }

    /** 送 EOS 并把编码器里剩余的帧全部排空 */
    private fun signalEndOfStream(encoder: MediaCodec, isVideo: Boolean): Boolean {
        var wrote = false
        var attempts = 0
        while (attempts < 600) {
            attempts += 1
            val index = runCatching { encoder.dequeueInputBuffer(DEQUEUE_TIMEOUT_US) }.getOrDefault(-1)
            if (index >= 0) {
                runCatching { encoder.queueInputBuffer(index, 0, 0, elapsedUs(), MediaCodec.BUFFER_FLAG_END_OF_STREAM) }
                break
            }
            runCatching { drainEncoder(encoder, isVideo, false) }
        }
        val info = MediaCodec.BufferInfo()
        var drained = 0
        // 老设备 / 软解编码器出最后几帧可能要几百毫秒，这里按时间收尾而不是按次数，
        // 免得慢机器上 EOS 还没出来就放弃，导致最后一段没写进成片。
        val deadline = SystemClock.elapsedRealtime() + 8000
        while (drained < 2000) {
            drained += 1
            val index = runCatching { encoder.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US) }.getOrDefault(-1)
            if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                onOutputFormat(isVideo, encoder.outputFormat)
                continue
            }
            if (index < 0) {
                if (SystemClock.elapsedRealtime() > deadline) break
                continue
            }
            val buffer = encoder.getOutputBuffer(index)
            if (buffer != null && info.size > 0) {
                buffer.position(info.offset)
                buffer.limit(info.offset + info.size)
                writeSample(isVideo, buffer, info.presentationTimeUs, info.flags)
                wrote = true
            }
            encoder.releaseOutputBuffer(index, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
        }
        return wrote
    }

    private fun joinLoop(thread: Thread?) {
        if (thread == null) return
        runCatching { thread.join(4000) }
    }

    private fun releaseAll() {
        stopAudioCapture()
        runCatching { videoEncoder?.stop() }
        runCatching { videoEncoder?.release() }
        videoEncoder = null
        runCatching { audioEncoder?.stop() }
        runCatching { audioEncoder?.release() }
        audioEncoder = null
        synchronized(muxerLock) {
            runCatching { muxer?.release() }
            muxer = null
            muxerStarted = false
            videoTrackIndex = -1
            audioTrackIndex = -1
            pendingVideo.clear()
            pendingAudio.clear()
        }
        synchronized(frameLock) {
            frameQueue.clear()
            pixelBufferPool.clear()
        }
        runCatching { frameBitmap.recycle() }
        mainHandler.removeCallbacks(ticker)
        synchronized(clockLock) {
            state = State.Idle
            startedAtNs = 0L
            pausedAtNs = 0L
            pausedTotalNs = 0L
        }
    }

    // ---------------------------------------------------------------- YUV 转换

    private fun argbToNv12(argb: IntArray, width: Int, height: Int, out: ByteArray) {
        var offset = 0
        for (y in 0 until height) {
            val row = y * width
            for (x in 0 until width) {
                val color = argb[row + x]
                val r = (color shr 16) and 0xFF
                val g = (color shr 8) and 0xFF
                val b = color and 0xFF
                out[offset++] = clampByte(((66 * r + 129 * g + 25 * b + 128) shr 8) + 16)
            }
        }
        var uv = width * height
        var y = 0
        while (y < height) {
            val row0 = y * width
            val row1 = (y + 1).coerceAtMost(height - 1) * width
            var x = 0
            while (x < width) {
                val x1 = (x + 1).coerceAtMost(width - 1)
                val c0 = argb[row0 + x]
                val c1 = argb[row0 + x1]
                val c2 = argb[row1 + x]
                val c3 = argb[row1 + x1]
                val r = (((c0 shr 16) and 0xFF) + ((c1 shr 16) and 0xFF) + ((c2 shr 16) and 0xFF) + ((c3 shr 16) and 0xFF)) shr 2
                val g = (((c0 shr 8) and 0xFF) + ((c1 shr 8) and 0xFF) + ((c2 shr 8) and 0xFF) + ((c3 shr 8) and 0xFF)) shr 2
                val b = ((c0 and 0xFF) + (c1 and 0xFF) + (c2 and 0xFF) + (c3 and 0xFF)) shr 2
                out[uv++] = clampByte(((-38 * r - 74 * g + 112 * b + 128) shr 8) + 128)
                out[uv++] = clampByte(((112 * r - 94 * g - 18 * b + 128) shr 8) + 128)
                x += 2
            }
            y += 2
        }
    }

    private fun argbToI420(argb: IntArray, width: Int, height: Int, out: ByteArray) {
        var offset = 0
        for (index in 0 until width * height) {
            val color = argb[index]
            val r = (color shr 16) and 0xFF
            val g = (color shr 8) and 0xFF
            val b = color and 0xFF
            out[offset++] = clampByte(((66 * r + 129 * g + 25 * b + 128) shr 8) + 16)
        }
        val chromaSize = width * height / 4
        val uBase = width * height
        var uOffset = 0
        var y = 0
        while (y < height) {
            val row0 = y * width
            val row1 = (y + 1).coerceAtMost(height - 1) * width
            var x = 0
            while (x < width) {
                val x1 = (x + 1).coerceAtMost(width - 1)
                val c0 = argb[row0 + x]
                val c1 = argb[row0 + x1]
                val c2 = argb[row1 + x]
                val c3 = argb[row1 + x1]
                val r = (((c0 shr 16) and 0xFF) + ((c1 shr 16) and 0xFF) + ((c2 shr 16) and 0xFF) + ((c3 shr 16) and 0xFF)) shr 2
                val g = (((c0 shr 8) and 0xFF) + ((c1 shr 8) and 0xFF) + ((c2 shr 8) and 0xFF) + ((c3 shr 8) and 0xFF)) shr 2
                val b = ((c0 and 0xFF) + (c1 and 0xFF) + (c2 and 0xFF) + (c3 and 0xFF)) shr 2
                out[uBase + uOffset] = clampByte(((-38 * r - 74 * g + 112 * b + 128) shr 8) + 128)
                out[uBase + chromaSize + uOffset] = clampByte(((112 * r - 94 * g - 18 * b + 128) shr 8) + 128)
                uOffset += 1
                x += 2
            }
            y += 2
        }
    }

    private fun argbToImage(argb: IntArray, width: Int, height: Int, image: android.media.Image) {
        val yPlane = image.planes[0]
        val uPlane = image.planes[1]
        val vPlane = image.planes[2]
        val yBuffer = yPlane.buffer
        val yRowStride = yPlane.rowStride
        val yPixelStride = yPlane.pixelStride
        for (row in 0 until height) {
            val src = row * width
            val dst = row * yRowStride
            for (col in 0 until width) {
                val color = argb[src + col]
                val r = (color shr 16) and 0xFF
                val g = (color shr 8) and 0xFF
                val b = color and 0xFF
                yBuffer.put(dst + col * yPixelStride, clampByte(((66 * r + 129 * g + 25 * b + 128) shr 8) + 16))
            }
        }
        val uBuffer = uPlane.buffer
        val vBuffer = vPlane.buffer
        val uRowStride = uPlane.rowStride
        val vRowStride = vPlane.rowStride
        val uPixelStride = uPlane.pixelStride
        val vPixelStride = vPlane.pixelStride
        val hasV = vBuffer.capacity() > 0
        var y = 0
        while (y < height) {
            val row0 = y * width
            val row1 = (y + 1).coerceAtMost(height - 1) * width
            var x = 0
            while (x < width) {
                val x1 = (x + 1).coerceAtMost(width - 1)
                val c0 = argb[row0 + x]
                val c1 = argb[row0 + x1]
                val c2 = argb[row1 + x]
                val c3 = argb[row1 + x1]
                val r = (((c0 shr 16) and 0xFF) + ((c1 shr 16) and 0xFF) + ((c2 shr 16) and 0xFF) + ((c3 shr 16) and 0xFF)) shr 2
                val g = (((c0 shr 8) and 0xFF) + ((c1 shr 8) and 0xFF) + ((c2 shr 8) and 0xFF) + ((c3 shr 8) and 0xFF)) shr 2
                val b = ((c0 and 0xFF) + (c1 and 0xFF) + (c2 and 0xFF) + (c3 and 0xFF)) shr 2
                val u = clampByte(((-38 * r - 74 * g + 112 * b + 128) shr 8) + 128)
                val v = clampByte(((112 * r - 94 * g - 18 * b + 128) shr 8) + 128)
                val chromaCol = x / 2
                val chromaRow = y / 2
                uBuffer.put(chromaRow * uRowStride + chromaCol * uPixelStride, u)
                if (hasV) vBuffer.put(chromaRow * vRowStride + chromaCol * vPixelStride, v)
                x += 2
            }
            y += 2
        }
    }

    private fun clampByte(value: Int): Byte = when {
        value < 0 -> 0
        value > 255 -> 255.toByte()
        else -> value.toByte()
    }
}

/**
 * 一节微课用的内容状态：课件页位图、按页笔迹、白板底色。
 *
 * 三种内容共用同一套"页"逻辑：
 *  - 白板：只有 1 页（整块白底）；
 *  - 课件：页 = PDF 页；
 *  - 图片：页 = 服务器里的图片列表，上一页/下一页就是在图片之间切换（老师常拿学生发来的题图讲解）。
 */
internal class MicroLessonSession(
    val title: String,
    val url: String,
    val kind: String = KIND_PDF,
    /** 图片模式：整组图片的绝对地址，顺序与课件列表一致 */
    val imageUrls: List<String> = emptyList()
) {
    companion object {
        const val KIND_WHITEBOARD = "whiteboard"
        const val KIND_PDF = "pdf"
        const val KIND_IMAGE = "image"
    }

    var pageCount: Int = if (kind == KIND_IMAGE) imageUrls.size.coerceAtLeast(1) else 1
    var page: Int = 1
    var pdf: CoursewarePdfRenderer.OpenedPdf? = null
    val pageBitmaps = LinkedHashMap<Int, Bitmap>()
    val pageStrokes = LinkedHashMap<Int, List<AnnotationStroke>>()
    val pageClearHistory = LinkedHashMap<Int, MutableList<List<AnnotationStroke>>>()
    /** 每页各自的旋转角度（学生发来的照片经常有横躺的，转正只应影响那一张） */
    val pageRotation = LinkedHashMap<Int, Int>()

    val isWhiteboard: Boolean get() = kind == KIND_WHITEBOARD
    val isImage: Boolean get() = kind == KIND_IMAGE

    /** 页码单位：图片按"张"，课件按"页" */
    val pageUnit: String get() = if (isImage) "张" else "页"

    fun rememberPage(page: Int, bitmap: Bitmap) {
        pageBitmaps[page] = bitmap
        // 只保留当前页和相邻页，避免长课件把手机内存吃满
        val stale = pageBitmaps.keys.filter { it < page - 1 || it > page + 1 }
        stale.forEach { key ->
            pageBitmaps.remove(key)?.recycle()
        }
    }

    fun close() {
        pdf?.let { runCatching { it.close() } }
        pdf = null
        pageBitmaps.values.forEach { runCatching { it.recycle() } }
        pageBitmaps.clear()
        pageStrokes.clear()
        pageClearHistory.clear()
        pageRotation.clear()
    }
}

/** 一条已保存的微课（应用自己的索引，相册导出只是附带的一份拷贝） */
internal data class SavedMicroLesson(
    val id: String,
    val title: String,
    /** 录制目录里的文件名 */
    val fileName: String,
    val sizeBytes: Long,
    val durationMs: Long,
    val createdAt: Long,
    /** 导出到相册后的 uri（导出失败时为空，仍可在应用里播放/转发） */
    val galleryUri: String = ""
)

/**
 * 微课成片落盘。
 *
 * 以**应用自己的目录 + 索引**为准：老设备上相册导出经常失败（没有存储权限、MediaStore 行为不一致），
 * 只要索引写成功，"已存微课" 里就能播放、删除、转发。相册那份是尽力而为的额外拷贝。
 */
internal object MicroLessonStore {
    private const val FOLDER = "MyClass"
    private const val INDEX_NAME = "micro-lessons.json"

    fun recordingsDir(context: Context): File {
        val base = context.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: context.filesDir
        return File(base, "micro-lessons").apply { mkdirs() }
    }

    fun newRecordingFile(context: Context): File =
        File(recordingsDir(context), "record-${System.currentTimeMillis()}.mp4")

    fun videoFile(context: Context, item: SavedMicroLesson): File =
        File(recordingsDir(context), item.fileName)

    private fun indexFile(context: Context): File = File(context.filesDir, INDEX_NAME)

    @Synchronized
    fun load(context: Context): MutableList<SavedMicroLesson> {
        val file = indexFile(context)
        if (!file.exists()) return mutableListOf()
        return runCatching {
            val array = JSONArray(file.readText())
            MutableList(array.length()) { index ->
                val json = array.getJSONObject(index)
                SavedMicroLesson(
                    id = json.optString("id"),
                    title = json.optString("title"),
                    fileName = json.optString("fileName"),
                    sizeBytes = json.optLong("sizeBytes"),
                    durationMs = json.optLong("durationMs"),
                    createdAt = json.optLong("createdAt"),
                    galleryUri = json.optString("galleryUri")
                )
            }.filter { it.id.isNotBlank() && it.fileName.isNotBlank() }
                .sortedByDescending { it.createdAt }
                .toMutableList()
        }.getOrElse { mutableListOf() }
    }

    @Synchronized
    fun persist(context: Context, items: List<SavedMicroLesson>) {
        val array = JSONArray()
        items.forEach { item ->
            array.put(JSONObject().apply {
                put("id", item.id)
                put("title", item.title)
                put("fileName", item.fileName)
                put("sizeBytes", item.sizeBytes)
                put("durationMs", item.durationMs)
                put("createdAt", item.createdAt)
                put("galleryUri", item.galleryUri)
            })
        }
        val target = indexFile(context)
        val temp = File(target.parentFile, "${target.name}.tmp")
        temp.writeText(array.toString())
        if (!temp.renameTo(target)) {
            target.writeText(array.toString())
            temp.delete()
        }
    }

    /**
     * 保存一段录制：文件留在录制目录，写进索引，再尽力导出一份到相册。
     * @return 索引条目（文件不在了会返回 null）
     */
    fun register(context: Context, file: File, title: String, durationMs: Long): SavedMicroLesson? {
        if (!file.exists() || file.length() <= 0L) return null
        val name = "micro-${System.currentTimeMillis()}.mp4"
        val target = File(recordingsDir(context), name)
        val moved = runCatching {
            if (file.absolutePath == target.absolutePath) true else file.renameTo(target)
        }.getOrDefault(false)
        val stored = if (moved) target else file
        val item = SavedMicroLesson(
            id = java.util.UUID.randomUUID().toString(),
            title = title.ifBlank { "微课" },
            fileName = stored.name,
            sizeBytes = stored.length(),
            durationMs = durationMs,
            createdAt = System.currentTimeMillis()
        )
        val items = load(context)
        items.add(0, item)
        persist(context, items)
        return item
    }

    /** 把索引条目同步到相册；成功后把 uri 记回索引，失败返回 null 但不影响应用内播放 */
    fun exportToGallery(context: Context, item: SavedMicroLesson): Uri? {
        val file = videoFile(context, item)
        if (!file.exists()) return null
        val displayName = galleryName(item.createdAt)
        val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            writeToMediaStore(context, file, displayName)
        } else {
            writeToPublicMovies(context, file, displayName)
        } ?: return null
        val items = load(context)
        val index = items.indexOfFirst { it.id == item.id }
        if (index >= 0) {
            items[index] = items[index].copy(galleryUri = uri.toString())
            persist(context, items)
        }
        return uri
    }

    /** 删除一条微课：文件、索引、以及导出到相册的那份 */
    fun remove(context: Context, item: SavedMicroLesson) {
        runCatching { videoFile(context, item).delete() }
        runCatching { File(File(context.cacheDir, "micro-lessons"), item.fileName).delete() }
        val uri = item.galleryUri
        if (uri.isNotBlank()) {
            runCatching { context.contentResolver.delete(Uri.parse(uri), null, null) }
        }
        val items = load(context)
        items.removeAll { it.id == item.id }
        persist(context, items)
    }

    /**
     * 可分享给微信等应用的 uri。
     *
     * 三级兜底：相册那份 → 录制目录里的原文件（FileProvider 映射）→ 临时拷到 cache 再映射。
     * 老设备上相册导出常常失败，只要文件还在就必须能分享出去。
     */
    fun shareUri(context: Context, item: SavedMicroLesson): Uri? {
        val gallery = item.galleryUri
        if (gallery.isNotBlank()) {
            val parsed = Uri.parse(gallery)
            val exists = runCatching {
                context.contentResolver.openInputStream(parsed)?.use { true } ?: false
            }.getOrDefault(false)
            if (exists) return parsed
        }
        val file = videoFile(context, item)
        if (!file.exists()) return null
        val authority = "${context.packageName}.fileprovider"
        runCatching { FileProvider.getUriForFile(context, authority, file) }.getOrNull()?.let { return it }
        // 录制目录不在 FileProvider 的映射里（老版本残留、外部目录切换等）：拷到 cache 再给 uri
        return runCatching {
            val directory = File(context.cacheDir, "micro-lessons").apply { mkdirs() }
            val target = File(directory, file.name)
            if (!target.exists() || target.length() != file.length()) {
                file.copyTo(target, overwrite = true)
            }
            FileProvider.getUriForFile(context, authority, target)
        }.onFailure { android.util.Log.w("MicroLesson", "share uri failed: ${it.message}") }
            .getOrNull()
    }

    /** 系统分享面板（微信 / 相册 / 网盘等） */
    fun shareIntent(uri: Uri, title: String = "分享微课"): android.content.Intent =
        android.content.Intent(android.content.Intent.ACTION_SEND).apply {
            type = "video/mp4"
            putExtra(android.content.Intent.EXTRA_STREAM, uri)
            putExtra(android.content.Intent.EXTRA_TITLE, title)
            addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }

    fun formatDuration(ms: Long): String = cn.edu.nb3.myclass.formatMicroLessonDuration(ms)

    private fun galleryName(createdAt: Long): String {
        val format = java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US)
        return "微课-${format.format(java.util.Date(createdAt))}.mp4"
    }

    private fun writeToMediaStore(context: Context, source: File, displayName: String): Uri? {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, displayName)
            put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
            put(MediaStore.Video.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/$FOLDER")
            put(MediaStore.Video.Media.IS_PENDING, 1)
        }
        val uri = runCatching {
            resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
        }.getOrNull() ?: return null
        val copied = runCatching {
            resolver.openOutputStream(uri)?.use { output ->
                source.inputStream().use { input -> input.copyTo(output) }
                true
            } ?: false
        }.getOrDefault(false)
        if (!copied) {
            runCatching { resolver.delete(uri, null, null) }
            return null
        }
        runCatching {
            resolver.update(uri, ContentValues().apply {
                put(MediaStore.Video.Media.IS_PENDING, 0)
            }, null, null)
        }
        return uri
    }

    /** Android 10 以下：直接写公共 Movies 目录（有存储权限才可能成功），并通知相册刷新 */
    private fun writeToPublicMovies(context: Context, source: File, displayName: String): Uri? {
        val directory = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), FOLDER)
        if (!runCatching { directory.mkdirs() || directory.isDirectory }.getOrDefault(false)) return null
        val target = File(directory, displayName)
        if (!runCatching { source.copyTo(target, overwrite = true) }.isSuccess) return null
        MediaScannerConnection.scanFile(context, arrayOf(target.absolutePath), arrayOf("video/mp4"), null)
        return runCatching {
            FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", target)
        }.getOrNull()
    }

    /** 白板底色：画布比例与录制画面一致，笔迹坐标正好铺满整块背景 */
    fun whiteboardBitmap(width: Int, height: Int): Bitmap =
        Bitmap.createBitmap(max(1, width), max(1, height), Bitmap.Config.ARGB_8888).apply {
            eraseColor(Color.WHITE)
        }
}

/** 微课时长展示：mm:ss（超过一小时显示 h:mm:ss） */
internal fun formatMicroLessonDuration(ms: Long): String {
    val total = (ms / 1000L).coerceAtLeast(0L)
    val hours = total / 3600
    val minutes = (total % 3600) / 60
    val seconds = total % 60
    val mm = if (minutes < 10) "0$minutes" else "$minutes"
    val ss = if (seconds < 10) "0$seconds" else "$seconds"
    return if (hours > 0) "$hours:$mm:$ss" else "$mm:$ss"
}
