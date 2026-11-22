package cn.edu.nb3.myclass

import android.Manifest
import android.app.Activity
import android.app.DownloadManager
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.database.Cursor
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.media.projection.MediaProjectionManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.text.TextUtils
import android.text.InputFilter
import android.text.InputType
import android.util.AttributeSet
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.OrientationEventListener
import android.view.ScaleGestureDetector
import android.view.Surface
import android.view.View
import android.view.ViewGroup
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.doOnLayout
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.SurfaceViewRenderer
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.regex.Pattern

/** 微课保存后自动上传课件列表的状态 */
private const val UPLOAD_RUNNING = 0
private const val UPLOAD_DONE = 1
private const val UPLOAD_FAILED = 2

class MainActivity : AppCompatActivity(), SignalingClient.Callback {
    private enum class Screen {
        Auth,
        Connect,
        CoursewareManagement,
        Menu,
        Camera,
        ScreenShare,
        Courseware,
        Recording
    }

    private enum class CoursewareSubScreen {
        None,
        Source,
        MediaSource,
        ListLoading,
        ServerList,
        ServerMediaList,
        MediaQueue,
        Playback,
        MicroLessonList,
        MicroLesson,
        MicroLessonSaved
    }

    private enum class PresentationMode {
        Camera,
        ScreenShare
    }

    private data class CoursewareUploadResult(
        val title: String,
        val url: String
    )

    private data class CoursewareState(
        val title: String,
        val url: String,
        val page: Int,
        val pageCount: Int,
        val screen: Int,
        val screenCount: Int
    )

    private data class StoredCoursewareItem(
        val id: String,
        val title: String,
        val url: String,
        val size: Long,
        val originalUrl: String = "",
        val linkUrl: String = "",
        val lastPage: Int = 1,
        val savedPageCount: Int = 0,
        val kind: String = "",
        val htmlUrl: String = ""
    )

    private var currentScreen = Screen.Connect
    @Volatile private var authToken: String? = null
    private var authGeneration = 0
    private var authUsername: String? = null
    private var signalingClient: SignalingClient? = null
    private var webRtcClient: CameraWebRtcClient? = null
    private var cameraRenderer: SurfaceViewRenderer? = null
    private var statusText: TextView? = null
    private var viewerOnline = true
    private var viewerConnectionNotice: TextView? = null
    private var startLiveButton: MaterialButton? = null
    private var stopLiveButton: MaterialButton? = null
    private var switchCameraButton: MaterialButton? = null
    private var frameLockButton: MaterialButton? = null
    private var torchButton: MaterialButton? = null
    private var rollStudentCameraButton: MaterialButton? = null
    // 大屏端黑板/白板：手机端只负责开关，真正的笔迹在大屏上写
    private var boardActive = false
    private var boardBackground = "dark"
    private val boardButtons = mutableListOf<Pair<MaterialButton, String>>()
    private var boardOverlay: FrameLayout? = null
    private var boardInk: BoardInkView? = null
    private var boardBackgroundButton: MaterialButton? = null
    private var boardReferenceHost: FrameLayout? = null
    private var boardReferenceView: BoardReferenceView? = null
    private var boardReferenceState: JSONObject? = null
    private var boardReferenceBitmap: Bitmap? = null
    private var boardReferenceImageId = ""
    private var stylusOnlyToggleButton: MaterialButton? = null
    /** 本节课已经写在手机黑板上的笔迹：收起后再打开要还在 */
    private val boardKeptStrokes = mutableListOf<BoardInkView.Stroke>()
    private var pendingStudentRollId: String? = null
    private data class TeachingClass(val id: String, val name: String, val size: Int)
    private var teachingClasses = emptyList<TeachingClass>()
    private var selectedTeachingClassId = ""
    // 课件管理页独立选择的“查看班级”，不影响正在上课的班级选择。
    private var managementClassId = ""
    private var studentDrawMode = "name"
    private var studentDrawCount = 50
    private var studentSelectionConfirmed = false
    private var pendingSelectionId: String? = null
    private var classPickerDialog: AlertDialog? = null
    private var setClassPickerSaving: ((Boolean) -> Unit)? = null
    private var classPickerDraft: Triple<String, String, Int>? = null
    private var classPickerLoading = false
    private var classPickerRoom: String? = null
    private var classSettingsButton: MaterialButton? = null
    private var networkGateShowing = false
    private var campusCheckRunning = false
    @Volatile private var selectedServerBaseUrl = BuildConfig.SERVER_BASE_URL
    private fun serverBaseUrl(): String = selectedServerBaseUrl
    private var campusCheckGeneration = 0
    private var audioToggleButton: MaterialButton? = null
    private var cameraControls: LinearLayout? = null
    private var cameraVersionLabel: TextView? = null
    private var orientationListener: OrientationEventListener? = null
    private var rawDeviceRotationDegrees = 0
    private var isUsingFrontCamera = false
    private var activePresentationMode = PresentationMode.Camera
    private var currentDeviceOrientation = createDeviceOrientationPayload(0)
    private var lastSentDeviceOrientation: DeviceOrientationPayload? = null
    private var activeRoomCode: String? = null
    private var roomJoined = false
        set(value) {
            if (field == value) return
            field = value
            applyOrientationPreference()
        }
    private var cameraPausedForBackground = false
    private var restartLiveOnResume = false
    private var resumeCameraAfterJoin = false
    private var resumeLiveAfterJoin = false
    private var pendingCoursewareCloseAfterJoin = false
    private val coursewareMappings = mutableMapOf<String, CoursewarePages>()
    private fun coursewarePages() = coursewareMappings[coursewareUrl]
    private fun displayedCoursewarePage() = coursewarePages()?.slide(coursewarePage) ?: coursewarePage
    private fun displayedCoursewareCount() = coursewarePages()?.slideCount ?: coursewarePageCount.coerceAtLeast(1)
    private fun coursewareStateForSlide(slide: Int) = coursewarePages()?.firstState(slide) ?: slide
    private var coursewarePage = 1
    private var coursewarePageCount = 1
    private var coursewareScreen = 1
    private var coursewareScreenCount = 1
    private var coursewareTitle = ""
    private var coursewareUrl = ""
    private var coursewareRememberKey = ""
    /** 大屏浏览器课件容器实际宽高比，未上报时使用 16:9 兼容默认值。 */
    @Volatile private var coursewareViewportAspect = 9f / 16f
    private var coursewareViewportOverlay: CoursewareViewportOverlay? = null
    private var viewerPageRect: android.graphics.RectF? = null
    private var viewerRectPage = 0
    private var viewerRectUrl = ""
    /** 刷新课件列表（如删除后）时保留用户当前的滚动位置。 */
    private var coursewareListScrollY = 0
    private var displayedImportRevision = -1L
    private var importListRefreshSerial = 0
    private var managementPreview: CoursewarePreviewDialog? = null
    /** 本次投屏课件的本地原文件：图片投屏时用它预览，避免从服务器重复下载 */
    private var coursewareLocalUri: Uri? = null
    private var castImageBitmap: Bitmap? = null
    private var videoPlaying = false
    private var videoPosition = 0.0
    private var videoDuration = 0.0
    private var videoUserScrubbing = false
    private var videoPlayPauseButton: MaterialButton? = null
    private var videoSeekBar: SeekBar? = null
    private var videoTimeText: TextView? = null
    private var videoCastStatusText: TextView? = null
    /** 大屏视频的静音/音量（0~100），随大屏端状态上报更新 */
    private var videoMuted = false
    private var videoVolumePercent = 100
    private var videoUserVolumeScrubbing = false
    private var videoVolumeSeekBar: SeekBar? = null
    private var videoMuteButton: MaterialButton? = null
    private var zoomableImageView: ZoomableImageView? = null
    /** 图片投屏当前是否为画笔模式（横竖屏重建后据此恢复） */
    private var imageCastPenMode = false
    /** 画笔模式下的当前颜色与是否板擦，跟随 ZoomableImageView 但需在重建后恢复 */
    private var imageCastPenColor = AnnotationPalette.DEFAULT_COLOR
    private var imageCastPenEraser = false

    // ---- 课件（PDF）本地渲染投屏 ----
    private var coursewarePdfRenderer: CoursewarePdfRenderer? = null
    private var coursewarePdf: CoursewarePdfRenderer.OpenedPdf? = null
    /** 课件渲染失败时降级为遥控页，避免"下载失败 → 重建 → 再失败"形成死循环 */
    private var coursewarePdfFailed = false
    private var coursewarePdfFailedUrl = ""
    private var coursewarePdfFailureMessage = ""
    /** 课件播放页的翻页动作，由界面注册，供音量键等外部入口复用 */
    private var coursewarePdfPaging: ((delta: Int) -> Unit)? = null
    /** 已渲染的页位图缓存（页码 → 位图），只保留当前页与相邻页，避免内存堆积 */
    private val coursewarePdfBitmaps = LinkedHashMap<Int, Bitmap>()
    /** 按页保存的笔迹：翻页不丢，"撤销 / 清空"只作用于当前页 */
    private val coursewarePdfStrokes = LinkedHashMap<Int, List<AnnotationStroke>>()
    private val coursewareClearHistory = LinkedHashMap<Int, MutableList<List<AnnotationStroke>>>()
    private var annotationsFile = ""
    private var renderedAnnotationsFile = ""
    private var renderedAnnotationsPage = 0
    private var restoringAnnotations = false
    private val embeddedVideos by lazy {
        EmbeddedVideoController(this, coursewareHttpClient,
            getContext = { coursewareUrl.takeIf { mediaKindOf(it) == CastMediaKind.Pdf }?.let {
                EmbeddedVideoController.Context(it, coursewarePage, displayedCoursewarePage()) } },
            absoluteUrl = ::absoluteCoursewareUrl,
            send = { action, url, index -> signalingClient?.sendEmbeddedVideo(action, url, index) == true },
            onPages = { url, pages -> coursewareMappings[url] = pages })
    }
    /** PPTX 演讲者备注：只在当前课件带有备注时露出入口，可当场修改并保存 */
    private val lectureNotes by lazy {
        CoursewareNotes(this, coursewareHttpClient,
            getContext = { coursewareUrl.takeIf { mediaKindOf(it) == CastMediaKind.Pdf }?.let {
                CoursewareNotes.Context(it, coursewarePage, displayedCoursewarePage()) } },
            token = { authToken })
    }
    /** 演讲者视图的讲话计时：同一课件累计，切换课件时重置 */
    private val presentationTimer = PresentationTimer()
    private var presentationTimerUrl = ""
    /** 演讲者视图翻页：由课件播放页注册，按“页”直接切换并同步大屏 */
    private var coursewarePdfShowPage: ((Int) -> Unit)? = null
    private var htmlCoursewareDialog: AlertDialog? = null
    private val coursewarePresenter by lazy {
        CoursewarePresenter(this, lectureNotes, presentationTimer,
            totalPages = { coursewarePdf?.pageCount ?: 0 },
            currentPage = { coursewarePage },
            slideNumber = { displayedCoursewarePage() },
            slideTotal = { displayedCoursewareCount() },
            step = { delta -> stepPresentedPage(delta) },
            renderPage = { page, maxEdge, onDone -> renderCoursewarePageForPresenter(page, maxEdge, onDone) },
            // 主界面已渲染好的页位图直接缩放复用，预览几乎即时出现
            sharedBitmap = { page -> coursewarePdfBitmaps[page] },
            hasVideo = { embeddedVideos.hasVideosOnCurrentSlide() },
            openVideo = { embeddedVideos.openFromPresenter() })
    }
    /** 当前已打开课件的缓存键，用于识别切换课件并清理上一份课件的笔迹与位图 */
    private var coursewarePdfOpenedKey = ""
    /** 最近一次收到大屏视频状态的时间，用于判断大屏端是否仍在播放 */
    private var lastVideoStateAtMs = 0L
    /** 最近一次提示“课件控制已重新连接”的时间，避免弱网反复重连时反复弹提示 */
    private var lastCoursewareReconnectToastAtMs = 0L
    /** 最近一次展示“服务器返回错误”提示的时间（节流） */
    private var lastServerErrorShownAtMs = 0L
    /** 重连提示的最小间隔 */
    private val reconnectToastIntervalMs = 15_000L
    /** “服务器返回错误”提示的最小间隔 */
    private val serverErrorToastIntervalMs = 5_000L
    /** 大屏视频状态的有效期：超过该时间没收到状态，就认为大屏端已停止播放 */
    private val videoStateFreshIntervalMs = 60_000L
    private var coursewareUploadInProgress = false
    private var coursewareFastSeekDirection = 0
    private var coursewareFastSeekTargetPage = 1
    private var coursewareFastSeekConsumedClick = false
    private var coursewareFastSeekTicks = 0
    private var coursewareFastSeekRunnable: Runnable? = null
    private var signalReconnectInProgress = false
    private var savedCoursewareState: CoursewareState? = null
    /** 本机图片/视频队列里单个文件的上传状态 */
    private enum class MediaQueueState { Pending, Uploading, Ready, Failed }

    private class LocalMediaItem(
        val uri: Uri,
        val name: String,
        var state: MediaQueueState = MediaQueueState.Pending,
        var remoteUrl: String = "",
        var remoteTitle: String = ""
    )

    /** 本机图片视频投屏队列：一次可多选，投屏过程中直接切换，不必重新选择文件 */
    private val mediaQueue = mutableListOf<LocalMediaItem>()
    private var mediaQueueIndex = -1
    /** 后台正在依次上传队列中剩余文件（避免重复起线程） */
    private var mediaQueuePreloading = false
    /** 断线重连期间用户已选好文件：连上教室端后自动投屏该序号，不必再选一次 */
    private var pendingMediaQueueIndex: Int? = null
    private var appInForeground = false
    private var lastCoursewareVolumeKeyAtMs = 0L
    private val volumeKeyRepeatIntervalMs = 180L
    // -- 连接/重连状态管理（集中管理，避免状态散落导致不一致）--
    private val reconnectHandler = Handler(Looper.getMainLooper())
    private var reconnectAttempt = 0
    private val maxReconnectAttempts = 5
    private val reconnectTimeoutMs = 15_000L
    private val reconnectBaseDelayMs = 2_000L
    private val reconnectMaxDelayMs = 30_000L
    private var reconnectTimeoutRunnable: Runnable? = null
    private var reconnectRetryRunnable: Runnable? = null
    private var networkCallbackRegistered = false
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onLost(network: Network) {
            runOnUiThread {
                if (appInForeground && currentScreen == Screen.Auth && !campusCheckRunning) checkCampusAccess()
            }
        }
        override fun onAvailable(network: Network) {
            if (appInForeground) switchToCampusNetworkSilently()
            runOnUiThread {
                if (appInForeground && networkGateShowing) checkCampusAccess()
                if (appInForeground) triggerPendingUploadIfReady()
                // 网络恢复且有可用连接码但未连接时，立即重连
                if (appInForeground && activeRoomCode != null &&
                    !roomJoined && !signalReconnectInProgress
                ) {
                    updateStatus("网络已恢复，正在重新连接教室端...")
                    reconnectSignalingForCurrentRoom()
                }
            }
        }
    }

    /** Wi‑Fi 恢复后优先探测校园入口；公网使用中也会自动切回内网。 */
    private fun switchToCampusNetworkSilently() {
        Thread {
            val available = runCatching {
                val request = Request.Builder().url("${BuildConfig.SERVER_BASE_URL.trimEnd('/')}/health").build()
                campusHttpClient.newCall(request).execute().use { response ->
                    if (response.isSuccessful && JSONObject(response.body?.string().orEmpty()).optString("service") == "myclass") true else false
                }
            }.getOrDefault(false)
            if (!available || selectedServerBaseUrl == BuildConfig.SERVER_BASE_URL || isDestroyed) return@Thread
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                selectedServerBaseUrl = BuildConfig.SERVER_BASE_URL
                CoursewareApi.serverBaseUrl = selectedServerBaseUrl
                if (activeRoomCode != null && !signalReconnectInProgress) {
                    reconnectSignalingForCurrentRoom()
                }
            }
        }.start()
    }
    private var coursewareSubScreen: CoursewareSubScreen = CoursewareSubScreen.None
    private var coursewareReturnList: CoursewareSubScreen? = null
    private var clipboardCheckRunning = false
    private var clipboardManualRequested = false
    private var clipboardDialog: AlertDialog? = null
    private val clipboardPromptPrefs: SharedPreferences
        get() = getSharedPreferences("myclass_clipboard", Context.MODE_PRIVATE)
    private var initialIntentProcessed = false
    private val coursewareHttpClient = OkHttpClient.Builder()
        .addInterceptor { chain ->
            val response = chain.proceed(chain.request())
            if (response.code == 401) {
                val token = chain.request().header("Authorization")?.removePrefix("Bearer ")
                onAuthenticationExpired(token)
            }
            response
        }
        .connectTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.MINUTES)
        .readTimeout(30, TimeUnit.MINUTES)
        .callTimeout(35, TimeUnit.MINUTES)
        .retryOnConnectionFailure(true)
        .build()

    private val authHttpClient = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .callTimeout(6, TimeUnit.SECONDS)
        .build()

    private val campusHttpClient = OkHttpClient.Builder()
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(3, TimeUnit.SECONDS)
        .callTimeout(4, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .build()

    private val prefs: SharedPreferences
        get() = getSharedPreferences("myclass_auth", Context.MODE_PRIVATE)

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        if (result.values.all { it }) {
            showCameraScreen()
        } else {
            toast("需要摄像头和麦克风权限才能直播")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        StylusOnlyInput.enabled = getSharedPreferences("myclass_ui", MODE_PRIVATE)
            .getBoolean("stylusOnlyInput", false)
        applyOrientationPreference()
        rawDeviceRotationDegrees = displayRotationDegrees()
        currentDeviceOrientation = createDeviceOrientationPayload(rawDeviceRotationDegrees)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onBackPressedDispatcher.addCallback(this, backCallback)
        registerNetworkCallback()
        loadAuth()
        ExternalFileReceiver.restoreQueue(this)
        updateManager = UpdateManager(this).also { it.checkForUpdate() }
        checkCampusAccess()
        initialIntentProcessed = savedInstanceState?.getBoolean("initialIntentProcessed") ?: false
        if (!initialIntentProcessed) {
            initialIntentProcessed = true
            val capturedIntent = intent
            handleShareIntent(capturedIntent)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("initialIntentProcessed", initialIntentProcessed)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action !in listOf(Intent.ACTION_SEND, Intent.ACTION_VIEW)) return
        val targetIntent = intent ?: return
        val normalizedIntent = normalizeLinkIntent(targetIntent)
        ImportUploadService.receive(this, normalizedIntent)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val retainedImage = zoomableImageView?.captureImageViewport()
        val reopenClassPicker = classPickerDialog?.isShowing == true
        if (reopenClassPicker) classPickerDialog?.dismiss()
        val retainedBoard = boardOverlay
        (retainedBoard?.parent as? ViewGroup)?.removeView(retainedBoard)
        boardInk?.finish()
        // 横竖屏切换时重建当前页面布局
        when (currentScreen) {
            Screen.Auth -> if (networkGateShowing) showCampusNetworkScreen(
                if (campusCheckRunning) "请稍候，正在检测校园投屏服务…" else campusNetworkMessage(), campusCheckRunning
            ) else showAuthScreen()
            Screen.Connect -> showConnectScreen()
            Screen.CoursewareManagement -> showCoursewareManagement()
            Screen.Menu -> showMenuScreen()
            Screen.Camera -> {
                // 不重建整个相机页面（会中断预览），仅更新按钮布局和悬浮按钮位置
                updateCameraControlsLayout()
                updateAudioButtonPosition()
                cameraRenderer?.requestLayout()
                refreshLockedFramePreviewAfterLayout()
            }
            Screen.ScreenShare -> {
                // 共享屏幕页面布局简单，无需重建；但虚拟显示必须跟着屏幕方向 resize。
                webRtcClient?.refreshScreenCaptureSize()
            }
            Screen.Courseware -> {
                // 根据子页面类型重建课件界面；正在拍照时重建拍照页本身，
                // 否则横竖屏一转就把老师踢回来源页
                if (captureUiRoot != null) {
                    showCaptureScreen()
                } else when (coursewareSubScreen) {
                    CoursewareSubScreen.Source -> showCoursewareSourceScreen()
                    CoursewareSubScreen.MediaSource -> showMediaCastSourceScreen()
                    CoursewareSubScreen.ListLoading -> showCoursewareListLoadingScreen()
                    CoursewareSubScreen.ServerList -> {
                        // 服务器列表由异步数据填充，此处重建为加载中状态
                        showCoursewareListLoadingScreen()
                        loadServerCoursewareList()
                    }
                    CoursewareSubScreen.ServerMediaList -> loadServerMediaList()
                    CoursewareSubScreen.MediaQueue -> showMediaQueueScreen()
                    CoursewareSubScreen.Playback -> showCoursewareScreen(
                        title = coursewareTitle,
                        isUploading = coursewareUploadInProgress
                    )
                    CoursewareSubScreen.None -> {}
                    // 微课页走 Screen.Recording，这里只是保证 when 分支完整
                    CoursewareSubScreen.MicroLessonList,
                    CoursewareSubScreen.MicroLesson,
                    CoursewareSubScreen.MicroLessonSaved -> {}
                }
            }
            Screen.Recording -> {
                val session = microLessonSession
                when {
                    coursewareSubScreen == CoursewareSubScreen.MicroLessonSaved -> showSavedMicroLessonList()
                    session != null && coursewareSubScreen == CoursewareSubScreen.MicroLesson -> {
                        microLessonStage?.let { session.pageStrokes[session.page] = it.currentStrokes() }
                        showMicroLessonScreen()
                    }
                    else -> showMicroLessonList(microLessonListItems, microLessonListMessage)
                }
            }
        }
        if(retainedImage!=null && currentScreen==Screen.Courseware && coursewareSubScreen==CoursewareSubScreen.Playback) {
            zoomableImageView?.let { view -> view.post { if(zoomableImageView===view)view.restoreImageViewport(retainedImage) } }
        }
        // 演讲者视图是独立的对话框窗口：主界面按新方向重建后，它也要按新布局重建
        if (currentScreen == Screen.Courseware && coursewareSubScreen == CoursewareSubScreen.Playback) {
            coursewarePresenter.onConfigurationChanged()
        }
        retainedBoard?.let { overlay ->
            boardInk?.let { ink ->
                // Rebuild the toolbar when rotating; retain ink and its global input mode.
                while (overlay.childCount > 1) overlay.removeViewAt(1)
                boardReferenceHost?.let { overlay.addView(it) }
                attachBoardToolbar(overlay, ink)
            }
            findViewById<ViewGroup>(android.R.id.content).addView(overlay)
        }
        if (reopenClassPicker) showPhoneClassPicker()
        syncDeviceRotationFromDisplay(force = true)
    }

    override fun onResume() {
        super.onResume()
        appInForeground = true
        // 微课页回到前台：恢复计时刷新（录制本身在 onPause 里已暂停，等老师点"继续录制"）
        if (currentScreen == Screen.Recording && microLessonRefresh != null) {
            microLessonHandler.removeCallbacks(microLessonTicker)
            microLessonHandler.postDelayed(microLessonTicker, 300)
        }
        window.decorView.post { checkClipboardLink() }
        ImportUploadService.observe(this)
        refreshListAfterImport()
        triggerPendingUploadIfReady()
        // 从「允许安装未知应用」设置页返回：已授权就复用已下载的安装包继续安装，不重新下载
        updateManager?.onResumeFromSettings()
        if (networkGateShowing) checkCampusAccess()
        if (currentScreen == Screen.Camera && cameraPausedForBackground) {
            val shouldRestartLive = restartLiveOnResume
            val roomCode = activeRoomCode
            cameraPausedForBackground = false
            restartLiveOnResume = false
            if (roomCode == null) {
                toast("请重新输入连接码")
                showConnectScreen()
                return
            }
            showCameraScreen()
            updateStatus("正在重新连接教室端...")
            connectToRoom(
                code = roomCode,
                resumeCameraAfterJoin = true,
                resumeLiveAfterJoin = shouldRestartLive
            )
        } else if (activeRoomCode != null && !roomJoined && !signalReconnectInProgress) {
            // 其它页面从后台返回时的连接健康检查：
            // 后台期间信令可能已断开但 UI 仍显示已连接，这里主动补连
            updateStatus("正在重新连接教室端...")
            reconnectSignalingForCurrentRoom()
        }
    }

    // 图片/视频投屏：走课件上传链路，上传后由服务器下发 URL 播放（清晰流畅，不经过 WebRTC 编码）
    // 支持一次选择多个文件，投屏过程中通过“上一个/下一个/媒体列表”直接切换
    private val mediaPickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments()
    ) { uris: List<Uri>? ->
        val picked = uris.orEmpty().filter { it != Uri.EMPTY }
        if (picked.isEmpty()) return@registerForActivityResult
        // 逐个保留读取权限，上传完成后仍可用原文件做本地预览
        picked.forEach { uri ->
            runCatching {
                contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
            }
        }
        startLocalMediaQueue(picked)
    }

    // 应用内拍照投屏：预览常驻、快门可连按，拍完立刻上传投屏；
    // 不走系统相机的“完成 / 重拍”确认，因此可以连续拍多张
    private var captureSessionActive = false
    private var captureShotCount = 0
    private var captureUiRoot: View? = null
    private var capturePreviewView: PreviewView? = null
    private var captureImageCapture: ImageCapture? = null
    private var captureCameraProvider: ProcessCameraProvider? = null
    private var captureThumbRow: LinearLayout? = null
    private var captureThumbScroller: ScrollView? = null
    /** 缩略图是否竖排（横屏右侧栏） */
    private var captureThumbVertical = false
    private var captureCountLabel: TextView? = null
    /** 本次连拍会话已拍下的照片文件，用于重新进入拍照页时复原缩略图 */
    private val captureFiles = mutableListOf<File>()

    private val capturePermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) showCaptureScreen() else toast("需要相机权限才能拍照投屏")
    }

    private val coursewarePickerLauncher = registerForActivityResult(
        ActivityResultContracts.GetContent()
    ) { uri: Uri? ->
        val forMicroLesson = microLessonUploadPending
        microLessonUploadPending = false
        if (uri == null) return@registerForActivityResult
        if (forMicroLesson) uploadMicroLessonCourseware(uri) else uploadCourseware(uri)
    }

    /** Android 9 及以下保存到系统“下载”目录前需要存储权限，授权后接着下载。 */
    private var pendingCoursewareDownload: StoredCoursewareItem? = null
    private val coursewareDownloadPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val item = pendingCoursewareDownload
        pendingCoursewareDownload = null
        when {
            granted && item != null -> startCoursewareDownload(item)
            !granted -> toast("需要存储权限才能保存课件")
        }
    }

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            startScreenShare(data)
        } else {
            toast("已取消屏幕共享")
        }
    }

    override fun onPause() {
        appInForeground = false
        if (currentScreen == Screen.Camera && !isFinishing) {
            cameraPausedForBackground = true
            restartLiveOnResume = webRtcClient?.isLive() == true
            if (restartLiveOnResume) {
                signalingClient?.sendStop()
            }
            releaseCamera()
            roomJoined = false
            signalingClient?.close()
            signalingClient = null
        }
        // 微课录制不跟着退到后台：画面已经看不见了，继续编码只是在白白占电和存储。
        // 回来时老师点"继续录制"接着录，时间轴不留空白。
        if (currentScreen == Screen.Recording) {
            val recorder = microLessonRecorder
            if (recorder != null && recorder.isRecording) {
                recorder.pause()
                microLessonRefresh?.invoke()
            }
            microLessonHandler.removeCallbacks(microLessonTicker)
        }
        super.onPause()
    }

    override fun onDestroy() {
        managementPreview?.dismiss()
        htmlCoursewareDialog?.dismiss()
        embeddedVideos.destroy()
        lectureNotes.destroy()
        coursewarePresenter.dismiss()
        ImportUploadService.detach(this)
        clipboardDialog?.dismiss()
        campusCheckGeneration += 1
        classPickerDialog?.dismiss()
        unregisterNetworkCallback()
        cancelReconnectTimeout()
        cancelReconnectRetry()
        orientationListener?.disable()
        releaseCamera()
        signalingClient?.close()
        // 没走"完成"就离开（被系统回收 / 换设备）时丢弃未成片的录制，避免留下无法播放的半成品
        microLessonHandler.removeCallbacks(microLessonTicker)
        microLessonRecorder?.cancel()
        microLessonRecorder = null
        microLessonSession?.close()
        microLessonSession = null
        microLessonStage = null
        microLessonInfiniteBoard?.releasePictures(); microLessonInfiniteBoard = null
        microLessonRefresh = null
        microLessonShowPage = null
        super.onDestroy()
    }

    private fun registerNetworkCallback() {
        val connectivityManager =
            getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        runCatching {
            connectivityManager.registerNetworkCallback(request, networkCallback)
            networkCallbackRegistered = true
        }
    }

    private fun unregisterNetworkCallback() {
        if (!networkCallbackRegistered) return
        val connectivityManager =
            getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        runCatching {
            connectivityManager.unregisterNetworkCallback(networkCallback)
            networkCallbackRegistered = false
        }
    }

    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            if (boardOverlay != null) { closeBoardOverlay(); return }
            if (quickPagePopup?.isShowing == true) {
                quickPagePopup?.dismiss()
                return
            }
            when (currentScreen) {
                Screen.Auth -> {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
                Screen.Camera -> {
                    returnToMenuFromCamera()
                }
                Screen.ScreenShare -> {
                    stopScreenShareAndReturnMenu()
                }
                Screen.Courseware -> {
                    closeCoursewareAndReturnMenu()
                }
                Screen.Recording -> {
                    if (coursewareSubScreen == CoursewareSubScreen.MicroLesson && microLessonRecorder != null) {
                        // An edge-back gesture must not open the finish dialog, which pauses capture.
                        // The visible Back/Finish buttons remain the deliberate exit path.
                        toast("录课中，请使用界面的“返回”或“完成”按钮")
                    } else confirmExitMicroLesson()
                }
                Screen.Menu -> {
                    signalingClient?.close()
                    signalingClient = null
                    activeRoomCode = null
                    viewerPageRect = null
                    coursewareViewportAspect = 9f / 16f
                    classPickerRoom = null
                    studentSelectionConfirmed = false
                    roomJoined = false
                    showConnectScreen()
                }
                Screen.Connect -> {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
                Screen.CoursewareManagement -> showConnectScreen()
            }
        }
    }

    // -- 认证相关 --
    private fun loadAuth() {
        val p = prefs
        authToken = p.getString("token", null)
        authUsername = p.getString("username", null)
    }

    private fun saveAuth(token: String, username: String) {
        authGeneration += 1
        authToken = token
        authUsername = username
        prefs.edit()
            .putString("token", token)
            .putString("username", username)
            .apply()
    }

    private fun clearAuth() {
        managementPreview?.dismiss()
        clipboardDialog?.dismiss()
        authGeneration += 1
        authToken = null
        authUsername = null
        teachingClasses = emptyList()
        selectedTeachingClassId = ""
        managementClassId = ""
        studentSelectionConfirmed = false
        classPickerRoom = null
        classPickerDraft = null
        prefs.edit().remove("token").remove("username").apply()
    }

    private fun triggerPendingUploadIfReady() {
        ImportUploadService.start(this)
    }

    fun onImportStatus(message: String, finished: Boolean, rejectedToken: String?) {
        if (isDestroyed || !appInForeground) return
        if (currentScreen == Screen.Connect || currentScreen == Screen.Menu) updateStatus(message)
        if (finished) toast(message)
        if (finished && rejectedToken == null) refreshListAfterImport()
        if (rejectedToken != null) onAuthenticationExpired(rejectedToken)
    }

    private fun importRevision(): Long = getSharedPreferences("myclass_import_updates", MODE_PRIVATE)
        .getLong(authUsername.orEmpty(), 0L)

    private fun refreshListAfterImport() {
        val management = currentScreen == Screen.CoursewareManagement
        val media = currentScreen == Screen.Courseware && coursewareSubScreen == CoursewareSubScreen.ServerMediaList
        val server = currentScreen == Screen.Courseware && coursewareSubScreen == CoursewareSubScreen.ServerList
        val revision = importRevision()
        if ((!management && !media && !server) || revision == displayedImportRevision || authToken == null) return
        val screen = currentScreen
        val subScreen = coursewareSubScreen
        val generation = authGeneration
        val serial = ++importListRefreshSerial
        val content = findViewById<ViewGroup>(android.R.id.content)
        val originalRoot = content.getChildAt(0)
        fun findScroll(view: View): ScrollView? {
            if (view is ScrollView) return view
            if (view is ViewGroup) for (i in 0 until view.childCount) {
                findScroll(view.getChildAt(i))?.let { return it }
            }
            return null
        }
        originalRoot?.let { findScroll(it)?.let { scroll -> coursewareListScrollY = scroll.scrollY } }
        Thread {
            runCatching {
                val classId = when {
                    management -> managementClassId
                    server && studentSelectionConfirmed -> selectedTeachingClassId
                    else -> ""
                }
                fetchServerCoursewareListBlocking(classId)
            }.onSuccess { items ->
                runOnUiThread {
                    if (isDestroyed || serial != importListRefreshSerial || generation != authGeneration ||
                        currentScreen != screen || coursewareSubScreen != subScreen || content.getChildAt(0) !== originalRoot) return@runOnUiThread
                    when {
                        management -> showCoursewareManagementList(items)
                        media -> showServerMediaList(items.filter {
                            it.linkUrl.isNotBlank() || mediaKindOf(it.url) in listOf(CastMediaKind.Image, CastMediaKind.Video)
                        })
                        else -> showServerCoursewareList(items)
                    }
                    displayedImportRevision = revision
                    refreshListAfterImport()
                }
            }
        }.start()
    }

    private fun addAuthHeader(builder: Request.Builder) {
        authToken?.let { builder.header("Authorization", "Bearer $it") }
    }

    private fun verifyTokenThenProceed() {
        val token = authToken ?: return
        val generation = authGeneration
        Thread {
            runCatching {
                val request = Request.Builder()
                    .url("${serverBaseUrl().trimEnd('/')}/api/auth/me")
                    .get().header("Authorization", "Bearer $token")
                    .build()
                authHttpClient.newCall(request).execute().use { response ->
                    if (response.code == 401) throw TokenExpiredException()
                    if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
                }
            }.onSuccess {
                runOnUiThread {
                    if (authGeneration == generation && currentScreen == Screen.Auth) {
                        showConnectScreen()
                        triggerPendingUploadIfReady()
                    }
                }
            }.onFailure { error ->
                runOnUiThread {
                    // A slow startup request must not clear a newer login.
                    if (authGeneration != generation || currentScreen != Screen.Auth) return@runOnUiThread
                    if (error is TokenExpiredException) {
                        clearAuth()
                        updateStatus("登录已过期，请重新登录")
                    } else {
                        showCampusNetworkScreen(campusNetworkMessage())
                    }
                }
            }
        }.start()
    }

    private class TokenExpiredException : IOException()
    private class AuthResponseException(message: String) : IOException(message)

    private fun campusNetworkMessage(): String {
        val manager = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val network = manager?.activeNetwork
        val capabilities = network?.let { manager.getNetworkCapabilities(it) }
        return when {
            network == null -> "当前没有网络。请连接 Wi-Fi 或移动网络后重试。"
            capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) != true ->
                "校园网不可用，可使用公网地址继续；建议连接 Wi-Fi 以获得更稳定的投屏体验。"
            else -> "校园网地址暂不可达，可使用公网地址继续；建议连接 Wi-Fi 以获得更稳定的投屏体验。"
        }
    }

    private fun showCampusNetworkScreen(message: String, checking: Boolean = false) {
        if (isDestroyed || isFinishing) return
        currentScreen = Screen.Auth
        networkGateShowing = true
        val root = baseColumn().apply { setPadding(dp(28), dp(32), dp(28), dp(32)) }
        root.addView(titleText(if (checking) "正在连接服务器" else "连接服务器", 24f))
        statusText = bodyText(message).apply { gravity = Gravity.CENTER }
        root.addView(statusText)
        if (!checking) root.addView(bodyText("公网入口：https://sz.imst.xyz/myclass/\n建议连接 Wi-Fi 使用课堂投屏").apply { gravity = Gravity.CENTER })
        root.addView(primaryButton("打开 Wi-Fi 设置").apply {
            setOnClickListener { startActivity(Intent(android.provider.Settings.ACTION_WIFI_SETTINGS)) }
        })
        root.addView(secondaryButton(if (checking) "正在检测…" else "重新检测").apply {
            isEnabled = !checking
            setOnClickListener { checkCampusAccess() }
        })
        root.addView(versionLabel())
        showScreenView(root)
    }

    private fun checkCampusAccess() {
        if (campusCheckRunning || isDestroyed) return
        campusCheckRunning = true
        val generation = ++campusCheckGeneration
        showCampusNetworkScreen("请稍候，正在检测校园投屏服务…", checking = true)
        Thread {
            val available = listOf(BuildConfig.SERVER_BASE_URL, BuildConfig.EXTERNAL_SERVER_BASE_URL)
                .firstNotNullOfOrNull { base ->
                    runCatching {
                        val request = Request.Builder().url("${base.trimEnd('/')}/health").build()
                        campusHttpClient.newCall(request).execute().use { response ->
                            if (response.isSuccessful && JSONObject(response.body?.string().orEmpty()).optString("service") == "myclass") base else null
                        }
                    }.getOrNull()
                }
            runOnUiThread {
                if (isDestroyed || generation != campusCheckGeneration) return@runOnUiThread
                campusCheckRunning = false
                if (available != null) {
                    selectedServerBaseUrl = available
                    CoursewareApi.serverBaseUrl = available
                    networkGateShowing = false
                    showAuthScreen()
                    if (authToken != null) {
                        updateStatus(if (available == BuildConfig.SERVER_BASE_URL) "校园网络已连接，正在恢复登录…" else "已通过公网连接，建议连接 Wi-Fi 使用投屏")
                        verifyTokenThenProceed()
                    }
                } else showCampusNetworkScreen(campusNetworkMessage())
            }
        }.start()
    }

    private val authRecheckRunning = java.util.concurrent.atomic.AtomicBoolean(false)

    fun onAuthenticationExpired(rejectedToken: String?) {
        if (rejectedToken == null || rejectedToken != authToken || !authRecheckRunning.compareAndSet(false, true)) return
        Thread {
            try {
                val request = Request.Builder().url("${serverBaseUrl().trimEnd('/')}/api/auth/me")
                    .header("Authorization", "Bearer $rejectedToken").build()
                val expired = authHttpClient.newCall(request).execute().use { it.code == 401 }
                if (expired) showAuthenticationExpired(rejectedToken)
            } catch (e: IOException) {
                Log.w("MyClassAuth", "Session verification unavailable; keeping credentials", e)
            } finally {
                authRecheckRunning.set(false)
            }
        }.start()
    }

    private fun showAuthenticationExpired(rejectedToken: String) {
        runOnUiThread {
            if (authToken != rejectedToken || prefs.getString("token", null) != rejectedToken || isDestroyed) return@runOnUiThread
            clearAuth()
            // Preserve the active projection until the teacher chooses to sign in.
            androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle("登录状态已失效")
                .setMessage("投屏连接与账号登录是独立状态。当前投屏可继续；使用课件列表或上传需要重新登录。")
                .setNegativeButton("稍后登录", null)
                .setPositiveButton("重新登录") { _, _ ->
                    signalingClient?.sendStop()
                    signalingClient?.sendCoursewareClose()
                    releaseCamera()
                    handleRoomInvalid()
                    showAuthScreen()
                    updateStatus("请重新登录后连接课堂")
                }
                .show()
        }
    }

    private fun showAuthScreen() {
        networkGateShowing = false
        currentScreen = Screen.Auth
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        // 创建输入控件
        val usernameLayout = TextInputLayout(this).apply {
            hint = "用户名（2-20位）"
            boxBackgroundMode = TextInputLayout.BOX_BACKGROUND_OUTLINE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(if (isLandscape) 0 else 28) }
        }
        val usernameInput = TextInputEditText(usernameLayout.context).apply {
            inputType = InputType.TYPE_CLASS_TEXT
            textSize = 17f
            setSingleLine(true)
        }
        usernameLayout.addView(usernameInput)

        val passwordLayout = TextInputLayout(this).apply {
            hint = "密码（4-32位）"
            boxBackgroundMode = TextInputLayout.BOX_BACKGROUND_OUTLINE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(16) }
        }
        val passwordInput = TextInputEditText(passwordLayout.context).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            textSize = 17f
            setSingleLine(true)
        }
        passwordLayout.addView(passwordInput)

        val loginButton = primaryButton("登录").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(52)
            ).apply { topMargin = dp(24) }
            setOnClickListener {
                val name = usernameInput.text?.toString()?.trim().orEmpty()
                val pass = passwordInput.text?.toString().orEmpty()
                if (name.length < 2) { usernameLayout.error = "用户名至少2位"; return@setOnClickListener }
                if (pass.length < 4) { passwordLayout.error = "密码至少4位"; return@setOnClickListener }
                usernameLayout.error = null
                passwordLayout.error = null
                isEnabled = false
                text = "登录中..."
                performAuth(false, name, pass)
            }
        }
        val registerButton = secondaryButton("注册新账号").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(52)
            ).apply { topMargin = dp(12) }
            setOnClickListener {
                val name = usernameInput.text?.toString()?.trim().orEmpty()
                val pass = passwordInput.text?.toString().orEmpty()
                if (name.length < 2) { usernameLayout.error = "用户名至少2位"; return@setOnClickListener }
                if (!Regex("^[\\u4e00-\\u9fa5a-zA-Z0-9_]+$").matches(name)) {
                    usernameLayout.error = "仅支持中英文数字下划线"; return@setOnClickListener
                }
                if (name.length > 20) { usernameLayout.error = "用户名最多20位"; return@setOnClickListener }
                if (pass.length < 4) { passwordLayout.error = "密码至少4位"; return@setOnClickListener }
                if (pass.length > 32) { passwordLayout.error = "密码最多32位"; return@setOnClickListener }
                usernameLayout.error = null
                passwordLayout.error = null
                isEnabled = false
                text = "注册中..."
                performAuth(true, name, pass)
            }
        }
        val statusView = bodyText("").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(18) }
        }

        statusText = statusView
        if (isLandscape) {
            // 横屏：左右结构
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
                gravity = Gravity.CENTER
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(24)
                }
            }
            leftPanel.addView(titleText("上课投屏平台", 22f))
            leftPanel.addView(bodyText("首次使用请注册账号").apply {
                gravity = Gravity.CENTER
                setTextColor(Color.argb(180, 96, 96, 96))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(8) }
            })
            leftPanel.addView(statusView)
            leftPanel.addView(footerLabel().apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(16)
            })
            leftPanel.addView(versionLabel())

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            rightPanel.addView(usernameLayout)
            rightPanel.addView(passwordLayout)
            rightPanel.addView(loginButton)
            rightPanel.addView(registerButton)

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            // 竖屏：垂直结构
            val root = baseColumn().apply {
                setPadding(dp(28), dp(36), dp(28), dp(32))
            }
            root.addView(titleText("上课投屏平台", 24f))
            root.addView(bodyText("首次使用请注册账号").apply {
                gravity = Gravity.CENTER
                setTextColor(Color.argb(180, 96, 96, 96))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(8) }
            })
            root.addView(usernameLayout)
            root.addView(passwordLayout)
            root.addView(loginButton)
            root.addView(registerButton)
            root.addView(statusView)
            root.addView(footerLabel())
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    private fun performAuth(isRegister: Boolean, username: String, password: String) {
        Thread {
            runCatching {
                val json = JSONObject().apply {
                    put("username", username)
                    put("password", password)
                }
                val body = json.toString()
                    .toRequestBody("application/json; charset=utf-8".toMediaTypeOrNull())
                val url = "${serverBaseUrl().trimEnd('/')}/api/auth/${if (isRegister) "register" else "login"}"
                val request = Request.Builder().url(url).post(body).build()
                authHttpClient.newCall(request).execute().use { response ->
                    val respBody = response.body?.string().orEmpty()
                    if (!response.isSuccessful) {
                        val error = runCatching {
                            JSONObject(respBody).optString("error")
                        }.getOrNull().orEmpty()
                        throw AuthResponseException(error.ifBlank { "服务器返回 HTTP ${response.code}" })
                    }
                    val resp = JSONObject(respBody)
                    val token = resp.getString("token")
                    val name = resp.getString("username")
                    runOnUiThread {
                        saveAuth(token, name)
                        triggerPendingUploadIfReady()
                        showConnectScreen()
                        toast("${if (isRegister) "注册" else "登录"}成功，欢迎 $name")
                    }
                }
            }.onFailure { error ->
                runOnUiThread {
                    if (isDestroyed) return@runOnUiThread
                    if (error is AuthResponseException) {
                        showAuthScreen()
                        updateStatus(error.message ?: "认证失败")
                    } else showCampusNetworkScreen(campusNetworkMessage())
                }
            }
        }.start()
    }

    private fun browserEntryAddress(): String =
        serverBaseUrl().removePrefix("https://").removePrefix("http://").trimEnd('/')

    private fun showConnectScreen() {
        currentScreen = Screen.Connect
        window.decorView.post { checkClipboardLink() }
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        val inputLayout = TextInputLayout(this).apply {
            hint = "连接码"
            boxBackgroundMode = TextInputLayout.BOX_BACKGROUND_OUTLINE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(if (isLandscape) 0 else 28)
            }
        }
        val codeInput = TextInputEditText(inputLayout.context).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            filters = arrayOf(InputFilter.LengthFilter(4))
            gravity = Gravity.CENTER
            textSize = 28f
            setSingleLine(true)
            val lastCode = prefs.getString("last_connect_code", "").orEmpty()
            if (lastCode.length == 4) {
                setText(lastCode)
                setSelection(lastCode.length)
            }
        }
        inputLayout.addView(codeInput)

        val connectButton = primaryButton("连接").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(56)
            ).apply {
                topMargin = dp(18)
            }
            setOnClickListener {
                val code = codeInput.text?.toString()?.trim().orEmpty()
                if (!Regex("^\\d{4}$").matches(code)) {
                    inputLayout.error = "请输入 4 位数字连接码"
                    return@setOnClickListener
                }
                inputLayout.error = null
                isEnabled = false
                text = "连接中..."
                prefs.edit().putString("last_connect_code", code).apply()
                connectToRoom(code)
            }
        }

        statusText = bodyText("请输入教室大屏上的 4 位连接码").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(20)
            }
        }

        val hintText = TextView(this).apply {
            text = "浏览器进入 ${browserEntryAddress()} 查看连接码"
            textSize = 13f
            gravity = Gravity.CENTER
            alpha = 0.6f
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(6)
            }
        }

        val userButton = secondaryButton("用户管理：${authUsername ?: ""}").apply {
            textSize = 14f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                dp(40)
            ).apply {
                topMargin = dp(32)
            }
            setOnClickListener {
                showUserManagementDialog()
            }
        }

        if (ExternalFileReceiver.pendingCount() > 0) {
            updateStatus("${ExternalFileReceiver.pendingCount()} 个课件等待上传，登录后自动上传，无需连接教室")
        }

        if (isLandscape) {
            // 横屏：左右结构
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
                gravity = Gravity.CENTER
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(24)
                }
            }
            leftPanel.addView(titleText(getString(R.string.platform_title), 22f))
            leftPanel.addView(statusText)
            leftPanel.addView(hintText)
            leftPanel.addView(userButton.apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(16)
            })

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            rightPanel.addView(inputLayout)
            rightPanel.addView(connectButton)
            rightPanel.addView(versionLabel().apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(12)
            })
            rightPanel.addView(footerLabel().apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(2)
            })

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            // 竖屏：垂直结构
            val root = baseColumn().apply {
                setPadding(dp(28), dp(36), dp(28), dp(20))
            }
            root.addView(titleText(getString(R.string.platform_title), 22f))
            root.addView(inputLayout)
            root.addView(connectButton)
            root.addView(statusText)
            root.addView(hintText)
            root.addView(userButton)
            root.addView(versionLabel().apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(6)
            })
            root.addView(footerLabel().apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(2)
            })
            showScreenView(root)
        }
    }

    private fun showUserManagementDialog() {
        AlertDialog.Builder(this)
            .setTitle("用户管理")
            .setItems(arrayOf("录制微课", "课件管理", "后台管理", "剪贴板链接", "切换用户")) { _, which ->
                when (which) {
                    0 -> openMicroLesson()
                    1 -> showCoursewareManagement()
                    2 -> openAdminConsole()
                    3 -> {
                        clipboardManualRequested = true
                        window.decorView.post { checkClipboardLink() }
                    }
                    4 -> confirmSwitchUser()
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    /** 管理后台是网页端，手机浏览器打开后用它自己的管理员登录。 */
    private fun adminConsoleUrl(): String = serverBaseUrl().trimEnd('/') + "/admin.html"

    private fun openAdminConsole() {
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(adminConsoleUrl()))) }
            .onSuccess { toast("已在浏览器中打开管理后台") }
            .onFailure { toast("没有可打开管理后台的浏览器") }
    }

    private fun confirmSwitchUser() {
        AlertDialog.Builder(this)
            .setTitle("切换用户")
            .setMessage("确定要退出当前账号（${authUsername}）吗？")
            .setNegativeButton("取消", null)
            .setPositiveButton("确定") { _, _ ->
                signalingClient?.close()
                signalingClient = null
                activeRoomCode = null
                viewerPageRect = null
                coursewareViewportAspect = 9f / 16f
                roomJoined = false
                // Pending imports retain their owner and resume only for that account.
                clearAuth()
                showAuthScreen()
            }
            .show()
    }

    private fun showCoursewareManagementUploading(fileName: String) {
        currentScreen = Screen.CoursewareManagement
        val root = baseColumn().apply {
            setPadding(dp(28), dp(32), dp(28), dp(32))
        }
        root.addView(titleText("上传课件", 22f))
        val progressView = bodyText("正在上传：$fileName").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(20) }
        }
        root.addView(progressView)
        showScreenView(root)
        statusText = progressView
    }

    private fun showCoursewareManagement() {
        currentScreen = Screen.CoursewareManagement
        val generation = authGeneration
        val root = baseColumn().apply {
            setPadding(dp(28), dp(32), dp(28), dp(32))
        }
        root.addView(titleText("课件管理", 22f))
        val statusView = bodyText("正在加载...").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(20) }
        }
        root.addView(statusView)
        root.addView(secondaryButton("返回").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(50)
            ).apply { topMargin = dp(20) }
            setOnClickListener { showConnectScreen() }
        })
        showScreenView(root)

        Thread {
            val token = authToken
            val classes = if (token != null) runCatching { fetchTeachingClassesBlocking(token) }
                .getOrElse { teachingClasses } else emptyList()
            if (managementClassId.isNotEmpty() && classes.none { it.id == managementClassId }) {
                managementClassId = ""
            }
            runCatching {
                fetchServerCoursewareListBlocking(managementClassId)
            }.onSuccess { items ->
                runOnUiThread {
                    if (!isDestroyed && authGeneration == generation && currentScreen == Screen.CoursewareManagement) {
                        teachingClasses = classes
                        showCoursewareManagementList(items)
                    }
                }
            }.onFailure { error ->
                runOnUiThread {
                    if (!isDestroyed && authGeneration == generation) statusView.text = "加载失败：${error.message}"
                }
            }
        }.start()
    }

    private fun showCoursewareManagementList(items: List<StoredCoursewareItem>) {
        showServerCoursewareList(items, management = true)
    }

    private val managementPickerLauncher = registerForActivityResult(
        ActivityResultContracts.GetContent()
    ) { uri: Uri? ->
        if (uri == null) return@registerForActivityResult
        managementUploadProgress(uri)
    }

    private fun previewManagementCourseware(item: StoredCoursewareItem) {
        if (item.linkUrl.isNotBlank()) {
            val uri = Uri.parse(item.linkUrl)
            if (uri.scheme !in listOf("http", "https")) { toast("无法预览该链接"); return }
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                .onFailure { toast("没有可打开此链接的浏览器") }
            return
        }
        val kind = mediaKindOf(item.url)
        if (kind == CastMediaKind.None) { toast("暂不支持预览此类课件"); return }
        val absolute = absoluteCoursewareUrl(item.url) ?: return
        managementPreview?.dismiss()
        managementPreview = CoursewarePreviewDialog(this, coursewareHttpClient, item.title, absolute,
            kind == CastMediaKind.Pdf,
            kind == CastMediaKind.Video, coursewareId = item.id, token = authToken.orEmpty(), baseUrl = serverBaseUrl(),
            onDismiss = { managementPreview = null; if (currentScreen == Screen.CoursewareManagement) showCoursewareManagement() }).also { it.show() }
    }

    private fun uploadFromManagement() {
        managementPickerLauncher.launch("*/*")
    }

    private fun managementUploadProgress(uri: Uri) {
        val fileName = displayNameForUri(uri)
        showCoursewareManagementUploading(fileName)
        Thread {
            runCatching {
                uploadCoursewareBlocking(uri, fileName)
            }.onSuccess {
                runOnUiThread {
                    toast("课件上传成功")
                    showCoursewareManagement()
                }
            }.onFailure { error ->
                runOnUiThread {
                    toast(error.message ?: "课件上传失败")
                    showCoursewareManagement()
                }
            }
        }.start()
    }

    private fun confirmDeleteManagementCourseware(item: StoredCoursewareItem) {
        AlertDialog.Builder(this)
            .setTitle("删除课件")
            .setMessage("确定删除「${item.title}」吗？")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除") { _, _ ->
                deleteManagementCourseware(item)
            }
            .show()
    }


    private fun deleteManagementCourseware(item: StoredCoursewareItem) {
        Thread {
            runCatching {
                deleteServerCoursewareBlocking(item)
            }.onSuccess {
                runOnUiThread {
                    toast("课件已删除")
                    showCoursewareManagement()
                }
            }.onFailure { error ->
                runOnUiThread {
                    toast(error.message ?: "删除失败")
                    showCoursewareManagement()
                }
            }
        }.start()
    }

    /** 从行内按钮向上找到所属 ScrollView，记录刷新前的滚动位置。 */
    private fun rememberCoursewareListScroll(view: View) {
        var parent = view.parent
        while (parent is View) {
            if (parent is ScrollView) {
                coursewareListScrollY = parent.scrollY
                return
            }
            parent = parent.parent
        }
    }

    private fun applyOrientationPreference() {
        requestedOrientation = if (!roomJoined) ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
        else when (prefs.getString("screen_orientation", "auto")) {
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            else -> ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
        }
    }

    /**
     * 课件播放页是否处于沉浸式全屏（隐藏状态栏与导航栏）。
     * 平板横屏下这两条系统栏约吃掉 100px 高度，收起来后课件能显示得更大。
     */
    private var immersiveFullscreen = false

    private fun shouldUseImmersiveFullscreen(): Boolean =
        (currentScreen == Screen.Recording && coursewareSubScreen == CoursewareSubScreen.MicroLesson) ||
            (currentScreen == Screen.Courseware && coursewareSubScreen == CoursewareSubScreen.Playback)

    /** 更新管理器：保存实例，便于从「允许安装未知应用」设置页返回后继续安装 */
    private var updateManager: UpdateManager? = null

    /**
     * 课件播放页开沉浸式全屏，其余页面恢复系统栏
     * （从边缘上滑可临时唤出系统栏，不影响手势导航）。
     */
    private fun applyImmersiveFullscreen(enabled: Boolean) {
        if (!enabled && !immersiveFullscreen) return
        val changed = immersiveFullscreen != enabled
        immersiveFullscreen = enabled
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        if (changed) androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, !enabled)
        if (enabled) {
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    /**
     * 所有页面切换的统一出口：切换内容视图，并按当前页面决定是否沉浸式全屏。
     * 只有课件播放页全屏，其余页面（连接码、菜单、课件列表等）保持系统栏。
     */
    private fun showScreenView(view: View) {
        quickPagePopup?.dismiss()
        recordingGestureGuard.setTarget(null)
        // 离开拍照页（内容视图不再是它）时释放相机，避免相机被一直占用
        val captureRoot = captureUiRoot
        if (captureRoot != null && captureRoot !== view) releaseCaptureCamera()
        // 兜底：切到别的页面时如果还在录制（断线、被系统弹到别的页等），直接丢弃这段录制，
        // 免得更新的控件树已经不在屏幕上、编码线程还在空转。
        if (currentScreen != Screen.Recording) {
            microLessonRecorder?.cancel()
            microLessonRecorder = null
            microLessonHandler.removeCallbacks(microLessonTicker)
        }
        setContentView(view)
        applyImmersiveFullscreen(shouldUseImmersiveFullscreen())
        if (currentScreen == Screen.Recording && coursewareSubScreen != CoursewareSubScreen.MicroLesson) {
            val left = view.paddingLeft
            val top = view.paddingTop
            val right = view.paddingRight
            val bottom = view.paddingBottom
            ViewCompat.setOnApplyWindowInsetsListener(view) { target, insets ->
                val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
                target.setPadding(left + safe.left, top + safe.top, right + safe.right, bottom + safe.bottom)
                insets
            }
            ViewCompat.requestApplyInsets(view)
        }
    }

    private fun buildOrientationSelector(): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)).apply {
                topMargin = dp(12)
            }
        }
        val selected = prefs.getString("screen_orientation", "auto")
        val choices = listOf("landscape" to "锁定横屏", "auto" to "自动感应", "portrait" to "锁定竖屏")
        choices.forEachIndexed { index, (value, label) ->
            val button = (if (value == selected) primaryButton(label) else secondaryButton(label)).apply {
                textSize = 13f
                setPadding(dp(2), 0, dp(2), 0)
                minWidth = 0
                maxLines = 1
                isSelected = value == selected
                contentDescription = "$label，${if (isSelected) "已选择" else "未选择"}"
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
                    if (index > 0) marginStart = dp(4)
                }
                setOnClickListener {
                    prefs.edit().putString("screen_orientation", value).apply()
                    applyOrientationPreference()
                    showMenuScreen()
                }
            }
            row.addView(button)
        }
        return row
    }

    private fun showMenuScreen() {
        currentScreen = Screen.Menu
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        val cameraBtn = primaryButton("摄像头直播").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(if (isLandscape) 0 else 34)
            }
            setOnClickListener {
                ensureCameraPermissions()
            }
        }
        val mediaBtn = primaryButton("图片视频投屏").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                showMediaCastSourceScreen()
            }
        }
        val screenBtn = primaryButton("共享屏幕").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                requestScreenSharePermission()
            }
        }
        val coursewareBtn = primaryButton(if (savedCoursewareState != null) "继续播放课件" else "播放课件").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                resumeOrShowCoursewareSource()
            }
        }
        val disconnectBtn = secondaryButton("断开连接").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(50)
            ).apply { topMargin = dp(12) }
            setOnClickListener {
                handleRoomInvalid("已断开课堂连接")
            }
        }
        statusText = bodyText("已连接课堂").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(if (isLandscape) 12 else 24)
            }
        }

        if (isLandscape) {
            // 左侧设置、右侧单列入口；按实际窗口高度收紧按钮，不依赖滚动露出入口。
            val root = landscapeRoot().apply {
                setPadding(dp(16), dp(12), dp(16), dp(12))
                gravity = Gravity.CENTER
            }
            val leftPanel = object : LinearLayout(this) {
                private val rowHeights = intArrayOf(28, 44, 52, 22, 18).map { dp(it) }
                private val gaps = intArrayOf(0, 8, 6, 8, 4).map { dp(it) }
                override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                    val available = MeasureSpec.getSize(heightMeasureSpec).coerceAtLeast(0)
                    val scale = minOf(1f, available.toFloat() / (rowHeights.sum() + gaps.sum()))
                    for (index in 0 until childCount) {
                        (getChildAt(index).layoutParams as LinearLayout.LayoutParams).apply {
                            height = (rowHeights[index] * scale).toInt()
                            topMargin = (gaps[index] * scale).toInt()
                        }
                    }
                    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                }
            }.apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER }
            leftPanel.addView(titleText("功能菜单", 22f).apply {
                androidx.core.widget.TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(
                    this, 10, 22, 1, android.util.TypedValue.COMPLEX_UNIT_SP
                )
            })
            leftPanel.addView(buildOrientationSelector().apply {
                (layoutParams as LinearLayout.LayoutParams).apply { height = dp(44); topMargin = dp(8) }
            })
            leftPanel.addView(buildTeachingSettingsRow().apply {
                for (index in 0 until childCount) {
                    (getChildAt(index) as MaterialButton).apply {
                        layoutParams.height = ViewGroup.LayoutParams.MATCH_PARENT
                        minHeight = 0; minimumHeight = 0; insetTop = 0; insetBottom = 0
                        androidx.core.widget.TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(
                            this, 10, 12, 1, android.util.TypedValue.COMPLEX_UNIT_SP
                        )
                    }
                }
            })
            leftPanel.addView(statusText?.apply {
                textSize = 13f
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(8)
            })
            leftPanel.addView(versionLabel().apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(4)
            })

            val rightPanel = object : LinearLayout(this) {
                override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                    val available = (MeasureSpec.getSize(heightMeasureSpec) - paddingTop - paddingBottom).coerceAtLeast(0)
                    val count = childCount.coerceAtLeast(1)
                    val gap = minOf(dp(6), available / (count * 12))
                    val buttonHeight = minOf(dp(52), (available - gap * (count - 1)) / count)
                    for (index in 0 until childCount) {
                        (getChildAt(index).layoutParams as LinearLayout.LayoutParams).apply {
                            height = buttonHeight
                            topMargin = if (index == 0) 0 else gap
                        }
                    }
                    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                }
            }.apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
            }
            listOf(coursewareBtn, mediaBtn, cameraBtn, screenBtn, disconnectBtn).forEach { button ->
                compactButton(button, 14f)
                rightPanel.addView(button, LinearLayout.LayoutParams(-1, dp(52)))
            }

            root.addView(leftPanel, LinearLayout.LayoutParams(0, -1, 1f).apply {
                marginEnd = dp(16)
            })
            root.addView(rightPanel, LinearLayout.LayoutParams(0, -1, 1f))
            showScreenView(root)
        } else {
            // 竖屏：垂直结构
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("功能菜单", 28f))
            root.addView(buildOrientationSelector())
            root.addView(buildTeachingSettingsRow())
            root.addView(cameraBtn)
            root.addView(mediaBtn)
            root.addView(screenBtn)
            root.addView(coursewareBtn)
            root.addView(disconnectBtn)
            root.addView(statusText)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    private fun buildClassSettingsButton(): MaterialButton = secondaryButton(classSettingsLabel()).apply {
        classSettingsButton = this
        setOnClickListener { loadTeachingClassesForPhone(automatic = false) }
    }

    private fun buildTeachingSettingsRow(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        layoutParams = LinearLayout.LayoutParams(-1, -2)
        addView(buildClassSettingsButton().apply {
            layoutParams = LinearLayout.LayoutParams(0, dp(64), 1f)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            textSize = 12f
            setPadding(dp(8), 0, dp(8), 0)
        })
        addView(compactButton(secondaryButton(""), 13f).apply {
            layoutParams = LinearLayout.LayoutParams(dp(108), dp(64)).apply { marginStart = dp(6) }
            isCheckable = true
            stylusOnlyToggleButton = this
            refreshStylusOnlyButton()
            setOnClickListener {
                val enabled = !StylusOnlyInput.enabled
                setStylusOnlyInput(enabled)
                AlertDialog.Builder(this@MainActivity)
                    .setTitle(if (enabled) "专用笔已开启" else "专用笔已关闭")
                    .setMessage(if (enabled)
                        "全局生效：图片、课件批注、微课和黑板/白板中，只有手写笔可以书写或擦除。\n\n手指单指拖动平移、双指缩放，无需退出画笔模式。笔尖落下书写时会忽略额外触点，避免掌托误触。\n\n需使用设备能识别的手写笔，普通电容笔会被识别为手指。"
                    else "已恢复手指书写：画笔模式下，手指和手写笔都可以绘制；双指仍可平移缩放。\n\n此设置对全应用生效，并会在下次打开时保留。")
                    .setPositiveButton("知道了", null)
                    .show()
            }
        })
    }

    private fun refreshStylusOnlyButton() {
        stylusOnlyToggleButton?.apply {
            isChecked = StylusOnlyInput.enabled
            text = if (isChecked) "专用笔：开" else "专用笔：关"
            contentDescription = "$text，全局书写设置"
            backgroundTintList = ColorStateList.valueOf(if (isChecked) Color.rgb(29, 78, 216) else Color.TRANSPARENT)
        }
    }

    /** Remember the tool for this click without consuming the button's touch event. */
    private fun configurePenModeClick(button: MaterialButton, isPenMode: () -> Boolean, action: () -> Unit) {
        var fingerClick = false
        button.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> fingerClick = event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER
                MotionEvent.ACTION_CANCEL -> fingerClick = false
            }
            false
        }
        button.setOnClickListener {
            val warn = StylusOnlyInput.enabled && !isPenMode() && fingerClick
            fingerClick = false
            action()
            if (warn) AlertDialog.Builder(this)
                .setTitle("已开启专用笔开关")
                .setMessage("手指或电容笔无法书写。请使用设备支持的专用手写笔。\n\n手指可单指平移、双指缩放；如需手指书写，请返回功能菜单关闭“专用笔”。")
                .setPositiveButton("知道了", null)
                .show()
        }
    }

    private fun classSettingsLabel(): String {
        val selected = teachingClasses.find { it.id == selectedTeachingClassId }
        return if (selected != null) "班级：${selected.name} · ${if (studentDrawMode == "name") "抽姓名" else "抽学号"}"
        else "班级/抽取设置：不选择班级"
    }

    private fun loadTeachingClassesForPhone(automatic: Boolean) {
        if (classPickerLoading || classPickerDialog?.isShowing == true) return
        val token = authToken ?: return
        val room = activeRoomCode ?: return
        classPickerLoading = true
        Thread {
            val loaded = runCatching { fetchTeachingClassesBlocking(token) }
            runOnUiThread {
                classPickerLoading = false
                if (isDestroyed || authToken != token || activeRoomCode != room || !roomJoined) return@runOnUiThread
                loaded.onSuccess {
                    teachingClasses = it
                    classSettingsButton?.text = classSettingsLabel()
                    if (!automatic || (it.isNotEmpty() && !studentSelectionConfirmed)) showPhoneClassPicker()
                }.onFailure {
                    if (it is TokenExpiredException) onAuthenticationExpired(token)
                    else toast("无法加载任教班级，请检查校园网络后点击班级设置重试")
                }
            }
        }.start()
    }

    private fun fetchTeachingClassesBlocking(token: String): List<TeachingClass> {
        val request = Request.Builder().url("${serverBaseUrl().trimEnd('/')}/api/classes")
            .header("Authorization", "Bearer $token").build()
        return authHttpClient.newCall(request).execute().use { response ->
            if (response.code == 401) throw TokenExpiredException()
            if (!response.isSuccessful) throw IOException("班级加载失败（${response.code}）")
            val items = JSONObject(response.body?.string().orEmpty()).getJSONArray("items")
            List(items.length()) { index ->
                val item = items.getJSONObject(index)
                TeachingClass(item.getString("id"), item.getString("name"), item.getJSONArray("students").length())
            }
        }
    }

    private fun showPhoneClassPicker() {
        if (classPickerDialog?.isShowing == true) return
        val entries = teachingClasses.toList()
        val landscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val draft = classPickerDraft
        val content = LinearLayout(this).apply {
            orientation = if (landscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
            setPadding(dp(20), dp(4), dp(20), dp(4))
        }
        val left = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val right = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        listOf(left, right).forEach { column ->
            content.addView(column, if (landscape) LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                else LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        if (landscape) right.setPadding(dp(16), 0, 0, 0)
        val classes = android.widget.RadioGroup(this).apply {
            orientation = android.widget.RadioGroup.VERTICAL
            (listOf("不选择班级（按人数抽学号）") + entries.map { it.name + "（" + it.size + " 人）" }).forEachIndexed { index, label ->
                addView(android.widget.RadioButton(this@MainActivity).apply {
                    id = View.generateViewId()
                    tag = index
                    text = label
                    setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
                    minHeight = dp(48)
                })
            }
        }
        val initialPosition = entries.indexOfFirst { it.id == (draft?.first ?: selectedTeachingClassId) }.let { if (it < 0) 0 else it + 1 }
        classes.check(classes.getChildAt(initialPosition).id)
        fun classPosition(): Int = classes.findViewById<View>(classes.checkedRadioButtonId)?.tag as? Int ?: 0
        val mode = android.widget.Spinner(this).apply {
            contentDescription = "抽取时显示"
            adapter = android.widget.ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, listOf("学生姓名", "学生学号"))
            setSelection(if ((draft?.second ?: studentDrawMode) == "number") 1 else 0)
        }
        val initialCount = (draft?.third ?: studentDrawCount).coerceIn(1, 80)
        val countLabel = bodyText("班级人数（1–80 人）").apply {
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
        }
        val countValue = TextView(this).apply {
            text = initialCount.toString()
            textSize = 20f
            gravity = Gravity.CENTER
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
            contentDescription = "当前人数 $initialCount 人"
        }
        val count = SeekBar(this).apply {
            contentDescription = "抽取人数"
            max = 79
            progress = initialCount - 1
            minimumHeight = dp(48)
        }
        val countRow = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        countRow.addView(compactButton(primaryButton("−"), 22f).apply {
            contentDescription = "人数减一"
            setOnClickListener { count.progress -= 1 }
        }, LinearLayout.LayoutParams(dp(48), dp(48)))
        countRow.addView(countValue, LinearLayout.LayoutParams(0, dp(48), 1f))
        countRow.addView(compactButton(primaryButton("＋"), 22f).apply {
            contentDescription = "人数加一"
            setOnClickListener { count.progress += 1 }
        }, LinearLayout.LayoutParams(dp(48), dp(48)))
        val rememberDraft = {
            classPickerDraft = Triple(entries.getOrNull(classPosition() - 1)?.id.orEmpty(),
                if (mode.selectedItemPosition == 1) "number" else "name", count.progress + 1)
            countValue.text = (count.progress + 1).toString()
            countValue.contentDescription = "当前人数 ${count.progress + 1} 人"
        }
        count.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar?, progress: Int, fromUser: Boolean) { rememberDraft() }
            override fun onStartTrackingTouch(bar: SeekBar?) = Unit
            override fun onStopTrackingTouch(bar: SeekBar?) = Unit
        })
        val modeLabel = bodyText("抽取时显示").apply { setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface)) }
        left.addView(bodyText("上课班级").apply { setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface)) })
        left.addView(classes)
        right.addView(modeLabel)
        right.addView(mode)
        right.addView(countLabel)
        right.addView(countRow)
        right.addView(count)
        if (!landscape) left.addView(bodyText("上课中长按“抽学生”可修改设置。"))
        mode.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: android.widget.AdapterView<*>?, view: View?, position: Int, id: Long) { rememberDraft() }
            override fun onNothingSelected(parent: android.widget.AdapterView<*>?) = Unit
        }
        fun refreshChoice() {
            val hasClass = classPosition() > 0
            mode.visibility = if (hasClass) View.VISIBLE else View.GONE
            modeLabel.visibility = mode.visibility
            countRow.visibility = if (hasClass) View.GONE else View.VISIBLE
            countLabel.visibility = countRow.visibility
            count.visibility = countRow.visibility
            rememberDraft()
        }
        refreshChoice()
        classes.setOnCheckedChangeListener { _, _ ->
            refreshChoice()
            val selected = entries.getOrNull(classPosition() - 1)
            if (selected != null) {
                if (selected.size == 0) toast("该班级暂无学生，请先添加学生")
                else sendPhoneClassSelection(selected.id, if (mode.selectedItemPosition == 1) "number" else "name", count.progress + 1)
            }
        }
        val dialog = AlertDialog.Builder(this).setTitle("选择上课班级")
            .setView(ScrollView(this).apply { addView(content) })
            .setNegativeButton("取消") { _, _ -> classPickerDraft = null }.setPositiveButton("确认", null).create()
        classPickerDialog = dialog
        dialog.setOnCancelListener { classPickerDraft = null }
        dialog.setOnDismissListener {
            if (classPickerDialog === dialog) {
                classPickerDialog = null
                setClassPickerSaving = null
            }
        }
        dialog.show()
        dialog.window?.setLayout((resources.displayMetrics.widthPixels * if (landscape) 0.92 else 0.94).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT)
        setClassPickerSaving = { saving ->
            fun enable(view: View) {
                view.isEnabled = !saving
                if (view is ViewGroup) for (i in 0 until view.childCount) enable(view.getChildAt(i))
            }
            enable(content)
            dialog.setCancelable(!saving)
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).isEnabled = !saving
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).apply {
                isEnabled = !saving
                text = if (saving) "保存中…" else "确认"
            }
        }
        setClassPickerSaving?.invoke(pendingSelectionId != null)
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val selected = entries.getOrNull(classPosition() - 1)
            if (selected != null && selected.size == 0) {
                toast("该班级暂无学生，请先添加学生")
            } else {
                rememberDraft()
                sendPhoneClassSelection(selected?.id.orEmpty(),
                    if (selected == null || mode.selectedItemPosition == 1) "number" else "name", count.progress + 1)
            }
        }
    }

    private fun sendPhoneClassSelection(classId: String, mode: String, count: Int) {
        if (!roomJoined || !viewerOnline) { toast("请等待大屏连接恢复后重试"); return }
        if (pendingSelectionId != null) return
        val requestId = java.util.UUID.randomUUID().toString()
        pendingSelectionId = requestId
        if (signalingClient?.sendStudentSelection(requestId, classId, mode, count) != true) {
            pendingSelectionId = null
            toast("班级设置发送失败，请重试")
            return
        }
        setClassPickerSaving?.invoke(true)
        reconnectHandler.postDelayed({
            if (pendingSelectionId == requestId) {
                pendingSelectionId = null
                setClassPickerSaving?.invoke(false)
                toast("大屏未确认设置，修改已保留，请重试")
            }
        }, 8000L)
    }

    override fun onStudentSelectionState(message: JSONObject) {
        runOnUiThread {
            if (isDestroyed || !roomJoined) return@runOnUiThread
            val requestId = message.optString("requestId")
            if (requestId.isNotBlank() && requestId != pendingSelectionId) return@runOnUiThread
            if (pendingSelectionId != null && requestId.isBlank()) return@runOnUiThread
            val pending = pendingSelectionId != null
            pendingSelectionId = null
            setClassPickerSaving?.invoke(false)
            val error = message.optString("error")
            if (error.isNotBlank()) { toast(error); return@runOnUiThread }
            if (pending && !message.optBoolean("confirmed")) {
                toast("设置尚未保存，请重试")
                return@runOnUiThread
            }
            val previousClassId = selectedTeachingClassId
            val wasConfirmed = studentSelectionConfirmed
            selectedTeachingClassId = message.optString("classId")
            studentDrawMode = message.optString("mode", "name")
            studentDrawCount = message.optInt("count", 50).coerceIn(1, 80)
            studentSelectionConfirmed = message.optBoolean("confirmed")
            classSettingsButton?.text = classSettingsLabel()
            // 上课中切换班级时，服务器课件列表的“上次进度”要换成新班级的进度。
            if ((previousClassId != selectedTeachingClassId || wasConfirmed != studentSelectionConfirmed) &&
                currentScreen == Screen.Courseware && coursewareSubScreen == CoursewareSubScreen.ServerList) {
                loadServerCoursewareList()
            }
            if (pending) {
                classPickerDraft = null
                classPickerDialog?.dismiss()
                toast("班级与抽取设置已同步到大屏")
            }
        }
    }

    private fun studentRollButton(label: String = "抽学生回答"): MaterialButton = secondaryButton(label).apply {
        contentDescription = "抽学生回答问题"
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)).apply {
            topMargin = dp(12)
        }
        setOnClickListener { requestStudentRoll() }
        setOnLongClickListener { loadTeachingClassesForPhone(automatic = false); true }
    }

    private fun requestStudentRoll() {
        if (pendingSelectionId != null) { toast("正在同步班级，请稍候"); return }
        if (!roomJoined || !viewerOnline) {
            toast("请先连接大屏，连接恢复后再抽取")
            return
        }
        if (pendingStudentRollId != null) {
            toast("正在等待大屏抽取，请稍候")
            return
        }
        val requestId = java.util.UUID.randomUUID().toString()
        if (signalingClient?.sendStudentRoll(requestId) != true) {
            toast("发送失败，请等待连接恢复后重试")
            return
        }
        pendingStudentRollId = requestId
        updateStatus("正在请大屏抽学生…")
        reconnectHandler.postDelayed({
            if (pendingStudentRollId == requestId) {
                pendingStudentRollId = null
                updateStatus("大屏未返回抽取结果，请查看大屏后再试")
                toast("大屏未响应，请检查大屏连接或更新大屏页面")
            }
        }, 10000L)
    }

    override fun onStudentRollResult(requestId: String, status: String, message: String) {
        runOnUiThread {
            if (requestId != pendingStudentRollId || isDestroyed) return@runOnUiThread
            updateStatus(message)
            if (status != "started") {
                pendingStudentRollId = null
                toast(message)
                if (status == "needs-setup") loadTeachingClassesForPhone(automatic = false)
            }
        }
    }

    private fun requestScreenSharePermission() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        screenCaptureLauncher.launch(manager.createScreenCaptureIntent())
    }

    private fun startScreenShare(permissionData: Intent) {
        updateStatus("正在启动屏幕共享服务...")
        ScreenProjectionService.start(this) {
            runOnUiThread {
                if (currentScreen == Screen.Menu && !isFinishing) {
                    showScreenShareScreen(permissionData)
                } else {
                    ScreenProjectionService.stop(this)
                }
            }
        }
    }

    private fun showScreenShareScreen(permissionData: Intent) {
        currentScreen = Screen.ScreenShare
        activePresentationMode = PresentationMode.ScreenShare
        val root = baseColumn().apply {
            setPadding(dp(28), dp(32), dp(28), dp(32))
        }

        root.addView(titleText("共享屏幕", 28f))
        statusText = bodyText("正在准备屏幕共享...").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(24)
            }
        }
        root.addView(statusText)
        root.addView(primaryButton("停止共享并返回菜单").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(32)
            }
            setOnClickListener {
                stopScreenShareAndReturnMenu()
            }
        })
        root.addView(studentRollButton())
        root.addView(versionLabel())
        showScreenView(root)
        startOrientationTracking()

        runCatching {
            webRtcClient = CameraWebRtcClient(
                context = this,
                renderer = null,
                sendOffer = { signalingClient?.sendOffer(it) },
                sendIceCandidate = { signalingClient?.sendIceCandidate(it) },
                updateStatus = { updateStatus(it) },
                captureMode = WebRtcCaptureMode.Screen,
                screenCaptureData = permissionData,
                onIceConnectionFailed = { handleIceConnectionFailed() },
                onScreenCaptureSizeChanged = { syncDeviceRotationFromDisplay(force = true) }
            )
            webRtcClient?.startPreview()
            sendCurrentDeviceOrientation(force = true)
            startScreenShareLive()
            // 共享页本身是深色页面，如果停留在 App 内，大屏看到的就是这块黑底。
            // 直播开始后自动退到后台，让老师直接切到要展示的内容；点通知可回到本页停止共享。
            window.decorView.postDelayed({
                if (currentScreen == Screen.ScreenShare && webRtcClient?.isLive() == true && !isFinishing) {
                    toast("已开始共享，请切换到要展示的应用；点通知可返回停止共享")
                    moveTaskToBack(true)
                }
            }, 1500L)
        }.onFailure {
            ScreenProjectionService.stop(this)
            activePresentationMode = PresentationMode.Camera
            updateStatus(it.message ?: "屏幕共享启动失败")
            toast(it.message ?: "屏幕共享启动失败")
            showMenuScreen()
        }
    }

    private fun startScreenShareLive() {
        if (!roomJoined) {
            val reconnecting = reconnectSignalingForCurrentRoom()
            if (reconnecting) {
                updateStatus("正在重新连接教室端，请稍后重试屏幕共享")
            }
            return
        }

        runCatching {
            sendCurrentDeviceOrientation(force = true)
            webRtcClient?.startLive()
            sendCurrentDeviceOrientation(force = true)
            updateStatus("屏幕共享中")
        }.onFailure {
            updateStatus(it.message ?: "屏幕共享启动失败")
            toast(it.message ?: "屏幕共享启动失败")
        }
    }

    private fun stopScreenShareAndReturnMenu() {
        if (webRtcClient?.isLive() == true) {
            signalingClient?.sendStop()
        }
        releaseCamera()
        showMenuScreen()
    }

    private fun resumeOrShowCoursewareSource() {
        val saved = savedCoursewareState
        if (saved != null) {
            savedCoursewareState = null
            coursewareUploadInProgress = false
            coursewarePage = saved.page
            coursewarePageCount = saved.pageCount
            coursewareScreen = saved.screen
            coursewareScreenCount = saved.screenCount
            coursewareTitle = saved.title
            coursewareUrl = saved.url
            if (roomJoined) {
                signalingClient?.sendStop()
                signalingClient?.sendCoursewareOpen(
                    saved.url,
                    saved.title,
                    saved.page,
                    saved.screen
                )
                showCoursewareScreen(title = saved.title, isUploading = false)
                toast("已恢复课件：${saved.title}")
            } else {
                // 连接失效时 reconnect 会引导回连接码界面，此时不应再显示课件页
                if (reconnectSignalingForCurrentRoom()) {
                    showCoursewareScreen(title = saved.title, isUploading = false)
                    toast("正在重新连接教室端…")
                }
            }
            return
        }
        showCoursewareSourceScreen()
    }

    private fun showCoursewareSourceScreen() {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.Source
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        val serverBtn = primaryButton("服务器课件").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(if (isLandscape) 0 else 34)
            }
            setOnClickListener {
                loadServerCoursewareList()
            }
        }
        val uploadBtn = primaryButton("本地上传").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                launchCoursewarePicker()
            }
        }
        val backBtn = secondaryButton("返回菜单").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                showMenuScreen()
            }
        }
        statusText = bodyText("可直接打开服务器暂存课件，或从手机重新上传").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(if (isLandscape) 12 else 24)
            }
        }

        if (isLandscape) {
            // 横屏：左右结构
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
                gravity = Gravity.CENTER
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(24)
                }
            }
            leftPanel.addView(titleText("播放课件", 22f))
            leftPanel.addView(statusText)
            leftPanel.addView(versionLabel())

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            rightPanel.addView(serverBtn)
            rightPanel.addView(uploadBtn)
            rightPanel.addView(backBtn)

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            // 竖屏：垂直结构
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("播放课件", 28f))
            root.addView(serverBtn)
            root.addView(uploadBtn)
            root.addView(backBtn)
            root.addView(statusText)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    /**
     * 图片/视频投屏来源选择页。
     * 走课件上传链路：文件上传到服务器后由大屏端直接从服务器加载播放，
     * 不再经过 WebRTC 编码推送，流畅度与清晰度都更好。
     */
    private fun showMediaCastSourceScreen() {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.MediaSource
        // 回到本机图片视频入口即视为结束上一次连拍会话：下一次拍照从新队列开始
        captureSessionActive = false
        captureFiles.clear()
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        val localBtn = primaryButton("本机图片视频（拍照 / 相册）").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(if (isLandscape) 0 else 34)
            }
            setOnClickListener {
                showMediaSourceChooser()
            }
        }
        val linkBtn = primaryButton("剪贴板链接").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                handleClipboardLink()
            }
        }
        val serverBtn = primaryButton("服务器图片视频").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                loadServerMediaList()
            }
        }
        val backBtn = secondaryButton("返回菜单").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                showMenuScreen()
            }
        }
        statusText = bodyText("选择图片或视频投屏到大屏：本机上传（可多选，投屏中可自由切换）、服务器暂存，或使用剪贴板链接").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(if (isLandscape) 12 else 24)
            }
        }

        if (isLandscape) {
            // 横屏：左右结构
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
                gravity = Gravity.CENTER
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(24)
                }
            }
            leftPanel.addView(titleText("图片视频投屏", 22f))
            leftPanel.addView(statusText)
            leftPanel.addView(versionLabel())

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            rightPanel.addView(localBtn)
            rightPanel.addView(linkBtn)
            rightPanel.addView(serverBtn)
            rightPanel.addView(backBtn)

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            // 竖屏：垂直结构
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("图片视频投屏", 28f))
            root.addView(localBtn)
            root.addView(linkBtn)
            root.addView(serverBtn)
            root.addView(backBtn)
            root.addView(statusText)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    /** 「本机图片视频」入口：先选“拍照”还是“相册选择”，拍照支持一次连拍多张 */
    private fun showMediaSourceChooser() {
        AlertDialog.Builder(this)
            .setTitle("本机图片视频")
            .setItems(arrayOf("拍照", "相册选择（可多选）")) { _, which ->
                if (which == 0) openCaptureScreen() else launchMediaPicker()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    /** 拍照投屏入口：确认相机权限后进入应用内拍照页 */
    private fun openCaptureScreen() {
        val cameraGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (!cameraGranted) {
            capturePermissionLauncher.launch(Manifest.permission.CAMERA)
            return
        }
        showCaptureScreen()
    }

    /**
     * 应用内拍照页：预览 + 大快门 + 已拍缩略图。
     * 拍一张立刻上传投屏并留在本页（只更新右下角小预览），所以可以连续拍；
     * 不再走系统相机那种“完成 / 重拍”确认。
     */
    private fun showCaptureScreen() {
        // 旋转重建时先释放旧相机，避免重复绑定
        if (captureUiRoot != null) releaseCaptureCamera()
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.MediaSource
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val root = LinearLayout(this).apply {
            // 横屏把控制项收进右侧竖栏，摄像头预览独占其余空间；
            // 这样手机横屏时预览也不会被底部控件挤成一条
            orientation = if (isLandscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
        }
        // FIT_CENTER：完整显示取景画面，不裁切（宁可留黑边）
        val previewView = PreviewView(this).apply {
            layoutParams = if (isLandscape) {
                LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            } else {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            }
            scaleType = PreviewView.ScaleType.FIT_CENTER
        }
        root.addView(previewView)

        val controlColumn = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(6), dp(10), dp(8))
            layoutParams = if (isLandscape) {
                LinearLayout.LayoutParams(dp(124), ViewGroup.LayoutParams.MATCH_PARENT)
            } else {
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            }
        }
        val countLabel = TextView(this).apply {
            textSize = 12f
            setTextColor(Color.parseColor("#CCDDEE"))
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                if (isLandscape) bottomMargin = dp(6) else topMargin = dp(6)
            }
        }

        // 缩略图容器：横屏竖排（右侧栏，可滚动），竖屏横排（底部）
        val thumbContainer = LinearLayout(this).apply {
            orientation = if (isLandscape) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
            gravity = if (isLandscape) Gravity.CENTER_HORIZONTAL else Gravity.CENTER_VERTICAL
            setPadding(dp(2), dp(2), dp(2), dp(2))
        }
        val thumbScroller = ScrollView(this).apply {
            layoutParams = if (isLandscape) {
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    0,
                    1f
                )
            } else {
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    dp(66)
                )
            }
            addView(thumbContainer)
            visibility = View.GONE
        }

        val shutterButton = compactButton(primaryButton("拍照"), 16f).apply {
            layoutParams = if (isLandscape) {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52))
            } else {
                LinearLayout.LayoutParams(0, dp(52), 1f)
            }
            setOnClickListener { takeCapturePhoto() }
        }
        val doneButton = compactButton(secondaryButton("完成"), 15f).apply {
            layoutParams = if (isLandscape) {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)).apply {
                    topMargin = dp(8)
                }
            } else {
                LinearLayout.LayoutParams(0, dp(52), 1f).apply { marginStart = dp(10) }
            }
            setOnClickListener { finishCaptureSession() }
        }

        if (isLandscape) {
            // 右侧竖栏：计数 / 快门 / 完成固定在栏顶，缩略图在下面滚动，
            // 这样连拍时快门位置不会随照片增多而移动，可以一直按
            controlColumn.addView(countLabel)
            controlColumn.addView(shutterButton)
            controlColumn.addView(doneButton)
            controlColumn.addView(thumbScroller)
        } else {
            // 竖屏：底部依次是缩略图行 / 计数 / 快门与完成
            controlColumn.addView(thumbScroller)
            controlColumn.addView(countLabel)
            val actionRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            }
            actionRow.addView(shutterButton)
            actionRow.addView(doneButton)
            controlColumn.addView(actionRow)
        }
        root.addView(controlColumn)

        capturePreviewView = previewView
        captureThumbRow = thumbContainer
        captureThumbScroller = thumbScroller
        captureThumbVertical = isLandscape
        captureCountLabel = countLabel
        captureUiRoot = root
        if (captureSessionActive) rebuildCaptureThumbs()
        updateCaptureCounts()

        showScreenView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(if (immersiveFullscreen) WindowInsetsCompat.Type.displayCutout() else WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(root)
        bindCaptureCamera()
    }

    /** 绑定 CameraX 预览与拍照用例（优先后置摄像头，失败退回前置） */
    private fun bindCaptureCamera() {
        val previewView = capturePreviewView ?: return
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            val provider = runCatching { providerFuture.get() }.getOrNull()
            if (provider == null) {
                toast("相机初始化失败")
                return@addListener
            }
            captureCameraProvider = provider
            val preview = Preview.Builder().build().also {
                it.surfaceProvider = previewView.surfaceProvider
            }
            val imageCapture = ImageCapture.Builder()
                .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                .build()
            captureImageCapture = imageCapture
            runCatching {
                provider.unbindAll()
                provider.bindToLifecycle(
                    this,
                    CameraSelector.DEFAULT_BACK_CAMERA,
                    preview,
                    imageCapture
                )
            }.recoverCatching {
                provider.bindToLifecycle(
                    this,
                    CameraSelector.DEFAULT_FRONT_CAMERA,
                    preview,
                    imageCapture
                )
            }.onFailure { toast("无法打开相机：${it.message ?: "未知原因"}") }
        }, ContextCompat.getMainExecutor(this))
    }

    /** 按一次快门：写文件 → 立刻加入队列上传投屏，界面留在本页继续拍 */
    private fun takeCapturePhoto() {
        val imageCapture = captureImageCapture
        if (imageCapture == null) {
            toast("相机还没准备好，请稍候")
            return
        }
        val file = runCatching { createCaptureFile() }.getOrNull()
        if (file == null) {
            toast("无法创建照片文件")
            return
        }
        val options = ImageCapture.OutputFileOptions.Builder(file).build()
        imageCapture.takePicture(
            options,
            ContextCompat.getMainExecutor(this),
            object : ImageCapture.OnImageSavedCallback {
                override fun onImageSaved(outputFileResults: ImageCapture.OutputFileResults) {
                    if (!file.exists() || file.length() == 0L) {
                        toast("拍照失败，请重试")
                        return
                    }
                    addCaptureToQueue(file)
                }

                override fun onError(exception: ImageCaptureException) {
                    toast("拍照失败：${exception.message ?: "未知原因"}")
                }
            }
        )
    }

    /** 离开拍照页时释放相机，避免一直占用 */
    private fun releaseCaptureCamera() {
        runCatching { captureCameraProvider?.unbindAll() }
        captureCameraProvider = null
        captureImageCapture = null
        capturePreviewView = null
        captureThumbRow = null
        captureThumbScroller = null
        captureCountLabel = null
        captureUiRoot = null
    }

    /** 拍完点「完成」：回到投屏页看最后一张；照片还在上传就先回来源页 */
    private fun finishCaptureSession() {
        val lastTitle = mediaQueue.getOrNull(mediaQueue.lastIndex)?.name
        if (lastTitle == null) {
            showMediaCastSourceScreen()
            return
        }
        if (coursewareUrl.isNotBlank()) {
            showCoursewareScreen(title = coursewareTitle.ifBlank { lastTitle }, isUploading = false)
        } else {
            toast("照片仍在上传，稍后可用媒体列表切换")
            showMediaCastSourceScreen()
        }
    }

    /** 每张照片一个文件，避免连拍时互相覆盖 */
    private fun createCaptureFile(): File {
        val directory = File(cacheDir, "captures").apply { mkdirs() }
        return File(directory, "capture-${System.currentTimeMillis()}.jpg")
    }

    /**
     * 拍照结果加入投屏队列：本次拍照的第一张先清空队列，之后逐张追加，
     * 这样一次课可以连拍多张，用「上一个 / 下一个」在大屏切换。
     */
    private fun addCaptureToQueue(file: File) {
        val uri = runCatching {
            FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        }.getOrNull()
        if (uri == null) {
            toast("照片读取失败")
            return
        }
        if (!captureSessionActive) {
            coursewareReturnList = null
            mediaQueue.clear()
            mediaQueueIndex = -1
            captureSessionActive = true
            captureShotCount = 0
            captureFiles.clear()
            captureThumbRow?.removeAllViews()
        }
        captureShotCount += 1
        captureFiles.add(file)
        mediaQueue.add(LocalMediaItem(uri = uri, name = file.name))
        appendCaptureThumbnail(file, mediaQueue.lastIndex)
        updateCaptureCounts()
        if (activeRoomCode == null) {
            toast("请先连接教室端，照片已加入队列")
            return
        }
        castMediaQueueItem(mediaQueue.lastIndex)
    }

    /** 小预览：缩略图 + 右上角红叉（拍的过程中随时删掉不满意的照片） */
    private fun appendCaptureThumbnail(file: File, index: Int) {
        val row = captureThumbRow ?: return
        val size = dp(54)
        val badge = dp(20)
        val bitmap = runCatching {
            ImageBitmapDecoder.decode(size * 2) { file.inputStream() }
        }.getOrNull()
        val holder = FrameLayout(this).apply {
            layoutParams = if (captureThumbVertical) {
                LinearLayout.LayoutParams(size, size).apply { topMargin = dp(6) }
            } else {
                LinearLayout.LayoutParams(size, size).apply { marginEnd = dp(6) }
            }
            addView(
                ImageView(this@MainActivity).apply {
                    layoutParams = FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    setBackgroundColor(Color.parseColor("#223344"))
                    if (bitmap != null) setImageBitmap(bitmap)
                }
            )
            addView(
                TextView(this@MainActivity).apply {
                    text = "✕"
                    textSize = 11f
                    gravity = Gravity.CENTER
                    setTextColor(Color.WHITE)
                    setBackgroundColor(Color.parseColor("#E53935"))
                    layoutParams = FrameLayout.LayoutParams(badge, badge, Gravity.END or Gravity.TOP)
                    contentDescription = "删除这张照片"
                    setOnClickListener { deleteCaptureAt(index) }
                }
            )
        }
        row.addView(holder)
        captureThumbScroller?.visibility = View.VISIBLE
        row.visibility = View.VISIBLE
    }

    /** 再次进入拍照页（例如从投屏页点「拍照」）时补齐已拍照片的缩略图 */
    private fun rebuildCaptureThumbs() {
        val row = captureThumbRow ?: return
        row.removeAllViews()
        // 用会话内记录的文件而不是 content URI：FileProvider 的 path 不是真实文件路径
        captureFiles.forEachIndexed { index, file -> appendCaptureThumbnail(file, index) }
        val empty = captureFiles.isEmpty()
        captureThumbScroller?.visibility = if (empty) View.GONE else View.VISIBLE
        if (empty) row.visibility = View.GONE
    }

    /**
     * 删除某张已拍照片：缩略图、投屏队列、本地文件一起删。
     * 删掉的正好是当前投屏的那张时，让大屏切到相邻的一张。
     */
    private fun deleteCaptureAt(index: Int) {
        if (index !in mediaQueue.indices) return
        val wasCurrent = index == mediaQueueIndex
        mediaQueue.removeAt(index)
        if (index < captureFiles.size) {
            runCatching { captureFiles.removeAt(index).delete() }
        }
        captureShotCount = mediaQueue.size
        if (mediaQueue.isEmpty()) {
            mediaQueueIndex = -1
            toast("照片已全部删除")
            showMediaCastSourceScreen()
            return
        }
        if (wasCurrent) {
            mediaQueueIndex = index.coerceAtMost(mediaQueue.lastIndex)
        } else if (index < mediaQueueIndex) {
            mediaQueueIndex -= 1
        }
        rebuildCaptureThumbs()
        updateCaptureCounts()
        if (wasCurrent) {
            // 正在投屏的那张被删掉：让大屏切到相邻的一张
            castMediaQueueItem(mediaQueueIndex)
        }
    }

    private fun updateCaptureCounts() {
        captureCountLabel?.text = if (captureShotCount > 0) {
            "已拍 $captureShotCount 张\n点缩略图右上角 ✕ 可删除"
        } else {
            "按「拍照」即投屏\n可连续拍多张"
        }
    }

    private fun launchMediaPicker() {
        runCatching {
            mediaPickerLauncher.launch(arrayOf("image/*", "video/*"))
        }.onFailure {
            toast("无法打开文件选择器")
        }
    }

    /** 用本次选择的多个本机文件建立投屏队列，并立即投屏第一个 */
    private fun startLocalMediaQueue(uris: List<Uri>) {
        coursewareReturnList = null
        mediaQueue.clear()
        mediaQueueIndex = -1
        uris.forEach { uri ->
            mediaQueue.add(LocalMediaItem(uri = uri, name = displayNameForUri(uri)))
        }
        if (activeRoomCode == null) {
            toast("请先连接教室端")
            return
        }
        // 选择文件耗时较长时可能已断线：这里不丢弃选择，改为连上后自动投屏
        castMediaQueueItem(0)
    }

    /** 投屏队列中的第 index 个文件：已上传的直接让大屏切换，未上传的先上传再投屏 */
    private fun castMediaQueueItem(index: Int) {
        val item = mediaQueue.getOrNull(index) ?: return
        if (activeRoomCode == null) {
            toast("请先连接教室端")
            return
        }
        if (!roomJoined) {
            // 断线重连中：记住目标文件，连接恢复后自动投屏，避免老师重选一遍
            pendingMediaQueueIndex = index
            updateStatus("正在重新连接教室端，连上后自动投屏")
            reconnectSignalingForCurrentRoom()
            return
        }
        pendingMediaQueueIndex = null
        when {
            item.remoteUrl.isNotBlank() -> switchToUploadedMediaItem(index)
            item.state == MediaQueueState.Uploading -> toast("${item.name}\n正在后台上传，请稍候")
            else -> uploadAndCastMediaItem(index)
        }
    }

    /** 队列内相对切换（首尾循环），供投屏界面的“上一个/下一个”使用 */
    private fun switchMediaQueueBy(delta: Int) {
        if (mediaQueue.size < 2) return
        val current = mediaQueueIndex.takeIf { it in mediaQueue.indices } ?: 0
        val target = (current + delta + mediaQueue.size) % mediaQueue.size
        castMediaQueueItem(target)
    }

    private fun mediaQueuePositionText(): String {
        if (mediaQueue.isEmpty()) return "媒体列表"
        val position = (mediaQueueIndex.takeIf { it in mediaQueue.indices } ?: 0) + 1
        return "媒体列表 $position/${mediaQueue.size}"
    }

    /** 已上传过的文件：直接通知大屏切换，本地同步显示图片/视频遥控界面 */
    private fun switchToUploadedMediaItem(index: Int) {
        val item = mediaQueue.getOrNull(index) ?: return
        cancelCoursewareFastSeek()
        mediaQueueIndex = index
        coursewareUploadInProgress = false
        coursewarePage = 1
        coursewarePageCount = 1
        coursewareScreen = 1
        coursewareScreenCount = 1
        coursewareTitle = item.remoteTitle.ifBlank { item.name }
        coursewareUrl = item.remoteUrl
        coursewareLocalUri = item.uri.takeUnless { it == Uri.EMPTY }
        castImageBitmap = null
        videoPlaying = false
        videoPosition = 0.0
        videoDuration = 0.0
        videoUserScrubbing = false
        signalingClient?.sendStop()
        signalingClient?.sendCoursewareOpen(item.remoteUrl, coursewareTitle, 1, 1)
        // 拍照页里切换（含删除当前照片后补投）不上屏本地页面，留在大预览继续拍
        if (captureUiRoot == null) {
            showCoursewareScreen(title = coursewareTitle, isUploading = false)
        }
        preloadRestOfMediaQueue()
    }

    /** 上传队列中的第 index 个文件并投屏，其余文件在后台依次预上传，切换时即可秒开 */
    private fun uploadAndCastMediaItem(index: Int) {
        val item = mediaQueue.getOrNull(index) ?: return
        cancelCoursewareFastSeek()
        mediaQueueIndex = index
        item.state = MediaQueueState.Uploading
        coursewareTitle = item.name
        coursewareUrl = ""
        coursewareLocalUri = item.uri
        castImageBitmap = null
        coursewarePage = 1
        coursewarePageCount = 1
        coursewareScreen = 1
        coursewareScreenCount = 1
        // 拍照页里连拍时不上屏本地页面，留在大预览继续拍；大屏仍会收到 courseware.open
        if (captureUiRoot == null) {
            showCoursewareScreen(title = item.name, isUploading = true)
        }

        Thread {
            runCatching {
                uploadCoursewareBlocking(item.uri, item.name)
            }.onSuccess { result ->
                runOnUiThread {
                    if (mediaQueue.getOrNull(index) !== item) return@runOnUiThread
                    item.remoteUrl = result.url
                    item.remoteTitle = result.title
                    item.state = MediaQueueState.Ready
                    if (currentScreen != Screen.Courseware || mediaQueueIndex != index) {
                        // 期间用户已切到别的文件：结果只入队，不覆盖当前界面
                        preloadRestOfMediaQueue()
                        return@runOnUiThread
                    }
                    coursewareUploadInProgress = false
                    coursewarePage = 1
                    coursewarePageCount = 1
                    coursewareScreen = 1
                    coursewareScreenCount = 1
                    coursewareTitle = result.title
                    coursewareUrl = result.url
                    if (roomJoined) {
                        signalingClient?.sendStop()
                        signalingClient?.sendCoursewareOpen(result.url, result.title, 1, 1)
                        toast("已投屏：${result.title}")
                        if (captureUiRoot == null) {
                            showCoursewareScreen(title = result.title, isUploading = false)
                        }
                    } else if (reconnectSignalingForCurrentRoom()) {
                        toast("已上传，正在重新连接教室端")
                        if (captureUiRoot == null) {
                            showCoursewareScreen(title = result.title, isUploading = false)
                        }
                    }
                    preloadRestOfMediaQueue()
                }
            }.onFailure { error ->
                runOnUiThread {
                    if (mediaQueue.getOrNull(index) !== item) return@runOnUiThread
                    item.state = MediaQueueState.Failed
                    coursewareUploadInProgress = false
                    toast(coursewareUploadErrorMessage(error))
                    if (currentScreen == Screen.Courseware && mediaQueueIndex == index) {
                        // 当前文件失败时给出队列，便于直接改投其它文件
                        if (mediaQueue.size > 1) {
                            showMediaQueueScreen()
                        } else {
                            showMediaCastSourceScreen()
                        }
                    }
                    preloadRestOfMediaQueue()
                }
            }
        }.start()
    }

    /** 后台依次上传队列中尚未上传的文件（不打断当前投屏，也不刷新当前界面状态） */
    private fun preloadRestOfMediaQueue() {
        if (mediaQueuePreloading || mediaQueue.none { it.remoteUrl.isBlank() }) return
        mediaQueuePreloading = true
        // 队列可能被用户清空或重新选择，后台只按快照顺序上传，发现队列已变化就停止
        val snapshot = mediaQueue.toList()
        Thread {
            try {
                for (index in snapshot.indices) {
                    val item = snapshot[index]
                    if (mediaQueue.getOrNull(index) !== item) break
                    if (item.remoteUrl.isNotBlank() || item.state == MediaQueueState.Failed) continue
                    if (!roomJoined) break
                    val result = runCatching {
                        uploadCoursewareBlocking(item.uri, item.name, reportProgress = false)
                    }.getOrNull()
                    runOnUiThread {
                        if (result != null) {
                            item.remoteUrl = result.url
                            item.remoteTitle = result.title
                            item.state = MediaQueueState.Ready
                        } else {
                            item.state = MediaQueueState.Failed
                        }
                    }
                }
            } finally {
                mediaQueuePreloading = false
            }
        }.start()
    }

    /**
     * 加载服务器上已暂存的图片/视频，供图片视频投屏选择。
     * 复用课件列表接口，过滤出图片/视频类型后展示，点按即投送到大屏。
     */
    private fun loadServerMediaList() {
        if (!roomJoined) {
            if (reconnectSignalingForCurrentRoom()) {
                toast("正在重新连接教室端，请稍候")
            }
            return
        }
        showServerMediaListLoadingScreen()
        Thread {
            runCatching {
                fetchServerCoursewareListBlocking().filter {
                    it.linkUrl.isNotBlank() || mediaKindOf(it.url) == CastMediaKind.Image ||
                        mediaKindOf(it.url) == CastMediaKind.Video
                }
            }.onSuccess { items ->
                runOnUiThread { showServerMediaList(items) }
            }.onFailure { error ->
                runOnUiThread {
                    toast(error.message ?: "服务器图片视频加载失败")
                    showMediaCastSourceScreen()
                }
            }
        }.start()
    }

    private fun showServerMediaListLoadingScreen() {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.ServerMediaList
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        statusText = bodyText("正在加载服务器图片视频...").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(if (isLandscape) 12 else 24)
            }
        }

        if (isLandscape) {
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
                gravity = Gravity.CENTER
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(24)
                }
            }
            leftPanel.addView(titleText("服务器图片视频", 22f))
            leftPanel.addView(versionLabel())

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            rightPanel.addView(statusText)

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("服务器图片视频", 28f))
            root.addView(statusText)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    private fun showServerMediaList(items: List<StoredCoursewareItem>) {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.ServerMediaList
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        val backBtn = secondaryButton("返回").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(12)
            }
            setOnClickListener {
                showMediaCastSourceScreen()
            }
        }

        if (isLandscape) {
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
            }
            val leftPanel = baseColumn().apply {
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
                    marginEnd = dp(20)
                }
            }
            leftPanel.addView(titleText("服务器图片视频", 22f))

            if (items.isEmpty()) {
                leftPanel.addView(bodyText("服务器还没有暂存的图片或视频").apply {
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(24) }
                })
            } else {
                val listColumn = android.widget.GridLayout(this).apply {
                    columnCount = 2
                    useDefaultMargins = false
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    )
                }
                items.forEachIndexed { index, item ->
                    val row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply {
                            if (index > 0) topMargin = dp(4)
                        }
                    }
                    row.layoutParams = android.widget.GridLayout.LayoutParams().apply {
                        width = 0
                        height = dp(84)
                        columnSpec = android.widget.GridLayout.spec(index % 2, 1, 1f)
                        setMargins(if (index % 2 == 0) 0 else dp(6), dp(2), if (index % 2 == 0) dp(6) else 0, dp(2))
                    }
                    addCoursewareThumbnail(row, item)
                    row.addView(coursewareProgressButton(item).apply {
                        maxLines = 3
                        setSingleLine(false)
                        ellipsize = TextUtils.TruncateAt.END
                        layoutParams = LinearLayout.LayoutParams(
                            0,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            1f
                        ).apply { marginEnd = dp(4) }
                        setOnClickListener { openStoredCourseware(item, items) }
                    })
                    listColumn.addView(row)
                }
                leftPanel.addView(ScrollView(this).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        0,
                        1f
                    ).apply { topMargin = dp(16) }
                    addView(listColumn)
                })
            }

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    marginStart = dp(20)
                }
            }
            compactLandscapeAction(backBtn, dp(58), dp(12), dp(168))
            rightPanel.addView(backBtn)
            rightPanel.addView(landscapeVersionLabel())

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("服务器图片视频", 28f))

            if (items.isEmpty()) {
                root.addView(bodyText("服务器还没有暂存的图片或视频").apply {
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(24) }
                })
            } else {
                val listColumn = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    )
                }
                items.forEachIndexed { index, item ->
                    val row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply {
                            if (index > 0) topMargin = dp(4)
                        }
                    }
                    addCoursewareThumbnail(row, item)
                row.addView(coursewareProgressButton(item).apply {
                        maxLines = 3
                        setSingleLine(false)
                        ellipsize = TextUtils.TruncateAt.END
                        layoutParams = LinearLayout.LayoutParams(
                            0,
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            1f
                        ).apply { marginEnd = dp(4) }
                        setOnClickListener { openStoredCourseware(item, items) }
                    })
                    listColumn.addView(row)
                }
                root.addView(ScrollView(this).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        0,
                        1f
                    ).apply { topMargin = dp(16) }
                    addView(listColumn)
                })
            }

            root.addView(backBtn)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    /**
     * 把 “ACTION_VIEW + http(s) Uri” 归一化为文本分享形式。
     *
     * ExternalFileReceiver 依据 type=="text/plain" + EXTRA_TEXT 判断是否链接；
     * 若直接把 http 链接作为 ACTION_VIEW 的 data 传入，会被当成文件 Uri 用
     * ContentResolver 打开，抛出 “No content provider: https://...”。
     * 这里统一转换，确保链接一定走链接导入流程。
     */
    private fun normalizeLinkIntent(intent: Intent): Intent {
        if (intent.action != Intent.ACTION_VIEW) return intent
        val data = intent.data ?: return intent
        val scheme = data.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return intent
        return Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, data.toString())
        }
    }

    private data class ClipboardCandidate(val link: ClipboardLink, val key: String)

    private fun readClipboardCandidate(username: String): ClipboardCandidate? {
        // Android 10+ permits clipboard reads only while this window has focus.
        if (!hasWindowFocus()) return null
        return runCatching {
            val clip = (getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager)?.primaryClip ?: return null
            val text = (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).text?.toString() }.joinToString("\n").trim()
            val link = ClipboardLink.parse(text) ?: return null
            val fingerprint = "$username\n" + clip.description.timestamp + "\n" + text
            val key = java.security.MessageDigest.getInstance("SHA-256").digest(fingerprint.toByteArray())
                .joinToString("") { "%02x".format(it) }
            ClipboardCandidate(link, key)
        }.getOrNull()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) window.decorView.post {
            if (!hasWindowFocus()) return@post
            // Dialogs and the notification shade must restore the recording window too.
            applyImmersiveFullscreen(shouldUseImmersiveFullscreen())
            checkClipboardLink()
        }
    }

    private fun handleClipboardLink() = checkClipboardLink(manual = true)

    private fun checkClipboardLink(manual: Boolean = clipboardManualRequested) {
        if (!appInForeground || isFinishing || isDestroyed || !hasWindowFocus() || networkGateShowing ||
            currentScreen == Screen.Auth || clipboardCheckRunning || clipboardDialog != null) return
        if (!manual && currentScreen !in listOf(Screen.Connect, Screen.Menu)) return
        val token = authToken ?: return
        val username = authUsername ?: return
        clipboardManualRequested = false
        val candidate = readClipboardCandidate(username)
        if (candidate == null) { if (manual) toast("剪贴板中没有可用的链接"); return }
        if (!manual && clipboardPromptPrefs.getString("handled", null) == candidate.key) return
        if (ExternalFileReceiver.containsLink(candidate.link.url, username)) {
            clipboardPromptPrefs.edit().putString("handled", candidate.key).apply()
            if (manual) toast("链接已在待上传队列中")
            return
        }
        val generation = authGeneration
        clipboardCheckRunning = true
        Thread {
            val result = runCatching { CoursewareApi.linkExists(candidate.link.url, token, authHttpClient) }
            runOnUiThread {
                clipboardCheckRunning = false
                if (isDestroyed || isFinishing || !appInForeground || !hasWindowFocus() ||
                    generation != authGeneration || token != authToken || currentScreen == Screen.Auth ||
                    (!manual && currentScreen !in listOf(Screen.Connect, Screen.Menu))) return@runOnUiThread
                if (readClipboardCandidate(username)?.key != candidate.key) { checkClipboardLink(manual); return@runOnUiThread }
                result.onSuccess { exists ->
                    if (exists || ExternalFileReceiver.containsLink(candidate.link.url, username)) {
                        clipboardPromptPrefs.edit().putString("handled", candidate.key).apply()
                        if (manual) toast("该链接已保存，无需重复上传")
                    } else showClipboardUploadDialog(candidate, token, username, generation)
                }.onFailure { error ->
                    if (error is CoursewareApi.AuthenticationRequired) onAuthenticationExpired(error.token)
                    else if (manual) toast(error.message ?: "链接检查失败，请稍后重试")
                    // Do not treat network failures as 'not saved' or consume the clipboard.
                }
            }
        }.start()
    }

    private fun showClipboardUploadDialog(candidate: ClipboardCandidate, token: String, username: String, generation: Int) {
        val input = EditText(this).apply {
            hint = "请输入链接显示名称"
            inputType = InputType.TYPE_CLASS_TEXT
            setSingleLine(true)
            filters = arrayOf(InputFilter.LengthFilter(50))
            setPadding(dp(20), dp(12), dp(20), dp(12))
            setText(candidate.link.title)
            setSelection(text.length)
            contentDescription = "链接显示名称"
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("保存剪贴板链接")
            .setMessage("是否上传到当前账号的服务器列表？无需连接教室。\n\n" + candidate.link.url)
            .setView(input)
            .setNegativeButton("暂不上传") { _, _ ->
                clipboardPromptPrefs.edit().putString("handled", candidate.key).apply()
            }
            .setPositiveButton("上传到服务器", null)
            .create()
        clipboardDialog = dialog
        dialog.setOnCancelListener { clipboardPromptPrefs.edit().putString("handled", candidate.key).apply() }
        dialog.setOnDismissListener { if (clipboardDialog === dialog) clipboardDialog = null }
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (generation != authGeneration || token != authToken || username != authUsername) {
                    dialog.dismiss(); toast("账号已切换，请重新导入"); return@setOnClickListener
                }
                val name = input.text.toString().trim()
                if (name.isEmpty()) { input.error = "名称不能为空"; input.requestFocus(); return@setOnClickListener }
                runCatching { ExternalFileReceiver.enqueueLink(this, candidate.link.url, name, username) }
                    .onSuccess {
                        clipboardPromptPrefs.edit().putString("handled", candidate.key).apply()
                        dialog.dismiss()
                        triggerPendingUploadIfReady()
                        toast("链接已加入上传队列，可在用户管理的课件管理中查看")
                    }.onFailure { input.error = "保存失败，请重试" }
            }
        }
        dialog.show()
    }

    private fun loadServerCoursewareList() {
        if (!roomJoined) {
            if (reconnectSignalingForCurrentRoom()) {
                toast("正在重新连接教室端，请稍候")
            }
            return
        }
        showCoursewareListLoadingScreen()
        Thread {
            runCatching {
                fetchServerCoursewareListBlocking(if (studentSelectionConfirmed) selectedTeachingClassId else "")
            }.onSuccess { items ->
                runOnUiThread {
                    showServerCoursewareList(items)
                }
            }.onFailure { error ->
                runOnUiThread {
                    toast(error.message ?: "服务器课件列表加载失败")
                    showCoursewareSourceScreen()
                }
            }
        }.start()
    }

    // ---------------------------------------------------------------- 录制微课

    /**
     * 录制微课：功能菜单进入 → 选课件（列表首位固定是"白板"）→ 全屏边讲边写。
     *
     * 成片不是录屏：画面由「课件位图 + 笔迹层」按固定帧率重画后交给系统编码器，
     * 麦克风单独采集，两路在 MicroLessonRecorder 里合成 MP4。所以录制时被工具栏、
     * 通知栏遮挡都不影响成片，也不受系统录屏权限限制。
     */
    private var microLessonSession: MicroLessonSession? = null
    private var microLessonRecorder: MicroLessonRecorder? = null
    private var microLessonStage: ZoomableImageView? = null
    private var microLessonInfiniteBoard: BoardInkView? = null
    private var microLessonWhiteboardActive = false
    private val recordingGestureGuard = RecordingGestureGuard()
    private val microLessonImagePicker = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        val board = microLessonInfiniteBoard ?: return@registerForActivityResult
        Thread {
            for (uri in uris) {
                val bitmap = runCatching { decodeBitmapFromUri(uri) }.getOrNull()
                runOnUiThread {
                    if (board !== microLessonInfiniteBoard || !microLessonWhiteboardActive) bitmap?.recycle()
                    else if (bitmap != null) { board.insertPicture(bitmap); microLessonRefresh?.invoke() }
                    else toast("图片无法打开")
                }
            }
        }.start()
    }
    private var microLessonRefresh: (() -> Unit)? = null
    private var microLessonShowPage: (() -> Unit)? = null
    private var microLessonPageLoading = 0
    private var microLessonPageError: String? = null
    /** 录制取景范围（内容显示矩形，控件像素坐标） */
    private var microLessonFrameRect: android.graphics.RectF? = null
    private var microLessonListItems: List<StoredCoursewareItem> = emptyList()
    private var microLessonListMessage = ""
    private var microLessonSaving = false
    private var microLessonPendingStart = false
    /** 本次文件选择是"录制微课列表里上传课件"，回调时要走上传后直接开录的路径 */
    private var microLessonUploadPending = false
    private val microLessonHandler = Handler(Looper.getMainLooper())

    private val microLessonAudioLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            if (microLessonPendingStart) {
                microLessonPendingStart = false
                beginMicroLessonRecording()
            }
        } else {
            microLessonPendingStart = false
            toast("需要麦克风权限才能录制微课")
        }
    }

    private val microLessonTicker = object : Runnable {
        override fun run() {
            val refresh = microLessonRefresh
            if (refresh == null || currentScreen != Screen.Recording ||
                coursewareSubScreen != CoursewareSubScreen.MicroLesson
            ) {
                return
            }
            refresh()
            microLessonHandler.postDelayed(this, 500)
        }
    }

    /**
     * 打开录制微课：入口在主页「用户管理」，不需要连接课堂。
     * 录完（或退出）回到连接页，不打断老师在大屏前的操作。
     */
    private fun openMicroLesson() {
        showMicroLessonList(emptyList(), "正在加载服务器课件…")
        Thread {
            runCatching {
                fetchServerCoursewareListBlocking(if (studentSelectionConfirmed) selectedTeachingClassId else "")
            }.onSuccess { items ->
                runOnUiThread {
                    if (currentScreen != Screen.Recording ||
                        coursewareSubScreen != CoursewareSubScreen.MicroLessonList
                    ) return@runOnUiThread
                    showMicroLessonList(items, "")
                }
            }.onFailure { error ->
                runOnUiThread {
                    if (currentScreen != Screen.Recording ||
                        coursewareSubScreen != CoursewareSubScreen.MicroLessonList
                    ) return@runOnUiThread
                    // 没连课堂/服务器不可达时依然能用白板和已存微课，不把老师堵在这里
                    showMicroLessonList(
                        emptyList(),
                        error.message ?: "服务器课件加载失败，可直接用白板录制"
                    )
                }
            }
        }.start()
    }

    /** 离开录制微课：回到连接页（入口本来就在主页） */
    private fun leaveMicroLesson() {
        closeMicroLessonSession()
        showConnectScreen()
    }

    /** 课件列表：白板固定排第一，后面列可录制的 PDF 课件与图片（视频/网页/链接没有"页"的概念） */
    private fun showMicroLessonList(items: List<StoredCoursewareItem>, message: String) {
        currentScreen = Screen.Recording
        coursewareSubScreen = CoursewareSubScreen.MicroLessonList
        microLessonListItems = items
        microLessonListMessage = message
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val recordable = items.filter { isMicroLessonRecordable(it) }

        val listColumn = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        listColumn.addView(
            microLessonListRow(null, "白板", "空白背景，没有课件时也能边写边讲") {
                startMicroLesson(null)
            }
        )
        if (recordable.isEmpty()) {
            listColumn.addView(bodyText("还没有课件，可以点“上传课件”把题目或学生发来的图片传上来。").apply {
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(12) }
            })
        } else {
            recordable.forEach { item ->
                listColumn.addView(
                    microLessonListRow(item, item.title, microLessonSubtitle(item)) {
                        startMicroLesson(item)
                    }
                )
            }
        }
        val listScroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            addView(listColumn)
        }
        val uploadButton = primaryButton("上传课件").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(52)
            ).apply { topMargin = dp(12) }
            setOnClickListener { launchMicroLessonUpload() }
        }
        val savedListButton = secondaryButton("已存微课").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(52)
            ).apply { topMargin = dp(8) }
            setOnClickListener { showSavedMicroLessonList() }
        }
        val backButton = secondaryButton("返回").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(52)
            ).apply { topMargin = dp(8) }
            setOnClickListener { leaveMicroLesson() }
        }
        val hint = bodyText(
            message.ifBlank { "选一个课件开始录制；没有课件时选“白板”，全屏空白背景可以直接写。笔迹会随麦克风声音一起录进视频。" }
        ).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }

        if (isLandscape) {
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(20)
                }
            }
            leftPanel.addView(titleText("录制微课", 22f))
            leftPanel.addView(hint)
            leftPanel.addView(uploadButton)
            leftPanel.addView(savedListButton)
            leftPanel.addView(backButton)
            leftPanel.addView(versionLabel())
            val rightPanel = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            }
            rightPanel.addView(listScroll)
            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            val root = baseColumn().apply {
                setPadding(dp(20), dp(24), dp(20), dp(20))
            }
            root.addView(titleText("录制微课", 24f))
            root.addView(hint)
            root.addView(listScroll)
            root.addView(uploadButton)
            root.addView(savedListButton)
            root.addView(backButton)
            showScreenView(root)
        }
    }

    private fun isMicroLessonRecordable(item: StoredCoursewareItem): Boolean {
        if (item.kind == "html" || item.linkUrl.isNotBlank()) return false
        return mediaKindOf(item.url) in listOf(CastMediaKind.Pdf, CastMediaKind.Image)
    }

    // ---- 已存微课：列表 / 播放 / 删除 / 转发 ----

    private fun showSavedMicroLessonList() {
        currentScreen = Screen.Recording
        coursewareSubScreen = CoursewareSubScreen.MicroLessonSaved
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val items = MicroLessonStore.load(this)

        val listColumn = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        if (items.isEmpty()) {
            listColumn.addView(bodyText("还没有保存过微课。录完点“完成 → 保存”就会出现在这里。").apply {
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(16) }
            })
        } else {
            items.forEach { item -> listColumn.addView(savedMicroLessonRow(item)) }
        }
        val listScroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            addView(listColumn)
        }
        val backButton = secondaryButton("返回").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(52)
            ).apply { topMargin = dp(8) }
            setOnClickListener { showMicroLessonList(microLessonListItems, microLessonListMessage) }
        }
        val hint = bodyText(
            if (items.isEmpty()) "已存的微课会一直留在这里，直到你手动删除。" else "点标题播放，可删除或转发给其他人。"
        ).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }

        if (isLandscape) {
            val root = landscapeRoot().apply { setPadding(dp(24), dp(16), dp(24), dp(16)) }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(20)
                }
            }
            leftPanel.addView(titleText("已存微课", 22f))
            leftPanel.addView(hint)
            leftPanel.addView(backButton)
            leftPanel.addView(versionLabel())
            val rightPanel = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            }
            rightPanel.addView(listScroll)
            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            val root = baseColumn().apply { setPadding(dp(20), dp(24), dp(20), dp(20)) }
            root.addView(titleText("已存微课", 24f))
            root.addView(hint)
            root.addView(listScroll)
            root.addView(backButton)
            showScreenView(root)
        }
    }

    private fun savedMicroLessonRow(item: SavedMicroLesson): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        // 标题里已经带了时间，这里只补大小和时长，避免同一行日期出现两次
        val meta = "${formatCoursewareSize(item.sizeBytes)} · ${formatMicroLessonTime(item.durationMs)}"
        row.addView(MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
            isAllCaps = false
            text = "${item.title}\n$meta"
            textSize = 14f
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            textAlignment = View.TEXT_ALIGNMENT_GRAVITY
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            cornerRadius = dp(8)
            insetTop = 0
            insetBottom = 0
            setPadding(dp(10), dp(4), dp(10), dp(4))
            layoutParams = LinearLayout.LayoutParams(0, dp(64), 1f)
            setOnClickListener { playSavedMicroLesson(item) }
        })
        row.addView(annotationToolButton("转发").apply {
            layoutParams = LinearLayout.LayoutParams(dp(60), dp(52)).apply { marginStart = dp(6) }
            setOnClickListener { shareSavedMicroLesson(item) }
        })
        row.addView(deleteButton("删除").apply {
            layoutParams = LinearLayout.LayoutParams(dp(52), dp(52)).apply { marginStart = dp(6) }
            setOnClickListener { confirmDeleteSavedMicroLesson(item) }
        })
        return row
    }

    private fun playSavedMicroLesson(item: SavedMicroLesson) {
        val file = MicroLessonStore.videoFile(this, item)
        if (!file.exists()) {
            toast("这段微课的录像文件已经不在了")
            return
        }
        // 旧版本在部分设备上录出过"只有声音"的废片：先看文件里到底有没有视频轨，
        // 有的话再播；没有就如实说明，别让老师对着黑屏等
        if (!microLessonFileHasPicture(file)) {
            AlertDialog.Builder(this)
                .setTitle("这段微课没有画面")
                .setMessage(
                    "文件里只有声音、没有视频画面，通常是用旧版本在部分设备上录出来的。删掉重新录一段就好。"
                )
                .setPositiveButton("关闭", null)
                .setNeutralButton("删除这段") { _, _ ->
                    MicroLessonStore.remove(this, item)
                    showSavedMicroLessonList()
                }
                .show()
            return
        }
        val dialog = android.app.Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
        }
        // 用 TextureView 而不是 VideoView：SurfaceView 在某些平板/对话框窗口里
        // 只出声音不出画面（解码器已挂上但不显示），TextureView 走普通视图合成，稳定得多。
        val texture = android.view.TextureView(this).apply {
            // TextureView 不支持背景 drawable，底色由外层黑色容器给
            isOpaque = true
        }
        root.addView(texture, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(10), dp(16), dp(16))
        }
        bar.addView(bodyText(item.title).apply {
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        bar.addView(primaryButton("分享").apply {
            layoutParams = LinearLayout.LayoutParams(dp(84), dp(46)).apply { marginEnd = dp(8) }
            setOnClickListener { shareSavedMicroLesson(item) }
        })
        bar.addView(secondaryButton("关闭").apply {
            layoutParams = LinearLayout.LayoutParams(dp(84), dp(46))
            setOnClickListener { dialog.dismiss() }
        })
        root.addView(bar)
        // 底部手势条/任务栏可能盖在按钮上：把导航栏的高度加进按钮栏的下内边距
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val nav = insets.getInsetsIgnoringVisibility(
                WindowInsetsCompat.Type.navigationBars()
            ).bottom
            bar.setPadding(dp(16), dp(10), dp(16), dp(16) + nav)
            insets
        }
        dialog.setContentView(root)

        val player = android.media.MediaPlayer()
        var videoWidth = 0
        var videoHeight = 0
        fun applyAspect() {
            if (videoWidth <= 0 || videoHeight <= 0) return
            val viewWidth = texture.width.toFloat()
            val viewHeight = texture.height.toFloat()
            if (viewWidth <= 0f || viewHeight <= 0f) return
            val viewRatio = viewWidth / viewHeight
            val videoRatio = videoWidth.toFloat() / videoHeight.toFloat()
            var scaleX = 1f
            var scaleY = 1f
            if (videoRatio > viewRatio) scaleY = viewRatio / videoRatio else scaleX = videoRatio / viewRatio
            val matrix = android.graphics.Matrix()
            matrix.setScale(scaleX, scaleY, viewWidth / 2f, viewHeight / 2f)
            texture.setTransform(matrix)
        }
        texture.surfaceTextureListener = object : android.view.TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(st: android.graphics.SurfaceTexture, width: Int, height: Int) {
                runCatching {
                    player.setSurface(android.view.Surface(st))
                    player.prepareAsync()
                }.onFailure {
                    android.util.Log.w("MicroLesson", "prepare failed: ${it.message}")
                }
            }

            override fun onSurfaceTextureSizeChanged(st: android.graphics.SurfaceTexture, width: Int, height: Int) {
                applyAspect()
            }

            override fun onSurfaceTextureDestroyed(st: android.graphics.SurfaceTexture): Boolean {
                runCatching { player.release() }
                return true
            }

            override fun onSurfaceTextureUpdated(st: android.graphics.SurfaceTexture) = Unit
        }
        runCatching {
            player.setDataSource(file.absolutePath)
            player.setOnPreparedListener {
                it.isLooping = false
                it.start()
            }
            player.setOnVideoSizeChangedListener { _, width, height ->
                videoWidth = width
                videoHeight = height
                android.util.Log.i("MicroLesson", "playback video size ${width}x$height")
                applyAspect()
            }
            player.setOnErrorListener { _, what, extra ->
                android.util.Log.w("MicroLesson", "micro lesson play error what=$what extra=$extra")
                runCatching { dialog.dismiss() }
                AlertDialog.Builder(this)
                    .setTitle("这台设备解不了这段视频")
                    .setMessage("可以换个播放器打开，或者把微课转发出去用别的应用看。")
                    .setPositiveButton("用其他应用打开") { _, _ -> openSavedMicroLessonExternally(item) }
                    .setNegativeButton("关闭", null)
                    .show()
                true
            }
        }.onFailure { toast("视频打不开：${it.message ?: "未知错误"}") }
        dialog.setOnDismissListener { runCatching { player.release() } }
        dialog.show()
    }

    /** 文件里有没有能显示的画面（视频轨 + 有效宽高） */
    private fun microLessonFileHasPicture(file: File): Boolean = runCatching {
        val retriever = android.media.MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.absolutePath)
            val hasVideo = retriever.extractMetadata(
                android.media.MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO
            ) == "yes"
            val width = retriever.extractMetadata(
                android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH
            )?.toIntOrNull() ?: 0
            hasVideo && width > 0
        } finally {
            runCatching { retriever.release() }
        }
    }.getOrDefault(true)

    /** 交给系统播放器（相册 / 视频 / 第三方播放器）打开 */
    private fun openSavedMicroLessonExternally(item: SavedMicroLesson) {
        val uri = MicroLessonStore.shareUri(this, item)
        if (uri == null) {
            toast("视频文件已经不在了")
            return
        }
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "video/mp4")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
        }.onFailure { toast("没有可用的播放器") }
    }

    private fun confirmDeleteSavedMicroLesson(item: SavedMicroLesson) {
        AlertDialog.Builder(this)
            .setTitle("删除微课")
            .setMessage("删除《${item.title}》？删除后不能恢复。")
            .setPositiveButton("删除") { _, _ ->
                MicroLessonStore.remove(this, item)
                toast("已删除")
                showSavedMicroLessonList()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    /** 列表里上传课件：传完直接刷新列表并打开它，图片还能接着用上一页/下一页翻同组图片 */
    private fun launchMicroLessonUpload() {
        if (authToken == null) {
            toast("请先登录后再上传")
            return
        }
        microLessonUploadPending = true
        coursewarePickerLauncher.launch("*/*")
    }

    private fun uploadMicroLessonCourseware(uri: Uri) {
        val fileName = displayNameForUri(uri)
        showMicroLessonList(microLessonListItems, "正在上传课件：$fileName …")
        Thread {
            runCatching { uploadCoursewareBlocking(uri, fileName, reportProgress = false) }
                .onSuccess { result ->
                    runOnUiThread {
                        if (currentScreen != Screen.Recording) return@runOnUiThread
                        toast("课件已上传")
                        openUploadedMicroLesson(result.url)
                    }
                }
                .onFailure { error ->
                    runOnUiThread {
                        if (currentScreen != Screen.Recording) return@runOnUiThread
                        toast(coursewareUploadErrorMessage(error))
                        showMicroLessonList(microLessonListItems, "")
                    }
                }
        }.start()
    }

    private fun openUploadedMicroLesson(uploadedUrl: String) {
        showMicroLessonList(microLessonListItems, "正在刷新课件列表…")
        Thread {
            runCatching {
                fetchServerCoursewareListBlocking(if (studentSelectionConfirmed) selectedTeachingClassId else "")
            }.onSuccess { items ->
                runOnUiThread {
                    if (currentScreen != Screen.Recording) return@runOnUiThread
                    microLessonListItems = items
                    val target = items.firstOrNull { it.url == uploadedUrl }
                    if (target != null) {
                        startMicroLesson(target)
                    } else {
                        showMicroLessonList(items, "课件已上传，可在列表里选择")
                    }
                }
            }.onFailure {
                runOnUiThread {
                    if (currentScreen != Screen.Recording) return@runOnUiThread
                    showMicroLessonList(microLessonListItems, "课件已上传，刷新列表失败，请点“返回菜单”重进")
                }
            }
        }.start()
    }

    /** 图片模式翻页后标题要跟着换，白板/课件用同一份标题 */
    private fun microLessonDisplayTitle(session: MicroLessonSession): String {
        if (!session.isImage) return session.title
        val images = microLessonListItems.filter { mediaKindOf(it.url) == CastMediaKind.Image }
        return images.getOrNull(session.page - 1)?.title ?: session.title
    }

    private fun microLessonSubtitle(item: StoredCoursewareItem): String = when {        mediaKindOf(item.url) == CastMediaKind.Image -> "图片"
        item.savedPageCount > 0 -> "课件 · ${item.savedPageCount} 页"
        else -> "课件"
    }

    private fun microLessonListRow(
        item: StoredCoursewareItem?,
        title: String,
        subtitle: String,
        onClick: () -> Unit
    ): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        val thumbnail: View = if (item == null) {
            coursewareThumbnailPlaceholder("白板", 0xfff1f5f9.toInt()).apply {
                setTextColor(0xff0f172a.toInt())
                contentDescription = "白板缩略图"
            }
        } else {
            val absolute = absoluteCoursewareUrl(item.url)
            if (absolute != null) {
                // 只有 PDF 才按"第几页"取缩略图；图片直接拿整张，否则会去找不存在的 PDF 页
                val thumbnailPage = if (mediaKindOf(item.url) == CastMediaKind.Pdf) {
                    item.lastPage.coerceAtLeast(1)
                } else {
                    null
                }
                CoursewareThumbnail(this, absolute, dp(240), thumbnailPage, false).apply {
                    contentDescription = "预览：$title"
                    layoutParams = LinearLayout.LayoutParams(dp(96), dp(72)).apply { marginEnd = dp(8) }
                }
            } else {
                coursewareThumbnailPlaceholder("PDF", 0xffc62828.toInt())
            }
        }
        row.addView(thumbnail)
        row.addView(
            MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
                isAllCaps = false
                text = "$title\n$subtitle"
                textSize = 14f
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                textAlignment = View.TEXT_ALIGNMENT_GRAVITY
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
                cornerRadius = dp(8)
                insetTop = 0
                insetBottom = 0
                setPadding(dp(10), dp(4), dp(10), dp(4))
                layoutParams = LinearLayout.LayoutParams(0, dp(72), 1f)
                setOnClickListener { onClick() }
            }
        )
        return row
    }

    private fun startMicroLesson(item: StoredCoursewareItem?) {
        closeMicroLessonSession()
        microLessonSession = when {
            item == null -> MicroLessonSession("白板", "", MicroLessonSession.KIND_WHITEBOARD)
            mediaKindOf(item.url) == CastMediaKind.Image -> {
                // 图片模式：把服务器里的图片按列表顺序串成"页"，上一页/下一页就是在图片之间切换
                val images = microLessonListItems.filter { mediaKindOf(it.url) == CastMediaKind.Image }
                val urls = images.mapNotNull { absoluteCoursewareUrl(it.url) }
                val index = images.indexOfFirst { it.url == item.url }.coerceAtLeast(0)
                MicroLessonSession(
                    item.title,
                    item.url,
                    MicroLessonSession.KIND_IMAGE,
                    urls
                ).apply {
                    pageCount = urls.size.coerceAtLeast(1)
                    page = (index + 1).coerceIn(1, pageCount)
                }
            }
            else -> MicroLessonSession(item.title, item.url, MicroLessonSession.KIND_PDF)
        }
        showMicroLessonScreen()
    }

    private fun microLessonPdfCacheKey(url: String): String {
        val raw = url.substringBefore('?').substringAfterLast('/').substringBeforeLast('.')
        return raw.filter { it.isLetterOrDigit() || it == '_' || it == '-' }
            .ifBlank { "micro${url.hashCode().toString().replace('-', 'n')}" }
    }

    /** 后台：打开课件/图片并准备某一页（1 基）。同一时刻只跑一页，避免来回翻页把内存打满 */
    private fun loadMicroLessonPage(session: MicroLessonSession, page: Int) {
        if (microLessonPageLoading == page) return
        microLessonPageLoading = page
        microLessonPageError = null
        Thread {
            var bitmap: Bitmap? = null
            var pageCount = session.pageCount
            try {
                if (session.isImage) {
                    val url = session.imageUrls.getOrNull(page - 1)
                        ?: throw IllegalStateException("图片不存在")
                    bitmap = decodeBitmapFromUrl(url)
                        ?: throw IllegalStateException("图片加载失败，请检查校园网络")
                    pageCount = session.imageUrls.size.coerceAtLeast(1)
                } else {
                    val absolute = absoluteCoursewareUrl(session.url)
                        ?: throw IllegalStateException("课件地址无效")
                    val pdf = session.pdf ?: CoursewarePdfRenderer(this, CoursewareApi.client)
                        .openBlocking(absolute, microLessonPdfCacheKey(session.url))
                        .also { session.pdf = it }
                    pageCount = pdf.pageCount.coerceAtLeast(1)
                    bitmap = pdf.renderPage((page - 1).coerceIn(0, pageCount - 1), 1600)
                }
            } catch (error: Throwable) {
                microLessonPageError = error.message ?: "课件打开失败"
            }
            runOnUiThread {
                if (microLessonPageLoading == page) microLessonPageLoading = 0
                if (microLessonSession !== session) {
                    bitmap?.recycle()
                    return@runOnUiThread
                }
                session.pageCount = pageCount
                if (bitmap == null) {
                    toast(microLessonPageError ?: "课件打开失败")
                    microLessonRefresh?.invoke()
                    return@runOnUiThread
                }
                session.page = session.page.coerceIn(1, session.pageCount)
                session.rememberPage(page, bitmap)
                microLessonShowPage?.invoke()
                microLessonRefresh?.invoke()
            }
        }.start()
    }

    private fun showMicroLessonScreen() {
        val session = microLessonSession ?: return
        currentScreen = Screen.Recording
        coursewareSubScreen = CoursewareSubScreen.MicroLesson
        // 录制中画面比例必须稳定：进入微课时锁定当前方向，退出时恢复用户设置
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LOCKED

        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val sideRail = isLandscape && resources.configuration.smallestScreenWidthDp < 600
        // 够宽的横屏（平板 / 大屏平板）把工具栏压成两排，画板能多出约一排的高度
        val wideLandscape = isLandscape && !sideRail &&
            resources.configuration.screenWidthDp >= 720
        val whiteboard = session.isWhiteboard
        val stageColor = if (whiteboard) Color.WHITE else Color.BLACK

        val root = LinearLayout(this).apply {
            orientation = if (sideRail) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
        }
        val stageHost = FrameLayout(this).apply {
            setBackgroundColor(stageColor)
            layoutParams = if (sideRail) {
                LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            } else {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            }
        }
        val zoomable = ZoomableImageView(this).apply {
            mode = ImageCastMode.Pen
            fitMode = ImageFitMode.Contain
            contentDescription = "微课画面"
            stylusHoverPointerEnabled = true
            penColorHex = imageCastPenColor
            penEraser = imageCastPenEraser
            setBackgroundColor(stageColor)
        }
        stageHost.addView(
            zoomable,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        val hint = TextView(this).apply {
            text = "正在打开课件…"
            textSize = 15f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        }
        stageHost.addView(hint)
        microLessonStage = zoomable
        val infinite = microLessonInfiniteBoard ?: BoardInkView(this).apply {
            localDocument = true; syncReady = true; light = true
            penColor = Color.parseColor(imageCastPenColor)
            stylusOnly = StylusOnlyInput.enabled
        }.also { microLessonInfiniteBoard = it; microLessonWhiteboardActive = whiteboard }
        (infinite.parent as? ViewGroup)?.removeView(infinite)
        stageHost.addView(infinite, FrameLayout.LayoutParams(-1, -1))
        infinite.visibility = if (microLessonWhiteboardActive) View.VISIBLE else View.GONE
        infinite.onStrokeCountChanged = { microLessonRefresh?.invoke() }

        val timerText = TextView(this).apply {
            text = "00:00"
            textSize = 15f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(dp(58), ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        val statusLabel = TextView(this).apply {
            text = "未开始"
            textSize = 12f
            setTextColor(Color.argb(200, 255, 255, 255))
            gravity = Gravity.CENTER_VERTICAL
        }
        val backButton = compactButton(secondaryButton("返回"), 12f).apply {
            layoutParams = LinearLayout.LayoutParams(dp(64), dp(36))
            setOnClickListener { confirmExitMicroLesson() }
        }
        val titleView = TextView(this).apply {
            text = session.title
            textSize = 15f
            setSingleLine(true)
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        // ---- 工具按钮 ----
        var recordButton: MaterialButton? = null
        var restartButton: MaterialButton? = null
        var finishButton: MaterialButton? = null
        var undoButton: MaterialButton? = null
        var clearButton: MaterialButton? = null
        var prevButton: MaterialButton? = null
        var nextButton: MaterialButton? = null
        var pageLabel: TextView? = null
        val colorDots = mutableListOf<MaterialButton>()
        val penModeButton = annotationToolButton("画笔").apply {
            configurePenModeClick(this, { zoomable.mode == ImageCastMode.Pen }) {
                if (microLessonWhiteboardActive) {
                    infinite.finish(); infinite.panMode = if (infinite.editImages) false else !infinite.panMode; infinite.editImages = false
                    microLessonRefresh?.invoke()
                    return@configurePenModeClick
                }
                zoomable.mode = if (zoomable.mode == ImageCastMode.Pen) ImageCastMode.Gesture
                else ImageCastMode.Pen
                imageCastPenMode = zoomable.mode == ImageCastMode.Pen
                updateCastModeButton(this, imageCastPenMode)
                microLessonRefresh?.invoke()
            }
        }
        updateCastModeButton(penModeButton, true)
        val penWidthButton = PenWidthButton(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(44), dp(42))
            level = PenSettings.index
            onCycle = {
                PenSettings.cycle()
                level = PenSettings.index
                getSharedPreferences("myclass_ui", MODE_PRIVATE).edit()
                    .putInt("penWidth", PenSettings.index).apply()
                microLessonRefresh?.invoke()
            }
        }
        val eraserButton = annotationToolButton("板擦").apply {
            setOnClickListener {
                if (microLessonWhiteboardActive) {
                    infinite.finish(); infinite.penEraser = !infinite.penEraser; infinite.panMode = false; infinite.editImages = false
                    microLessonRefresh?.invoke(); return@setOnClickListener
                }
                zoomable.mode = ImageCastMode.Pen
                zoomable.penEraser = !zoomable.penEraser
                imageCastPenEraser = zoomable.penEraser
                imageCastPenColor = zoomable.penColorHex
                microLessonRefresh?.invoke()
            }
        }
        // 旋转：学生发来的照片经常是横躺的，按 90° 转正后再讲（每张图各自记住角度）
        val rotateButton = annotationToolButton("旋转").apply {
            visibility = if (session.isImage) View.VISIBLE else View.GONE
            setOnClickListener {
                session.pageRotation[session.page] = zoomable.rotateBy(90)
                refreshMicroLessonFrameRect(zoomable)
                microLessonRefresh?.invoke()
            }
        }
        undoButton = annotationToolButton("撤销").apply {
            setOnClickListener {
                if (microLessonWhiteboardActive) infinite.undo() else zoomable.undoAnnotation()
                microLessonRefresh?.invoke()
            }
        }
        clearButton = annotationToolButton("清空").apply {
            setOnClickListener {
                if (microLessonWhiteboardActive) infinite.clear() else zoomable.clearAnnotations()
                microLessonRefresh?.invoke()
            }
        }
        val colorRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(0, dp(4), 0, dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        // 横屏竖栏只有 214dp，色点收小；竖屏/平板横屏保持原尺寸
        val dotSize = when {
            sideRail -> dp(28)
            isLandscape -> dp(34)
            else -> dp(40)
        }
        val dotMargin = if (sideRail) dp(3) else dp(6)
        AnnotationPalette.COLORS.forEach { colorHex ->
            val dot = MaterialButton(this).apply {
                layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply { marginEnd = dotMargin }
                cornerRadius = dotSize / 2
                insetTop = 0
                insetBottom = 0
                minWidth = 0
                minimumWidth = 0
                minHeight = 0
                minimumHeight = 0
                setPadding(0, 0, 0, 0)
                backgroundTintList = ColorStateList.valueOf(Color.parseColor(colorHex))
                strokeColor = ColorStateList.valueOf(Color.WHITE)
                setOnClickListener {
                    if (microLessonWhiteboardActive) {
                        infinite.finish(); infinite.penColor = Color.parseColor(colorHex); infinite.penEraser = false
                        infinite.panMode = false; infinite.editImages = false
                    }
                    zoomable.mode = ImageCastMode.Pen
                    zoomable.penColorHex = colorHex
                    zoomable.penEraser = false
                    imageCastPenColor = colorHex
                    imageCastPenEraser = false
                    microLessonRefresh?.invoke()
                }
            }
            colorDots.add(dot)
            colorRow.addView(dot)
        }
        zoomable.onStylusShortcut = { action ->
            if (action == 1) undoButton.performClick()
            else {
                val index = AnnotationPalette.COLORS.indexOf(zoomable.penColorHex)
                colorDots[(index + 1) % colorDots.size].performClick()
            }
        }
        infinite.onStylusShortcut = { action ->
            if (action == 1) undoButton.performClick()
            else {
                val index = AnnotationPalette.COLORS.indexOfFirst { Color.parseColor(it) == infinite.penColor }
                colorDots[(index + 1) % colorDots.size].performClick()
            }
        }
        fun showWhiteboard(active: Boolean) {
            if (active && zoomable.visibility != View.VISIBLE) { toast("课件还没有准备好"); return }
            if (active) {
                val bitmap = Bitmap.createBitmap(zoomable.width.coerceAtLeast(1), zoomable.height.coerceAtLeast(1), Bitmap.Config.ARGB_8888)
                zoomable.clearHoverPointer(); zoomable.draw(Canvas(bitmap))
                infinite.insertPicture(bitmap)
            } else infinite.finish()
            microLessonWhiteboardActive = active
            infinite.visibility = if (active) View.VISIBLE else View.GONE
            microLessonRefresh?.invoke()
        }
        val whiteboardButton = annotationToolButton("白板").apply {
            visibility = if (whiteboard) View.GONE else View.VISIBLE
            setOnClickListener { showWhiteboard(!microLessonWhiteboardActive) }
        }
        val insertPictureButton = annotationToolButton("插入图片").apply {
            setOnClickListener { microLessonImagePicker.launch("image/*") }
        }
        val boardToolsButton = annotationToolButton("白板工具").apply {
            setOnClickListener {
                val choices = arrayOf(if (infinite.editImages) "完成图片调整" else "调整图片（拖动 / 双指缩放）", "放大选中图片", "缩小选中图片", "删除选中图片", "画布回到中心")
                AlertDialog.Builder(this@MainActivity).setTitle("白板工具").setItems(choices) { _, which ->
                    infinite.finish()
                    when (which) {
                        0 -> infinite.editImages = !infinite.editImages
                        1 -> infinite.resizePicture(1.2f)
                        2 -> infinite.resizePicture(1f / 1.2f)
                        3 -> infinite.removePicture()
                        4 -> infinite.resetViewport()
                    }
                    microLessonRefresh?.invoke()
                }.show()
            }
        }
        prevButton = compactButton(secondaryButton("上一页"), 13f).apply {
            setOnClickListener { microLessonGoToPage(-1) }
        }
        nextButton = compactButton(secondaryButton("下一页"), 13f).apply {
            setOnClickListener { microLessonGoToPage(1) }
        }
        pageLabel = TextView(this).apply {
            text = "第 1 / 1 ${session.pageUnit}"
            textSize = 13f
            setSingleLine(true)
            gravity = Gravity.CENTER
            setTextColor(Color.argb(210, 255, 255, 255))
            layoutParams = LinearLayout.LayoutParams(dp(96), ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        recordButton = compactButton(primaryButton("开始录制"), 14f).apply {
            setOnClickListener { microLessonToggleRecording() }
        }
        restartButton = compactButton(secondaryButton("重新录制"), 13f).apply {
            setOnClickListener { microLessonRestartRecording() }
        }
        finishButton = compactButton(secondaryButton("完成"), 14f).apply {
            setOnClickListener { microLessonAskFinish() }
        }

        fun toolRow(vararg views: View, height: Int = dp(42)): LinearLayout = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(3) }
            views.forEachIndexed { index, view ->
                view.layoutParams = LinearLayout.LayoutParams(0, height, 1f).apply {
                    if (index > 0) marginStart = dp(4)
                }
                addView(view)
            }
        }

        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(8), dp(6), dp(8), dp(6))
            // 底栏给个深色背景：系统栏显示时多出来的这条会被它吃掉，不会露成黑边
            setBackgroundColor(Color.parseColor("#111827"))
            layoutParams = if (sideRail) {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            } else {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
        }
        if (sideRail) {
            // 横屏竖栏只有 214dp：3 个一行、色点缩小，保证不左右溢出
            toolbar.addView(toolRow(penModeButton, eraserButton, height = dp(36)))
            toolbar.addView(toolRow(penWidthButton, rotateButton, undoButton, clearButton, height = dp(36)))
            toolbar.addView(colorRow)
            toolbar.addView(toolRow(prevButton, nextButton, height = dp(36)))
            val pageRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER
                addView(pageLabel)
            }
            toolbar.addView(pageRow)
            toolbar.addView(toolRow(recordButton, restartButton, height = dp(38)))
            toolbar.addView(toolRow(finishButton, height = dp(38)))
        } else if (wideLandscape) {
            // 平板横屏：压成两排（工具 + 颜色 / 翻页 + 录制），把高度还给画板
            val topRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            }
            val toolsRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER
            }
            listOf(penModeButton, eraserButton, rotateButton, undoButton, clearButton).forEach { view ->
                view.layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f).apply { marginEnd = dp(4) }
                toolsRow.addView(view)
            }
            topRow.addView(toolsRow, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            colorRow.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = dp(10) }
            topRow.addView(colorRow)
            penWidthButton.layoutParams = LinearLayout.LayoutParams(dp(44), dp(40)).apply { marginStart = dp(8) }
            topRow.addView(penWidthButton)
            toolbar.addView(topRow)

            val bottomRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(6) }
            }
            bottomRow.addView(prevButton, LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(4) })
            bottomRow.addView(pageLabel, LinearLayout.LayoutParams(dp(116), dp(44)))
            bottomRow.addView(nextButton, LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(16) })
            bottomRow.addView(recordButton, LinearLayout.LayoutParams(0, dp(44), 1.4f).apply { marginEnd = dp(6) })
            bottomRow.addView(restartButton, LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(6) })
            bottomRow.addView(finishButton, LinearLayout.LayoutParams(0, dp(44), 1f))
            toolbar.addView(bottomRow)
        } else {
            toolbar.addView(toolRow(penModeButton, eraserButton, rotateButton, undoButton, clearButton))
            colorRow.addView(penWidthButton)
            toolbar.addView(colorRow)
            val pageRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(4) }
            }
            pageRow.addView(prevButton, LinearLayout.LayoutParams(0, dp(40), 1f))
            pageRow.addView(pageLabel, LinearLayout.LayoutParams(dp(104), dp(40)))
            pageRow.addView(nextButton, LinearLayout.LayoutParams(0, dp(40), 1f))
            toolbar.addView(pageRow)
            toolbar.addView(toolRow(recordButton, restartButton, finishButton))
        }

        toolbar.addView(toolRow(whiteboardButton, insertPictureButton, boardToolsButton, height = dp(34)))
        val statusRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(statusLabel, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(timerText)
        }

        var headerView: LinearLayout? = null
        var railColumnView: LinearLayout? = null
        if (sideRail) {
            root.addView(stageHost)
            val rail = ScrollView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(214), ViewGroup.LayoutParams.MATCH_PARENT)
                setBackgroundColor(Color.parseColor("#111827"))
            }
            val railColumn = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(8), dp(8), dp(8), dp(12))
            }
            railColumnView = railColumn
            railColumn.addView(backButton)
            titleView.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
            titleView.gravity = Gravity.START
            railColumn.addView(titleView)
            railColumn.addView(statusRow)
            railColumn.addView(toolbar)
            rail.addView(railColumn)
            root.addView(rail)
        } else {
            val header = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), dp(6), dp(10), dp(6))
                setBackgroundColor(Color.parseColor("#111827"))
            }
            headerView = header
            header.addView(backButton)
            header.addView(titleView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(10)
                marginEnd = dp(10)
            })
            header.addView(statusRow)
            root.addView(header)
            root.addView(stageHost)
            root.addView(toolbar)
        }

        // ---- 页面 / 白板 ----
        var appliedPage = 0

        fun applyPage() {
            val page = session.page
            val bitmap = session.pageBitmaps[page]
            if (bitmap == null) {
                hint.visibility = View.VISIBLE
                hint.text = if (session.isImage) "正在打开第 $page 张图片…"
                else "正在打开第 $page 页…"
                zoomable.visibility = View.INVISIBLE
                loadMicroLessonPage(session, page)
            } else {
                hint.visibility = View.GONE
                zoomable.visibility = View.VISIBLE
                zoomable.setImage(bitmap)
                zoomable.clearedHistory = session.pageClearHistory.getOrPut(page) { mutableListOf() }
                zoomable.replaceStrokes(session.pageStrokes[page].orEmpty())
                // 每张图片各自的旋转角度：翻回上一张时还是它转正后的样子
                val desired = session.pageRotation[page] ?: 0
                val delta = ((desired - zoomable.rotationDegrees) % 360 + 360) % 360
                if (delta != 0) zoomable.rotateBy(delta)
                refreshMicroLessonFrameRect(zoomable)
            }
        }
        microLessonShowPage = { applyPage() }
        fun ensureStageContent() {
            if (zoomable.width <= 0 || zoomable.height <= 0) return
            if (whiteboard) { hint.visibility = View.GONE; return }
            if (appliedPage == session.page) return
            appliedPage = session.page
            applyPage()
        }
        zoomable.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> ensureStageContent() }
        zoomable.onAnnotationCountChanged = { microLessonRefresh?.invoke() }
        bindMicroLessonFrameSource(zoomable, whiteboard)
        refreshMicroLessonFrameRect(zoomable)

        fun refreshControls() {
            val recorder = microLessonRecorder
            val recording = recorder?.isRecording == true
            val paused = recorder?.isPaused == true
            val active = recording || paused
            // 图片模式下翻页等于换图片，标题跟着当前这张走
            titleView.text = microLessonDisplayTitle(session)
            timerText.text = formatMicroLessonTime(recorder?.durationMs ?: 0L)
            recordButton?.text = when {
                recording -> "暂停录制"
                paused -> "继续录制"
                else -> "开始录制"
            }
            recordButton?.isEnabled = !microLessonSaving
            restartButton?.isEnabled = active && !microLessonSaving
            finishButton?.isEnabled = active && !microLessonSaving
            statusLabel.text = when {
                microLessonSaving -> "正在保存…"
                recording -> "● 录制中"
                paused -> "已暂停"
                else -> "未开始"
            }
            statusLabel.setTextColor(
                if (recording) Color.parseColor("#F87171") else Color.argb(200, 255, 255, 255)
            )
            val boardActive = microLessonWhiteboardActive
            infinite.penWidthPx = PenSettings.width * resources.displayMetrics.density
            whiteboardButton.text = if (boardActive) "返回课件" else "白板"
            insertPictureButton.visibility = if (boardActive) View.VISIBLE else View.GONE
            boardToolsButton.visibility = if (boardActive) View.VISIBLE else View.GONE
            rotateButton.visibility = if (!boardActive && session.isImage) View.VISIBLE else View.GONE
            prevButton?.visibility = if (boardActive) View.GONE else View.VISIBLE
            nextButton?.visibility = if (boardActive) View.GONE else View.VISIBLE
            pageLabel?.visibility = if (boardActive) View.GONE else View.VISIBLE
            if (boardActive) titleView.text = if (infinite.editImages) "白板 · 调整图片" else "白板"
            undoButton?.isEnabled = if (boardActive) infinite.strokeCount > 0 else zoomable.canUndoAnnotation
            clearButton?.isEnabled = if (boardActive) infinite.strokeCount > 0 else zoomable.annotationCount > 0
            undoButton?.alpha = if (undoButton?.isEnabled == true) 1f else 0.4f
            clearButton?.alpha = if (clearButton?.isEnabled == true) 1f else 0.4f
            prevButton?.isEnabled = session.page > 1
            nextButton?.isEnabled = session.page < session.pageCount
            prevButton?.alpha = if (session.page > 1) 1f else 0.4f
            nextButton?.alpha = if (session.page < session.pageCount) 1f else 0.4f
            pageLabel?.text = "第 ${session.page} / ${session.pageCount} ${session.pageUnit}"
            eraserButton.backgroundTintList = ColorStateList.valueOf(
                if (if (boardActive) infinite.penEraser else zoomable.penEraser) Color.argb(0.22f, 1f, 1f, 1f) else Color.TRANSPARENT
            )
            colorDots.forEach { dot ->
                val selected = !(if (boardActive) infinite.penEraser else zoomable.penEraser) &&
                    dot.backgroundTintList?.defaultColor == (if (boardActive) infinite.penColor else Color.parseColor(zoomable.penColorHex))
                dot.strokeWidth = if (selected) dp(2) else dp(1)
                dot.strokeColor = ColorStateList.valueOf(
                    if (selected) Color.parseColor("#4DA6FF") else Color.argb(0.6f, 1f, 1f, 1f)
                )
            }
            penWidthButton.level = PenSettings.index
            updateCastModeButton(penModeButton, if (boardActive) !infinite.panMode && !infinite.editImages else zoomable.mode == ImageCastMode.Pen)
            recordingGestureGuard.setTarget(
                if (boardActive) {
                    if (!infinite.panMode && !infinite.editImages) infinite else null
                } else if (zoomable.mode == ImageCastMode.Pen) zoomable else null
            )
        }
        microLessonRefresh = { refreshControls() }
        refreshControls()
        microLessonHandler.removeCallbacks(microLessonTicker)
        microLessonHandler.postDelayed(microLessonTicker, 500)

        showScreenView(root)
        // 沉浸式：内容会顶到状态栏/手势条，按 Android 15 的要求一并收系统栏
        applyMicroLessonInsets(root, headerView, railColumnView, toolbar)
        root.requestApplyInsets()
        refreshControls()
        zoomable.post { ensureStageContent() }
    }

    /**
     * 录制页的边距处理。
     *
     * 只避让固定的刘海/挖孔。临时系统栏覆盖在录课页上方，不参与布局，
     * 避免关闭弹窗、收起下拉栏或首次触摸隐藏系统栏时，画布和按钮位置跳动。
     */
    private fun applyMicroLessonInsets(
        root: View,
        header: View?,
        rail: View?,
        toolbar: View
    ) {
        val headerTop = dp(6)
        val headerSide = dp(10)
        val headerBottom = dp(6)
        val toolbarSide = dp(8)
        val toolbarTop = dp(6)
        val toolbarBottom = dp(6)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safe = insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.displayCutout())
            // 只留横向（刘海/圆角），纵向交给顶栏和底栏吃掉
            view.setPadding(safe.left, 0, safe.right, 0)
            header?.setPadding(headerSide, headerTop + safe.top, headerSide, headerBottom)
            rail?.setPadding(dp(8), dp(8) + safe.top, dp(8), dp(12) + safe.bottom)
            toolbar.setPadding(toolbarSide, toolbarTop, toolbarSide, toolbarBottom + if (rail == null) safe.bottom else 0)
            insets
        }
    }

    /** 录制取帧：只取内容（课件页/白板）实际占用的那块显示区域，视频里不出现上下黑边 */
    private fun bindMicroLessonFrameSource(stage: ZoomableImageView, whiteboard: Boolean) {
        val recorder = microLessonRecorder ?: return
        val background = if (whiteboard) Color.WHITE else Color.BLACK
        recorder.drawFrame = { canvas ->
            val rect = microLessonFrameRect
            canvas.drawColor(background)
            if (rect != null && rect.width() >= 4f && rect.height() >= 4f) {
                // 按等比缩放放进固定画幅：同一份课件换页后比例不同也不会被拉变形
                val scale = minOf(
                    recorder.frameWidth.toFloat() / rect.width(),
                    recorder.frameHeight.toFloat() / rect.height()
                )
                canvas.save()
                canvas.translate(
                    (recorder.frameWidth - rect.width() * scale) / 2f,
                    (recorder.frameHeight - rect.height() * scale) / 2f
                )
                canvas.scale(scale, scale)
                canvas.translate(-rect.left, -rect.top)
                val source: View = if (microLessonWhiteboardActive) microLessonInfiniteBoard ?: stage else stage
                source.draw(canvas)
                canvas.restore()
            }
        }
    }

    /** 内容显示矩形跟着当前页 / 白板尺寸刷新；录制中翻页时视频画面按新页重新取景 */
    /**
     * 录制取景 = 舞台上**可见且可书写**的整块区域。
     *
     * 早先只取课件页面本身的显示矩形，好处是成片没有黑边，但老师在页面四周
     * （黑边区域也能落笔）写的字不会出现在视频里。现在按"所见即所录"取整块舞台：
     * 屏幕上能画的每一处都会进画面，成片比例与舞台一致。
     */
    private fun refreshMicroLessonFrameRect(stage: ZoomableImageView) {
        stage.post {
            val width = stage.width
            val height = stage.height
            if (width >= 8 && height >= 8) {
                microLessonFrameRect = android.graphics.RectF(
                    0f, 0f, width.toFloat(), height.toFloat()
                )
            }
        }
    }

    private fun microLessonGoToPage(delta: Int) {
        val session = microLessonSession ?: return
        val stage = microLessonStage ?: return
        val target = (session.page + delta).coerceIn(1, session.pageCount)
        if (target == session.page) return
        stage.clearHoverPointer()
        session.pageStrokes[session.page] = stage.currentStrokes()
        session.page = target
        microLessonShowPage?.invoke()
        microLessonRefresh?.invoke()
    }

    private fun microLessonToggleRecording() {
        val recorder = microLessonRecorder
        if (recorder == null) {
            microLessonStartRecording()
            return
        }
        if (recorder.isPaused) recorder.resume() else recorder.pause()
        microLessonRefresh?.invoke()
    }

    private fun microLessonStartRecording() {
        if (microLessonSaving) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            beginMicroLessonRecording()
            return
        }
        microLessonPendingStart = true
        microLessonAudioLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun beginMicroLessonRecording() {
        val session = microLessonSession ?: return
        val stage = microLessonStage ?: return
        if (stage.width <= 0 || stage.height <= 0) {
            toast("画面还没有准备好")
            return
        }
        val whiteboard = session.isWhiteboard
        if (microLessonFrameRect == null) refreshMicroLessonFrameRect(stage)
        val rect = microLessonFrameRect ?: android.graphics.RectF(
            0f, 0f, stage.width.toFloat(), stage.height.toFloat()
        )
        val recorder = MicroLessonRecorder(
            MicroLessonStore.newRecordingFile(this),
            rect.width().toInt().coerceAtLeast(16),
            rect.height().toInt().coerceAtLeast(16),
            if (whiteboard) Color.WHITE else Color.BLACK
        )
        microLessonRecorder = recorder
        bindMicroLessonFrameSource(stage, whiteboard)
        if (!recorder.start()) {
            microLessonRecorder = null
            toast(recorder.takeFailure() ?: "无法开始录制")
            microLessonRefresh?.invoke()
            return
        }
        microLessonRefresh?.invoke()
    }

    private fun microLessonRestartRecording() {
        val recorder = microLessonRecorder ?: return
        if (microLessonSaving) return
        recorder.pause()
        microLessonRefresh?.invoke()
        AlertDialog.Builder(this)
            .setTitle("重新录制")
            .setMessage("当前这段录制会被丢弃，从现在的画面重新开始。")
            .setPositiveButton("重新录制") { _, _ ->
                recorder.cancel()
                microLessonRecorder = null
                beginMicroLessonRecording()
            }
            .setNegativeButton("取消") { _, _ ->
                recorder.resume()
                microLessonRefresh?.invoke()
            }
            .setOnCancelListener {
                recorder.resume()
                microLessonRefresh?.invoke()
            }
            .show()
    }

    /** 完成：先暂停录音，再问保存还是丢弃 */
    private fun microLessonAskFinish() {
        val recorder = microLessonRecorder
        if (recorder == null) {
            microLessonExitToList()
            return
        }
        if (microLessonSaving) return
        recorder.pause()
        microLessonRefresh?.invoke()
        AlertDialog.Builder(this)
            .setTitle("保存微课")
            .setMessage("已录制 ${formatMicroLessonTime(recorder.durationMs)}，要保存这段微课吗？")
            .setPositiveButton("保存") { _, _ -> microLessonSave(recorder) }
            .setNegativeButton("不保存") { _, _ -> microLessonDiscard() }
            .setOnCancelListener {
                recorder.resume()
                microLessonRefresh?.invoke()
            }
            .show()
    }

    private fun microLessonSave(recorder: MicroLessonRecorder) {
        if (microLessonSaving) return
        microLessonSaving = true
        microLessonRefresh?.invoke()
        val session = microLessonSession
        val sourceTitle = if (session != null) microLessonDisplayTitle(session) else "课件"
        // 默认名称：微课 + 课件名 + 日期时间，传上去后课件列表里也是同一个名字
        val title = "微课 $sourceTitle ${microLessonTitleStamp()}"
        val durationMs = recorder.durationMs
        recorder.stop { file ->
            if (file == null) {
                microLessonSaving = false
                microLessonRefresh?.invoke()
                // 把编码器给出的具体原因（比如"没有输出视频画面"）如实告诉老师
                toast(recorder.takeFailure() ?: "微课合成失败，请重试")
                return@stop
            }
            Thread {
                // 成片里连视频轨都没有就别存了：交出去只会是一段"只有声音"的废片
                if (!microLessonFileHasPicture(file)) {
                    runCatching { file.delete() }
                    runOnUiThread {
                        microLessonSaving = false
                        microLessonRefresh?.invoke()
                        toast("这段微课没有录到画面，已经丢弃了，请重试一次")
                    }
                    return@Thread
                }
                // 先落进应用自己的索引（一定能播能转），再尽力导出一份到相册
                val item = MicroLessonStore.register(this, file, title, durationMs)
                val exported = item?.let { MicroLessonStore.exportToGallery(this, it) } != null
                runOnUiThread {
                    microLessonSaving = false
                    microLessonRecorder = null
                    if (item == null) {
                        microLessonRefresh?.invoke()
                        toast("微课保存失败，请重试")
                    } else {
                        val dialog = microLessonShowSavedDialog(item, exported)
                        // 同时往服务器传一份，传完在课件列表里就能直接播放
                        uploadMicroLessonToCourseware(item, exported, dialog)
                    }
                }
            }.start()
        }
    }

    private fun microLessonTitleStamp(): String =
        java.text.SimpleDateFormat("yyyy-MM-dd HH:mm", java.util.Locale.US).format(java.util.Date())

    private fun microLessonSavedMessage(exported: Boolean, upload: Int): String {
        val base = if (exported) {
            "已存到「已存微课」，手机相册的 Movies/MyClass 里也放了一份。"
        } else {
            "已存到「已存微课」。相册导出没成功（老设备常见），用“分享”可以直接发出去。"
        }
        return base + when (upload) {
            UPLOAD_DONE -> "\n\n已上传到课件列表，连上大屏就能直接播放。"
            UPLOAD_FAILED -> "\n\n上传课件列表没成功，可稍后在课件管理里用“本地上传”补传。"
            else -> "\n\n正在上传到课件列表…"
        }
    }

    private fun microLessonShowSavedDialog(item: SavedMicroLesson, exported: Boolean): AlertDialog? {
        if (isDestroyed || isFinishing) return null
        val dialog = AlertDialog.Builder(this)
            .setTitle("微课已保存")
            .setMessage(microLessonSavedMessage(exported, UPLOAD_RUNNING))
            .setPositiveButton("分享") { _, _ ->
                shareSavedMicroLesson(item)
                microLessonExitToList()
            }
            .setNegativeButton("完成") { _, _ -> microLessonExitToList() }
            .setCancelable(false)
            .create()
        dialog.show()
        return dialog
    }

    /**
     * 微课自动传一份到服务器课件列表。
     *
     * 服务器按上传文件名取标题，所以这里直接用微课标题当文件名（"微课 白板 2026-11-02 09:05.mp4"），
     * 课件列表里显示的就是同一个名字，录完不用再手动上传。
     */
    private fun uploadMicroLessonToCourseware(item: SavedMicroLesson, exported: Boolean, dialog: AlertDialog?) {
        val token = authToken
        if (token == null) {
            dialog?.takeIf { it.isShowing }?.setMessage(microLessonSavedMessage(exported, UPLOAD_FAILED))
            return
        }
        val file = MicroLessonStore.videoFile(this, item)
        if (!file.exists()) {
            dialog?.takeIf { it.isShowing }?.setMessage(microLessonSavedMessage(exported, UPLOAD_FAILED))
            return
        }
        Thread {
            val uploaded = runCatching {
                CoursewareApi.upload(
                    applicationContext,
                    Uri.fromFile(file),
                    "${item.title}.mp4",
                    token
                )
                true
            }.getOrDefault(false)
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                dialog?.takeIf { it.isShowing }
                    ?.setMessage(microLessonSavedMessage(exported, if (uploaded) UPLOAD_DONE else UPLOAD_FAILED))
                toast(if (uploaded) "微课已上传到课件列表" else "微课上传没成功，可稍后在课件管理里补传")
            }
        }.start()
    }

    private fun shareSavedMicroLesson(item: SavedMicroLesson) {
        val uri = MicroLessonStore.shareUri(this, item) ?: run {
            toast("视频文件已经不在了，无法分享")
            return
        }
        runCatching {
            startActivity(Intent.createChooser(MicroLessonStore.shareIntent(uri, item.title), "分享微课"))
        }.onFailure { toast("没有可分享的应用") }
    }

    private fun microLessonDiscard() {
        val recorder = microLessonRecorder
        microLessonRecorder = null
        recorder?.cancel()
        microLessonExitToList()
    }

    private fun confirmExitMicroLesson() {
        if (coursewareSubScreen == CoursewareSubScreen.MicroLessonSaved) {
            showMicroLessonList(microLessonListItems, microLessonListMessage)
            return
        }
        val session = microLessonSession
        if (session == null) {
            leaveMicroLesson()
            return
        }
        if (microLessonRecorder != null) {
            microLessonAskFinish()
            return
        }
        microLessonExitToList()
    }

    private fun microLessonExitToList() {
        closeMicroLessonSession()
        showMicroLessonList(microLessonListItems, microLessonListMessage)
    }

    private fun closeMicroLessonSession() {
        recordingGestureGuard.setTarget(null)
        microLessonHandler.removeCallbacks(microLessonTicker)
        microLessonRefresh = null
        microLessonShowPage = null
        microLessonPageLoading = 0
        microLessonSaving = false
        microLessonStage?.let { stage -> runCatching { stage.releaseAnnotationLayer() } }
        microLessonStage = null
        microLessonInfiniteBoard?.releasePictures(); microLessonInfiniteBoard = null; microLessonWhiteboardActive = false
        microLessonFrameRect = null
        microLessonSession?.close()
        microLessonSession = null
        applyOrientationPreference()
    }

    private fun formatMicroLessonTime(ms: Long): String {
        val total = (ms / 1000L).coerceAtLeast(0L)
        val minutes = total / 60
        val seconds = total % 60
        val mm = if (minutes < 10) "0$minutes" else "$minutes"
        val ss = if (seconds < 10) "0$seconds" else "$seconds"
        return "$mm:$ss"
    }

    private fun showCoursewareListLoadingScreen() {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.ListLoading
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        statusText = bodyText("正在加载服务器暂存课件...").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(if (isLandscape) 12 else 24)
            }
        }

        if (isLandscape) {
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
                gravity = Gravity.CENTER
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(24)
                }
            }
            leftPanel.addView(titleText("服务器课件", 22f))
            leftPanel.addView(versionLabel())

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            rightPanel.addView(statusText)

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("服务器课件", 28f))
            root.addView(statusText)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    private fun showServerCoursewareList(items: List<StoredCoursewareItem>, management: Boolean = false) {
        currentScreen = if (management) Screen.CoursewareManagement else Screen.Courseware
        if (!management) coursewareSubScreen = CoursewareSubScreen.ServerList
        val screenTitle = if (management) "课件管理" else "服务器课件"
        val classScope = if (management || !studentSelectionConfirmed) "" else
            teachingClasses.find { it.id == selectedTeachingClassId }?.name.orEmpty()
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        val uploadBtn = primaryButton(if (management) "上传课件" else "本地上传").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(16)
            }
            setOnClickListener {
                if (management) uploadFromManagement() else launchCoursewarePicker()
            }
        }
        val backBtn = secondaryButton("返回").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(12)
            }
            setOnClickListener {
                if (management) showConnectScreen() else showCoursewareSourceScreen()
            }
        }

        if (isLandscape) {
            // 横屏：左侧列表，右侧按钮
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
            }
            val leftPanel = baseColumn().apply {
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
                    marginEnd = dp(20)
                }
            }
            leftPanel.addView(titleText(screenTitle, 22f))
            if (management) {
                leftPanel.addView(managementClassButton())
            } else if (classScope.isNotBlank()) {
                leftPanel.addView(bodyText("当前班级：$classScope · 课件进度按班级分别保存").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(4) }
                })
            }

            if (items.isEmpty()) {
                leftPanel.addView(bodyText(if (management) "暂无课件" else "服务器还没有暂存课件").apply {
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(24) }
                })
            } else {
                val listColumn = android.widget.GridLayout(this).apply {
                    columnCount = 2
                    useDefaultMargins = false
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    )
                }
                items.forEachIndexed { index, item ->
                    val row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply {
                            if (index > 0) topMargin = dp(4)
                        }
                    }
                    row.layoutParams = android.widget.GridLayout.LayoutParams().apply {
                        width = 0
                        height = dp(84)
                        columnSpec = android.widget.GridLayout.spec(index % 2, 1, 1f)
                        setMargins(if (index % 2 == 0) 0 else dp(6), dp(2), if (index % 2 == 0) dp(6) else 0, dp(2))
                    }
                    addCoursewareThumbnail(row, item)
                    row.addView(coursewareProgressButton(item).apply {
                        maxLines = 3
                        setSingleLine(false)
                        ellipsize = TextUtils.TruncateAt.END
                        layoutParams = LinearLayout.LayoutParams(
                            0,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            1f
                        ).apply { marginEnd = dp(4) }
                        setOnClickListener {
                            rememberCoursewareListScroll(row)
                            if (management && !roomJoined) previewManagementCourseware(item)
                            else openStoredCourseware(item, items)
                        }
                        setOnLongClickListener {
                            showRenameCoursewareDialog(item)
                            true
                        }
                    })
                    row.addView(coursewareRowActions(item) {
                        if (management) confirmDeleteManagementCourseware(item)
                        else confirmDeleteServerCourseware(item)
                    })
                    listColumn.addView(row)
                }
                leftPanel.addView(ScrollView(this).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        0,
                        1f
                    ).apply { topMargin = dp(16) }
                    addView(listColumn)
                    post { scrollTo(0, coursewareListScrollY) }
                })
            }

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    marginStart = dp(20)
                }
            }
            compactLandscapeAction(uploadBtn, dp(58), dp(16), dp(168))
            compactLandscapeAction(backBtn, dp(58), dp(12), dp(168))
            if (management) addPendingCoursewareUploadActions(rightPanel)
            rightPanel.addView(uploadBtn)
            rightPanel.addView(backBtn)
            rightPanel.addView(landscapeVersionLabel())

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            // 竖屏
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText(screenTitle, 28f))
            if (management) {
                root.addView(managementClassButton())
            } else if (classScope.isNotBlank()) {
                root.addView(bodyText("当前班级：$classScope · 课件进度按班级分别保存").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(4) }
                })
            }

            if (items.isEmpty()) {
                root.addView(bodyText(if (management) "暂无课件" else "服务器还没有暂存课件").apply {
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(24) }
                })
            } else {
                val listColumn = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    )
                }
                items.forEachIndexed { index, item ->
                    val row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply {
                            if (index > 0) topMargin = dp(4)
                        }
                    }
                    addCoursewareThumbnail(row, item)
                row.addView(coursewareProgressButton(item).apply {
                        maxLines = 3
                        setSingleLine(false)
                        ellipsize = TextUtils.TruncateAt.END
                        layoutParams = LinearLayout.LayoutParams(
                            0,
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            1f
                        ).apply { marginEnd = dp(4) }
                        setOnClickListener {
                            rememberCoursewareListScroll(row)
                            if (management && !roomJoined) previewManagementCourseware(item)
                            else openStoredCourseware(item, items)
                        }
                        setOnLongClickListener {
                            showRenameCoursewareDialog(item)
                            true
                        }
                    })
                    row.addView(coursewareRowActions(item) {
                        if (management) confirmDeleteManagementCourseware(item)
                        else confirmDeleteServerCourseware(item)
                    })
                    listColumn.addView(row)
                }
                root.addView(ScrollView(this).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        0,
                        1f
                    ).apply { topMargin = dp(16) }
                    addView(listColumn)
                    post { scrollTo(0, coursewareListScrollY) }
                })
            }

            if (management) addPendingCoursewareUploadActions(root)
            root.addView(uploadBtn)
            root.addView(backBtn)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    /**
     * 课件管理页的班级筛选按钮。单独一行、单行省略，横屏左栏和竖屏窄屏都不会挤压标题。
     */
    private fun managementClassButton(): MaterialButton {
        val className = teachingClasses.find { it.id == managementClassId }?.name
        val label = if (className.isNullOrBlank()) "查看班级进度：不选择（通用进度）"
        else "查看班级进度：$className"
        return secondaryButton(label).apply {
            isAllCaps = false
            textSize = 14f
            setSingleLine(true)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
            includeFontPadding = false
            insetTop = 0
            insetBottom = 0
            minHeight = 0
            minimumHeight = 0
            setPadding(dp(12), dp(9), dp(12), dp(9))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(44)
            ).apply { topMargin = dp(8) }
            setOnClickListener { showManagementClassPicker() }
        }
    }

    private fun showManagementClassPicker() {
        val token = authToken
        if (teachingClasses.isEmpty()) {
            if (token == null) {
                toast("请先登录后查看班级进度")
                return
            }
            toast("正在加载班级…")
            val generation = authGeneration
            Thread {
                val result = runCatching { fetchTeachingClassesBlocking(token) }
                runOnUiThread {
                    if (isDestroyed || authToken != token || authGeneration != generation ||
                        currentScreen != Screen.CoursewareManagement) return@runOnUiThread
                    result.onSuccess { classes ->
                        teachingClasses = classes
                        if (managementClassId.isNotEmpty() && classes.none { it.id == managementClassId }) {
                            managementClassId = ""
                        }
                        showManagementClassDialog(classes)
                    }.onFailure {
                        if (it is TokenExpiredException) onAuthenticationExpired(token)
                        else toast(it.message ?: "班级加载失败")
                    }
                }
            }.start()
            return
        }
        showManagementClassDialog(teachingClasses)
    }

    private fun showManagementClassDialog(classes: List<TeachingClass>) {
        val labels = arrayOf("不选择班级（通用进度）") + classes.map { "${it.name}（${it.size} 人）" }
        val index = classes.indexOfFirst { it.id == managementClassId }
        val checked = if (index >= 0) index + 1 else 0
        AlertDialog.Builder(this)
            .setTitle("查看班级进度")
            .setSingleChoiceItems(labels, checked) { dialog, which ->
                dialog.dismiss()
                val next = if (which == 0) "" else classes.getOrNull(which - 1)?.id.orEmpty()
                if (next != managementClassId) {
                    managementClassId = next
                    showCoursewareManagement()
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun addPendingCoursewareUploadActions(panel: LinearLayout) {
        if (ExternalFileReceiver.pendingCount() == 0) return
        panel.addView(bodyText(ImportUploadService.lastStatus.ifBlank { "有文件等待上传" }))
        panel.addView(secondaryButton("重试待上传文件").apply {
            setOnClickListener { triggerPendingUploadIfReady() }
        })
    }
    private fun fetchServerCoursewareListBlocking(classId: String = ""): List<StoredCoursewareItem> {
        val query = if (classId.isBlank()) "" else "?classId=${Uri.encode(classId)}"
        val request = Request.Builder()
            .url("${serverBaseUrl().trimEnd('/')}/api/courseware$query")
            .get()
            .also { addAuthHeader(it) }
            .build()
        coursewareHttpClient.newCall(request).execute().use { response ->
            val body = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                throw IOException("服务器课件列表加载失败：HTTP ${response.code}")
            }
            val items = JSONObject(body).optJSONArray("items") ?: JSONArray()
            return (0 until items.length()).mapNotNull { index ->
                val item = items.optJSONObject(index) ?: return@mapNotNull null
                val id = item.optString("id")
                val url = item.optString("url")
                if (id.isBlank() || url.isBlank()) {
                    return@mapNotNull null
                }
                val originalUrl = item.optString("originalUrl", "")
                val linkUrl = item.optString("linkUrl", "")
                StoredCoursewareItem(
                    id = id,
                    title = item.optString("title", "课件"),
                    url = url,
                    size = item.optLong("size", 0L),
                    originalUrl = originalUrl,
                    linkUrl = linkUrl,
                    lastPage = item.optJSONObject("playbackProgress")?.optInt("page", 1) ?: 1,
                    savedPageCount = item.optJSONObject("playbackProgress")?.optInt("pageCount", 0) ?: 0,
                    kind = item.optString("kind", ""),
                    htmlUrl = item.optString("htmlUrl", "")
                )
            }
        }
    }

    private fun showRenameCoursewareDialog(item: StoredCoursewareItem) {
        val input = EditText(this).apply {
            setText(item.title)
            setSelection(item.title.length)
            setSingleLine(true)
            hint = "输入新名称"
        }
        AlertDialog.Builder(this)
            .setTitle("重命名课件")
            .setView(input)
            .setNegativeButton("取消", null)
            .setPositiveButton("确定") { _, _ ->
                val newTitle = input.text.toString().trim()
                if (newTitle.isEmpty()) {
                    toast("名称不能为空")
                } else if (newTitle != item.title) {
                    input.isEnabled = false
                    renameServerCourseware(item.id, newTitle)
                }
            }
            .show()
    }

    private fun renameServerCourseware(id: String, newTitle: String) {
        Thread {
            runCatching {
                renameServerCoursewareBlocking(id, newTitle)
            }.onSuccess {
                runOnUiThread {
                    toast("课件已重命名")
                    if (currentScreen == Screen.CoursewareManagement) showCoursewareManagement()
                    else loadServerCoursewareList()
                }
            }.onFailure { error ->
                runOnUiThread {
                    toast(error.message ?: "重命名失败")
                }
            }
        }.start()
    }

    private fun renameServerCoursewareBlocking(id: String, newTitle: String) {
        val json = JSONObject().put("title", newTitle)
        val request = Request.Builder()
            .url("${serverBaseUrl().trimEnd('/')}/api/courseware/$id/rename")
            .put(json.toString().toRequestBody("application/json; charset=utf-8".toMediaTypeOrNull()))
            .also { addAuthHeader(it) }
            .build()
        coursewareHttpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val errBody = response.body?.string() ?: "{}"
                val errMsg = try { JSONObject(errBody).optString("error", "重命名失败") } catch (_: Exception) { "重命名失败" }
                throw IOException(errMsg)
            }
        }
    }

    private fun confirmDeleteServerCourseware(item: StoredCoursewareItem) {
        AlertDialog.Builder(this)
            .setTitle("删除服务器课件")
            .setMessage("确定删除“${item.title}”吗？")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除") { _, _ ->
                deleteServerCourseware(item)
            }
            .show()
    }

    private fun deleteServerCourseware(item: StoredCoursewareItem) {
        Thread {
            runCatching {
                deleteServerCoursewareBlocking(item)
            }.onSuccess {
                runOnUiThread {
                    toast("服务器课件已删除")
                    loadServerCoursewareList()
                }
            }.onFailure { error ->
                runOnUiThread {
                    toast(error.message ?: "服务器课件删除失败")
                }
            }
        }.start()
    }

    private fun deleteServerCoursewareBlocking(item: StoredCoursewareItem) {
        val request = Request.Builder()
            .url("${serverBaseUrl().trimEnd('/')}/api/courseware/${item.id}")
            .delete()
            .also { addAuthHeader(it) }
            .build()
        coursewareHttpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IOException("服务器课件删除失败：HTTP ${response.code}")
            }
        }
    }

    /** 网页课件：大屏用沙箱 iframe 显示，手机只发控制消息（不执行网页脚本） */
    private fun showHtmlCoursewareDialog(item: StoredCoursewareItem) {
        // 发相对地址：大屏按自己的服务器地址解析，手机与大屏不在同一网络也能打开
        val raw = item.htmlUrl.ifBlank { item.url }
        if (raw.isBlank()) {
            toast("网页课件地址无效")
            return
        }
        val title = item.title.ifBlank { "网页课件" }
        if (signalingClient?.sendCoursewareOpen(raw, title, kind = "html") != true) {
            toast("请先连接教室端")
            return
        }
        htmlCoursewareDialog?.dismiss()
        val dialog = AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage("网页课件已在大屏打开。\n大屏默认可用触摸直接操作网页；点大屏上的画笔可在网页上批注。\n特殊网页可用“新窗口”在独立浏览器窗口打开。")
            .setNeutralButton("刷新", null)
            .setNegativeButton("新窗口", null)
            .setPositiveButton("关闭", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener {
                signalingClient?.sendHtmlCoursewareControl("reload")
            }
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setOnClickListener {
                signalingClient?.sendHtmlCoursewareControl("window")
            }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                signalingClient?.sendCoursewareClose()
                dialog.dismiss()
            }
        }
        dialog.setOnDismissListener { if (htmlCoursewareDialog === dialog) htmlCoursewareDialog = null }
        htmlCoursewareDialog = dialog
        dialog.show()
    }

    private fun openStoredCourseware(item: StoredCoursewareItem, sourceItems: List<StoredCoursewareItem> = listOf(item)) {
        val isHtml = item.kind == "html" ||
            item.url.substringBefore('?').endsWith(".html", ignoreCase = true) ||
            item.url.substringBefore('?').endsWith(".htm", ignoreCase = true)
        if (isHtml && item.linkUrl.isBlank()) {
            showHtmlCoursewareDialog(item)
            return
        }
        val isPdf = item.linkUrl.isBlank() && mediaKindOf(item.url) == CastMediaKind.Pdf
        val remembered = rememberedCoursewarePage(item)
        if (isPdf && remembered > 1) {
            val generation = authGeneration
            val screen = currentScreen
            val className = if (studentSelectionConfirmed) teachingClasses.find { it.id == selectedTeachingClassId }?.name else null
            val classScope = if (className.isNullOrBlank()) "" else "（$className）"
            val loading = AlertDialog.Builder(this).setMessage("正在读取课件页码…").show()
            Thread {
                val result = runCatching {
                    val url = requireNotNull(absoluteCoursewareUrl(item.url))
                    val uri = Uri.parse(url).buildUpon()
                        .path(Uri.parse(url).path.orEmpty() + ".metadata").build().toString()
                    coursewareHttpClient.newBuilder()
                        .callTimeout(5, java.util.concurrent.TimeUnit.SECONDS).build()
                        .newCall(Request.Builder().url(uri).build()).execute().use { response ->
                            check(response.isSuccessful)
                            val conversion = JSONObject(response.body?.string().orEmpty()).optJSONObject("conversion")
                            if (conversion?.has("statePages") == true) {
                                val pages = requireNotNull(CoursewarePages.parse(conversion,
                                    conversion.optJSONArray("statePages")?.length() ?: 0))
                                require(remembered in 1..pages.statePages.size)
                                pages.slide(remembered)
                            } else remembered
                        }
                }
                runOnUiThread {
                    if (isDestroyed || generation != authGeneration || currentScreen != screen || !loading.isShowing) {
                        loading.dismiss()
                        return@runOnUiThread
                    }
                    loading.dismiss()
                    val slide = result.getOrNull()
                    AlertDialog.Builder(this)
                        .setTitle("继续播放课件")
                        .setMessage(if (slide != null) "上次播放到第${slide}页${classScope}，从哪里开始？" else "暂时无法读取原始页码，是否从上次位置继续？")
                        .setNegativeButton("从第1页开始") { _, _ -> openStoredCoursewareNow(item, sourceItems, 1) }
                        .setPositiveButton(if (slide != null) "从第${slide}页继续" else "从上次位置继续") { _, _ -> openStoredCoursewareNow(item, sourceItems, remembered) }
                        .setOnCancelListener { openStoredCoursewareNow(item, sourceItems, remembered) }
                        .show()
                }
            }.start()
            return
        }
        openStoredCoursewareNow(item, sourceItems, 1)
    }

    private fun rememberedCoursewarePage(item: StoredCoursewareItem): Int = item.lastPage.coerceAtLeast(1)

    private fun openStoredCoursewareNow(item: StoredCoursewareItem, sourceItems: List<StoredCoursewareItem>, startPage: Int) {
        if (!roomJoined) {
            toast("文件已在服务器课件库中；投屏时请先连接课堂")
            return
        }
        coursewareReturnList = if (coursewareSubScreen == CoursewareSubScreen.ServerMediaList) {
            CoursewareSubScreen.ServerMediaList
        } else {
            CoursewareSubScreen.ServerList
        }
        cancelCoursewareFastSeek()
        mediaQueue.clear()
        mediaQueueIndex = -1
        pendingMediaQueueIndex = null
        // Server images use the same ready-to-cast queue and navigation as local
        // images, but have no local URI and never need an upload.
        if (item.linkUrl.isBlank() && mediaKindOf(item.url) == CastMediaKind.Image) {
            val images = sourceItems.filter { it.linkUrl.isBlank() && mediaKindOf(it.url) == CastMediaKind.Image }
            images.forEach {
                mediaQueue.add(LocalMediaItem(Uri.EMPTY, it.title, MediaQueueState.Ready, it.url, it.title))
            }
            castMediaQueueItem(images.indexOfFirst { it.id == item.id }.coerceAtLeast(0))
            return
        }
        coursewareLocalUri = null
        castImageBitmap = null
        coursewareUrl = item.url
        coursewareUploadInProgress = false
        coursewarePage = startPage.coerceAtLeast(1)
        coursewarePageCount = 1
        coursewareScreen = 1
        coursewareScreenCount = 1
        coursewareTitle = item.title
        coursewareRememberKey = item.id

        // 链接类型课件：通过信令推送到大屏网页端，提示用户跳转
        if (item.linkUrl.isNotBlank()) {
            signalingClient?.sendCoursewareOpen(item.url, item.title, 1, 1, item.linkUrl)
            showCoursewareScreen(title = item.title, isUploading = false)
            toast("链接课件已推送到大屏")
            return
        }

        coursewareUrl = item.url
        signalingClient?.sendStop()
        signalingClient?.sendCoursewareOpen(item.url, item.title, coursewarePage, coursewareScreen)
        showCoursewareScreen(title = item.title, isUploading = false)
        toast("服务器课件已打开")
    }

    private fun formatCoursewareSize(size: Long): String =
        when {
            size <= 0L -> "大小未知"
            size >= 1024L * 1024L -> "${size / 1024L / 1024L}\u00a0MB"
            else -> "${(size / 1024L).coerceAtLeast(1L)}\u00a0KB"
        }

    private fun coursewareFormatLabel(item: StoredCoursewareItem): String {
        if (item.linkUrl.isNotBlank()) return "[链接]"
        // 优先用原始文件扩展名（PPT/DOC 转 PDF 后仍显示原格式）
        val source = if (item.originalUrl.isNotBlank()) item.originalUrl else item.url
        val ext = source.substringBefore('?').substringBefore('#').substringAfterLast('.', "").uppercase(java.util.Locale.ROOT)
        return if (ext.isNotEmpty()) "[$ext]" else ""
    }

    private fun coursewareTypeBadge(item: StoredCoursewareItem): Pair<String, Int> {
        val kind = mediaKindOf(item.url)
        val ext = coursewareFormatLabel(item).removeSurrounding("[", "]")
        return when {
            item.linkUrl.isNotBlank() -> "↗ 链接" to 0xff475569.toInt()
            item.kind == "html" || ext in listOf("HTML", "HTM") -> "网页" to 0xff0f766e.toInt()
            ext in listOf("PPT", "PPTX", "ODP") -> "PPT" to 0xffb54708.toInt()
            ext in listOf("DOC", "DOCX", "ODT") -> "Word" to 0xff185abd.toInt()
            ext in listOf("XLS", "XLSX", "ODS", "CSV") -> "Excel" to 0xff137333.toInt()
            kind == CastMediaKind.Video -> "▶ 视频" to 0xff6d28d9.toInt()
            kind == CastMediaKind.Image -> "图片" to 0xff007c83.toInt()
            kind == CastMediaKind.Pdf -> "PDF" to 0xffc62828.toInt()
            else -> "文件" to 0xff475569.toInt()
        }
    }

    private fun addCoursewareThumbnail(row: LinearLayout, item: StoredCoursewareItem) {
        val kind = mediaKindOf(item.url)
        val page = if (kind == CastMediaKind.Pdf) item.lastPage.coerceAtLeast(1) else null
        val url = absoluteCoursewareUrl(item.url)
        val source = item.url.substringBefore('?').substringBefore('#')
        val isHtml = item.kind == "html" || source.endsWith(".html", ignoreCase = true) ||
            source.endsWith(".htm", ignoreCase = true)
        when {
            item.linkUrl.isNotBlank() -> row.addView(coursewareThumbnailPlaceholder("链接", 0xff1d4ed8.toInt()))
            isHtml -> row.addView(coursewareThumbnailPlaceholder("网页", 0xff0f766e.toInt()))
            url != null && kind in listOf(CastMediaKind.Image, CastMediaKind.Pdf, CastMediaKind.Video) -> {
                row.addView(CoursewareThumbnail(this, url, dp(240), page, kind == CastMediaKind.Video).apply {
                    contentDescription = "预览：${item.title}"
                    layoutParams = LinearLayout.LayoutParams(dp(96), dp(72)).apply { marginEnd = dp(8) }
                    setOnClickListener {
                        previewManagementCourseware(item)
                    }
                })
            }
            else -> {
                val (rawLabel, color) = coursewareTypeBadge(item)
                val label = rawLabel.replace("↗ ", "").replace("▶ ", "").ifBlank { "文件" }
                row.addView(coursewareThumbnailPlaceholder(label, color))
            }
        }
    }

    /** 网页、链接和暂不支持预览的课件也用 4:3 占位图，保证双列列表的缩略图列始终对齐。 */
    private fun coursewareThumbnailPlaceholder(label: String, color: Int): TextView =
        TextView(this).apply {
            text = label
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            maxLines = 2
            includeFontPadding = false
            contentDescription = "$label 缩略图"
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply {
                cornerRadius = dp(6).toFloat()
                setColor(color)
                setStroke(dp(1), Color.argb(0.25f, 1f, 1f, 1f))
            }
            layoutParams = LinearLayout.LayoutParams(dp(96), dp(72)).apply { marginEnd = dp(8) }
        }

    private fun coursewareProgressButton(item: StoredCoursewareItem): MaterialButton =
        CoursewareProgressButton(this).apply {
            isAllCaps = false
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            textAlignment = View.TEXT_ALIGNMENT_GRAVITY
            text = coursewareButtonText(item)
            textSize = 14f
            // 原来的大圆角看起来像椭圆，文字可用宽度被白白吃掉；改成小圆角并收窄内边距。
            cornerRadius = dp(8)
            insetTop = 0
            insetBottom = 0
            setPadding(dp(8), dp(4), dp(8), dp(4))
            playbackProgress = rememberedCoursewareProgress(item)
        }

    private fun rememberedCoursewareProgress(item: StoredCoursewareItem): Int {
        val page = item.lastPage
        val total = item.savedPageCount
        return if (total > 0) (page * 100 / total).coerceIn(0, 100) else 0
    }

    private fun coursewareButtonText(item: StoredCoursewareItem): CharSequence {
        val (label, color) = coursewareTypeBadge(item)
        val size = if (item.linkUrl.isNotBlank()) "" else formatCoursewareSize(item.size)
        val title = item.title.ifBlank { "未命名课件" }
        // 类型和大小放到第二行，文件名独占第一行，能把长标题完整显示到两行。
        val meta = if (size.isBlank()) label else "$label · $size"
        val text = "$title\n$meta"
        return android.text.SpannableString(text).apply {
            val flags = android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
            val metaStart = title.length + 1
            val labelEnd = (metaStart + label.length).coerceAtMost(text.length)
            setSpan(android.text.style.BackgroundColorSpan(color), metaStart, labelEnd, flags)
            setSpan(android.text.style.ForegroundColorSpan(android.graphics.Color.WHITE), metaStart, labelEnd, flags)
            setSpan(android.text.style.StyleSpan(android.graphics.Typeface.BOLD), metaStart, labelEnd, flags)
            setSpan(android.text.style.RelativeSizeSpan(0.76f), metaStart, text.length, flags)
            setSpan(android.text.style.ForegroundColorSpan(
                ContextCompat.getColor(this@MainActivity, R.color.myclass_muted)
            ), labelEnd, text.length, flags)
        }
    }

    private fun launchCoursewarePicker() {
        coursewarePickerLauncher.launch("*/*")
    }

    private fun uploadCourseware(uri: Uri) {
        coursewareReturnList = null
        if (!roomJoined || activeRoomCode == null) {
            toast("请先连接教室端")
            return
        }
        cancelCoursewareFastSeek()
        // 单文件上传不属于本机媒体队列，清空队列避免投屏界面残留切换按钮
        mediaQueue.clear()
        mediaQueueIndex = -1
        val fileName = displayNameForUri(uri)
        coursewareTitle = fileName
        coursewareUrl = ""
        coursewareLocalUri = uri
        castImageBitmap = null
        coursewarePage = 1
        coursewarePageCount = 1
        coursewareScreen = 1
        coursewareScreenCount = 1
        showCoursewareScreen(title = fileName, isUploading = true)

        Thread {
            runCatching {
                uploadCoursewareBlocking(uri, fileName)
            }.onSuccess { result ->
                runOnUiThread {
                    if (currentScreen != Screen.Courseware) {
                        return@runOnUiThread
                    }
                    coursewareUploadInProgress = false
                    coursewarePage = 1
                    coursewarePageCount = 1
                    coursewareScreen = 1
                    coursewareScreenCount = 1
                    coursewareTitle = result.title
                    coursewareUrl = result.url
                    if (roomJoined) {
                        signalingClient?.sendStop()
                        signalingClient?.sendCoursewareOpen(
                            result.url,
                            result.title,
                            coursewarePage,
                            coursewareScreen
                        )
                        toast("课件已打开")
                        showCoursewareScreen(title = result.title, isUploading = false)
                    } else if (reconnectSignalingForCurrentRoom()) {
                        toast("课件已上传，正在重新连接教室端")
                        showCoursewareScreen(title = result.title, isUploading = false)
                    }
                }
            }.onFailure { error ->
                runOnUiThread {
                    coursewareUploadInProgress = false
                    toast(coursewareUploadErrorMessage(error))
                    showMenuScreen()
                }
            }
        }.start()
    }

    /** 链接课件保存到服务器列表后直接投送大屏（大屏以弹窗提示用户打开） */
    fun openLinkCoursewareOnScreen(url: String, title: String) {
        if (!roomJoined) {
            toast("请先连接教室端后再投送链接")
            return
        }
        signalingClient?.sendCoursewareOpen(url, title, 1, 1, url)
        toast("链接已投送到大屏")
    }

    /**
     * @param reportProgress 是否把上传进度写到当前界面。后台预上传队列里的其它文件时
     * 必须传 false，否则会覆盖正在投屏界面的状态文本。
     */
    private fun uploadCoursewareBlocking(
        uri: Uri,
        fileName: String,
        reportProgress: Boolean = true
    ): CoursewareUploadResult {
        val token = authToken ?: throw IOException("请先登录")
        try {
            val json = CoursewareApi.upload(applicationContext, uri, fileName, token) { sent, total ->
                if (reportProgress) {
                    if (total > 0 && sent >= total) updateStatus("$fileName\n已传输，服务器处理中…")
                    else updateCoursewareUploadProgress(fileName, sent, total)
                }
            }
            return CoursewareUploadResult(json.optString("title", fileName), json.getString("url"))
        } catch (e: CoursewareApi.AuthenticationRequired) {
            onAuthenticationExpired(e.token)
            throw e
        }
    }

    private fun contentLengthForUri(uri: Uri): Long =
        contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            val index = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (index >= 0 && cursor.moveToFirst()) cursor.getLong(index) else -1L
        } ?: -1L

    private fun updateCoursewareUploadProgress(fileName: String, uploadedBytes: Long, totalBytes: Long) {
        if (totalBytes <= 0L) {
            updateStatus("$fileName\n正在上传：${formatCoursewareSize(uploadedBytes)}")
            return
        }
        val percent = ((uploadedBytes * 100L) / totalBytes).coerceIn(0L, 100L)
        updateStatus(
            "$fileName\n正在上传：$percent% " +
                "(${formatCoursewareSize(uploadedBytes)} / ${formatCoursewareSize(totalBytes)})"
        )
    }

    private fun displayNameForUri(uri: Uri): String {
        contentResolver.query(uri, null, null, null, null)?.use { cursor: Cursor ->
            val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (index >= 0 && cursor.moveToFirst()) {
                return cursor.getString(index) ?: "courseware"
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "courseware"
    }

    private fun coursewareUploadErrorMessage(error: Throwable): String {
        val message = error.message.orEmpty()
        val lowerMessage = message.lowercase()
        return when {
            lowerMessage.contains("software caused connection abort") ||
                lowerMessage.contains("connection reset") ||
                lowerMessage.contains("broken pipe") ||
                lowerMessage.contains("timeout") ||
                lowerMessage.contains("failed to connect") ->
                "课件上传连接中断，请确认手机和服务器网络正常后重试"
            message.isNotBlank() -> message
            else -> "课件上传失败"
        }
    }

    private fun showCoursewareScreen(title: String, isUploading: Boolean) {
        if (!isUploading) {
            ensureFileAnnotations()
            embeddedVideos.refresh()
        }
        if (!isUploading && coursewarePdfFailedUrl != coursewareUrl) coursewarePdfFailed = false
        if (!isUploading && coursewarePdfOpenedKey.isNotEmpty() && coursewarePdfOpenedKey != coursewareCacheKey()) {
            releaseCoursewarePdf()
            coursewarePdfOpenedKey = ""
        }
        // 图片/视频/PDF 课件改用专用界面：
        // 图片与 PDF 可在手机上缩放平移并同步大屏视口，视频以遥控器方式控制大屏播放
        if (!isUploading && !coursewarePdfFailed) {
            when (mediaKindOf(coursewareUrl)) {
                CastMediaKind.Image -> {
                    showImageCastScreen(title)
                    return
                }
                CastMediaKind.Video -> {
                    showVideoCastScreen(title)
                    return
                }
                CastMediaKind.Pdf -> {
                    showPdfCastScreen(title)
                    return
                }
                CastMediaKind.None -> Unit
            }
        }
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.Playback
        coursewareUploadInProgress = isUploading
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        statusText = bodyText(
            if (isUploading) {
                "正在上传并转换：$title"
            } else if (!roomJoined) {
                "$title\n正在重新连接教室端..."
            } else {
                coursewareStatusText(title)
            }
        ).apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(if (isLandscape) 12 else 24)
            }
        }

        val pageRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply {
                topMargin = dp(if (isLandscape) 16 else 32)
            }
        }
        pageRow.addView(secondaryButton("上一屏").apply {
            isEnabled = !isUploading && roomJoined
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
                marginEnd = dp(8)
            }
            configureCoursewareNavigationButton(this, -1)
        })
        pageRow.addView(primaryButton("下一屏").apply {
            isEnabled = !isUploading && roomJoined
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
                marginStart = dp(8)
            }
            configureCoursewareNavigationButton(this, 1)
        })

        val retryPreview = if (!isUploading && coursewarePdfFailed && mediaKindOf(coursewareUrl) == CastMediaKind.Pdf) {
            secondaryButton("重新加载预览").apply {
                setOnClickListener {
                    coursewarePdfFailed = false
                    releaseMediaCastViews()
                    showCoursewareScreen(title, isUploading = false)
                }
            }
        } else null
        if (retryPreview != null) statusText?.append("\n$coursewarePdfFailureMessage")

        if (isLandscape) {
            // 横屏：左侧标题+状态+版本，右侧翻页按钮+操作按钮
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
                gravity = Gravity.CENTER
            }
            val leftPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(24)
                }
            }
            leftPanel.addView(titleText("播放课件", 22f))
            leftPanel.addView(statusText)
            leftPanel.addView(versionLabel())

            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            rightPanel.addView(pageRow)
            if (!isUploading && mediaKindOf(coursewareUrl) == CastMediaKind.Pdf) rightPanel.addView(embeddedVideoButton())
            retryPreview?.let { rightPanel.addView(it) }
            rightPanel.addView(buildCoursewareJumpRow(isUploading))
            if (!isUploading) rightPanel.addView(studentRollButton())
            if (isUploading) {
                rightPanel.addView(secondaryButton("返回菜单").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        dp(58)
                    ).apply { topMargin = dp(16) }
                    setOnClickListener { closeCoursewareAndReturnMenu() }
                })
            } else {
                rightPanel.addView(primaryButton("返回主菜单").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        dp(58)
                    ).apply { topMargin = dp(16) }
                    setOnClickListener { pauseCoursewareAndReturnMenu() }
                })
                rightPanel.addView(secondaryButton("结束播放").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        dp(58)
                    ).apply { topMargin = dp(12) }
                    setOnClickListener { closeCoursewareAndReturnMenu() }
                })
            }

            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            // 竖屏
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("播放课件", 28f))
            root.addView(statusText)
            root.addView(pageRow)
            if (!isUploading && mediaKindOf(coursewareUrl) == CastMediaKind.Pdf) root.addView(embeddedVideoButton())
            retryPreview?.let { root.addView(it) }
            root.addView(buildCoursewareJumpRow(isUploading))
            if (!isUploading) root.addView(studentRollButton())

            if (isUploading) {
                root.addView(secondaryButton("返回菜单").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        dp(58)
                    ).apply { topMargin = dp(16) }
                    setOnClickListener { closeCoursewareAndReturnMenu() }
                })
            } else {
                root.addView(primaryButton("返回主菜单").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        dp(58)
                    ).apply { topMargin = dp(16) }
                    setOnClickListener { pauseCoursewareAndReturnMenu() }
                })
                root.addView(secondaryButton("结束播放").apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        dp(58)
                    ).apply { topMargin = dp(12) }
                    setOnClickListener { closeCoursewareAndReturnMenu() }
                })
            }
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    private enum class CastMediaKind { None, Image, Video, Pdf }

    private val videoExtensionPattern =
        Pattern.compile("\\.(mp4|mov|avi|webm|mkv|3gp)(\\?|$)", Pattern.CASE_INSENSITIVE)
    private val imageExtensionPattern =
        Pattern.compile("\\.(jpe?g|png|gif|webp|bmp)(\\?|$)", Pattern.CASE_INSENSITIVE)
    private val pdfExtensionPattern =
        Pattern.compile("\\.pdf(\\?|$)", Pattern.CASE_INSENSITIVE)

    /** 与大屏端 openCourseware 的类型判断保持一致 */
    private fun mediaKindOf(url: String): CastMediaKind = when {
        videoExtensionPattern.matcher(url).find() -> CastMediaKind.Video
        imageExtensionPattern.matcher(url).find() -> CastMediaKind.Image
        pdfExtensionPattern.matcher(url).find() -> CastMediaKind.Pdf
        else -> CastMediaKind.None
    }

    /** 课件缓存文件名：取服务端文件名主体，去掉扩展名与查询串，仅保留安全字符 */
    private fun coursewareCacheKey(): String {
        val raw = coursewareUrl
            .substringBefore('?')
            .substringAfterLast('/')
            .substringBeforeLast('.')
        val safe = raw.filter { it.isLetterOrDigit() || it == '_' || it == '-' }
        val revision = Uri.parse(coursewareUrl).getQueryParameter("adjustment").orEmpty().filter { it.isLetterOrDigit() || it == '-' }
        return safe.ifBlank { "cw${coursewareUrl.hashCode().toString().replace('-', 'n')}" } + if (revision.isBlank()) "" else "-$revision"
    }

    /** 图片投屏界面：手机端用经典图片控件查看（双指缩放/拖动），并把视口同步到大屏 */
    private fun showImageCastScreen(title: String) {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.Playback
        coursewareUploadInProgress = false

        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        // 与课件投屏页一致：平板横屏把控制项收进底部横条，图片占满整屏宽度；
        // 手机横屏高度紧张，继续用右侧竖栏。
        val sideRailLandscape = isLandscape && resources.configuration.smallestScreenWidthDp < 600
        val tabletLandscape = isLandscape && !sideRailLandscape
        val root = LinearLayout(this).apply {
            // 只有手机横屏走左右布局（预览占满左侧，控制栏收进右侧竖栏）
            orientation = if (sideRailLandscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
        }

        val imageHost = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = if (sideRailLandscape) {
                LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            } else {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            }
        }
        val zoomable = ZoomableImageView(this).apply {
            matchViewerAspect = true
            stylusHoverPointerEnabled = true
            onHoverPointerChanged = { signalingClient?.sendHoverPointer(it) ?: false }
        }
        imageHost.addView(
            zoomable,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        val hintText = TextView(this).apply {
            text = "正在加载：$title"
            setTextColor(Color.WHITE)
            textSize = 14f
            gravity = Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        }
        imageHost.addView(hintText)
        attachViewerConnectionNotice(imageHost)

        // 模式提示 + 切换按钮：常驻显示，是手势 / 画笔两种模式的唯一入口
        var refreshAnnotationBar: (() -> Unit)? = null
        var applyImageCastMode: (() -> Unit)? = null
        // 平板横屏底部横条的第二行（画笔工具）：非空时由 applyImageCastMode 随模式显隐
        var penToolsRow: LinearLayout? = null

        val modeBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(2), dp(12), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(44)
            )
        }
        val modeButton = compactButton(secondaryButton("画笔"), 13f).apply {
            layoutParams = LinearLayout.LayoutParams(dp(96), dp(40))
        }
        modeBar.addView(modeButton)

        // 手势模式工具栏：旋转 / 返回主菜单 / 结束投屏
        val rollButton = compactButton(studentRollButton("抽学生"), 12f).apply {
            layoutParams = LinearLayout.LayoutParams(dp(80), dp(40)).apply { marginStart = dp(6) }
        }
        modeBar.addView(rollButton)
        val gestureBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        /** 一行等宽按钮 */
        fun buildGestureRow(buttons: List<MaterialButton>): LinearLayout = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(4), dp(12), dp(4))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            buttons.forEachIndexed { index, button ->
                button.layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply {
                    marginStart = if (index == 0) 0 else dp(6)
                    marginEnd = if (index == buttons.lastIndex) 0 else dp(6)
                }
                addView(button)
            }
        }
        val rotateButton = compactButton(secondaryButton("旋转"), 14f).apply {
            setOnClickListener {
                val degrees = zoomable.rotateBy(90)
                toast("已旋转 ${degrees}°，大屏同步")
            }
        }
        // 投屏过程中也能随时拍照：新照片自动接到队列后面，可用「上一个 / 下一个」切换
        val captureButton = compactButton(secondaryButton("拍照"), 14f).apply {
            setOnClickListener { openCaptureScreen() }
        }
        val gestureBackButton = compactButton(primaryButton("返回主菜单"), 14f).apply {
            setOnClickListener { pauseCoursewareAndReturnMenu() }
        }
        val gestureEndButton = compactButton(secondaryButton("结束投屏"), 14f).apply {
            setOnClickListener { closeCoursewareAndReturnMenu() }
        }
        if (isLandscape) {
            // 横屏面板较窄：拆成两行，避免"返回主菜单"这类长文字被截断
            gestureBar.addView(buildGestureRow(listOf(rotateButton, captureButton)))
            gestureBar.addView(buildGestureRow(listOf(gestureBackButton, gestureEndButton)))
        } else {
            gestureBar.addView(buildGestureRow(listOf(rotateButton, captureButton, gestureBackButton, gestureEndButton)))
        }

        // 画笔模式工具栏：颜色 / 板擦 + 撤销 / 清空，按钮状态随笔迹数量变化
        val penBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        val paletteRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(4), dp(12), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        // 横屏右侧面板较窄，缩小色点并收紧间距，保证 5 个颜色都完整显示
        val dotSize = if (isLandscape) dp(34) else dp(40)
        val dotMargin = if (isLandscape) dp(4) else dp(6)
        val colorDots = mutableListOf<MaterialButton>()
        AnnotationPalette.COLORS.forEach { colorHex ->
            val dot = MaterialButton(this).apply {
                layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply { marginEnd = dotMargin }
                cornerRadius = dotSize / 2
                insetTop = 0
                insetBottom = 0
                minWidth = 0
                minimumWidth = 0
                minHeight = 0
                minimumHeight = 0
                setPadding(0, 0, 0, 0)
                backgroundTintList = ColorStateList.valueOf(Color.parseColor(colorHex))
                strokeColor = ColorStateList.valueOf(Color.WHITE)
                setOnClickListener {
                    zoomable.penColorHex = colorHex
                    zoomable.penEraser = false
                    imageCastPenColor = colorHex
                    imageCastPenEraser = false
                    refreshAnnotationBar?.invoke()
                }
            }
            colorDots.add(dot)
            paletteRow.addView(dot)
        }
        // 笔画粗细：图标按钮循环切换（细 / 中 / 粗），设置持久化，两个画面共用
        PenSettings.index = getSharedPreferences("myclass_ui", MODE_PRIVATE).getInt("penWidth", PenSettings.index)
        val penWidthButton = PenWidthButton(this).apply {
            layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply { marginEnd = dotMargin }
            level = PenSettings.index
            onCycle = {
                PenSettings.cycle()
                level = PenSettings.index
                getSharedPreferences("myclass_ui", MODE_PRIVATE).edit().putInt("penWidth", PenSettings.index).apply()
                refreshAnnotationBar?.invoke()
            }
        }
        val eraserButton = annotationToolButton("板擦").apply {
            setOnClickListener {
                zoomable.penEraser = !zoomable.penEraser
                imageCastPenEraser = zoomable.penEraser
                refreshAnnotationBar?.invoke()
            }
        }
        if (isLandscape) {
            // 横屏把板擦移到下一行，否则颜色按钮会被挤出屏幕
            penBar.addView(paletteRow)
        } else {
            eraserButton.layoutParams = LinearLayout.LayoutParams(dp(76), dp(40))
            paletteRow.addView(penWidthButton)
            paletteRow.addView(eraserButton)
            penBar.addView(paletteRow)
        }

        val undoButton = annotationToolButton("撤销").apply {
            setOnClickListener {
                if (zoomable.undoAnnotation()) {
                    signalingClient?.sendAnnotationUndo()
                }
            }
        }
        zoomable.onStylusShortcut = { action ->
            if (action == 1) undoButton.performClick()
            else {
                val index = AnnotationPalette.COLORS.indexOf(zoomable.penColorHex)
                colorDots[(index + 1) % colorDots.size].performClick()
            }
        }
        val clearButton = annotationToolButton("清空").apply {
            setOnClickListener {
                if (zoomable.clearAnnotations()) {
                    signalingClient?.sendAnnotationClear()
                }
            }
        }
        val penBackButton = annotationToolButton("返回主菜单").apply {
            setOnClickListener { pauseCoursewareAndReturnMenu() }
        }
        val penEndButton = annotationToolButton("结束投屏").apply {
            setOnClickListener { closeCoursewareAndReturnMenu() }
        }

        /** 一行等宽按钮 */
        fun buildActionRow(buttons: List<View>): LinearLayout = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(4), dp(12), if (isLandscape) dp(4) else dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            buttons.forEachIndexed { index, button ->
                button.layoutParams = LinearLayout.LayoutParams(0, dp(48), 1f).apply {
                    marginStart = if (index == 0) 0 else dp(4)
                    marginEnd = if (index == buttons.lastIndex) 0 else dp(4)
                }
                addView(button)
            }
        }

        if (isLandscape) {
            penBar.addView(buildActionRow(listOf(penWidthButton, eraserButton, undoButton)))
            penBar.addView(buildActionRow(listOf(penBackButton, penEndButton)))
            penBar.addView(buildBoardEntryRow())
        } else {
            penBar.addView(buildActionRow(listOf(undoButton, penBackButton, penEndButton)))
            penBar.addView(buildBoardEntryRow())
        }

        modeBar.addView(clearButton)
        for (index in 0 until modeBar.childCount) {
            modeBar.getChildAt(index).layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                if (index > 0) marginStart = dp(4)
            }
        }

        refreshAnnotationBar = {
            colorDots.forEachIndexed { index, dot ->
                val selected = !zoomable.penEraser && zoomable.penColorHex == AnnotationPalette.COLORS[index]
                dot.strokeWidth = if (selected) dp(2) else 0
                dot.scaleX = if (selected) 1.12f else 1f
                dot.scaleY = if (selected) 1.12f else 1f
            }
            eraserButton.backgroundTintList = ColorStateList.valueOf(
                if (zoomable.penEraser) Color.argb(0.22f, 1f, 1f, 1f) else Color.TRANSPARENT
            )
            val hasStrokes = zoomable.annotationCount > 0
            undoButton.isEnabled = zoomable.canUndoAnnotation
            clearButton.isEnabled = hasStrokes
            undoButton.alpha = if (zoomable.canUndoAnnotation) 1f else 0.4f
            clearButton.alpha = if (hasStrokes) 1f else 0.4f
        }

        applyImageCastMode = {
            val penMode = imageCastPenMode
            zoomable.mode = if (penMode) ImageCastMode.Pen else ImageCastMode.Gesture
            updateCastModeButton(modeButton, penMode)
            modeButton.backgroundTintList = ColorStateList.valueOf(
                if (penMode) Color.parseColor("#4DA6FF") else Color.TRANSPARENT
            )
            modeButton.setTextColor(
                if (penMode) {
                    Color.WHITE
                } else {
                    ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface)
                }
            )
            if (sideRailLandscape) rollButton.visibility = if (penMode) View.GONE else View.VISIBLE
            val penRow = penToolsRow
            if (penRow != null) {
                // 平板横屏：手势行常驻底部，画笔工具折成下方第二行随模式显隐
                penRow.visibility = if (penMode) View.VISIBLE else View.GONE
            } else {
                // 工具栏切换做淡入过渡，避免画面跳变
                val showBar = if (penMode) penBar else gestureBar
                val hideBar = if (penMode) gestureBar else penBar
                hideBar.animate().cancel()
                hideBar.visibility = View.GONE
                showBar.visibility = View.VISIBLE
                showBar.alpha = 0f
                showBar.animate().alpha(1f).setDuration(150).start()
            }
            refreshAnnotationBar?.invoke()
        }

        zoomable.penColorHex = imageCastPenColor
        zoomable.penEraser = imageCastPenEraser
        configurePenModeClick(modeButton, { imageCastPenMode }) {
            imageCastPenMode = !imageCastPenMode
            applyImageCastMode?.invoke()
        }
        applyImageCastMode?.invoke()

        if (sideRailLandscape) {
            // 手机横屏：右侧竖栏自上而下排布，左侧空间全部留给图片预览
            val sidePanel = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
                setPadding(0, dp(2), 0, dp(2))
            }
            // Image operations, then writing tools, then classroom/session actions.
            sidePanel.addView(teachingRailRow(rotateButton, captureButton))
            sidePanel.addView(teachingRailRow(modeButton, clearButton))
            arrangeRailPenTools(penBar, paletteRow, penWidthButton, eraserButton, undoButton)
            penToolsRow = penBar
            sidePanel.addView(penBar)
            gestureBackButton.text = "主菜单"
            (rollButton.parent as? ViewGroup)?.removeView(rollButton)
            sidePanel.addView(rollButton, LinearLayout.LayoutParams(-1, dp(44)).apply {
                marginStart = dp(8); marginEnd = dp(8)
            })
            sidePanel.addView(teachingRailRow(gestureBackButton, gestureEndButton))
            applyImageCastMode?.invoke()
            // 多选投屏时提供“上一个 / 媒体列表 / 下一个”，切换无需重新选择文件
            if (mediaQueue.size > 1) {
                sidePanel.addView(buildMediaQueueRow())
            }
            val scroller = ScrollView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(240), ViewGroup.LayoutParams.MATCH_PARENT)
            }
            scroller.addView(sidePanel)
            root.addView(imageHost)
            root.addView(scroller)
        } else if (tabletLandscape) {
            // 平板横屏：控制项拍平成底部横条（与课件投屏页一致），
            // 图片预览因此拿到整屏宽度——原来右侧 240dp 竖栏占了屏宽约 19%。
            val bottomBar = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            }
            val actionRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), dp(2), dp(10), dp(2))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    dp(48)
                )
            }
            // 控件原先挂在模式栏 / 手势栏上，搬进新行前必须先脱离旧父容器
            fun takeOver(view: View) {
                (view.parent as? ViewGroup)?.removeView(view)
            }
            fun addToActionRow(view: View, width: Int, weight: Float = 0f, start: Int = 0, end: Int = 0) {
                takeOver(view)
                view.layoutParams = LinearLayout.LayoutParams(
                    width,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    weight
                ).apply {
                    marginStart = dp(start)
                    marginEnd = dp(end)
                }
                actionRow.addView(view)
            }
            addToActionRow(modeButton, dp(96), end = 6)
            addToActionRow(rollButton, dp(80), end = 6)
            addToActionRow(clearButton, dp(76), end = 6)
            addToActionRow(rotateButton, 0, weight = 1f, end = 6)
            addToActionRow(captureButton, 0, weight = 1f, end = 6)
            addToActionRow(gestureBackButton, 0, weight = 1f, end = 6)
            addToActionRow(gestureEndButton, 0, weight = 1f)

            // 第二行：画笔模式的颜色 / 板擦 / 撤销 / 清空，手势模式下隐藏
            val penRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), 0, dp(10), dp(2))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    dp(44)
                )
                visibility = if (imageCastPenMode) View.VISIBLE else View.GONE
            }
            colorDots.forEach {
                takeOver(it)
                penRow.addView(it)
            }
            // 平板横屏不走 paletteRow，粗细按钮原先只挂在未使用的 penBar 上，
            // 必须搬进这一行，否则画笔模式里看不到粗细切换。
            takeOver(penWidthButton)
            penWidthButton.layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply {
                marginStart = dp(4)
            }
            penRow.addView(penWidthButton)
            listOf(eraserButton, undoButton).forEach { button ->
                takeOver(button)
                button.layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                    marginStart = dp(8)
                }
                penRow.addView(button)
            }
            // 平板横屏把画笔工具拍平成底部横条，penBar 本身不挂到界面上；
            // 必须把黑板/白板入口也放进实际显示的第二行。
            appendBoardButtonsToRow(penRow, ::takeOver)
            penToolsRow = penRow

            bottomBar.addView(AdaptiveToolbar(this, actionRow))
            bottomBar.addView(penRow)
            // 多选投屏时提供“上一个 / 媒体列表 / 下一个”，切换无需重新选择文件
            if (mediaQueue.size > 1) {
                bottomBar.addView(buildMediaQueueRow())
            }
            root.addView(imageHost)
            root.addView(bottomBar)
        } else {
            root.addView(imageHost)
            root.addView(modeBar)
            root.addView(gestureBar)
            root.addView(penBar)
            // 多选投屏时提供“上一个 / 媒体列表 / 下一个”，切换无需重新选择文件
            if (mediaQueue.size > 1) {
                root.addView(buildMediaQueueRow())
            }
        }

        showScreenView(root)
        // Android 15+ 默认边到边绘制，按系统栏留出安全边距，
        // 否则横屏时右侧竖栏顶部的按钮会被状态栏挡住
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(if (immersiveFullscreen) WindowInsetsCompat.Type.displayCutout() else WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(root)

        zoomableImageView = zoomable
        zoomable.onViewportChanged = { scale, centerX, centerY, rotation ->
            signalingClient?.sendCoursewareImageViewport(scale, centerX, centerY, rotation)
        }
        // 笔迹实时同步大屏：本地先落笔渲染，再尽力发送；未连接时静默忽略，不阻塞老师操作
        zoomable.onStrokeBegin = { strokeId, colorHex, width, isEraser, first ->
            signalingClient?.sendAnnotationBegin(strokeId, colorHex, width, isEraser, first)
        }
        zoomable.onStrokePoints = { strokeId, points ->
            signalingClient?.sendAnnotationPoints(strokeId, points)
        }
        zoomable.onStrokeEnd = { strokeId ->
            signalingClient?.sendAnnotationEnd(strokeId)
        }
        zoomable.onAnnotationCountChanged = { saveVisibleFileAnnotations(); refreshAnnotationBar?.invoke() }

        val cached = castImageBitmap
        if (cached != null) {
            setAnnotatedImage(zoomable, cached, 1)
            hintText.visibility = View.GONE
        } else {
            loadImageCastBitmap { bitmap ->
                if (currentScreen != Screen.Courseware ||
                    zoomableImageView !== zoomable ||
                    mediaKindOf(coursewareUrl) != CastMediaKind.Image
                ) {
                    return@loadImageCastBitmap
                }
                if (bitmap != null) {
                    castImageBitmap = bitmap
                    setAnnotatedImage(zoomable, bitmap, 1)
                    hintText.visibility = View.GONE
                } else {
                    hintText.text = "图片预览加载失败，大屏仍会正常显示"
                }
            }
        }
    }

    /**
     * 课件（PDF）播放页：把当前页渲染成位图后交给 ZoomableImageView，
     * 从而完整复用图片投屏的缩放 / 平移 / 画笔能力，并把视口与笔迹按页同步到大屏。
     *
     * 与图片投屏的差异：
     * - 内容来自本地渲染的 PDF 页，翻页时先保存旧页笔迹、再载入新页笔迹；
     * - 视口与画笔消息带页码，大屏端按页处理；
     * - 课件页方向固定，不提供旋转；
     * - 下载或渲染失败时降级为遥控式播放页，保证课堂不中断。
     */
    private fun showPdfCastScreen(title: String) {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.Playback
        coursewareUploadInProgress = false
        // 换课件时讲话计时从 0 开始；同一个课件旋转/重进不清零
        if (presentationTimerUrl != coursewareUrl) {
            presentationTimerUrl = coursewareUrl
            presentationTimer.reset()
        }

        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        // 横屏分两种，与 iOS 端 iPad / 手机的分化一致：
        // - 平板（smallestScreenWidthDp ≥ 600）：控制项收进底部横条，课件占满整屏宽度；
        // - 手机：高度紧张，继续用右侧竖栏，避免多条横向工具条吃掉本就有限的高度。
        val sideRailLandscape = isLandscape && resources.configuration.smallestScreenWidthDp < 600
        val tabletLandscape = isLandscape && !sideRailLandscape
        val root = LinearLayout(this).apply {
            // 只有手机横屏走左右布局（预览占满左侧剩余空间，控制栏收进右侧竖栏）；
            // 平板横屏与竖屏都是上下布局（预览在上，控制项在下）
            orientation = if (sideRailLandscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
        }
        val imageHost = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = if (sideRailLandscape) {
                LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            } else {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            }
        }
        val zoomable = ZoomableImageView(this).apply {
            // 课件默认宽度充满：两侧不留黑边，长页上下拖动查看
            fitMode = ImageFitMode.FitWidth
            // 横向课件（4:3 / 16:9）在横屏舞台上只差一点点放不下时收窄成"整页刚好放下"，
            // 避免底部被裁、一张课件要按两次才翻得过去（对齐 iOS 端 applyCoursewareFit）
            fitPageForWidePages = true
        }
        imageHost.addView(
            zoomable,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        // 竖屏长课件在手机上可能整页可见，而大屏按横屏比例只显示其中一段。
        // 叠加一个半透明框，帮助用户知道当前投屏区域；该层不拦截任何手势。
        val viewportOverlay = CoursewareViewportOverlay(this)
        coursewareViewportOverlay = viewportOverlay
        imageHost.addView(
            viewportOverlay,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        val hintText = TextView(this).apply {
            text = "正在打开课件…"
            setTextColor(Color.WHITE)
            textSize = 14f
            gravity = Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        }
        imageHost.addView(hintText)
        attachViewerConnectionNotice(imageHost)

        var refreshAnnotationBar: (() -> Unit)? = null
        var applyCastMode: (() -> Unit)? = null
        // 平板横屏底部横条的第二行（画笔工具）：非空时由 applyCastMode 随模式显隐
        var penToolsRow: LinearLayout? = null

        // 模式栏：手势 / 画笔切换，常驻显示
        val modeBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(2), dp(12), dp(2))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44))
        }
        val modeButton = compactButton(secondaryButton("画笔"), 13f).apply {
            layoutParams = LinearLayout.LayoutParams(dp(96), dp(40))
        }
        modeBar.addView(modeButton)

        val rollButton = compactButton(studentRollButton("抽学生"), 12f).apply {
            layoutParams = LinearLayout.LayoutParams(dp(80), dp(40)).apply { marginStart = dp(6) }
        }
        modeBar.addView(rollButton)

        // 翻页栏：手势与画笔模式下都常驻，翻页同时更新手机预览与大屏
        val embeddedButton = embeddedVideoButton(reserveSpace = !sideRailLandscape)
        if (!sideRailLandscape && !tabletLandscape) modeBar.addView(embeddedButton)
        val pageBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(4), dp(12), dp(4))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52))
        }
        val pageFont = if (isLandscape) 13f else 14f
        val prevButton = compactButton(secondaryButton("上一屏"), pageFont).apply {
            layoutParams = LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(6) }
        }
        val pageLabel = TextView(this).apply {
            textSize = pageFont
            setSingleLine(true)
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#CCDDEE"))
            layoutParams = LinearLayout.LayoutParams(
                dp(if (isLandscape) 88 else 112),
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        val nextButton = compactButton(secondaryButton("下一屏"), pageFont).apply {
            layoutParams = LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginStart = dp(6) }
        }
        pageBar.addView(prevButton)
        pageBar.addView(pageLabel)
        pageBar.addView(nextButton)

        // 跳页行：左侧输入页码、右侧跳转按钮，做成显性入口，不再藏在页码里；
        // 带备注的 PPTX 在右侧多一个“备注”入口（没有备注时自动隐藏，不占位）。
        val jumpRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(2), dp(12), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(if (isLandscape) 48 else 56)
            )
        }
        val jumpButton = compactButton(primaryButton("快速翻页"), 14f).apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
                marginEnd = dp(8)
            }
        }
        jumpRow.addView(jumpButton)
        // 演讲者视图入口：带备注的 PPTX 才出现（没有备注时自动隐藏，不占位）
        val presentationButton = compactButton(secondaryButton("演讲"), 12f).apply {
            layoutParams = LinearLayout.LayoutParams(dp(76), ViewGroup.LayoutParams.MATCH_PARENT)
            setOnClickListener { coursewarePresenter.show() }
            lectureNotes.attach(this)
        }
        jumpRow.addView(presentationButton)

        // 手势模式工具栏（课件页方向固定，不提供旋转）
        val gestureBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(4), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        val gestureBackButton = compactButton(primaryButton("返回主菜单"), 14f).apply {
            layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply { marginEnd = dp(6) }
            setOnClickListener { pauseCoursewareAndReturnMenu() }
        }
        gestureBar.addView(gestureBackButton)
        val gestureEndButton = compactButton(secondaryButton("结束投屏"), 14f).apply {
            layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply { marginStart = dp(6) }
            setOnClickListener { closeCoursewareAndReturnMenu() }
        }
        gestureBar.addView(gestureEndButton)
        // 画笔模式工具栏：颜色 / 板擦 + 撤销 / 清空
        val penBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        val paletteRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(4), dp(12), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        // 横屏右侧面板较窄，缩小色点并收紧间距，保证 5 个颜色都完整显示
        val dotSize = if (isLandscape) dp(34) else dp(40)
        val dotMargin = if (isLandscape) dp(4) else dp(6)
        val colorDots = mutableListOf<MaterialButton>()
        AnnotationPalette.COLORS.forEach { colorHex ->
            val dot = MaterialButton(this).apply {
                layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply { marginEnd = dotMargin }
                cornerRadius = dotSize / 2
                insetTop = 0
                insetBottom = 0
                minWidth = 0
                minimumWidth = 0
                minHeight = 0
                minimumHeight = 0
                setPadding(0, 0, 0, 0)
                backgroundTintList = ColorStateList.valueOf(Color.parseColor(colorHex))
                strokeColor = ColorStateList.valueOf(Color.WHITE)
                setOnClickListener {
                    zoomable.penColorHex = colorHex
                    zoomable.penEraser = false
                    imageCastPenColor = colorHex
                    imageCastPenEraser = false
                    refreshAnnotationBar?.invoke()
                }
            }
            colorDots.add(dot)
            paletteRow.addView(dot)
        }
        // 笔画粗细：图标按钮循环切换（细 / 中 / 粗），设置持久化，两个画面共用
        PenSettings.index = getSharedPreferences("myclass_ui", MODE_PRIVATE).getInt("penWidth", PenSettings.index)
        val penWidthButton = PenWidthButton(this).apply {
            layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply { marginEnd = dotMargin }
            level = PenSettings.index
            onCycle = {
                PenSettings.cycle()
                level = PenSettings.index
                getSharedPreferences("myclass_ui", MODE_PRIVATE).edit().putInt("penWidth", PenSettings.index).apply()
                refreshAnnotationBar?.invoke()
            }
        }
        val eraserButton = annotationToolButton("板擦").apply {
            setOnClickListener {
                zoomable.penEraser = !zoomable.penEraser
                imageCastPenEraser = zoomable.penEraser
                refreshAnnotationBar?.invoke()
            }
        }
        if (isLandscape) {
            // 横屏把板擦移到下一行，否则颜色按钮会被挤出屏幕
            penBar.addView(paletteRow)
        } else {
            eraserButton.layoutParams = LinearLayout.LayoutParams(dp(76), dp(40))
            paletteRow.addView(penWidthButton)
            paletteRow.addView(eraserButton)
            penBar.addView(paletteRow)
        }

        val undoButton = annotationToolButton("撤销").apply {
            setOnClickListener {
                if (zoomable.undoAnnotation()) {
                    signalingClient?.sendAnnotationUndo(coursewarePage)
                }
            }
        }
        zoomable.onStylusShortcut = { action ->
            if (action == 1) undoButton.performClick()
            else {
                val index = AnnotationPalette.COLORS.indexOf(zoomable.penColorHex)
                colorDots[(index + 1) % colorDots.size].performClick()
            }
        }
        val clearButton = annotationToolButton("清空").apply {
            setOnClickListener {
                if (zoomable.clearAnnotations()) {
                    signalingClient?.sendAnnotationClear(coursewarePage)
                }
            }
        }
        val penBackButton = annotationToolButton("返回主菜单").apply {
            setOnClickListener { pauseCoursewareAndReturnMenu() }
        }
        val penEndButton = annotationToolButton("结束投屏").apply {
            setOnClickListener { closeCoursewareAndReturnMenu() }
        }

        /** 一行等宽按钮 */
        fun buildActionRow(buttons: List<View>): LinearLayout = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(4), dp(12), if (isLandscape) dp(4) else dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            buttons.forEachIndexed { index, button ->
                button.layoutParams = LinearLayout.LayoutParams(0, dp(48), 1f).apply {
                    marginStart = if (index == 0) 0 else dp(4)
                    marginEnd = if (index == buttons.lastIndex) 0 else dp(4)
                }
                addView(button)
            }
        }

        if (isLandscape) {
            // 横屏右侧面板较窄：拆成两行，避免"返回主菜单"这类长文字被截断
            penBar.addView(buildActionRow(listOf(penWidthButton, eraserButton, undoButton)))
            penBar.addView(buildActionRow(listOf(penBackButton, penEndButton)))
            penBar.addView(buildBoardEntryRow())
        } else {
            penBar.addView(buildActionRow(listOf(undoButton, penBackButton, penEndButton)))
            penBar.addView(buildBoardEntryRow())
        }

        modeBar.addView(clearButton)
        for (index in 0 until modeBar.childCount) {
            modeBar.getChildAt(index).layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                if (index > 0) marginStart = dp(4)
            }
        }

        refreshAnnotationBar = {
            colorDots.forEachIndexed { index, dot ->
                val selected = !zoomable.penEraser && zoomable.penColorHex == AnnotationPalette.COLORS[index]
                dot.strokeWidth = if (selected) dp(2) else 0
                dot.scaleX = if (selected) 1.12f else 1f
                dot.scaleY = if (selected) 1.12f else 1f
            }
            eraserButton.backgroundTintList = ColorStateList.valueOf(
                if (zoomable.penEraser) Color.argb(0.22f, 1f, 1f, 1f) else Color.TRANSPARENT
            )
            val hasStrokes = zoomable.annotationCount > 0
            undoButton.isEnabled = zoomable.canUndoAnnotation
            clearButton.isEnabled = hasStrokes
            undoButton.alpha = if (zoomable.canUndoAnnotation) 1f else 0.4f
            clearButton.alpha = if (hasStrokes) 1f else 0.4f
        }

        applyCastMode = {
            val penMode = imageCastPenMode
            zoomable.mode = if (penMode) ImageCastMode.Pen else ImageCastMode.Gesture
            updateCastModeButton(modeButton, penMode)
            modeButton.backgroundTintList = ColorStateList.valueOf(
                if (penMode) Color.parseColor("#4DA6FF") else Color.TRANSPARENT
            )
            modeButton.setTextColor(
                if (penMode) {
                    Color.WHITE
                } else {
                    ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface)
                }
            )
            if (sideRailLandscape) rollButton.visibility = if (penMode) View.GONE else View.VISIBLE
            val penRow = penToolsRow
            if (penRow != null) {
                // 平板横屏：翻页/模式行常驻底部，画笔工具折成下方第二行随模式显隐
                penRow.visibility = if (penMode) View.VISIBLE else View.GONE
            } else {
                // 工具栏切换做淡入过渡，避免画面跳变
                val showBar = if (penMode) penBar else gestureBar
                val hideBar = if (penMode) gestureBar else penBar
                hideBar.animate().cancel()
                hideBar.visibility = View.GONE
                showBar.visibility = View.VISIBLE
                showBar.alpha = 0f
                showBar.animate().alpha(1f).setDuration(150).start()
            }
            refreshAnnotationBar?.invoke()
        }

        // ---- 翻页与内容加载 ----

        fun updatePageBar() {
            embeddedVideos.refresh()
            lectureNotes.refresh()
            coursewarePresenter.refresh()
            val total = coursewarePdf?.pageCount?.takeIf { it > 0 } ?: coursewarePageCount
            pageLabel.text = "第 ${displayedCoursewarePage()} / ${displayedCoursewareCount()} 页"
            val canPrev = coursewarePage > 1
            val canNext = coursewarePage < total
            prevButton.isEnabled = canPrev
            nextButton.isEnabled = canNext
            prevButton.alpha = if (canPrev) 1f else 0.4f
            nextButton.alpha = if (canNext) 1f else 0.4f
        }

        fun degradeToRemoteControl(message: String) {
            coursewarePdfFailed = true
            coursewarePdfFailedUrl = coursewareUrl
            coursewarePdfFailureMessage = message
            releaseMediaCastViews()
            toast(message)
            showCoursewareScreen(title, isUploading = false)
        }

        fun showPage(target: Int, notifyRemote: Boolean, atBottom: Boolean = false) {
            val total = coursewarePdf?.pageCount ?: 0
            if (total <= 0) return
            val page = target.coerceIn(1, total)
            if (page != coursewarePage) {
                saveVisibleFileAnnotations()
                coursewarePage = page
            }
            coursewarePageCount = total
            updatePageBar()
            if (notifyRemote) {
                signalingClient?.sendCoursewarePage(page)
            }
            // 演讲者视图的“上一页 / 下一页”直接按页切换，不走逐屏滚动
            coursewarePdfShowPage = { next -> showPage(next, notifyRemote = true) }

            val cached = coursewarePdfBitmaps[page]
            if (cached != null) {
                setAnnotatedImage(zoomable, cached, page, atBottom)
                hintText.visibility = View.GONE
                return
            }
            hintText.visibility = View.VISIBLE
            hintText.text = "正在渲染第 ${coursewarePages()?.slide(page) ?: page} 页…"
            renderPdfPageAsync(page) { bitmap ->
                // 渲染完成前老师可能已经翻走或退出，此时直接丢弃结果
                if (currentScreen != Screen.Courseware ||
                    coursewareSubScreen != CoursewareSubScreen.Playback ||
                    coursewarePage != page || zoomableImageView !== zoomable
                ) {
                    bitmap?.recycle()
                    return@renderPdfPageAsync
                }
                if (bitmap == null) {
                    hintText.text = "第 ${coursewarePages()?.slide(page) ?: page} 页渲染失败，可重新翻页重试"
                    return@renderPdfPageAsync
                }
                rememberPdfBitmap(page, bitmap)
                setAnnotatedImage(zoomable, bitmap, page, atBottom)
                hintText.visibility = View.GONE
            }
        }

        /**
         * 翻页 / 音量键的统一入口：长页面课件下先"翻一屏"（向下/向上滚动），
         * 滚到页面边界后再按才真正翻页；处于放大状态时直接翻页并由换图逻辑复位缩放。
         */
        fun pagingOrStep(delta: Int) {
            if (zoomable.requestScreenStep(delta)) {
                // 向前翻页（delta<0）落在上一页底部，方便继续向上回顾；向后翻页仍从顶部开始
                showPage(coursewarePage + delta, notifyRemote = true, atBottom = delta < 0)
            }
        }

        fun openAndShow() {
            val openingUrl = coursewareUrl
            val absolute = absoluteCoursewareUrl(openingUrl)
            if (absolute.isNullOrBlank()) {
                degradeToRemoteControl("课件地址无效，已切换为遥控模式")
                return
            }
            val renderer = coursewarePdfRenderer
                ?: CoursewarePdfRenderer(this, coursewareHttpClient).also { coursewarePdfRenderer = it }
            val cacheKey = coursewareCacheKey()
            hintText.visibility = View.VISIBLE
            hintText.text = if (renderer.isCached(cacheKey)) "正在打开课件…" else "正在下载课件…"
            Thread {
                var failure = ""
                val opened = runCatching {
                    renderer.openBlocking(absolute, cacheKey) { percent ->
                        runOnUiThread {
                            if (currentScreen == Screen.Courseware &&
                                coursewareSubScreen == CoursewareSubScreen.Playback && zoomableImageView === zoomable
                            ) {
                                hintText.text = "正在下载课件… $percent%"
                            }
                        }
                    }
                }.onFailure {
                    failure = it.message.orEmpty().take(160)
                    Log.w(logTag, "课件打开失败", it)
                }.getOrNull()
                runOnUiThread {
                    if (currentScreen != Screen.Courseware ||
                        coursewareSubScreen != CoursewareSubScreen.Playback || coursewareUrl != openingUrl || zoomableImageView !== zoomable
                    ) {
                        opened?.close()
                        return@runOnUiThread
                    }
                    if (opened == null || opened.pageCount <= 0) {
                        opened?.close()
                        degradeToRemoteControl("手机预览加载失败，可重新加载；大屏播放不受影响。\n$failure")
                        return@runOnUiThread
                    }
                    if (coursewarePdfOpenedKey != cacheKey) {
                        // Page bitmaps belong to this PDF; saved notes may already
                        // have arrived while the download was still in progress.
                        coursewarePdfBitmaps.values.forEach { runCatching { it.recycle() } }
                        coursewarePdfBitmaps.clear()
                        coursewarePdfOpenedKey = cacheKey
                        // Keep the page selected before the PDF finishes opening.
                        // The teacher may have chosen “continue from page N”.
                        coursewarePage = coursewarePage.coerceAtLeast(1)
                    }
                    coursewarePdf?.close()
                    coursewarePdf = opened
                    opened.pages?.let { coursewareMappings[openingUrl] = it }
                    coursewarePage = coursewarePage.coerceIn(1, opened.pageCount)
                    showPage(coursewarePage, notifyRemote = false)
                }
            }.start()
        }

        prevButton.setOnClickListener { pagingOrStep(-1) }
        nextButton.setOnClickListener { pagingOrStep(1) }
        // 点动翻页：点击屏幕左半边向前翻、右半边向后翻，与「上一屏 / 下一屏」走同一条路径
        // （长页课件仍是先逐屏滚动、滚到边界才真正翻页，放大状态下直接翻页）
        zoomable.onPageTap = { direction -> pagingOrStep(direction) }
        jumpButton.setOnClickListener {
            showQuickPagePicker(jumpButton) { physical -> showPage(physical, notifyRemote = true) }
        }

        zoomable.penColorHex = imageCastPenColor
        zoomable.penEraser = imageCastPenEraser
        configurePenModeClick(modeButton, { imageCastPenMode }) {
            imageCastPenMode = !imageCastPenMode
            applyCastMode?.invoke()
        }
        applyCastMode?.invoke()

        if (sideRailLandscape) {
            // 手机横屏：右侧竖栏自上而下排布——模式 / 翻页 / 跳页 / 工具栏，左侧空间全部留给课件预览
            val sidePanel = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
                setPadding(0, dp(2), 0, dp(2))
            }
            // Keep both page directions together; the page count is a compact label.
            (pageLabel.parent as? ViewGroup)?.removeView(pageLabel)
            pageLabel.layoutParams = LinearLayout.LayoutParams(-1, dp(24))
            sidePanel.addView(pageLabel)
            sidePanel.addView(teachingRailRow(prevButton, nextButton))
            // Optional video/notes share the quick-navigation group. GONE means no slot.
            sidePanel.addView(teachingRailRow(jumpButton, presentationButton, embeddedButton))
            sidePanel.addView(teachingRailRow(modeButton, clearButton))
            arrangeRailPenTools(penBar, paletteRow, penWidthButton, eraserButton, undoButton)
            penToolsRow = penBar
            sidePanel.addView(penBar)
            gestureBackButton.text = "主菜单"
            (rollButton.parent as? ViewGroup)?.removeView(rollButton)
            sidePanel.addView(rollButton, LinearLayout.LayoutParams(-1, dp(44)).apply {
                marginStart = dp(8); marginEnd = dp(8)
            })
            sidePanel.addView(teachingRailRow(gestureBackButton, gestureEndButton))
            applyCastMode?.invoke()
            // 竖栏控件较多，包一层滚动容器，避免小屏横屏时底部按钮被挤出屏幕
            val scroller = ScrollView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(240), ViewGroup.LayoutParams.MATCH_PARENT)
            }
            scroller.addView(sidePanel)
            root.addView(imageHost)
            root.addView(scroller)
        } else if (tabletLandscape) {
            // 平板横屏：控制项拍平成底部横条（对齐 iOS「控制项收进屏幕底部横条，课件占满整屏」），
            // 课件因此拿到整屏宽度——原来右侧 240dp 竖栏占了屏宽约 19%；
            // 画笔工具一行放不下时折成第二行，与 iOS 画笔模式的自动折行一致。
            val bottomBar = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            }
            val pageRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), dp(2), dp(10), dp(2))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    dp(48)
                )
            }
            // 这些控件原先挂在模式栏 / 翻页栏 / 跳页行 / 手势栏上，搬进新行前必须先脱离旧父容器，
            // 否则 addView 会抛 "The specified child already has a parent"。
            fun takeOver(view: View) {
                (view.parent as? ViewGroup)?.removeView(view)
            }
            // 把原先分散在模式栏 / 翻页栏 / 跳页行 / 手势栏里的控件搬进同一行
            fun addToPageRow(view: View, width: Int, weight: Float = 0f, start: Int = 0, end: Int = 0) {
                takeOver(view)
                view.layoutParams = LinearLayout.LayoutParams(
                    width,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    weight
                ).apply {
                    marginStart = dp(start)
                    marginEnd = dp(end)
                }
                pageRow.addView(view)
            }
            addToPageRow(modeButton, dp(96), end = 6)
            addToPageRow(rollButton, dp(80), end = 6)
            addToPageRow(clearButton, dp(76), end = 6)
            addToPageRow(embeddedButton, dp(76), end = 6)
            addToPageRow(presentationButton, dp(64), end = 6)
            addToPageRow(prevButton, 0, weight = 1f, end = 6)
            addToPageRow(pageLabel, dp(88))
            addToPageRow(nextButton, 0, weight = 1f, start = 6)
            addToPageRow(jumpButton, 0, weight = 1f, end = 8)
            addToPageRow(gestureBackButton, 0, weight = 1f, end = 6)
            addToPageRow(gestureEndButton, 0, weight = 1f, start = 6)

            // 第二行：画笔模式的颜色 / 板擦 / 撤销 / 清空，手势模式下隐藏
            val penRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), 0, dp(10), dp(2))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    dp(44)
                )
                visibility = if (imageCastPenMode) View.VISIBLE else View.GONE
            }
            colorDots.forEach {
                takeOver(it)
                penRow.addView(it)
            }
            // 同图片投屏：平板横屏的画笔行也要带上粗细按钮。
            takeOver(penWidthButton)
            penWidthButton.layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply {
                marginStart = dp(4)
            }
            penRow.addView(penWidthButton)
            listOf(eraserButton, undoButton).forEach { button ->
                takeOver(button)
                button.layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                    marginStart = dp(8)
                }
                penRow.addView(button)
            }
            // 平板横屏的画笔工具栏是单独的底部行，penBar 只在手机/竖屏使用。
            appendBoardButtonsToRow(penRow, ::takeOver)
            penToolsRow = penRow

            bottomBar.addView(AdaptiveToolbar(this, pageRow))
            bottomBar.addView(penRow)
            root.addView(imageHost)
            root.addView(bottomBar)
        } else {
            root.addView(imageHost)
            root.addView(modeBar)
            root.addView(pageBar)
            root.addView(jumpRow)
            root.addView(gestureBar)
            root.addView(penBar)
        }

        showScreenView(root)
        // Android 15+（targetSdk 35）默认边到边绘制，内容会延伸到系统栏下方。
        // 这里按系统栏给根布局留出安全边距，否则横屏时右侧竖栏顶部的按钮会被状态栏压住。
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(if (immersiveFullscreen) WindowInsetsCompat.Type.displayCutout() else WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(root)

        zoomableImageView = zoomable
        // 视口与笔迹都带页码，大屏端按页处理；课件页方向固定，旋转恒为 0
        zoomable.onViewportChanged = { scale, centerX, centerY, _ ->
            refreshCoursewareViewportOverlay()
            signalingClient?.sendCoursewareImageViewport(
                scale = scale,
                centerX = centerX,
                centerY = centerY,
                rotationDegrees = 0,
                page = coursewarePage,
                progress = true
            )
        }
        imageHost.doOnLayout {
            refreshCoursewareViewportOverlay()
        }
        zoomable.stylusHoverPointerEnabled = true
        zoomable.onHoverPointerChanged = { signalingClient?.sendHoverPointer(it, page = coursewarePage) ?: false }
        zoomable.onStrokeBegin = { strokeId, colorHex, width, isEraser, first ->
            signalingClient?.sendAnnotationBegin(strokeId, colorHex, width, isEraser, first, coursewarePage)
        }
        zoomable.onStrokePoints = { strokeId, points ->
            signalingClient?.sendAnnotationPoints(strokeId, points, coursewarePage)
        }
        zoomable.onStrokeEnd = { strokeId ->
            signalingClient?.sendAnnotationEnd(strokeId, coursewarePage)
        }
        zoomable.onAnnotationCountChanged = { saveVisibleFileAnnotations(); refreshAnnotationBar?.invoke() }
        coursewarePdfPaging = { delta -> pagingOrStep(delta) }

        if ((coursewarePdf?.pageCount ?: 0) > 0) {
            showPage(coursewarePage, notifyRemote = false)
        } else {
            openAndShow()
        }
    }

    /** 后台渲染指定页（1 基），结果在主线程回调；失败回调 null */
    private fun renderPdfPageAsync(page: Int, onDone: (Bitmap?) -> Unit) {
        val pdf = coursewarePdf
        if (pdf == null) {
            onDone(null)
            return
        }
        Thread {
            val bitmap = runCatching { pdf.renderPage(page - 1, CoursewarePdfRenderer.DEFAULT_MAX_EDGE) }
                .onFailure { Log.w(logTag, "课件第 $page 页渲染失败", it) }
                .getOrNull()
            runOnUiThread { onDone(bitmap) }
        }.start()
    }

    /** 记住刚渲染的页位图，并回收远离当前页的位图，避免多页堆积造成内存压力 */
    private fun rememberPdfBitmap(page: Int, bitmap: Bitmap) {
        val previous = coursewarePdfBitmaps.put(page, bitmap)
        if (previous != null && previous != bitmap) {
            runCatching { previous.recycle() }
        }
        val keep = setOf(page - 1, page, page + 1)
        val iterator = coursewarePdfBitmaps.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.key !in keep) {
                runCatching { entry.value.recycle() }
                iterator.remove()
            }
        }
    }

    /** 释放课件渲染资源：关闭 PDF 句柄并回收全部页位图 */
    private fun releaseCoursewarePdf() {
        coursewarePdfPaging = null
        coursewarePdfShowPage = null
        coursewarePdf?.close()
        coursewarePdf = null
        coursewarePdfBitmaps.values.forEach { runCatching { it.recycle() } }
        coursewarePdfBitmaps.clear()
    }

    private val maxImagePreviewEdge = 2048
    private val logTag = "MyClass"

    /** 优先用手机本地原文件做预览（省流量），取不到时再回退到服务器地址 */
    private fun loadImageCastBitmap(onLoaded: (Bitmap?) -> Unit) {
        val localUri = coursewareLocalUri
        val remoteUrl = coursewareUrl
        Thread {
            var bitmap = localUri?.let { uri ->
                runCatching { decodeBitmapFromUri(uri) }
                    .onFailure { Log.w(logTag, "本地图片预览解码失败", it) }
                    .getOrNull()
            }
            if (bitmap == null) {
                bitmap = runCatching { decodeBitmapFromUrl(remoteUrl) }
                    .onFailure { Log.w(logTag, "服务器图片预览下载失败", it) }
                    .getOrNull()
            }
            runOnUiThread { onLoaded(bitmap) }
        }.start()
    }

    private fun decodeBitmapFromUri(uri: Uri): Bitmap? =
        ImageBitmapDecoder.decode(maxImagePreviewEdge) {
            contentResolver.openInputStream(uri)
        }

    /**
     * 课件接口返回的是站内相对地址（形如 /myclass/public/courseware/xxx.jpg），
     * 必须补成绝对地址才能下载。注意相对地址里已包含部署前缀，
     * 直接拼接 SERVER_BASE_URL 会得到重复前缀，因此只取 BASE_URL 的协议+主机部分。
     */
    private fun absoluteCoursewareUrl(url: String): String? {
        if (url.startsWith("http://", true) || url.startsWith("https://", true)) {
            return url
        }
        val origin = Regex("^https?://[^/]+", RegexOption.IGNORE_CASE)
            .find(serverBaseUrl().trim())?.value ?: return null
        return if (url.startsWith("/")) origin + url else "$origin/$url"
    }

    private fun decodeBitmapFromUrl(url: String): Bitmap? {
        if (url.isBlank()) return null
        val absolute = absoluteCoursewareUrl(url) ?: return null
        val request = Request.Builder().url(absolute).build()
        val bytes = coursewareHttpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) null else response.body?.bytes()
        } ?: return null
        return ImageBitmapDecoder.decode(maxImagePreviewEdge) { bytes.inputStream() }
    }

    /** 视频投屏界面：手机端作为遥控器控制大屏播放（不重复下载视频，也不产生两处声音） */
    private fun showVideoCastScreen(title: String) {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.Playback
        coursewareUploadInProgress = false

        val root = baseColumn().apply {
            setPadding(dp(24), dp(24), dp(24), dp(24))
        }
        root.addView(titleText(title, 20f))

        val statusText = bodyText("正在等待大屏返回播放状态...").apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        root.addView(statusText)

        val playPause = primaryButton("播放").apply {
            textSize = 20f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(76)
            ).apply { topMargin = dp(24) }
            setOnClickListener { signalingClient?.sendCoursewareVideoControl("toggle") }
        }
        root.addView(playPause)

        val seekRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(56)
            ).apply { topMargin = dp(12) }
        }
        seekRow.addView(compactButton(secondaryButton("−10 秒"), 14f).apply {
            layoutParams = LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.MATCH_PARENT,
                1f
            ).apply { marginEnd = dp(8) }
            setOnClickListener { seekVideoBy(-10.0) }
        })
        seekRow.addView(compactButton(secondaryButton("+10 秒"), 14f).apply {
            layoutParams = LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.MATCH_PARENT,
                1f
            ).apply { marginStart = dp(8) }
            setOnClickListener { seekVideoBy(10.0) }
        })
        root.addView(seekRow)

        val seekBar = SeekBar(this).apply {
            max = 1000
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(16) }
        }
        root.addView(seekBar)

        val timeText = TextView(this).apply {
            text = "0:00 / 0:00"
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_muted))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        root.addView(timeText)

        // 音量控制行：静音开关 + 音量滑块（0~100）。遥控大屏音量，浏览器静音限制由大屏端自行兜底
        var lastVolumeSendAt = 0L
        val muteButton = secondaryButton(if (videoMuted) "🔇" else "🔊").apply {
            textSize = 20f
            layoutParams = LinearLayout.LayoutParams(
                dp(68),
                dp(56)
            )
            setOnClickListener {
                val muted = !videoMuted
                videoMuted = muted
                text = if (muted) "🔇" else "🔊"
                signalingClient?.sendCoursewareVideoControl("mute", muted = muted)
            }
        }
        val volumeSeekBar = SeekBar(this).apply {
            max = 100
            progress = videoVolumePercent.coerceIn(0, 100)
            layoutParams = LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                1f
            ).apply { marginStart = dp(12) }
        }
        volumeSeekBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                videoVolumePercent = progress
                if (progress <= 0) videoMuted = true
                // 拖动中节流发送，避免 WebSocket 消息过密
                val now = System.currentTimeMillis()
                if (now - lastVolumeSendAt >= 120L) {
                    lastVolumeSendAt = now
                    signalingClient?.sendCoursewareVideoControl("volume", volume = progress)
                }
            }

            override fun onStartTrackingTouch(bar: SeekBar?) {
                videoUserVolumeScrubbing = true
            }

            override fun onStopTrackingTouch(bar: SeekBar?) {
                videoUserVolumeScrubbing = false
                val progress = bar?.progress ?: return
                videoVolumePercent = progress
                if (progress <= 0) videoMuted = true
                signalingClient?.sendCoursewareVideoControl("volume", volume = progress)
            }
        })
        root.addView(
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(6) }
                addView(muteButton)
                addView(volumeSeekBar)
            }
        )

        seekBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (fromUser && videoDuration > 0.0) {
                    val seconds = progress / 1000.0 * videoDuration
                    timeText.text = "${formatMediaTime(seconds)} / ${formatMediaTime(videoDuration)}"
                }
            }

            override fun onStartTrackingTouch(bar: SeekBar?) {
                videoUserScrubbing = true
            }

            override fun onStopTrackingTouch(bar: SeekBar?) {
                videoUserScrubbing = false
                val progress = bar?.progress ?: return
                if (videoDuration > 0.0) {
                    signalingClient?.sendCoursewareVideoControl(
                        "seek",
                        progress / 1000.0 * videoDuration
                    )
                }
            }
        })

        // 多选投屏时提供“上一个 / 媒体列表 / 下一个”，切换无需重新选择文件
        root.addView(studentRollButton())
        if (mediaQueue.size > 1) {
            root.addView(buildMediaQueueRow())
        }

        root.addView(primaryButton("返回主菜单").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply { topMargin = dp(20) }
            setOnClickListener { pauseCoursewareAndReturnMenu() }
        })
        root.addView(secondaryButton("结束播放").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply { topMargin = dp(12) }
            setOnClickListener { closeCoursewareAndReturnMenu() }
        })
        root.addView(versionLabel())

        // 横屏时内容可能超过屏幕高度，用滚动容器兜底
        showScreenView(
            ScrollView(this).apply {
                isFillViewport = true
                addView(root)
            }
        )

        videoPlayPauseButton = playPause
        videoSeekBar = seekBar
        videoTimeText = timeText
        videoCastStatusText = statusText
        videoVolumeSeekBar = volumeSeekBar
        videoMuteButton = muteButton
        updateVideoCastUi()
        // 探活：大屏端即使不认识该 action 也会回传一次当前播放状态
        signalingClient?.sendCoursewareVideoControl("query")
    }

    /** 投屏中的媒体切换行：上一个 / 媒体列表 / 下一个 */
    private fun buildMediaQueueRow(): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(52)
            ).apply { topMargin = dp(10) }
            addView(compactButton(secondaryButton("◀ 上一个"), 13f).apply {
                layoutParams = LinearLayout.LayoutParams(
                    0,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    1f
                ).apply { marginEnd = dp(6) }
                setOnClickListener { switchMediaQueueBy(-1) }
            })
            addView(compactButton(primaryButton(mediaQueuePositionText()), 13f).apply {
                layoutParams = LinearLayout.LayoutParams(
                    0,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    1f
                ).apply {
                    marginStart = dp(6)
                    marginEnd = dp(6)
                }
                setOnClickListener { showMediaQueueScreen() }
            })
            addView(compactButton(secondaryButton("下一个 ▶"), 13f).apply {
                layoutParams = LinearLayout.LayoutParams(
                    0,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    1f
                ).apply { marginStart = dp(6) }
                setOnClickListener { switchMediaQueueBy(1) }
            })
        }

    /** 本机图片视频队列页：点按即可切换投屏内容 */
    private fun showMediaQueueScreen() {
        currentScreen = Screen.Courseware
        coursewareSubScreen = CoursewareSubScreen.MediaQueue
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        val listColumn = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        mediaQueue.forEachIndexed { index, item ->
            val label = buildString {
                append("${index + 1}. ")
                append(item.remoteTitle.ifBlank { item.name })
                append("  ")
                append(
                    when {
                        index == mediaQueueIndex -> "● 正在投屏"
                        item.remoteUrl.isNotBlank() -> "已就绪"
                        item.state == MediaQueueState.Uploading -> "上传中"
                        item.state == MediaQueueState.Failed -> "上传失败，点按重试"
                        else -> "待上传"
                    }
                )
            }
            listColumn.addView(secondaryButton(label).apply {
                maxLines = 2
                setSingleLine(false)
                ellipsize = TextUtils.TruncateAt.END
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { if (index > 0) topMargin = dp(6) }
                setOnClickListener { castMediaQueueItem(index) }
            })
        }
        if (mediaQueue.isEmpty()) {
            listColumn.addView(bodyText("还没有选择图片或视频").apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(24) }
            })
        }

        val scrollView = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            ).apply { topMargin = dp(16) }
            addView(listColumn)
        }

        val backBtn = primaryButton(if (coursewareUrl.isNotBlank()) "返回投屏" else "返回").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            )
            setOnClickListener {
                if (coursewareUrl.isNotBlank()) {
                    showCoursewareScreen(title = coursewareTitle, isUploading = false)
                } else {
                    showMediaCastSourceScreen()
                }
            }
        }
        val reselectBtn = secondaryButton("重新选择文件").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(58)
            ).apply { topMargin = dp(12) }
            setOnClickListener { launchMediaPicker() }
        }

        if (isLandscape) {
            val root = landscapeRoot().apply {
                setPadding(dp(24), dp(16), dp(24), dp(16))
            }
            val leftPanel = baseColumn().apply {
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
                    marginEnd = dp(20)
                }
            }
            leftPanel.addView(titleText("图片视频列表", 22f))
            leftPanel.addView(scrollView)
            val rightPanel = baseColumn().apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginStart = dp(20)
                }
            }
            rightPanel.addView(backBtn)
            rightPanel.addView(reselectBtn)
            rightPanel.addView(versionLabel())
            root.addView(leftPanel)
            root.addView(rightPanel)
            showScreenView(root)
        } else {
            val root = baseColumn().apply {
                setPadding(dp(28), dp(32), dp(28), dp(32))
            }
            root.addView(titleText("图片视频列表", 28f))
            root.addView(scrollView)
            root.addView(backBtn)
            root.addView(reselectBtn)
            root.addView(versionLabel())
            showScreenView(root)
        }
    }

    /** 用大屏回传的状态刷新遥控器界面 */
    private fun updateVideoCastUi() {
        val playPause = videoPlayPauseButton ?: return
        val seekBar = videoSeekBar ?: return
        val timeText = videoTimeText ?: return
        val statusText = videoCastStatusText ?: return

        playPause.text = if (videoPlaying) "暂停" else "播放"
        statusText.text = when {
            !roomJoined -> "正在重新连接教室端..."
            videoDuration <= 0.0 -> "大屏正在加载视频..."
            videoPlaying -> if (videoMuted) "大屏正在播放（已静音）" else "大屏正在播放"
            else -> "大屏已暂停"
        }
        if (!videoUserScrubbing) {
            seekBar.progress = if (videoDuration > 0.0) {
                ((videoPosition / videoDuration) * 1000.0).toInt().coerceIn(0, 1000)
            } else {
                0
            }
        }
        val durationText = if (videoDuration > 0.0) formatMediaTime(videoDuration) else "--:--"
        timeText.text = "${formatMediaTime(videoPosition)} / $durationText"
        updateVolumeRowUi()
    }

    /** 用最近收到的大屏音量/静音状态刷新音量控制行 */
    private fun updateVolumeRowUi() {
        videoMuteButton?.text = if (videoMuted) "🔇" else "🔊"
        val bar = videoVolumeSeekBar ?: return
        if (!videoUserVolumeScrubbing) {
            bar.progress = videoVolumePercent.coerceIn(0, 100)
        }
    }

    private fun seekVideoBy(deltaSeconds: Double) {
        if (videoDuration <= 0.0) {
            toast("暂未获取到视频时长")
            return
        }
        val target = (videoPosition + deltaSeconds).coerceIn(0.0, videoDuration)
        videoPosition = target
        signalingClient?.sendCoursewareVideoControl("seek", target)
        updateVideoCastUi()
    }

    private fun formatMediaTime(seconds: Double): String {
        val total = seconds.coerceAtLeast(0.0).toLong()
        val minutes = total / 60
        val secs = total % 60
        return if (minutes >= 60) {
            String.format("%d:%02d:%02d", minutes / 60, minutes % 60, secs)
        } else {
            String.format("%d:%02d", minutes, secs)
        }
    }

    /** 结束图片/视频投屏时释放预览资源与界面引用 */
    private fun resetMediaCastState() {
        embeddedVideos.detach()
        lectureNotes.detach()
        coursewarePresenter.dismiss()
        coursewareLocalUri = null
        castImageBitmap = null
        zoomableImageView?.releaseAnnotationLayer()
        zoomableImageView = null
        coursewareViewportOverlay = null
        imageCastPenMode = false
        imageCastPenEraser = false
        releaseCoursewarePdf()
        coursewarePdfStrokes.clear()
        coursewareClearHistory.clear()
        annotationsFile = ""
        renderedAnnotationsFile = ""
        renderedAnnotationsPage = 0
        coursewarePdfOpenedKey = ""
        coursewarePdfFailed = false
        coursewarePdfFailedUrl = ""
        coursewarePdfFailureMessage = ""
        videoPlaying = false
        videoPosition = 0.0
        videoDuration = 0.0
        videoUserScrubbing = false
        videoPlayPauseButton = null
        videoSeekBar = null
        videoTimeText = null
        videoCastStatusText = null
    }

    /** 重连提示去重：弱网下连接可能反复抖动，不必每次都弹提示打扰老师 */
    private fun showCoursewareReconnectToast() {
        val now = System.currentTimeMillis()
        if (now - lastCoursewareReconnectToastAtMs < reconnectToastIntervalMs) {
            return
        }
        lastCoursewareReconnectToastAtMs = now
        toast("课件控制已重新连接")
    }

    /** 仅释放界面引用，保留播放进度，便于从菜单返回后继续遥控 */
    private fun releaseMediaCastViews() {
        saveVisibleFileAnnotations()
        embeddedVideos.detach()
        lectureNotes.detach()
        coursewarePresenter.dismiss()
        zoomableImageView?.releaseAnnotationLayer()
        zoomableImageView = null
        imageCastPenMode = false
        imageCastPenEraser = false
        // 返回菜单后保留按页笔迹，再次进入课件时接着用
        releaseCoursewarePdf()
        videoPlayPauseButton = null
        videoSeekBar = null
        videoTimeText = null
        videoCastStatusText = null
    }

    private fun coursewareStatusText(title: String): String {
        val pageText = "第 ${displayedCoursewarePage()} / ${displayedCoursewareCount()} 页"
        val screenText = if (coursewareScreenCount > 1) {
            "，第 $coursewareScreen / $coursewareScreenCount 屏"
        } else {
            ""
        }
        return "$title\n$pageText$screenText"
    }

    /**
     * 课件播放期间用音量键翻页：音量+ 上一页，音量- 下一页。
     * 仅在 App 前台且课件正在播放时拦截；App 退到后台后音量键恢复为系统音量调节。
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (appInForeground && isCoursewarePlayingForVolumeKeys()) {
            val isVolumeKey = event.keyCode == KeyEvent.KEYCODE_VOLUME_UP ||
                event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN
            if (isVolumeKey) {
                if (immersiveFullscreen) applyImmersiveFullscreen(true)
                if (event.action == KeyEvent.ACTION_DOWN) {
                    handleCoursewareVolumeKey(event)
                }
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        recordingGestureGuard.onPointerEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_DOWN && immersiveFullscreen &&
            ViewCompat.getRootWindowInsets(window.decorView)?.isVisible(WindowInsetsCompat.Type.systemBars()) == true
        ) {
            applyImmersiveFullscreen(true)
        }
        return super.dispatchTouchEvent(event)
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        recordingGestureGuard.onPointerEvent(event)
        return super.dispatchGenericMotionEvent(event)
    }

    private fun isCoursewarePlayingForVolumeKeys(): Boolean {
        if (coursewareUploadInProgress) {
            return false
        }
        return isCoursewarePlaybackScreen() || savedCoursewareState != null
    }

    private fun isCoursewarePlaybackScreen(): Boolean =
        currentScreen == Screen.Courseware && coursewareSubScreen == CoursewareSubScreen.Playback

    private fun handleCoursewareVolumeKey(event: KeyEvent) {
        val now = System.currentTimeMillis()
        if (event.repeatCount > 0 && now - lastCoursewareVolumeKeyAtMs < volumeKeyRepeatIntervalMs) {
            return
        }
        lastCoursewareVolumeKeyAtMs = now
        val delta = if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP) -1 else 1
        if (isCoursewarePlaybackScreen()) {
            changeCoursewarePage(delta)
        } else {
            // 已返回菜单但课件仍在大屏播放：静默翻页，不改动菜单页状态文本
            if (!roomJoined) {
                reconnectSignalingForCurrentRoom()
                return
            }
            signalingClient?.sendCoursewareNavigate(delta)
        }
    }

    private fun changeCoursewarePage(delta: Int) {
        if (immersiveFullscreen) applyImmersiveFullscreen(true)
        if (coursewareUploadInProgress) {
            return
        }
        if (!roomJoined) {
            if (reconnectSignalingForCurrentRoom()) {
                updateStatus("$coursewareTitle\n正在重新连接教室端...")
            }
            return
        }
        // 课件（PDF）播放页：本地翻页并同步大屏页码。
        // 不能走 courseware.navigate —— 大屏会优先把它解释成"翻屏"而不是"翻页"。
        val paging = coursewarePdfPaging
        if (paging != null) {
            paging.invoke(delta)
            return
        }
        signalingClient?.sendCoursewareNavigate(delta)
        updateStatus("$coursewareTitle\n正在切换...")
    }

    /** 演讲者视图翻页：直接切到上一页/下一页（不做逐屏滚动），与“下一页预览”一致 */
    private fun stepPresentedPage(delta: Int) {
        if (!isCoursewarePlaybackScreen()) return
        val showPage = coursewarePdfShowPage ?: return
        val total = coursewarePdf?.pageCount ?: 0
        if (total <= 0) return
        val target = (coursewarePage + delta).coerceIn(1, total)
        if (target == coursewarePage) return
        showPage(target)
    }

    /** 演讲者视图的预览位图：独立渲染，避免与主界面的位图缓存互相回收 */
    private fun renderCoursewarePageForPresenter(page: Int, maxEdge: Int, onDone: (Bitmap?) -> Unit) {
        val pdf = coursewarePdf
        if (pdf == null || pdf.pageCount <= 0) {
            onDone(null)
            return
        }
        Thread {
            val bitmap = runCatching { pdf.renderPage(page - 1, maxEdge) }
                .onFailure { Log.w(logTag, "演讲者视图渲染第 $page 页失败", it) }
                .getOrNull()
            runOnUiThread {
                if (isDestroyed) bitmap?.recycle() else onDone(bitmap)
            }
        }.start()
    }

    private fun configureCoursewareNavigationButton(button: MaterialButton, delta: Int) {
        button.setOnClickListener {
            if (coursewareFastSeekConsumedClick) {
                coursewareFastSeekConsumedClick = false
                return@setOnClickListener
            }
            changeCoursewarePage(delta)
        }
        button.setOnLongClickListener {
            startCoursewareFastSeek(delta)
            true
        }
        button.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_UP,
                MotionEvent.ACTION_CANCEL -> {
                    if (coursewareFastSeekDirection != 0) {
                        finishCoursewareFastSeek()
                        coursewareFastSeekConsumedClick = true
                        true
                    } else {
                        false
                    }
                }
                else -> false
            }
        }
    }

    private fun startCoursewareFastSeek(delta: Int) {
        if (coursewareUploadInProgress) {
            return
        }
        if (!roomJoined) {
            if (reconnectSignalingForCurrentRoom()) {
                updateStatus("$coursewareTitle\n正在重新连接教室端...")
            }
            return
        }
        cancelCoursewareFastSeek()
        coursewareFastSeekDirection = if (delta < 0) -1 else 1
        coursewareFastSeekTargetPage = displayedCoursewarePage()
        coursewareFastSeekConsumedClick = false
        stepCoursewareFastSeek()
    }

    private fun stepCoursewareFastSeek() {
        if (coursewareFastSeekDirection == 0) {
            return
        }
        val pageCount = displayedCoursewareCount()
        val step = when {
            coursewareFastSeekTicks >= 45 -> 10
            coursewareFastSeekTicks >= 25 -> 5
            coursewareFastSeekTicks >= 10 -> 2
            else -> 1
        }
        coursewareFastSeekTargetPage = (
            coursewareFastSeekTargetPage + coursewareFastSeekDirection * step
        ).coerceIn(1, pageCount)
        coursewareFastSeekTicks += 1
        updateStatus(
            "$coursewareTitle\n定位到第 $coursewareFastSeekTargetPage / $pageCount 页，松手跳转"
        )

        val runnable = Runnable {
            stepCoursewareFastSeek()
        }
        coursewareFastSeekRunnable = runnable
        statusText?.postDelayed(runnable, 120L)
    }

    private fun finishCoursewareFastSeek() {
        if (coursewareFastSeekDirection == 0) {
            return
        }
        val targetPage = coursewareFastSeekTargetPage
        cancelCoursewareFastSeek()
        if (!roomJoined) {
            if (reconnectSignalingForCurrentRoom()) {
                updateStatus("$coursewareTitle\n正在重新连接教室端...")
            }
            return
        }
        if (coursewareStateForSlide(targetPage) == coursewarePage) {
            updateStatus(coursewareStatusText(coursewareTitle))
            return
        }
        val physical = coursewareStateForSlide(targetPage)
        if (physical == 0) { toast("该页是隐藏幻灯片，无法播放"); return }
        signalingClient?.sendCoursewarePage(physical)
        updateStatus("$coursewareTitle\n正在跳转到第 $targetPage 页...")
    }

    private fun cancelCoursewareFastSeek() {
        coursewareFastSeekRunnable?.let { runnable ->
            statusText?.removeCallbacks(runnable)
        }
        coursewareFastSeekRunnable = null
        coursewareFastSeekDirection = 0
        coursewareFastSeekTicks = 0
    }

    private fun jumpToCoursewarePage(targetPage: Int) {
        if (coursewareUploadInProgress) {
            return
        }
        if (!roomJoined) {
            if (reconnectSignalingForCurrentRoom()) {
                updateStatus("$coursewareTitle\n正在重新连接教室端...")
            }
            return
        }
        val pageCount = displayedCoursewareCount()
        val target = targetPage.coerceIn(1, pageCount)
        if (coursewareStateForSlide(target) == coursewarePage) {
            updateStatus(coursewareStatusText(coursewareTitle))
            return
        }
        val physical = coursewareStateForSlide(target)
        if (physical == 0) { toast("该页是隐藏幻灯片，无法播放"); return }
        signalingClient?.sendCoursewarePage(physical)
        updateStatus("$coursewareTitle\n正在跳转到第 $target 页...")
    }

    private var quickPagePopup: android.widget.PopupWindow? = null

    private fun showQuickPagePicker(anchor: View, select: (Int) -> Unit) {
        val pdf = coursewarePdf ?: run { toast("课件预览加载完成后可快速翻页"); return }
        if (!roomJoined) { toast("请先连接课堂"); return }
        quickPagePopup?.dismiss()
        val openingUrl = coursewareUrl
        val mapping = coursewarePages()
        val slides = mapping?.statePages?.distinct() ?: (1..pdf.pageCount).toList()
        if (slides.isEmpty()) return
        val bounds = android.graphics.Rect().also { anchor.getWindowVisibleDisplayFrame(it) }
        val position = IntArray(2).also { anchor.getLocationOnScreen(it) }
        // The landscape side rail can place the anchor near the top. Allow the
        // panel to overlap controls so a tall PDF still gets a useful preview.
        val popupHeight = minOf((bounds.height() * 0.78f).toInt(), bounds.height() - dp(16)).coerceAtLeast(dp(96))
        val popupWidth = minOf(dp(720), bounds.width() - dp(16)).coerceAtLeast(1)
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(8), dp(12), dp(8))
            setBackgroundColor(Color.rgb(27, 39, 54))
        }
        val label = TextView(this).apply { gravity = Gravity.CENTER; setTextColor(Color.WHITE); textSize = 14f }
        val preview = android.widget.ImageView(this).apply {
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            setBackgroundColor(Color.rgb(15, 22, 32))
        }
        val slider = android.widget.SeekBar(this).apply {
            max = slides.lastIndex
            progress = slides.indexOf(displayedCoursewarePage()).coerceAtLeast(0)
            contentDescription = "快速翻页进度"
        }
        panel.addView(label, LinearLayout.LayoutParams(-1, dp(32)))
        panel.addView(preview, LinearLayout.LayoutParams(-1, 0, 1f))
        panel.addView(slider, LinearLayout.LayoutParams(-1, dp(48)))
        // Keep the Activity's immersive window focused: a focusable PopupWindow
        // gets independent system-bar policy and can reveal the bars on Android.
        val popup = android.widget.PopupWindow(panel, popupWidth, popupHeight, false).apply {
            setBackgroundDrawable(android.graphics.drawable.ColorDrawable(Color.TRANSPARENT))
            elevation = dp(12).toFloat()
            isOutsideTouchable = true
            inputMethodMode = android.widget.PopupWindow.INPUT_METHOD_NOT_NEEDED
        }
        quickPagePopup = popup
        val worker = java.util.concurrent.Executors.newSingleThreadExecutor()
        val revision = java.util.concurrent.atomic.AtomicInteger()
        var closed = false
        fun refresh(index: Int) {
            val slide = slides[index]
            label.text = "第 $slide / ${mapping?.slideCount ?: pdf.pageCount} 页 · 松手投屏"
            preview.setImageDrawable(null)
            val serial = revision.incrementAndGet()
            val physicalIndex = mapping?.statePages?.lastIndexOf(slide) ?: (slide - 1)
            worker.execute {
                if (revision.get() != serial) return@execute
                val bitmap = runCatching { pdf.renderPage(physicalIndex, maxOf(popupWidth, popupHeight).coerceAtMost(1600)) }.getOrNull()
                runOnUiThread {
                    if (!closed && revision.get() == serial && coursewareUrl == openingUrl) {
                        preview.setImageBitmap(bitmap)
                        preview.contentDescription = "第${slide}页预览"
                    } else bitmap?.recycle()
                }
            }
        }
        slider.setOnSeekBarChangeListener(object : android.widget.SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: android.widget.SeekBar, progress: Int, fromUser: Boolean) {
                if (fromUser) refresh(progress)
            }
            override fun onStartTrackingTouch(bar: android.widget.SeekBar) {}
            override fun onStopTrackingTouch(bar: android.widget.SeekBar) {
                if (closed) return
                val slide = slides[bar.progress]
                popup.dismiss()
                if (roomJoined && coursewareUrl == openingUrl && coursewarePdf === pdf) {
                    select(mapping?.firstState(slide) ?: slide)
                }
            }
        })
        slider.setOnTouchListener { _, event ->
            if (event.actionMasked == android.view.MotionEvent.ACTION_CANCEL) popup.dismiss()
            false
        }
        popup.setOnDismissListener {
            closed = true
            revision.incrementAndGet()
            worker.shutdownNow()
            preview.setImageDrawable(null)
            if (quickPagePopup === popup) quickPagePopup = null
            if (immersiveFullscreen) applyImmersiveFullscreen(true)
        }
        if (immersiveFullscreen) applyImmersiveFullscreen(true)
        popup.showAtLocation(anchor, Gravity.TOP or Gravity.LEFT,
            (position[0] + anchor.width / 2 - popup.width / 2).coerceIn(bounds.left, (bounds.right - popup.width).coerceAtLeast(bounds.left)),
            (position[1] - popup.height).coerceAtLeast(bounds.top))
        refresh(slider.progress)
    }

    private fun buildCoursewareJumpRow(isUploading: Boolean): LinearLayout = LinearLayout(this).apply {
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52))
        addView(compactButton(primaryButton("快速翻页"), 14f).apply {
            isEnabled = !isUploading && roomJoined
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setOnClickListener { showQuickPagePicker(this) { page -> jumpToCoursewarePage(coursewarePages()?.slide(page) ?: page) } }
        })
    }

    private fun gotoCoursewarePageFromInput(input: EditText) {
        if (coursewareUploadInProgress) {
            toast("课件正在上传/转换，暂不可跳转")
            return
        }
        if (!roomJoined) {
            if (reconnectSignalingForCurrentRoom()) {
                updateStatus("$coursewareTitle\n正在重新连接教室端...")
            }
            return
        }
        val raw = input.text.toString().trim()
        val page = raw.toIntOrNull()
        if (page == null || page < 1) {
            toast("请输入有效页码")
            return
        }
        jumpToCoursewarePage(page)
    }

    private fun closeCoursewareAndReturnMenu() {
        val returnList = coursewareReturnList
        coursewareReturnList = null
        cancelCoursewareFastSeek()
        if (!sendCoursewareCloseSignal() && activeRoomCode != null) {
            pendingCoursewareCloseAfterJoin = true
            reconnectSignalingForCurrentRoom()
        }
        coursewareUploadInProgress = false
        coursewarePage = 1
        coursewarePageCount = 1
        coursewareScreen = 1
        coursewareScreenCount = 1
        coursewareTitle = ""
        coursewareUrl = ""
        savedCoursewareState = null
        pendingMediaQueueIndex = null
        mediaQueue.clear()
        mediaQueueIndex = -1
        coursewareSubScreen = CoursewareSubScreen.None
        resetMediaCastState()
        when {
            !roomJoined -> showMenuScreen()
            returnList == CoursewareSubScreen.ServerList -> loadServerCoursewareList()
            returnList == CoursewareSubScreen.ServerMediaList -> loadServerMediaList()
            else -> showMenuScreen()
        }
    }

    private fun pauseCoursewareAndReturnMenu() {
        cancelCoursewareFastSeek()
        coursewarePdfFailed = false
        coursewareSubScreen = CoursewareSubScreen.None
        releaseMediaCastViews()
        savedCoursewareState = CoursewareState(
            title = coursewareTitle,
            url = coursewareUrl,
            page = coursewarePage,
            pageCount = coursewarePageCount,
            screen = coursewareScreen,
            screenCount = coursewareScreenCount
        )
        showMenuScreen()
    }

    private fun sendCoursewareCloseSignal(): Boolean {
        val stopSent = signalingClient?.sendStop() == true
        val closeSent = signalingClient?.sendCoursewareClose() == true
        return closeSent || stopSent
    }

    private fun showCameraScreen(
        autoStartLive: Boolean = false
    ) {
        currentScreen = Screen.Camera
        activePresentationMode = PresentationMode.Camera
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
        }

        val renderer = SurfaceViewRenderer(this)
        attachCameraGestures(renderer)
        cameraRenderer = renderer
        root.addView(
            renderer,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )

        statusText = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 15f
            text = "正在启动摄像头预览..."
            setShadowLayer(8f, 0f, 2f, Color.BLACK)
            gravity = Gravity.CENTER
        }
        root.addView(
            statusText,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
            ).apply {
                setMargins(dp(16), dp(24), dp(16), 0)
            }
        )

        val controls = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(18))
            setBackgroundColor(Color.argb(140, 0, 0, 0))
        }
        cameraControls = controls

        startLiveButton = cameraPrimaryButton("开始直播").apply {
            isEnabled = roomJoined
            setOnClickListener {
                startLiveFromUi()
            }
        }
        stopLiveButton = cameraSecondaryButton("返回菜单").apply {
            setOnClickListener {
                if (webRtcClient?.isLive() == true) {
                    webRtcClient?.stopLive()
                    signalingClient?.sendStop()
                    updateLiveControlButtons(isLive = false)
                } else {
                    returnToMenuFromCamera()
                }
            }
        }
        switchCameraButton = cameraSecondaryButton("切换镜头").apply {
            setOnClickListener {
                webRtcClient?.setFrameLocked(false)
                updateFrameLockButton(isLocked = false, isEnabled = true)
                webRtcClient?.switchCamera()
            }
        }
        frameLockButton = cameraSecondaryButton("锁定画面").apply {
            isEnabled = false
            setOnClickListener {
                val nextLocked = webRtcClient?.isFrameLocked() != true
                val applied = webRtcClient?.setFrameLocked(nextLocked) == true
                if (applied) {
                    updateFrameLockButton(isLocked = nextLocked, isEnabled = true)
                    sendCurrentDeviceOrientation(force = true)
                }
            }
        }
        torchButton = cameraSecondaryButton("补光灯").apply {
            isEnabled = false
            setOnClickListener {
                val nextEnabled = webRtcClient?.isTorchEnabled() != true
                val enabled = webRtcClient?.setTorchEnabled(nextEnabled) == true
                updateTorchButton(
                    supportsTorch = webRtcClient?.isTorchSupported() == true,
                    torchEnabled = enabled
                )
            }
        }
        rollStudentCameraButton = cameraSecondaryButton("抽学生").apply {
            textSize = 13f
            contentDescription = "抽学生回答问题"
            setOnClickListener { requestStudentRoll() }
            setOnLongClickListener { loadTeachingClassesForPhone(automatic = false); true }
        }
        audioToggleButton = MaterialButton(this).apply {
            text = "🔇"
            textSize = 20f
            contentDescription = "开启麦克风"
            insetTop = 0
            insetBottom = 0
            setBackgroundColor(Color.argb(180, 40, 40, 40))
            strokeColor = ColorStateList.valueOf(Color.argb(120, 255, 255, 255))
            strokeWidth = dp(2)
            cornerRadius = dp(26)
            setPadding(0, 0, 0, 0)
            isEnabled = true
            setOnClickListener {
                val nextEnabled = webRtcClient?.toggleAudio() == true
                updateAudioButton(isEnabled = nextEnabled)
            }
        }
        cameraVersionLabel = versionLabel(onDark = true)
        updateCameraControlsLayout()
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        root.addView(
            controls,
            controls.layoutParams ?: cameraControlsLayoutParams(isLandscape)
        )
        // 悬浮麦克风图标，根据横竖屏调整位置
        val audioBtn = audioToggleButton!!
        root.addView(
            audioBtn,
            audioButtonLayoutParams(isLandscape)
        )

        showScreenView(root)
        startOrientationTracking()

        runCatching {
            webRtcClient = CameraWebRtcClient(
                context = this,
                renderer = renderer,
                sendOffer = { signalingClient?.sendOffer(it) },
                sendIceCandidate = { signalingClient?.sendIceCandidate(it) },
                updateStatus = { updateStatus(it) },
                initialUseFrontCamera = isUsingFrontCamera,
                onCameraFacingChanged = { isFrontCamera, label, supportsTorch, torchEnabled ->
                    isUsingFrontCamera = isFrontCamera
                    currentDeviceOrientation = createDeviceOrientationPayload(rawDeviceRotationDegrees)
                    sendCurrentDeviceOrientation(force = true)
                    updateTorchButton(supportsTorch, torchEnabled)
                    updateStatus("已切换到$label")
                },
                onIceConnectionFailed = { handleIceConnectionFailed() }
            )
            webRtcClient?.startPreview()
            webRtcClient?.setDeviceRotation(rawDeviceRotationDegrees)
            updateFrameLockButton(isLocked = false, isEnabled = true)
            updateLiveControlButtons(isLive = false)
            if (autoStartLive) {
                startLiveFromUi()
            }
        }.onFailure {
            updateStatus(it.message ?: "摄像头启动失败")
            toast("摄像头启动失败")
        }
    }

    private fun connectToRoom(
        code: String,
        resumeCameraAfterJoin: Boolean = false,
        resumeLiveAfterJoin: Boolean = false
    ) {
        activeRoomCode = code
        roomJoined = false
        boardActive = false
        boardBackground = "dark"
        boardKeptStrokes.clear()
        this.resumeCameraAfterJoin = resumeCameraAfterJoin
        this.resumeLiveAfterJoin = resumeLiveAfterJoin
        startLiveButton?.isEnabled = false
        signalingClient?.close()
        signalingClient = SignalingClient(
            serverBaseUrl = serverBaseUrl(),
            roomCode = code,
            callback = this,
            authToken = authToken
        ).also { it.connect() }
    }

    /**
     * 重新连接当前房间（服务端在教师端断开后会保留房间与连接码，可用同一个码重连）。
     * @return true 已发起重连；false 没有可用连接码（房间已失效，已引导回连接码界面）
     */
    private fun reconnectSignalingForCurrentRoom(
        resumeCamera: Boolean = false,
        resumeLive: Boolean = false
    ): Boolean {
        val roomCode = activeRoomCode
        if (roomCode == null) {
            // 没有可用连接码：房间已失效，必须重新输入连接码
            handleRoomInvalid()
            return false
        }
        if (signalReconnectInProgress) {
            if (resumeCamera) resumeCameraAfterJoin = true
            if (resumeLive) resumeLiveAfterJoin = true
            return true
        }
        // 不再因重连次数达到上限就彻底放弃：
        // 课堂上弱网可能持续较久，直接停止重试会让老师必须退出重进才恢复。
        // 退避间隔由 scheduleReconnectRetry 控制（上限 reconnectMaxDelayMs）。
        signalReconnectInProgress = true
        roomJoined = false
        signalingClient?.close()
        signalingClient = null
        connectToRoom(
            code = roomCode,
            resumeCameraAfterJoin = resumeCamera,
            resumeLiveAfterJoin = resumeLive
        )
        scheduleReconnectTimeout()
        return true
    }

    /**
     * 重连超时保护：超时内既未成功也未失败时，复位 signalReconnectInProgress 并按退避重试。
     * 没有这个保护时，网络不可用的情况下该标志会永久为 true，导致之后所有重连被跳过（死锁）。
     */
    private fun scheduleReconnectTimeout() {
        cancelReconnectTimeout()
        val runnable = Runnable {
            reconnectTimeoutRunnable = null
            if (!roomJoined && signalReconnectInProgress) {
                signalReconnectInProgress = false
                signalingClient?.close()
                signalingClient = null
                scheduleReconnectRetry()
            }
        }
        reconnectTimeoutRunnable = runnable
        reconnectHandler.postDelayed(runnable, reconnectTimeoutMs)
    }

    private fun cancelReconnectTimeout() {
        reconnectTimeoutRunnable?.let { reconnectHandler.removeCallbacks(it) }
        reconnectTimeoutRunnable = null
    }

    private fun scheduleReconnectRetry() {
        reconnectAttempt += 1
        // 前 maxReconnectAttempts 次按指数退避，之后固定用最长间隔持续重试
        val delay = if (reconnectAttempt <= maxReconnectAttempts) {
            (reconnectBaseDelayMs shl (reconnectAttempt - 1))
                .coerceAtMost(reconnectMaxDelayMs)
        } else {
            reconnectMaxDelayMs
        }
        cancelReconnectRetry()
        val runnable = Runnable {
            reconnectRetryRunnable = null
            signalReconnectInProgress = false
            reconnectSignalingForCurrentRoom()
        }
        reconnectRetryRunnable = runnable
        updateStatus(
            if (reconnectAttempt <= maxReconnectAttempts) {
                "连接失败，${delay / 1000} 秒后重试（第 $reconnectAttempt 次）"
            } else {
                "暂未连接教室端，${delay / 1000} 秒后继续重试"
            }
        )
        reconnectHandler.postDelayed(runnable, delay)
    }

    private fun cancelReconnectRetry() {
        reconnectRetryRunnable?.let { reconnectHandler.removeCallbacks(it) }
        reconnectRetryRunnable = null
    }

    /** 连接成功：复位重连计数与所有定时器 */
    private fun onConnectionEstablished() {
        reconnectAttempt = 0
        cancelReconnectTimeout()
        cancelReconnectRetry()
    }

    /**
     * 连接彻底失效（大屏断开/房间过期/被新设备顶替/连接码错误）：
     * 统一清理全部会话状态并回到连接码界面，避免残留状态导致界面错乱。
     * 注意：大屏端断开会删除房间、连接码永久失效，此时不能再用旧码重连。
     */
    private fun handleRoomInvalid(message: String? = null) {
        classPickerDraft = null
        htmlCoursewareDialog?.dismiss()
        classPickerDialog?.dismiss()
        classPickerRoom = null
        pendingSelectionId = null
        studentSelectionConfirmed = false
        cancelReconnectTimeout()
        cancelReconnectRetry()
        reconnectAttempt = 0
        signalReconnectInProgress = false
        roomJoined = false
        activeRoomCode = null
        viewerPageRect = null
        coursewareViewportAspect = 9f / 16f
        pendingStudentRollId = null
        resumeCameraAfterJoin = false
        resumeLiveAfterJoin = false
        pendingCoursewareCloseAfterJoin = false
        savedCoursewareState = null
        pendingMediaQueueIndex = null
        coursewareSubScreen = CoursewareSubScreen.None
        signalingClient?.close()
        signalingClient = null
        message?.let { toast(it) }
        if (currentScreen == Screen.Auth) {
            return
        }
        // 无论当前在连接码输入页还是其它页面都重建连接页。
        // 此前仅在非 Connect 页才重建，导致在连接码页输错码被拒后，
        // “连接”按钮仍停留在禁用态“连接中...”，界面看似卡死、无法重新输入。
        showConnectScreen()
        // 把被拒原因（如“连接码错误”）显示在状态栏，避免用户只看到一闪而过的 toast
        message?.let { updateStatus(it) }
    }

    private fun ensureCameraPermissions() {
        val permissions = arrayOf(
            Manifest.permission.CAMERA,
            Manifest.permission.RECORD_AUDIO
        )
        val allGranted = permissions.all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }
        if (allGranted) {
            showCameraScreen()
        } else {
            permissionLauncher.launch(permissions)
        }
    }

    override fun onJoinAccepted() {
        runOnUiThread {
            if(boardInk!=null) signalingClient?.sendBoardControl("request")
            roomJoined = true
            signalReconnectInProgress = false
            onConnectionEstablished()
            pendingSelectionId = null
            if (classPickerRoom != activeRoomCode) {
                classPickerRoom = activeRoomCode
                studentSelectionConfirmed = false
                selectedTeachingClassId = ""
                loadTeachingClassesForPhone(automatic = true)
            }
            if (studentSelectionConfirmed) sendPhoneClassSelection(selectedTeachingClassId, studentDrawMode, studentDrawCount)
            else signalingClient?.requestStudentSelection()
            val shouldResumeCamera = resumeCameraAfterJoin
            val shouldResumeLive = resumeLiveAfterJoin
            resumeCameraAfterJoin = false
            resumeLiveAfterJoin = false
            if (pendingCoursewareCloseAfterJoin) {
                pendingCoursewareCloseAfterJoin = false
                sendCoursewareCloseSignal()
                toast("课件播放已结束")
                showMenuScreen()
                return@runOnUiThread
            }
            // 断线期间已选好文件（选择较慢时常见）：连上后自动投屏，无需重新选择
            pendingMediaQueueIndex?.let { index ->
                pendingMediaQueueIndex = null
                castMediaQueueItem(index)
                return@runOnUiThread
            }
            if (currentScreen == Screen.Courseware) {
                if (!coursewareUploadInProgress && coursewareUrl.isNotBlank()) {
                    // 大屏端若仍在播放同一个视频，重连后不要重发 open，
                    // 否则视频会从头开始播放，课堂上非常影响体验。
                    val screenStillPlayingVideo =
                        mediaKindOf(coursewareUrl) == CastMediaKind.Video &&
                            videoDuration > 0.0 &&
                            System.currentTimeMillis() - lastVideoStateAtMs < videoStateFreshIntervalMs
                    if (!screenStillPlayingVideo) {
                        signalingClient?.sendCoursewareOpen(
                            coursewareUrl,
                            coursewareTitle,
                            coursewarePage,
                            coursewareScreen
                        )
                    }
                    if (zoomableImageView == null) {
                        showCoursewareScreen(title = coursewareTitle, isUploading = false)
                    } else {
                        // Preserve local ink and zoom when only signaling has reconnected.
                        zoomableImageView?.resendViewport()
                        updateStatus(coursewareStatusText(coursewareTitle))
                    }
                    if (!screenStillPlayingVideo) {
                        showCoursewareReconnectToast()
                    }
                } else if (!coursewareUploadInProgress) {
                    // 尚未开始投屏（来源页/队列页）：重建当前子页面，
                    // 清掉断线时写入的“正在重新连接教室端...”残留提示
                    when (coursewareSubScreen) {
                        CoursewareSubScreen.MediaSource -> showMediaCastSourceScreen()
                        CoursewareSubScreen.Source -> showCoursewareSourceScreen()
                        CoursewareSubScreen.MediaQueue -> showMediaQueueScreen()
                        else -> Unit
                    }
                }
                return@runOnUiThread
            }

            toast("连接成功")

            triggerPendingUploadIfReady()

            if (shouldResumeCamera || currentScreen == Screen.Camera) {
                if (currentScreen != Screen.Camera || webRtcClient == null) {
                    showCameraScreen(autoStartLive = shouldResumeLive)
                } else {
                    updateStatus("教室端已重新连接")
                    updateLiveControlButtons(isLive = webRtcClient?.isLive() == true)
                    sendCurrentDeviceOrientation(force = true)
                    if (shouldResumeLive) {
                        startLiveFromUi()
                    }
                }
            } else {
                showMenuScreen()
            }
        }
    }

    override fun onViewerConnectionChanged(online: Boolean) {
        runOnUiThread {
            boardInk?.let { ink ->
                ink.syncReady=false
                if(online) signalingClient?.sendBoardControl("request")
            }
            val changed = viewerOnline != online
            viewerOnline = online
            if (online && changed && roomJoined) {
                if (studentSelectionConfirmed) sendPhoneClassSelection(selectedTeachingClassId, studentDrawMode, studentDrawCount)
                else signalingClient?.requestStudentSelection()
            }
            viewerConnectionNotice?.visibility = if (online) View.GONE else View.VISIBLE
            updateBoardButtons()
            if (currentScreen == Screen.Courseware && coursewareUrl.isNotBlank()) {
                updateStatus(coursewareStatusText(coursewareTitle))
                if (online) zoomableImageView?.resendViewport()
            } else if (roomJoined) {
                updateStatus(if (online) "大屏已连接" else "大屏断线，正在等待自动恢复")
            }
            if (changed) toast(if (online) "大屏已恢复连接" else "大屏断线，正在等待自动恢复")
        }
    }

    override fun onJoinRejected(message: String) {
        runOnUiThread {
            // 连接码错误/房间不存在：必须重新输入连接码
            handleRoomInvalid(message)
        }
    }

    override fun onKicked(message: String) {
        runOnUiThread {
            releaseCamera()
            // 被新设备顶替：当前设备下线，需重新输入连接码
            handleRoomInvalid(message)
        }
    }

    override fun onServerClosed(message: String) {
        runOnUiThread {
            releaseCamera()
            // 大屏断开或房间过期：房间已被服务端删除，连接码永久失效
            handleRoomInvalid(message)
        }
    }

    override fun onAnswer(sdp: String) {
        webRtcClient?.handleAnswer(sdp)
    }

    override fun onRemoteIceCandidate(candidate: IceCandidatePayload) {
        webRtcClient?.addRemoteIceCandidate(candidate)
    }

    override fun onCoursewareVideoState(playing: Boolean, position: Double, duration: Double) {
        runOnUiThread {
            videoPlaying = playing
            videoPosition = position
            lastVideoStateAtMs = System.currentTimeMillis()
            if (duration > 0.0) {
                videoDuration = duration
            }
            if (currentScreen == Screen.Courseware &&
                mediaKindOf(coursewareUrl) == CastMediaKind.Video
            ) {
                updateVideoCastUi()
            }
        }
    }

    override fun onCoursewareVideoAudio(muted: Boolean, volumePercent: Int) {
        runOnUiThread {
            videoMuted = muted
            videoVolumePercent = volumePercent.coerceIn(0, 100)
            if (currentScreen == Screen.Courseware &&
                mediaKindOf(coursewareUrl) == CastMediaKind.Video
            ) {
                updateVideoCastUi()
            }
        }
    }

    override fun onCoursewareState(state: CoursewareStatePayload) {
        runOnUiThread {
            if (state.url.isNotBlank() && state.url != coursewareUrl) return@runOnUiThread
            state.pages?.let { coursewareMappings[coursewareUrl] = it }
            embeddedVideos.refresh()
            coursewarePageCount = state.pageCount
            coursewareScreen = state.screen
            coursewareScreenCount = state.screenCount
            // 课件（PDF）播放页由手机端主导翻页：忽略大屏回传的页码。
            // 否则大屏在渲染完成前回传的旧页码会把手机端页码改回去，导致来回跳页。
            if (coursewarePdfPaging != null) return@runOnUiThread
            // 无论当前在哪个页面都同步课件页码，
            // 否则菜单页播放时（含音量键翻页）大屏回传的状态会被丢弃，导致手机端页码永久落后
            coursewarePage = state.page
            // 只在课件播放页刷新状态栏，避免污染其它页面
            if (currentScreen == Screen.Courseware && coursewareFastSeekDirection == 0) {
                updateStatus(coursewareStatusText(coursewareTitle))
            }
        }
    }

    override fun onViewerCoursewareOpen(url: String, title: String, page: Int, screen: Int) {
        runOnUiThread {
            // 大屏端直接打开了课件，手机端同步打开课件翻页页面
            if (coursewareFilePath(url) != coursewareFilePath(coursewareUrl)) {
                castImageBitmap = null
                coursewareLocalUri = null
            }
            coursewareUrl = url
            coursewareTitle = if (title.isNotBlank()) title else "课件"
            coursewarePage = page
            coursewarePageCount = 1
            coursewareScreen = screen
            coursewareScreenCount = 1
            coursewareUploadInProgress = false
            cancelCoursewareFastSeek()
            showCoursewareScreen(title = coursewareTitle, isUploading = false)
            toast("大屏已打开课件：$coursewareTitle")
        }
    }

    override fun onViewerCoursewareClose() {
        runOnUiThread {
            // 大屏端关闭了课件，手机端返回菜单（不回发关闭信号，避免循环）
            if (currentScreen != Screen.Courseware) return@runOnUiThread
            cancelCoursewareFastSeek()
            coursewarePage = 1
            coursewarePageCount = 1
            coursewareScreen = 1
            coursewareScreenCount = 1
            coursewareTitle = ""
            coursewareUrl = ""
            savedCoursewareState = null
            coursewareSubScreen = CoursewareSubScreen.None
            resetMediaCastState()
            showMenuScreen()
        }
    }

    private fun refreshCoursewareViewportOverlay() {
        val zoomable = zoomableImageView ?: return
        zoomable.bigScreenHeightOverWidth = coursewareViewportAspect
        val rect = viewerPageRect?.takeIf { viewerRectPage == coursewarePage && viewerRectUrl == coursewareUrl }
        zoomable.reportedViewerRect = rect
        // 只有手持设备能看到的课件范围明显大于大屏范围时才提示。
        // 横屏比例接近时两边看到的范围基本相同，整块黄色区域会遮住课件，直接隐藏。
        val phoneRect = zoomable.visiblePageRect()
        val clipped = rect?.takeIf { remote ->
            val phone = phoneRect ?: return@takeIf false
            val widthMore = phone.width() - remote.width() > 0.08f
            val heightMore = phone.height() - remote.height() > 0.08f
            val areaMore = phone.width() * phone.height() > remote.width() * remote.height() * 1.12f
            widthMore || heightMore || areaMore
        }
        coursewareViewportOverlay?.setViewport(clipped?.let { zoomable.mapPageRectToView(it) })
    }

    override fun onViewerBlackboardState(active: Boolean, background: String) {
        runOnUiThread {
            if (!active && boardOverlay != null) closeBoardOverlay(notifyRemote = false)
            if (active && boardOverlay == null && currentScreen == Screen.Courseware) openBoardOverlay(background, notifyRemote = false)
            boardActive = active
            boardBackground = if (background == "light") "light" else "dark"
            boardInk?.light = boardBackground == "light"
            updateBoardButtons()
        }
    }

    override fun onBoardSync(message: JSONObject) {
        runOnUiThread {
            val ink=boardInk ?: return@runOnUiThread
            when(message.optString("action")) {
                "viewport" -> ink.applyViewport(message.optJSONObject("viewport") ?: return@runOnUiThread)
                "reference" -> applyBoardReference(message.optJSONObject("reference") ?: return@runOnUiThread)
                "error" -> toast(message.optString("message"))
                else -> {
                    ink.receiveSync(message)
                    if(message.optString("action")=="commit") signalingClient?.boardPage=ink.boardPage
                }
            }
        }
    }

    private fun applyBoardReference(next: JSONObject) {
        val previous=boardReferenceState
        val same=previous?.optString("id")==next.optString("id")
        val merged=if(same) JSONObject(previous.toString()) else JSONObject()
        next.keys().forEach { key -> merged.put(key,next.get(key)) }
        val data=merged.optString("data")
        merged.remove("data") // Keep large image bytes out of every drag/resize update.
        boardReferenceState=merged
        if(!same) { boardReferenceBitmap=null; boardReferenceImageId="" }
        boardReferenceView?.update(merged,boardReferenceBitmap)
        val id=merged.optString("id")
        if(data.isNotBlank() && id!=boardReferenceImageId) {
            boardReferenceImageId=id
            Thread {
                val image=runCatching {
                    val bytes=Base64.decode(data.substringAfter(','),Base64.DEFAULT)
                    val options=android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds=true }
                    android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)
                    require(options.outWidth in 1..2048 && options.outHeight in 1..2048)
                    android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size)
                }.getOrNull()
                runOnUiThread {
                    if(boardReferenceState?.optString("id")==id && boardReferenceView!=null) {
                        boardReferenceBitmap=image
                        boardReferenceState?.let { boardReferenceView?.update(it,image) }
                    } else image?.recycle()
                }
            }.start()
        }
    }

    /**
     * 一行「黑板 / 白板」开关：点已经开着的那一个就是关闭。
     * 手机端只负责开关大屏，笔迹仍然在大屏触摸屏上写。
     */
    private fun appendBoardRow(
        container: LinearLayout,
        onDark: Boolean,
        heightDp: Int = 48,
        topMarginDp: Int = 10
    ) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(topMarginDp) }
        }
        val darkButton = boardButton(if (onDark) cameraSecondaryButton("黑板") else secondaryButton("黑板"), heightDp)
            .apply {
                layoutParams = LinearLayout.LayoutParams(0, dp(heightDp), 1f).apply { marginEnd = dp(6) }
                setOnClickListener { toggleBoard("dark") }
            }
        val lightButton = boardButton(if (onDark) cameraSecondaryButton("白板") else secondaryButton("白板"), heightDp)
            .apply {
                layoutParams = LinearLayout.LayoutParams(0, dp(heightDp), 1f).apply { marginStart = dp(6) }
                setOnClickListener { toggleBoard("light") }
            }
        boardButtons.clear()
        boardButtons.add(darkButton to "dark")
        boardButtons.add(lightButton to "light")
        row.addView(darkButton)
        row.addView(lightButton)
        container.addView(row)
        updateBoardButtons()
    }

    private fun boardButton(button: MaterialButton, heightDp: Int): MaterialButton = button.apply {
        isAllCaps = false
        insetTop = 0
        insetBottom = 0
        minHeight = dp(heightDp)
        minimumHeight = dp(heightDp)
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }

    private fun updateBoardButtons() {
        val connected = roomJoined && viewerOnline
        boardButtons.forEach { (button, mode) ->
            val active = boardActive && boardBackground == mode
            val label = when {
                active && mode == "dark" -> "关闭黑板"
                active -> "关闭白板"
                mode == "dark" -> "黑板"
                else -> "白板"
            }
            setCameraButtonText(button, label)
            button.isEnabled = connected
            button.alpha = if (connected) (if (active) 1f else 0.85f) else 0.4f
            button.strokeWidth = dp(if (active) 2 else 1)
            button.strokeColor = ColorStateList.valueOf(
                if (active) Color.rgb(101, 240, 200) else Color.argb(0.3f, 1f, 1f, 1f)
            )
        }
    }

    /** 画笔模式里的「黑板 / 白板」入口：点一下手机和大屏同时变板书，老师直接在手机上写 */
    private fun buildBoardEntryRow(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER
        val landscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        setPadding(dp(12), dp(2), dp(12), if (landscape) dp(4) else dp(8))
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        listOf(
            compactButton(secondaryButton("黑板"), 14f).apply {
                contentDescription = "打开黑板，直接在手机上写"
                setOnClickListener { openBoardOverlay("dark") }
            },
            compactButton(secondaryButton("白板"), 14f).apply {
                contentDescription = "打开白板，直接在手机上写"
                setOnClickListener { openBoardOverlay("light") }
            }
        ).forEachIndexed { index, button ->
            button.layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                if (index > 0) marginStart = dp(4)
            }
            addView(button)
        }
    }

    /** 把黑板/白板按钮直接并入平板横屏的画笔工具行，避免未挂载的 penBar 隐藏入口。 */
    private fun appendBoardButtonsToRow(container: LinearLayout, takeOver: (View) -> Unit) {
        val row = buildBoardEntryRow()
        val buttons = (0 until row.childCount).map { row.getChildAt(it) }
        buttons.forEachIndexed { index, button ->
            takeOver(button)
            button.layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                marginStart = dp(if (index == 0) 8 else 4)
            }
            container.addView(button)
        }
    }

    private fun toggleBoard(mode: String) {
        openBoardOverlay(if (mode == "light") "light" else "dark")
    }

    private fun setStylusOnlyInput(enabled: Boolean) {
        StylusOnlyInput.enabled = enabled
        getSharedPreferences("myclass_ui", MODE_PRIVATE).edit()
            .putBoolean("stylusOnlyInput", enabled)
            .apply()
        boardInk?.stylusOnly = enabled
        refreshStylusOnlyButton()
    }

    /**
     * 打开手机端板书：手机整屏变成黑板/白板，老师直接在手机上写，笔迹实时同步到大屏。
     * 用覆盖层而不是新页面，关掉后原来的课件/图片/摄像头画面原样还在。
     */
    private fun openBoardOverlay(background: String, notifyRemote: Boolean = true) {
        if (boardOverlay != null) {
            switchBoardBackground(background)
            return
        }
        if (!roomJoined) {
            toast("还没有连接课堂")
            return
        }
        val host = findViewById<android.view.ViewGroup>(android.R.id.content) ?: return
        val overlay = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            isClickable = true
        }
        val ink = BoardInkView(this).apply {
            light = background == "light"
            stylusOnly = StylusOnlyInput.enabled
            penWidthPx = PenSettings.width * resources.displayMetrics.density
            penColor = runCatching { Color.parseColor(imageCastPenColor) }.getOrDefault(Color.parseColor("#D00000"))
        }
        ink.onStrokeBegin = { strokeId, colorHex, widthNorm, isEraser, first ->
            signalingClient?.sendBoardAnnotationBegin(strokeId.toString(), colorHex, widthNorm, isEraser, first)
        }
        ink.onHoverPointerChanged = {
            signalingClient?.sendHoverPointer(it, target = "board", page = ink.boardPage) ?: false
        }
        ink.onStrokePoints = { strokeId, points ->
            signalingClient?.sendBoardAnnotationPoints(strokeId.toString(), points)
        }
        ink.onStrokeEnd = { strokeId ->
            signalingClient?.sendBoardAnnotationEnd(strokeId.toString())
        }
        ink.onViewportChanged = { viewport -> signalingClient?.sendBoardControl("viewport",viewport=viewport) }
        boardBackground = background
        // The infinite canvas owns the screen; the toolbar overlays its edge.
        overlay.addView(ink, FrameLayout.LayoutParams(-1, -1))
        val referenceHost=FrameLayout(this)
        val referenceView=BoardReferenceView(this).apply {
            visibility=View.GONE
            onChanged={ reference ->
                applyBoardReference(reference)
                signalingClient?.sendBoardControl("reference",reference=reference)
            }
        }
        referenceHost.addView(referenceView)
        referenceHost.addOnLayoutChangeListener { _,left,top,right,bottom,_,_,_,_ ->
            referenceView.resizeHost(right-left,bottom-top)
        }
        boardReferenceHost=referenceHost;boardReferenceView=referenceView
        overlay.addView(referenceHost,FrameLayout.LayoutParams(-1,-1))
        attachBoardToolbar(overlay, ink)
        host.addView(
            overlay,
            android.view.ViewGroup.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        ViewCompat.setOnApplyWindowInsetsListener(overlay) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(overlay)
        boardOverlay = overlay
        boardInk = ink
        boardBackground = if (background == "light") "light" else "dark"
        boardActive = true
        updateBoardButtons()
        if(notifyRemote) signalingClient?.sendBlackboardState(true, boardBackground)
        signalingClient?.sendBoardControl("request")
    }

    private fun switchBoardBackground(background: String) {
        val ink = boardInk ?: return
        boardBackground = if (background == "light") "light" else "dark"
        ink.light = boardBackground == "light"
        boardBackgroundButton?.text = if (boardBackground == "light") "黑板" else "白板"
        updateBoardButtons()
        signalingClient?.sendBlackboardState(true, boardBackground)
    }

    private fun closeBoardOverlay(notifyRemote: Boolean = true) {
        val overlay = boardOverlay ?: return
        boardInk?.let { ink ->
            boardKeptStrokes.clear()
            boardKeptStrokes.addAll(ink.snapshot())
        }
        (overlay.parent as? android.view.ViewGroup)?.removeView(overlay)
        boardOverlay = null
        boardInk = null
        boardBackgroundButton = null
        boardReferenceHost=null;boardReferenceView=null;boardReferenceState=null;boardReferenceBitmap=null;boardReferenceImageId=""
        boardActive = false
        updateBoardButtons()
        if(notifyRemote) signalingClient?.sendBlackboardState(false, boardBackground)
    }

    private fun attachBoardToolbar(overlay: FrameLayout, ink: BoardInkView) {
        val sideRail = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE &&
            resources.configuration.smallestScreenWidthDp < 600
        val toolbar = buildBoardToolbar(ink)
        boardReferenceHost?.layoutParams=FrameLayout.LayoutParams(-1,-1).apply {
            if(sideRail) marginEnd=dp(190) else bottomMargin=dp(156)
        }
        val panel: View = if (sideRail) ScrollView(this).apply {
            isFillViewport = false
            isVerticalScrollBarEnabled = true
            setBackgroundColor(Color.parseColor("#111827"))
            addView(toolbar, android.widget.FrameLayout.LayoutParams(-1, -2))
        } else toolbar
        overlay.addView(panel, FrameLayout.LayoutParams(
            if (sideRail) dp(190) else -1,
            if (sideRail) -1 else ViewGroup.LayoutParams.WRAP_CONTENT,
            if (sideRail) Gravity.END else Gravity.BOTTOM
        ))
    }

    private fun buildBoardToolbar(ink: BoardInkView): LinearLayout {
        val sideRail = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE &&
            resources.configuration.smallestScreenWidthDp < 600
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#111827"))
            setPadding(dp(10), dp(6), dp(10), dp(6))
        }
        val colorRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        var refresh: () -> Unit = {}
        val dots = mutableListOf<MaterialButton>()
        AnnotationPalette.COLORS.forEach { colorHex ->
            val dot = MaterialButton(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(36), dp(36)).apply { marginEnd = dp(6) }
                contentDescription = "画笔颜色 $colorHex"
                cornerRadius = dp(18)
                insetTop = 0
                insetBottom = 0
                minWidth = 0
                minimumWidth = 0
                setPadding(0, 0, 0, 0)
                backgroundTintList = ColorStateList.valueOf(Color.parseColor(colorHex))
                setOnClickListener {
                    ink.penColor = Color.parseColor(colorHex)
                    ink.penEraser = false
                    ink.panMode = false
                    imageCastPenColor = colorHex
                    dots.forEach { it.strokeWidth = 0 }
                    strokeWidth = dp(2)
                    refresh()
                }
            }
            dots.add(dot)
            colorRow.addView(dot)
        }
        val widthButton = PenWidthButton(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(40), dp(36)).apply { marginStart = dp(6) }
            level = PenSettings.index
            onCycle = {
                PenSettings.cycle()
                level = PenSettings.index
                ink.penWidthPx = PenSettings.width * resources.displayMetrics.density
            }
        }
        colorRow.addView(widthButton)
        val eraser = boardToolButton("板擦").apply {
            configurePenModeClick(this, { !ink.penEraser }) {
                ink.panMode = false; ink.penEraser = !ink.penEraser; refresh()
            }
        }
        val undo = boardToolButton("撤销").apply {
            setOnClickListener { ink.finish(); signalingClient?.sendBoardAnnotationUndo() }
        }
        ink.onStylusShortcut = { action ->
            if (action == 1) undo.performClick()
            else {
                val index = AnnotationPalette.COLORS.indexOfFirst { Color.parseColor(it) == ink.penColor }
                dots[(index + 1) % dots.size].performClick()
            }
        }
        val clear = boardToolButton("清空").apply {
            setOnClickListener { ink.finish(); signalingClient?.sendBoardAnnotationClear() }
        }
        val insert = boardToolButton("插入画面").apply {
            setOnClickListener { signalingClient?.sendBoardControl("insert") }
        }
        val backgroundButton = boardToolButton(if (boardBackground == "light") "黑板" else "白板").apply {
            setOnClickListener { switchBoardBackground(if (boardBackground == "light") "dark" else "light") }
        }
        boardBackgroundButton = backgroundButton
        val move = boardToolButton("移动").apply {
            configurePenModeClick(this, { !ink.panMode }) { ink.panMode = !ink.panMode; refresh() }
        }
        val reset = boardToolButton("复位").apply { setOnClickListener { ink.resetViewport() } }
        val close = boardToolButton("关闭").apply { setOnClickListener { closeBoardOverlay() } }
        if (sideRail) {
            // All colors and width controls wrap as whole cells; no horizontal clipping.
            toolbar.addView(AdaptiveToolbar(this, colorRow, 44))
        } else {
            toolbar.addView(android.widget.HorizontalScrollView(this).apply {
                isFillViewport = true
                addView(colorRow)
            })
        }
        val actions = LinearLayout(this).apply {
            listOf(move, reset, eraser, undo, clear, insert, backgroundButton, close).forEach { addView(it) }
        }
        toolbar.addView(AdaptiveToolbar(this, actions, if (sideRail) 72 else 76))
        refresh = {
            move.text = if (ink.panMode) "书写" else "移动"
            eraser.text = if (ink.penEraser) "画笔" else "板擦"
            move.isChecked = ink.panMode
            undo.isEnabled = ink.syncReady
            clear.isEnabled = ink.syncReady && ink.strokeCount > 0
            insert.isEnabled = ink.syncReady
        }
        ink.onStrokeCountChanged = refresh
        refresh()
        return toolbar
    }

    private fun boardToolButton(label: String): MaterialButton =
        compactButton(secondaryButton(label), 14f)

    override fun onViewerCoursewareViewport(message: JSONObject) {
        val width = message.optDouble("width")
        val height = message.optDouble("height")
        val bounds = listOf("left", "top", "right", "bottom").map { message.optDouble(it) }
        if (!width.isFinite() || !height.isFinite() || width <= 0 || height <= 0 ||
            width > 100000 || height > 100000 || bounds.any { !it.isFinite() || it < 0 || it > 1 } ||
            bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) return
        runOnUiThread {
            if (message.optString("url") != coursewareUrl || message.optInt("page") != coursewarePage) return@runOnUiThread
            coursewareViewportAspect = (height / width).toFloat()
            val imageView=message.optJSONObject("imageView")
            if(mediaKindOf(coursewareUrl)==CastMediaKind.Image && imageView!=null) {
                val values=listOf("scale","centerX","centerY").map { imageView.optDouble(it) }
                val rotation=imageView.optInt("rotation",-1)
                if(values.all { it.isFinite() } && rotation in listOf(0,90,180,270))
                    zoomableImageView?.followImageViewport((width/height).toFloat(),values[0].toFloat(),values[1].toFloat(),values[2].toFloat(),rotation)
                return@runOnUiThread
            }
            viewerRectUrl = coursewareUrl
            viewerRectPage = coursewarePage
            viewerPageRect = android.graphics.RectF(bounds[0].toFloat(), bounds[1].toFloat(), bounds[2].toFloat(), bounds[3].toFloat())
            viewerPageRect?.let { zoomableImageView?.followViewerScroll(it) }
            refreshCoursewareViewportOverlay()
        }
    }

    /** 服务器明确返回的错误：连接本身仍然存活，不应触发断线重连，
     *  否则会陷入“发消息→服务器报错→重连→再发消息”的死循环
     *  （典型场景：服务器版本过旧，不认识图片视口/视频控制等新消息类型）。 */
    override fun onServerError(message: String) {
        runOnUiThread {
            updateStatus(message)
            val now = System.currentTimeMillis()
            if (now - lastServerErrorShownAtMs >= serverErrorToastIntervalMs) {
                lastServerErrorShownAtMs = now
                toast(message)
            }
        }
    }

    private fun embeddedVideoButton(reserveSpace: Boolean = true): MaterialButton = compactButton(secondaryButton("▶视频"), 12f).apply {
        layoutParams = LinearLayout.LayoutParams(dp(76), dp(40))
        embeddedVideos.attach(this, reserveSpace)
    }

    /** Side-rail rows share full 44dp buttons and wrap only between controls. */
    private fun teachingRailRow(vararg controls: View, minimumWidth: Int = 76): View {
        val source = LinearLayout(this)
        controls.forEach { control ->
            (control.parent as? ViewGroup)?.removeView(control)
            source.addView(control)
        }
        return AdaptiveToolbar(this, source, minimumWidth)
    }

    private fun arrangeRailPenTools(penBar: LinearLayout, palette: View,
                                    penWidth: View, eraser: MaterialButton, undo: MaterialButton) {
        (palette.parent as? ViewGroup)?.removeView(palette)
        penBar.removeAllViews()
        penBar.addView(palette)
        listOf(eraser to "板擦", undo to "撤销").forEach { (button, label) ->
            button.text = ""
            button.contentDescription = label
            button.tooltipText = label
            button.iconSize = dp(22)
            button.iconPadding = 0
            button.iconGravity = MaterialButton.ICON_GRAVITY_TEXT_START
        }
        val roll = compactButton(studentRollButton("抽学生"), 12f)
        val tools = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(8), dp(2), dp(8), dp(2))
            layoutParams = LinearLayout.LayoutParams(-1, dp(48))
        }
        // The rail is 240dp wide: reserve more label room for the student button
        // and keep the icon compact so all four controls stay on one row.
        listOf(roll to 72, penWidth to 40, eraser to 48, undo to 48).forEachIndexed { index, (control, width) ->
            (control.parent as? ViewGroup)?.removeView(control)
            if (control is MaterialButton) control.setPadding(dp(4), 0, dp(4), 0)
            tools.addView(control, LinearLayout.LayoutParams(dp(width), dp(44), 1f).apply {
                if (index > 0) marginStart = dp(4)
            })
        }
        penBar.addView(tools)
        penBar.addView(buildBoardEntryRow())
    }

    private fun ensureFileAnnotations() {
        val file = coursewareFilePath(coursewareUrl)
        if (annotationsFile == file) return
        coursewarePdfStrokes.clear()
        coursewareClearHistory.clear()
        annotationsFile = file
        renderedAnnotationsFile = ""
        renderedAnnotationsPage = 0
    }

    private fun saveVisibleFileAnnotations() {
        if (restoringAnnotations || renderedAnnotationsPage < 1 || renderedAnnotationsFile != annotationsFile ||
            annotationsFile != coursewareFilePath(coursewareUrl)) return
        zoomableImageView?.let { coursewarePdfStrokes[renderedAnnotationsPage] = it.currentStrokes() }
    }

    private fun setAnnotatedImage(view: ZoomableImageView, bitmap: Bitmap, page: Int, atBottom: Boolean = false) {
        ensureFileAnnotations()
        val notes = coursewarePdfStrokes[page].orEmpty()
        restoringAnnotations = true
        try {
            view.setImage(bitmap, atBottom)
            view.clearedHistory = coursewareClearHistory.getOrPut(page) { mutableListOf() }
            view.replaceStrokes(notes)
            renderedAnnotationsFile = annotationsFile
            renderedAnnotationsPage = page
        } finally { restoringAnnotations = false }
    }

    override fun onAnnotationsSnapshot(message: JSONObject) {
        runOnUiThread {
            if (coursewareUrl.isBlank() || coursewareFilePath(message.optString("url")) != coursewareFilePath(coursewareUrl)) return@runOnUiThread
            ensureFileAnnotations()
            coursewarePdfStrokes.clear()
            coursewareClearHistory.clear()
            coursewarePdfStrokes.putAll(FileAnnotations.snapshot(message))
            coursewareClearHistory.putAll(FileAnnotations.clearHistory(message))
            if (renderedAnnotationsFile == annotationsFile && renderedAnnotationsPage > 0) {
                restoringAnnotations = true
                try {
                    zoomableImageView?.clearedHistory = coursewareClearHistory.getOrPut(renderedAnnotationsPage) { mutableListOf() }
                    zoomableImageView?.replaceStrokes(coursewarePdfStrokes[renderedAnnotationsPage].orEmpty())
                }
                finally { restoringAnnotations = false }
            }
        }
    }

    override fun onEmbeddedVideo(message: JSONObject) {
        runOnUiThread { embeddedVideos.receive(message) }
    }

    /** Keep server ink on every page, including while the phone shows the menu. */
    override fun onViewerAnnotation(payload: RemoteAnnotationPayload) {
        runOnUiThread {
            if (payload.url.isNotBlank() && coursewareFilePath(payload.url) != coursewareFilePath(coursewareUrl)) return@runOnUiThread
            ensureFileAnnotations()
            val page = payload.page.takeIf { it > 0 } ?: coursewarePage.coerceAtLeast(1)
            val view = zoomableImageView
            if (view != null && renderedAnnotationsFile == annotationsFile && renderedAnnotationsPage == page) {
                view.applyRemoteAnnotation(payload)
            } else {
                val strokes = coursewarePdfStrokes[page].orEmpty()
                val history = coursewareClearHistory.getOrPut(page) { mutableListOf() }
                if (payload.action == "clear" && strokes.isNotEmpty()) history.add(strokes)
                coursewarePdfStrokes[page] = if (payload.action == "undo" && strokes.isEmpty() && history.isNotEmpty()) {
                    history.removeAt(history.lastIndex)
                } else FileAnnotations.apply(strokes, payload)
            }
        }
    }

    override fun onSignalError(message: String) {
        runOnUiThread {
            roomJoined = false
            // 只要有可用连接码就自动重连，不再限定页面（此前摄像头投屏/屏幕共享页断开后不会重连）
            val canReconnect = activeRoomCode != null &&
                currentScreen != Screen.Connect &&
                currentScreen != Screen.Auth
            if (canReconnect) {
                if (signalReconnectInProgress) {
                    // 本次重连尝试失败：复位标志后按退避重试，避免标志位永久为 true 造成死锁
                    signalReconnectInProgress = false
                    signalingClient?.close()
                    signalingClient = null
                    scheduleReconnectRetry()
                } else if (reconnectSignalingForCurrentRoom()) {
                    // 只有真的发起了重连才提示“正在重新连接”，
                    // 否则会一直停在“连接中断，正在重新连接”却没有任何连接动作
                    updateStatus("连接中断，正在重新连接教室端...")
                }
                return@runOnUiThread
            }
            updateLiveControlButtons(isLive = webRtcClient?.isLive() == true)
            updateStatus(message)
            toast(message)
            if (currentScreen == Screen.Connect) {
                signalingClient?.close()
                signalingClient = null
                showConnectScreen()
            }
        }
    }

    private fun releaseCamera() {
        stopOrientationTracking()
        ScreenProjectionService.stop(this)
        webRtcClient?.release()
        webRtcClient = null
        cameraRenderer?.release()
        cameraRenderer = null
        startLiveButton = null
        stopLiveButton = null
        switchCameraButton = null
        frameLockButton = null
        torchButton = null
        rollStudentCameraButton = null

        audioToggleButton = null
        cameraControls = null
        cameraVersionLabel = null
        activePresentationMode = PresentationMode.Camera
    }

    private fun returnToMenuFromCamera() {
        releaseCamera()
        showMenuScreen()
    }

    fun updateStatus(message: String) {
        runOnUiThread {
            statusText?.text = if (roomJoined && !viewerOnline) {
                "大屏断线，正在等待自动恢复\n$message"
            } else message
        }
    }

    private fun attachViewerConnectionNotice(host: FrameLayout) {
        val notice = TextView(this).apply {
            text = "大屏断线，正在等待自动恢复"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(154, 52, 18))
            textSize = 14f
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(8), dp(8), dp(8))
            visibility = if (viewerOnline) View.GONE else View.VISIBLE
        }
        host.addView(notice, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP
        ))
        viewerConnectionNotice = notice
    }

    private fun startLiveFromUi() {
        if (!roomJoined) {
            // 真正发起重连，并在重连成功后自动恢复直播（此前只提示却不重连）
            val reconnecting = reconnectSignalingForCurrentRoom(resumeLive = true)
            if (reconnecting) {
                updateStatus("正在重新连接教室端，连接后将自动开始直播")
                toast("正在重新连接教室端")
            }
            updateLiveControlButtons(isLive = false)
            return
        }

        iceRetryCount = 0
        updateLiveControlButtons(isLive = true)
        runCatching {
            sendCurrentDeviceOrientation(force = true)
            webRtcClient?.startLive()
            sendCurrentDeviceOrientation(force = true)
        }.onFailure {
            updateLiveControlButtons(isLive = false)
            val message = it.message ?: "直播启动失败"
            updateStatus(message)
            toast(message)
        }
    }

    private fun updateLiveControlButtons(isLive: Boolean) {
        startLiveButton?.isEnabled = roomJoined && !isLive
        stopLiveButton?.isEnabled = true
        setCameraButtonText(stopLiveButton, if (isLive) "停止直播" else "返回菜单")
    }

    /**
     * WebRTC ICE 连接失败（常见于跨网段/路由器下直连与中继均未建立）时自动重连。
     * 由 CameraWebRtcClient 回调触发，先确保信令仍在线，再重建 WebRTC 通道。
     * 为防止网络长期不可达时无限重试，最多重连 ICE_RETRY_LIMIT 次。
     */
    private var iceRetryCount = 0
    private val iceRetryLimit = 3

    private fun handleIceConnectionFailed() {
        runOnUiThread {
            if (webRtcClient?.isLive() != true) {
                return@runOnUiThread
            }
            if (!roomJoined || activeRoomCode == null) {
                // 信令已断开，先重建信令再恢复直播
                resumeLiveAfterJoin = true
                if (!signalReconnectInProgress) {
                    reconnectSignalingForCurrentRoom()
                }
                return@runOnUiThread
            }
            if (iceRetryCount >= iceRetryLimit) {
                toast("视频连接失败，请检查网络后重新开始直播")
                updateStatus("视频连接失败，请检查网络后重新开始直播")
                return@runOnUiThread
            }
            iceRetryCount += 1
            updateStatus("视频连接失败，正在自动重连...")
            webRtcClient?.restartLiveAfterIceFailure()
        }
    }

    private fun updateTorchButton(supportsTorch: Boolean, torchEnabled: Boolean) {
        runOnUiThread {
            torchButton?.isEnabled = supportsTorch
            setCameraButtonText(torchButton, when {
                !supportsTorch -> "无补光灯"
                torchEnabled -> "关闭补光灯"
                else -> "开补光灯"
            })
        }
    }

    private fun updateFrameLockButton(
        isLocked: Boolean,
        isEnabled: Boolean = frameLockButton?.isEnabled == true
    ) {
        frameLockButton?.isEnabled = isEnabled
        setCameraButtonText(frameLockButton, if (isLocked) "解除锁定" else "锁定画面")
    }

    private fun updateAudioButton(isEnabled: Boolean) {
        audioToggleButton?.apply {
            text = if (isEnabled) "🎤" else "🔇"
            contentDescription = if (isEnabled) "关闭麦克风" else "开启麦克风"
        }
    }

    private fun audioButtonLayoutParams(isLandscape: Boolean): FrameLayout.LayoutParams =
        FrameLayout.LayoutParams(dp(52), dp(52)).apply {
            if (isLandscape) {
                // 横屏：右侧偏左，避免挡住右侧控制栏
                gravity = Gravity.BOTTOM or Gravity.END
                setMargins(0, 0, dp(100), dp(24))
            } else {
                // 竖屏：右下角调高，避免挡住底部控制按钮
                gravity = Gravity.BOTTOM or Gravity.END
                setMargins(0, 0, dp(20), dp(150))
            }
        }

    private fun updateAudioButtonPosition() {
        val btn = audioToggleButton ?: return
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        btn.layoutParams = audioButtonLayoutParams(isLandscape)
        btn.requestLayout()
    }

    private fun updateCameraControlsLayout() {
        val controls = cameraControls ?: return
        val startButton = startLiveButton ?: return
        val stopButton = stopLiveButton ?: return
        val switchButton = switchCameraButton ?: return
        val lockButton = frameLockButton ?: return
        val lightButton = torchButton ?: return
        val rollButton = rollStudentCameraButton ?: return
        val version = cameraVersionLabel ?: return
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

        listOf(startButton, stopButton, switchButton, lockButton, lightButton, rollButton, version).forEach { view ->
            (view.parent as? ViewGroup)?.removeView(view)
        }
        controls.removeAllViews()
        controls.layoutParams = cameraControlsLayoutParams(isLandscape)
        controls.orientation = LinearLayout.VERTICAL
        controls.gravity = Gravity.CENTER
        controls.setPadding(
            if (isLandscape) dp(8) else dp(16),
            if (isLandscape) dp(8) else dp(16),
            if (isLandscape) dp(8) else dp(16),
            if (isLandscape) dp(8) else dp(18)
        )

        if (isLandscape) {
            listOf(startButton, stopButton, switchButton, lockButton, lightButton, rollButton).forEach { button ->
                setCameraButtonTextRotation(button, 0f)
                button.ellipsize = TextUtils.TruncateAt.END
                button.maxLines = 2
                button.layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    0,
                    1f
                ).apply {
                    topMargin = dp(4)
                    bottomMargin = dp(4)
                }
                controls.addView(button)
            }
            version.visibility = View.GONE
            return
        }

        listOf(startButton, stopButton, switchButton, lockButton, lightButton, rollButton).forEach { button ->
            setCameraButtonTextRotation(button, 0f)
            button.ellipsize = TextUtils.TruncateAt.END
            button.maxLines = 1
        }

        val liveRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        startButton.layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply {
            marginEnd = dp(8)
        }
        stopButton.layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply {
            marginStart = dp(8)
        }
        liveRow.addView(startButton)
        liveRow.addView(stopButton)

        val toolsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(12)
            }
        }
        switchButton.layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply {
            marginEnd = dp(6)
        }
        lockButton.layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply {
            marginStart = dp(6)
            marginEnd = dp(6)
        }
        lightButton.layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply {
            marginStart = dp(6)
            marginEnd = dp(6)
        }
        toolsRow.addView(switchButton)
        toolsRow.addView(lockButton)
        toolsRow.addView(lightButton)
        rollButton.layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f).apply { marginStart = dp(6) }
        toolsRow.addView(rollButton)

        version.visibility = View.VISIBLE
        controls.addView(liveRow)
        controls.addView(toolsRow)
        controls.addView(version)
    }

    private fun cameraControlsLayoutParams(isLandscape: Boolean): FrameLayout.LayoutParams =
        if (isLandscape) {
            FrameLayout.LayoutParams(dp(86), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END)
        } else {
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            )
        }

    private fun startOrientationTracking() {
        if (orientationListener == null) {
            orientationListener = object : OrientationEventListener(this@MainActivity) {
                override fun onOrientationChanged(orientation: Int) {
                    if (orientation != OrientationEventListener.ORIENTATION_UNKNOWN) {
                        syncDeviceRotationFromDisplay()
                    }
                }
            }
        }

        lastSentDeviceOrientation = null
        orientationListener?.let {
            if (it.canDetectOrientation()) {
                it.enable()
            }
        }
        syncDeviceRotationFromDisplay(force = true)
    }

    private fun stopOrientationTracking() {
        orientationListener?.disable()
        lastSentDeviceOrientation = null
    }

    private fun sendCurrentDeviceOrientation(force: Boolean = false) {
        currentDeviceOrientation = createDeviceOrientationPayload(rawDeviceRotationDegrees)
        if (!force && currentDeviceOrientation == lastSentDeviceOrientation) {
            return
        }
        signalingClient?.sendOrientation(currentDeviceOrientation)
        lastSentDeviceOrientation = currentDeviceOrientation
    }

    private fun syncDeviceRotationFromDisplay(force: Boolean = false) {
        val nextRotationDegrees = displayRotationDegrees()
        if (!force && nextRotationDegrees == rawDeviceRotationDegrees) {
            return
        }
        rawDeviceRotationDegrees = nextRotationDegrees
        webRtcClient?.setDeviceRotation(nextRotationDegrees)
        currentDeviceOrientation = createDeviceOrientationPayload(nextRotationDegrees)
        sendCurrentDeviceOrientation(force = force)
    }

    private fun refreshLockedFramePreviewAfterLayout() {
        val renderer = cameraRenderer ?: return
        renderer.post {
            webRtcClient?.refreshLockedFramePreview()
            renderer.postDelayed(
                { webRtcClient?.refreshLockedFramePreview() },
                120L
            )
        }
    }

    @Suppress("DEPRECATION")
    private fun displayRotationDegrees(): Int {
        return when (windowManager.defaultDisplay.rotation) {
            Surface.ROTATION_90 -> 90
            Surface.ROTATION_180 -> 180
            Surface.ROTATION_270 -> 270
            else -> 0
        }
    }

    private fun createDeviceOrientationPayload(rawRotationDegrees: Int): DeviceOrientationPayload {
        val isScreenShare = activePresentationMode == PresentationMode.ScreenShare
        // 屏幕共享以实际采集缓冲的方向为准：手机后台旋转时 Display.rotation 可能滞后，
        // 但 resize 后的宽高已经能准确说明大屏该用横屏还是竖屏显示。
        val screenLandscape = isScreenShare && webRtcClient?.isScreenCaptureLandscape() == true
        // 旧实现固定报 landscape，会让大屏把竖屏画面按 cover 裁切。
        val rotationDegrees = when {
            isScreenShare -> if (screenLandscape) 90 else 0
            !isUsingFrontCamera && rawRotationDegrees.isLandscapeRotation() -> (rawRotationDegrees + 180) % 360
            else -> rawRotationDegrees
        }
        val orientation = when {
            isScreenShare -> if (screenLandscape) "landscape" else "portrait"
            rawRotationDegrees.isLandscapeRotation() -> "landscape"
            else -> "portrait"
        }
        val cameraFacing = when {
            isScreenShare -> "unknown"
            isUsingFrontCamera -> "front"
            else -> "back"
        }
        val frameLocked = !isScreenShare && webRtcClient?.isStaticPresentationActive() == true
        val lockedFramePresentation = if (frameLocked) {
            webRtcClient?.lockedFramePresentation()
        } else {
            null
        } ?: LockedFramePresentation(
            zoomRatio = 1f,
            cropX = 0f,
            cropY = 0f,
            cropWidth = 1f,
            cropHeight = 1f
        )

        return DeviceOrientationPayload(
            orientation = orientation,
            rotationDegrees = rotationDegrees,
            cameraFacing = cameraFacing,
            frameLocked = frameLocked,
            lockedFrameZoomRatio = lockedFramePresentation.zoomRatio,
            lockedFrameCropX = lockedFramePresentation.cropX,
            lockedFrameCropY = lockedFramePresentation.cropY,
            lockedFrameCropWidth = lockedFramePresentation.cropWidth,
            lockedFrameCropHeight = lockedFramePresentation.cropHeight
        )
    }

    private fun Int.isLandscapeRotation(): Boolean = this == 90 || this == 270

    private fun attachCameraGestures(renderer: SurfaceViewRenderer) {
        var touchWasScaling = false
        var touchWasDragging = false
        var lastTouchX = 0f
        var lastTouchY = 0f
        val touchSlop = ViewConfiguration.get(this).scaledTouchSlop.toFloat()
        val touchSlopSquared = touchSlop * touchSlop
        val scaleDetector = ScaleGestureDetector(
            this,
            object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
                override fun onScale(detector: ScaleGestureDetector): Boolean {
                    touchWasScaling = true
                    webRtcClient?.zoomBy(detector.scaleFactor)
                    if (webRtcClient?.isStaticPresentationActive() == true) {
                        sendCurrentDeviceOrientation(force = true)
                    }
                    return true
                }
            }
        )

        renderer.setOnTouchListener { view, event ->
            scaleDetector.onTouchEvent(event)
            if (event.pointerCount > 1) {
                touchWasScaling = true
            }
            if (event.actionMasked == MotionEvent.ACTION_DOWN) {
                touchWasScaling = false
                touchWasDragging = false
                lastTouchX = event.x
                lastTouchY = event.y
            }
            if (event.actionMasked == MotionEvent.ACTION_MOVE &&
                event.pointerCount == 1 &&
                !touchWasScaling &&
                webRtcClient?.isStaticPresentationActive() == true
            ) {
                val dx = event.x - lastTouchX
                val dy = event.y - lastTouchY
                if (touchWasDragging || dx * dx + dy * dy >= touchSlopSquared) {
                    val width = view.width.coerceAtLeast(1)
                    val height = view.height.coerceAtLeast(1)
                    if (webRtcClient?.panLockedFrameBy(dx / width, dy / height) == true) {
                        touchWasDragging = true
                        sendCurrentDeviceOrientation(force = true)
                    }
                    lastTouchX = event.x
                    lastTouchY = event.y
                }
            }
            if (event.actionMasked == MotionEvent.ACTION_UP &&
                !touchWasScaling &&
                !touchWasDragging &&
                webRtcClient?.isStaticPresentationActive() != true
            ) {
                val width = view.width
                val height = view.height
                if (width > 0 && height > 0) {
                    webRtcClient?.focusAt(event.x / width, event.y / height)
                }
                view.performClick()
            }
            true
        }
    }

    private fun versionLabel(onDark: Boolean = false): TextView =
        TextView(this).apply {
            // 构建时间后缀用于内部发布追踪，界面只展示用户可读的语义版本。
            text = "v${BuildConfig.VERSION_NAME.substringBefore('-')}"
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(
                if (onDark) {
                    Color.argb(210, 255, 255, 255)
                } else {
                    ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface)
                }
            )
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(12)
            }
        }

    private fun landscapeVersionLabel(): TextView = versionLabel().apply {
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(12) }
    }

    /** 横屏列表右侧操作栏按最长按钮文字自适应，不再占据半个屏幕。 */
    private fun compactLandscapeAction(button: MaterialButton, height: Int, topMargin: Int, width: Int = 0) {
        button.minWidth = 0
        button.minimumWidth = 0
        button.setSingleLine(true)
        button.setPadding(dp(12), 0, dp(12), 0)
        button.layoutParams = LinearLayout.LayoutParams(
            if (width > 0) width else ViewGroup.LayoutParams.WRAP_CONTENT,
            height
        ).apply { this.topMargin = topMargin }
    }

    private fun footerLabel(): TextView =
        TextView(this).apply {
            text = "本应用由宁波三中人工智能实验室开发维护"
            textSize = 11f
            gravity = Gravity.CENTER
            setTextColor(
                ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface)
            )
            alpha = 0.55f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(24)
            }
        }

    private fun baseColumn(): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_background))
        }

    private fun landscapeRoot(): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_background))
        }

    private fun titleText(textValue: String, size: Float): TextView =
        TextView(this).apply {
            text = textValue
            textSize = size
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.02f
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

    private fun bodyText(textValue: String): TextView =
        TextView(this).apply {
            text = textValue
            textSize = 15f
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_muted))
        }

    private fun primaryButton(textValue: String): MaterialButton =
        MaterialButton(this).apply {
            text = textValue
            textSize = 15f
            cornerRadius = dp(12)
            elevation = dp(4).toFloat()
        }

    private fun secondaryButton(textValue: String): MaterialButton =
        MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
            text = textValue
            textSize = 15f
            cornerRadius = dp(12)
            strokeWidth = dp(1)
            setStrokeColor(ColorStateList.valueOf(Color.argb(0.3f, 1f, 1f, 1f)))
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
        }

    /**
     * 一行放多个按钮时的紧凑样式。
     * MaterialButton 默认左右内边距 16dp、上下各 6dp inset，窄按钮上的文字会被换行截断，
     * 这里收窄内边距、去掉 inset 并强制单行，保证“返回主菜单”“结束投屏”完整显示。
     */
    private fun compactButton(button: MaterialButton, textSizeSp: Float): MaterialButton =
        button.apply {
            gravity = Gravity.CENTER
            minWidth = 0
            minimumWidth = 0
            textSize = textSizeSp
            setSingleLine(true)
            maxLines = 1
            includeFontPadding = false
            insetTop = 0
            insetBottom = 0
            iconPadding = 0
            minHeight = 0
            minimumHeight = 0
            setPadding(dp(8), 0, dp(8), 0)
            androidx.core.widget.TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(
                this, 10, textSizeSp.toInt().coerceAtLeast(11), 1, android.util.TypedValue.COMPLEX_UNIT_SP
            )
        }

    /**
     * 画笔工具栏里的小按钮：描边样式、单行、无 inset，
     * 用于“板擦 / 撤销 / 清空 / 返回主菜单 / 结束投屏”这类窄按钮。
     */
    private fun updateCastModeButton(button: MaterialButton, penMode: Boolean) {
        button.text = if (penMode) "手势" else "画笔"
        button.setIconResource(if (penMode) R.drawable.ic_tool_gesture else R.drawable.ic_tool_pen)
        button.iconSize = dp(18)
        button.iconPadding = dp(4)
        button.iconGravity = MaterialButton.ICON_GRAVITY_TEXT_START
        button.iconTint = ColorStateList.valueOf(
            if (penMode) Color.WHITE else ContextCompat.getColor(this, R.color.myclass_on_surface)
        )
    }

    private fun annotationToolButton(textValue: String): MaterialButton =
        MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
            gravity = Gravity.CENTER
            minWidth = 0
            minimumWidth = 0
            text = textValue
            textSize = 12f
            setSingleLine(true)
            maxLines = 1
            includeFontPadding = false
            cornerRadius = dp(10)
            strokeWidth = dp(1)
            insetTop = 0
            insetBottom = 0
            iconPadding = 0
            minHeight = 0
            minimumHeight = 0
            setStrokeColor(ColorStateList.valueOf(Color.argb(0.3f, 1f, 1f, 1f)))
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
            setPadding(dp(6), 0, dp(6), 0)
            androidx.core.widget.TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(
                this, 10, 12, 1, android.util.TypedValue.COMPLEX_UNIT_SP
            )
            val toolIcon = when (textValue) {
                "板擦" -> R.drawable.ic_tool_eraser
                "撤销" -> R.drawable.ic_tool_undo
                "清空" -> R.drawable.ic_tool_clear
                else -> null
            }
            toolIcon?.let {
                setIconResource(it)
                iconSize = dp(18)
                iconPadding = dp(4)
                iconGravity = MaterialButton.ICON_GRAVITY_TEXT_START
                iconTint = textColors
            }
        }

    /**
     * 课件列表行右侧的“下载 / 删除”按钮组：两枚按钮均分缩略图高度（72dp），
     * 宽度仍沿用原来的单个删除按钮，不挤占中间的文件名区域。
     */
    private fun coursewareRowActions(item: StoredCoursewareItem, onDelete: () -> Unit): LinearLayout {
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(72))
        }
        val canDownload = item.linkUrl.isBlank()
        column.addView(coursewareRowActionButton("下载", R.color.myclass_primary).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            isEnabled = canDownload
            if (!canDownload) {
                alpha = 0.4f
                contentDescription = "链接课件没有可下载的文件"
            }
            setOnClickListener { downloadCourseware(item) }
        })
        column.addView(View(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(2)
            )
        })
        column.addView(coursewareRowActionButton("删除", R.color.myclass_alert).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            setOnClickListener {
                rememberCoursewareListScroll(column)
                onDelete()
            }
        })
        return column
    }

    private fun coursewareRowActionButton(textValue: String, colorRes: Int): MaterialButton =
        MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
            text = textValue
            textSize = 13f
            setSingleLine(true)
            maxLines = 1
            includeFontPadding = false
            cornerRadius = dp(8)
            strokeWidth = dp(1)
            val color = ContextCompat.getColor(this@MainActivity, colorRes)
            setStrokeColor(ColorStateList.valueOf(color))
            setTextColor(color)
            insetTop = 0
            insetBottom = 0
            minHeight = 0
            minimumHeight = 0
            minWidth = 0
            minimumWidth = 0
            setPadding(dp(2), 0, dp(2), 0)
        }

    /**
     * 下载课件原文件到系统“下载”目录。PPT / Word 等转换过的课件优先取原文件，
     * 老师拿到的是可继续编辑的版本；链接课件没有实体文件，按钮为灰色不可点。
     */
    private fun downloadCourseware(item: StoredCoursewareItem) {
        if (item.linkUrl.isNotBlank()) {
            toast("链接课件没有可下载的文件")
            return
        }
        // Android 10 起 DownloadManager 写公共“下载”目录不再需要存储权限；
        // 9 及以下先申请，避免用户点了按钮却静默失败。
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            pendingCoursewareDownload = item
            coursewareDownloadPermissionLauncher.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
            return
        }
        startCoursewareDownload(item)
    }

    private fun startCoursewareDownload(item: StoredCoursewareItem) {
        val source = if (item.originalUrl.isNotBlank()) item.originalUrl else item.url
        val absolute = absoluteCoursewareUrl(source)
        if (absolute.isNullOrBlank()) {
            toast("下载地址无效")
            return
        }
        val request = DownloadManager.Request(Uri.parse(absolute))
            .setTitle(item.title.ifBlank { "课件" })
            .setDescription("课件下载")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(
                Environment.DIRECTORY_DOWNLOADS,
                coursewareDownloadName(item, source)
            )
            .setAllowedOverMetered(true)
            .setAllowedOverRoaming(true)
        runCatching {
            (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
        }.onSuccess {
            toast("已开始下载，完成后可在系统“下载”中查看")
        }.onFailure {
            toast(it.message ?: "下载失败")
        }
    }

    private fun coursewareDownloadName(item: StoredCoursewareItem, source: String): String {
        val extension = source.substringBefore('?').substringBefore('#')
            .substringAfterLast('.', "")
            .takeIf { it.matches(Regex("[A-Za-z0-9]{1,6}")) }
            .orEmpty()
        val base = item.title.ifBlank { "课件" }
            .replace(Regex("[\\\\/:*?\"<>|\\r\\n]"), "_")
            .trim()
            .trimEnd('.')
            .take(80)
            .ifBlank { "课件" }
        return if (extension.isNotBlank() && !base.endsWith(".$extension", ignoreCase = true)) {
            "$base.$extension"
        } else {
            base
        }
    }

    private fun deleteButton(textValue: String): MaterialButton =
        MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
            text = textValue
            textSize = 13f
            setSingleLine(true)
            cornerRadius = dp(8)
            strokeWidth = dp(1)
            setStrokeColor(ColorStateList.valueOf(ContextCompat.getColor(this@MainActivity, R.color.myclass_alert)))
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_alert))
            insetTop = 0
            insetBottom = 0
            minHeight = dp(36)
            minWidth = 0
            minimumWidth = 0
            setPadding(dp(4), 0, dp(4), 0)
            layoutParams = LinearLayout.LayoutParams(
                dp(48),
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

    private fun cameraPrimaryButton(textValue: String): MaterialButton =
        RotatedTextMaterialButton(this).apply {
            setCameraButtonText(this, textValue)
            textSize = 16f
            cornerRadius = dp(8)
        }

    private fun cameraSecondaryButton(textValue: String): MaterialButton =
        RotatedTextMaterialButton(
            this,
            null,
            com.google.android.material.R.attr.materialButtonOutlinedStyle
        ).apply {
            setCameraButtonText(this, textValue)
            textSize = 16f
            cornerRadius = dp(8)
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.myclass_on_surface))
        }

    private fun setCameraButtonText(button: MaterialButton?, textValue: String) {
        if (button is RotatedTextMaterialButton) {
            button.displayText = textValue
        } else {
            button?.text = textValue
        }
    }

    private fun setCameraButtonTextRotation(button: MaterialButton, degrees: Float) {
        if (button is RotatedTextMaterialButton) {
            button.textRotationDegrees = degrees
        }
    }

    private fun toast(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()

    private class RotatedTextMaterialButton @JvmOverloads constructor(
        context: android.content.Context,
        attrs: AttributeSet? = null,
        defStyleAttr: Int = com.google.android.material.R.attr.materialButtonStyle
    ) : MaterialButton(context, attrs, defStyleAttr) {
        var displayText: String = ""
            set(value) {
                field = value
                contentDescription = value
                super.setText("", TextView.BufferType.NORMAL)
                invalidate()
            }

        var textRotationDegrees: Float = 0f
            set(value) {
                field = value
                invalidate()
            }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            if (displayText.isBlank()) {
                return
            }

            val oldColor = paint.color
            val oldAlign = paint.textAlign
            paint.color = currentTextColor
            paint.textAlign = Paint.Align.CENTER
            val lines = displayLines()
            val fontMetrics = paint.fontMetrics
            val lineHeight = fontMetrics.descent - fontMetrics.ascent
            val firstBaseline = height / 2f -
                (lineHeight * lines.size) / 2f -
                fontMetrics.ascent

            canvas.save()
            canvas.rotate(textRotationDegrees, width / 2f, height / 2f)
            lines.forEachIndexed { index, line ->
                canvas.drawText(line, width / 2f, firstBaseline + index * lineHeight, paint)
            }
            canvas.restore()

            paint.color = oldColor
            paint.textAlign = oldAlign
        }

        private fun displayLines(): List<String> {
            if (maxLines <= 1 || displayText.length <= 2) {
                return listOf(displayText)
            }
            if (displayText.endsWith("补光灯")) {
                val prefix = displayText.removeSuffix("补光灯")
                return if (prefix.isBlank()) {
                    listOf(displayText)
                } else {
                    listOf(prefix, "补光灯")
                }
            }
            val splitIndex = displayText.length / 2
            return listOf(
                displayText.substring(0, splitIndex),
                displayText.substring(splitIndex)
            )
        }
    }
}
