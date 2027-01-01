package cn.edu.nb3.myclass

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.PointerIcon
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.PeerConnection
import java.io.FileInputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * MyClass 安卓壳：用一个 WebView 加载服务器上的网页版（/ios/），
 * 只在网页做不到的地方补原生能力：
 *   - 屏幕共享（MediaProjection，WebView 没有 getDisplayMedia）
 *   - 分享/「打开方式」收课件并交给网页上传
 *   - 音量键翻页
 *   - 摄像头/麦克风权限、文件选择、保存微课、APK 自更新
 * 界面和业务逻辑全部在网页里，服务器更新后这里无需重新打包。
 */
class MainActivity : ComponentActivity() {

    private lateinit var root: FrameLayout
    private var webView: WebView? = null
    private lateinit var statusView: LinearLayout
    private lateinit var statusText: TextView
    private lateinit var retryButton: Button
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var immersiveFullscreen = false
    private var hideSystemCursor = false
    private var stylusSecondaryShortcut = false
    private var lastStylusButtonState = 0
    private var lastStylusTouchButtonState = 0
    private var lastStylusSeenAt = 0L
    private var suppressingStylusButtonTouch = false
    private var lastNativeStylusEmitAt = 0L
    private var lastNativeStylusEmitSlot = ""

    private val main = Handler(Looper.getMainLooper())
    private var baseUrl: String? = null
    private var trustedHosts: Set<String> = emptySet()
    private var updateManager: UpdateManager? = null
    private var lastBackAt = 0L
    @Volatile private var probingServer = false
    private var lastRecheckAt = 0L
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private val scheduledRecheck = Runnable { recheckServerIfNeeded(force = false) }
    private val scheduledClipboardCheck = Runnable { notifyClipboardIfLink() }
    @Volatile private var pendingSharedLinkText: String? = null
    @Volatile private var pendingOpenSchedule = false

    /** 课件播放页打开时由网页置位：音量键翻页。 */
    @Volatile var pagingKeys = false

    var screenPublisher: ScreenPublisher? = null
        private set
    private var pendingScreenOptions: String? = null

    val downloads by lazy { Downloads(this, { webView }, { runOnUiThread(it) }) }

    // ------------------------------------------------------------ Activity Result

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val data = result.data
            val uris = if (result.resultCode == RESULT_OK && data != null) {
                val clip = data.clipData
                if (clip != null && clip.itemCount > 0) {
                    Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
                } else {
                    android.webkit.WebChromeClient.FileChooserParams.parseResult(result.resultCode, data)
                }
            } else null
            fileChooserCallback?.onReceiveValue(uris)
            fileChooserCallback = null
        }

    private var permissionContinuation: ((Map<String, Boolean>) -> Unit)? = null
    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
            val next = permissionContinuation
            permissionContinuation = null
            next?.invoke(result)
        }

    private val screenCaptureLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val data = result.data
            if (result.resultCode == RESULT_OK && data != null) {
                ScreenProjectionService.start(this) { runOnUiThread { launchPublisher(data) } }
            } else {
                pendingScreenOptions = null
                emit("state", JSONObject().put("active", false).put("reason", "已取消屏幕共享授权"))
            }
        }

    // ------------------------------------------------------------ 生命周期

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, true)

        root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        // Android 15+（targetSdk 35）强制 edge-to-edge，setDecorFitsSystemWindows(true) 已失效。
        // 显式把状态栏、刘海和底部导航栏/软键盘的 insets 留出来，避免网页顶部按钮压在状态栏下面点不到。
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            if (customView != null || immersiveFullscreen) {
                view.setPadding(0, 0, 0, 0)
            } else {
                view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            }
            WindowInsetsCompat.CONSUMED
        }
        statusView = buildStatusView()
        root.addView(statusView, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) { hideCustomView(); return }
                val view = webView
                if (view != null && currentHostTrusted) {
                    view.evaluateJavascript(
                        "(function(){return !!(window.MyClassNativeEvents&&window.MyClassNativeEvents.back&&window.MyClassNativeEvents.back());})()"
                    ) { result ->
                        if (result == "true") return@evaluateJavascript
                        if (view.canGoBack()) {
                            view.goBack()
                            return@evaluateJavascript
                        }
                        confirmExit()
                    }
                    return
                }
                if (view != null && view.canGoBack()) {
                    view.goBack()
                    return
                }
                confirmExit()
            }
        })

        handleIncoming(intent)
        cn.edu.nb3.myclass.schedule.ClassAlarmScheduler.rescheduleAll(this)
        registerNetworkMonitor()
        connectToServer()
    }

    private fun confirmExit() {
        // 课堂中误触返回手势代价很大：连按两次才退出。
        val now = System.currentTimeMillis()
        if (now - lastBackAt < 2000) finish()
        else {
            lastBackAt = now
            Toast.makeText(this@MainActivity, "再按一次退出", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncoming(intent)
    }

    override fun onResume() {
        super.onResume()
        updateManager?.onResumeFromSettings()
        webView?.onResume()
        // 从后台回到前台（例如从校外回到校内，或从校内回到校外）：自动复测，优先切回校内。
        recheckServerIfNeeded(force = false)
        // 从系统设置返回后，主动同步最新通知/精确闹钟/省电白名单状态并按新权限重排闹钟
        if (currentHostTrusted) {
            main.postDelayed({
                if (currentHostTrusted) {
                    emit("schedulePermissionChanged", JSONObject(getReminderPermissionStatusJson()))
                }
            }, 250L)
        }
        if (pendingSchedulePermReturn) {
            pendingSchedulePermReturn = false
            cn.edu.nb3.myclass.schedule.ClassAlarmScheduler.rescheduleAll(this)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            main.removeCallbacks(scheduledClipboardCheck)
            main.postDelayed(scheduledClipboardCheck, 250L)
        }
    }

    /** 读取系统剪贴板（支持从 JS 线程同步调用，内部切回主线程并在 1.5s 内返回）。 */
    fun readClipboardJson(): String {
        val readOnMain = {
            runCatching {
                if (!hasWindowFocus()) return@runCatching JSONObject().put("text", "").put("timestamp", 0L).toString()
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                val clip = cm?.primaryClip
                if (clip == null || clip.itemCount <= 0) {
                    JSONObject().put("text", "").put("timestamp", 0L).toString()
                } else {
                    val text = (0 until clip.itemCount)
                        .mapNotNull { i -> clip.getItemAt(i).let { it.text ?: it.coerceToText(this) }?.toString() }
                        .joinToString("\n")
                        .trim()
                    val ts = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) clip.description.timestamp else 0L
                    JSONObject().put("text", text).put("timestamp", ts).toString()
                }
            }.getOrDefault(JSONObject().put("text", "").put("timestamp", 0L).toString())
        }
        if (Looper.myLooper() == Looper.getMainLooper()) return readOnMain()
        var out = ""
        val latch = CountDownLatch(1)
        runOnUiThread {
            out = readOnMain()
            latch.countDown()
        }
        latch.await(1500L, TimeUnit.MILLISECONDS)
        return out
    }

    private fun notifyClipboardIfLink() {
        if (isFinishing || isDestroyed || !hasWindowFocus() || !currentHostTrusted || webView == null) return
        val pending = pendingSharedLinkText
        if (!pending.isNullOrBlank()) {
            pendingSharedLinkText = null
            emit("clipboard", JSONObject().put("text", pending).put("timestamp", System.currentTimeMillis()).put("manual", true))
            return
        }
        val raw = readClipboardJson()
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return
        val text = obj.optString("text", "")
        if (text.isNotBlank() && Regex("https?://", RegexOption.IGNORE_CASE).containsMatchIn(text)) {
            emit("clipboard", JSONObject().put("text", text).put("timestamp", obj.optLong("timestamp", 0L)))
        }
    }

    override fun onPause() {
        // 屏幕共享时 App 在后台，网页的信令连接和计时器要继续跑，所以不 pause WebView 的 JS。
        if (screenPublisher == null) webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        unregisterNetworkMonitor()
        endScreenShare("应用已关闭", notifyWeb = false)
        main.removeCallbacksAndMessages(null)
        webView?.let {
            root.removeView(it)
            it.destroy()
        }
        webView = null
        super.onDestroy()
    }

    // ------------------------------------------------------------ 连接服务器

    private fun buildStatusView(): LinearLayout {
        statusText = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 16f
            gravity = Gravity.CENTER
            text = "正在连接服务器…"
        }
        retryButton = Button(this).apply {
            text = "重试"
            visibility = View.GONE
            setOnClickListener { connectToServer() }
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(64, 64, 64, 64)
            setBackgroundColor(Color.BLACK)
            addView(statusText, LinearLayout.LayoutParams(-2, -2))
            addView(retryButton, LinearLayout.LayoutParams(-2, -2).apply { topMargin = 48 })
        }
    }

    private fun showStatus(message: String, retry: Boolean) {
        statusText.text = message
        retryButton.visibility = if (retry) View.VISIBLE else View.GONE
        statusView.visibility = View.VISIBLE
        statusView.bringToFront()
    }

    private fun internalBaseUrl(): String = BuildConfig.SERVER_BASE_URL.trimEnd('/')
    private fun externalBaseUrl(): String = BuildConfig.EXTERNAL_SERVER_BASE_URL.trimEnd('/')

    private fun serverCandidates(): List<String> = listOf(internalBaseUrl(), externalBaseUrl())
        .filter { it.isNotBlank() }
        .distinct()

    private fun registerNetworkMonitor() {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                // 切网/连上 Wi-Fi 后稍等 800ms 让路由与 DHCP 稳定，再复测校内是否通畅。
                main.removeCallbacks(scheduledRecheck)
                main.postDelayed(scheduledRecheck, 800L)
            }
        }
        runCatching {
            cm.registerDefaultNetworkCallback(callback)
            networkCallback = callback
        }
    }

    private fun unregisterNetworkMonitor() {
        val callback = networkCallback ?: return
        networkCallback = null
        runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback) }
    }

    fun reconnectServer() {
        runOnUiThread { connectToServer() }
    }

    private fun connectToServer() {
        if (probingServer) return
        probingServer = true
        showStatus("正在连接服务器…", retry = false)
        // 严格按顺序探测：每次连接都先快速试校内地址（10.30.13.1），只有校内不通才临时切到校外公网地址。
        val candidates = serverCandidates()
        trustedHosts = candidates.mapNotNull { Net.hostOf(it) }.toSet()
        val internal = internalBaseUrl()
        val external = externalBaseUrl()
        thread(name = "myclass-probe") {
            val chosen = candidates.firstOrNull { probe(it) }
            runOnUiThread {
                probingServer = false
                lastRecheckAt = System.currentTimeMillis()
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (chosen == null) {
                    showStatus("无法连接服务器\n请检查网络（校内需连接校园网）", retry = true)
                } else {
                    val prev = baseUrl
                    baseUrl = chosen
                    openWeb(chosen)
                    if (chosen == external && internal.isNotBlank() && chosen != internal && prev != external) {
                        Toast.makeText(this, "校内网络暂不可达，已临时切换至校外服务器", Toast.LENGTH_SHORT).show()
                    }
                    if (updateManager == null) updateManager = UpdateManager(this).also { it.checkForUpdate() }
                }
            }
        }
    }

    /**
     * 前台恢复或网络切换时静默复测：
     * - 当前在校外服时：只要校内服一通，立即切回校内服；
     * - 当前在校内服时：校内服通则无打扰保持；只有确认校内服不通且校外服通时，才临时切到校外服。
     */
    private fun recheckServerIfNeeded(force: Boolean) {
        if (isFinishing || isDestroyed || probingServer || screenPublisher != null) return
        val current = baseUrl
        if (current == null) {
            connectToServer()
            return
        }
        val now = System.currentTimeMillis()
        if (!force && now - lastRecheckAt < 2500L) return
        lastRecheckAt = now
        val internal = internalBaseUrl()
        val external = externalBaseUrl()
        if (internal.isBlank() || external.isBlank() || internal == external) return

        probingServer = true
        thread(name = "myclass-reprobe") {
            var target: String? = null
            var notice: String? = null
            try {
                if (current != internal) {
                    // 当前在临时校外服：只要校内通畅，立刻切回校内。
                    if (probe(internal)) {
                        target = internal
                        notice = "已检测到校园网，已切换回校内服务器"
                    }
                } else {
                    // 当前在校内服：若一次探测失败，间隔 500ms 再复核一次，避免校园 Wi-Fi 瞬断误切校外。
                    if (!probe(internal)) {
                        Thread.sleep(500L)
                        if (!probe(internal) && probe(external)) {
                            target = external
                            notice = "校内网络不可达，已临时切换至校外服务器"
                        }
                    }
                }
            } finally {
                runOnUiThread {
                    probingServer = false
                    lastRecheckAt = System.currentTimeMillis()
                    if (isFinishing || isDestroyed || screenPublisher != null) return@runOnUiThread
                    val next = target ?: return@runOnUiThread
                    if (next != baseUrl) {
                        baseUrl = next
                        openWeb(next)
                        notice?.let { Toast.makeText(this, it, Toast.LENGTH_SHORT).show() }
                    }
                }
            }
        }
    }

    private fun probe(base: String): Boolean = runCatching {
        val client = Net.probeClient("$base/health")
        client.newCall(Request.Builder().url("$base/health").build()).execute().use { response ->
            response.isSuccessful && response.body?.string()?.contains("\"myclass\"") == true
        }
    }.getOrDefault(false)

    // ------------------------------------------------------------ WebView

    @SuppressLint("SetJavaScriptEnabled")
    private fun openWeb(base: String) {
        val view = webView ?: createWebView().also { webView = it; root.addView(it, 0, FrameLayout.LayoutParams(-1, -1)) }
        view.loadUrl("$base/ios/")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView {
        val view = WebView(this)
        view.setBackgroundColor(Color.BLACK)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        with(view.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportZoom(false)
            builtInZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = false
            // 锁定网页文字缩放为 100%，避免平板/手机系统字号放大把上课工具栏挤出屏幕
            textZoom = 100
            userAgentString = "$userAgentString MyClassShell/${BuildConfig.VERSION_NAME}"
        }
        view.addJavascriptInterface(NativeBridge(this), "MyClassNative")
        view.setDownloadListener { url, userAgent, disposition, mime, _ ->
            downloads.start(url, userAgent, disposition, mime)
        }
        view.webViewClient = shellClient()
        view.webChromeClient = shellChrome()
        return view
    }

    private fun isTrustedHost(host: String?) = host != null && host in trustedHosts

    fun isCurrentPageTrusted(): Boolean {
        // JS 接口调用发生在 JS 线程，WebView.url 只能在主线程读：缓存最近一次导航的主框架 host。
        return currentHostTrusted
    }

    @Volatile private var currentHostTrusted = false
    private var pendingSchedulePermReturn = false

    private fun shellClient() = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            if (isTrustedHost(uri.host)) return false
            if (uri.scheme == "http" || uri.scheme == "https" || uri.scheme == "mailto" || uri.scheme == "tel") {
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            }
            return true
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            currentHostTrusted = isTrustedHost(Uri.parse(url).host)
            // 页面重载后网页会重新告知，避免上一页残留的拦截状态。
            pagingKeys = false
        }

        override fun onPageFinished(view: WebView, url: String) {
            statusView.visibility = View.GONE
            if (hasWindowFocus() && currentHostTrusted) {
                main.removeCallbacks(scheduledClipboardCheck)
                main.postDelayed(scheduledClipboardCheck, 350L)
            }
            if (pendingOpenSchedule && currentHostTrusted) {
                pendingOpenSchedule = false
                main.postDelayed({ emit("openSchedule", JSONObject()) }, 450L)
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) {
                showStatus("页面加载失败（${error.description}）", retry = true)
            }
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            // 校内自签证书：仅放行私有网段的本应用服务器，其余一律拒绝。
            if (Net.isLanHost(Uri.parse(error.url).host)) handler.proceed() else handler.cancel()
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val uri = request.url
            val path = uri.path ?: return null
            if (!path.startsWith(SHARE_PATH) || !isTrustedHost(uri.host)) return null
            val id = path.removePrefix(SHARE_PATH)
            val item = ShareInbox.find(this@MainActivity, id) ?: return notFound()
            val file = ShareInbox.file(this@MainActivity, id)
            if (!file.exists()) return notFound()
            val mime = item.mime.ifBlank { "application/octet-stream" }
            return WebResourceResponse(mime, null, 200, "OK",
                mapOf("Access-Control-Allow-Origin" to "*", "Content-Length" to file.length().toString(),
                    "Cache-Control" to "no-store"),
                FileInputStream(file))
        }

        private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
            mapOf("Access-Control-Allow-Origin" to "*"), "".byteInputStream())

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // 渲染进程被系统回收/崩溃：重建 WebView，否则整个 App 白屏。
            runOnUiThread {
                webView?.let { root.removeView(it); it.destroy() }
                webView = null
                currentHostTrusted = false
                baseUrl?.let { openWeb(it) } ?: connectToServer()
            }
            return true
        }
    }

    private fun shellChrome() = object : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            runOnUiThread { handleWebPermission(request) }
        }

        override fun onShowFileChooser(webView: WebView, callback: ValueCallback<Array<Uri>>,
                                       params: FileChooserParams): Boolean {
            fileChooserCallback?.onReceiveValue(null)
            fileChooserCallback = callback
            return try {
                fileChooserLauncher.launch(params.createIntent())
                true
            } catch (e: Exception) {
                fileChooserCallback = null
                callback.onReceiveValue(null)
                Toast.makeText(this@MainActivity, "无法打开文件选择器", Toast.LENGTH_SHORT).show()
                false
            }
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (customView != null) { callback.onCustomViewHidden(); return }
            customView = view
            customViewCallback = callback
            root.addView(view, FrameLayout.LayoutParams(-1, -1))
            applyImmersive(true)
        }

        override fun onHideCustomView() = hideCustomView()

        override fun onConsoleMessage(message: ConsoleMessage): Boolean {
            if (BuildConfig.DEBUG) Log.d("MyClassWeb", "${message.message()} (${message.sourceId()}:${message.lineNumber()})")
            return true
        }

        override fun onJsAlert(view: WebView, url: String, message: String, result: android.webkit.JsResult): Boolean {
            AlertDialog.Builder(this@MainActivity).setMessage(message)
                .setPositiveButton("确定") { _, _ -> result.confirm() }
                .setOnCancelListener { result.cancel() }.show()
            return true
        }

        override fun onJsConfirm(view: WebView, url: String, message: String, result: android.webkit.JsResult): Boolean {
            AlertDialog.Builder(this@MainActivity).setMessage(message)
                .setPositiveButton("确定") { _, _ -> result.confirm() }
                .setNegativeButton("取消") { _, _ -> result.cancel() }
                .setOnCancelListener { result.cancel() }.show()
            return true
        }
    }

    private fun hideCustomView() {
        val view = customView ?: return
        root.removeView(view)
        customView = null
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
        applyImmersive(immersiveFullscreen)
        ViewCompat.requestApplyInsets(root)
    }

    fun setPreferredOrientation(mode: String) {
        requestedOrientation = when (mode) {
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else -> ActivityInfo.SCREEN_ORIENTATION_USER
        }
    }

    fun setNativeFullscreen(enabled: Boolean) {
        immersiveFullscreen = enabled
        applyImmersive(enabled || customView != null)
        ViewCompat.requestApplyInsets(root)
    }

    /** 接入 Wacom 数位板 / 手写笔时在系统层隐藏鼠标箭头，避免部分华为机型系统光标与真实落笔坐标偏移。 */
    fun setHideSystemCursor(hidden: Boolean) {
        if (hideSystemCursor == hidden) return
        hideSystemCursor = hidden
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            val icon = if (hidden) PointerIcon.getSystemIcon(this, PointerIcon.TYPE_NULL) else null
            root.pointerIcon = icon
            webView?.pointerIcon = icon
        }
    }

    private fun isStylusEvent(ev: MotionEvent): Boolean {
        if (ev.pointerCount <= 0) return false
        val toolType = ev.getToolType(0)
        if (toolType == MotionEvent.TOOL_TYPE_STYLUS || toolType == MotionEvent.TOOL_TYPE_ERASER) return true
        if (ev.isFromSource(InputDevice.SOURCE_STYLUS)) return true
        val dev = ev.device
        if (dev != null && (dev.sources and InputDevice.SOURCE_STYLUS) != 0) return true
        return false
    }

    private fun stylusButtonBitmask(ev: MotionEvent, isStylus: Boolean): Int {
        val stylusOnlyMask = MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_STYLUS_SECONDARY
        val recentStylus = isStylus || (android.os.SystemClock.uptimeMillis() - lastStylusSeenAt < 10_000L)
        val extraMask = if (recentStylus) {
            MotionEvent.BUTTON_SECONDARY or MotionEvent.BUTTON_TERTIARY or
                MotionEvent.BUTTON_BACK or MotionEvent.BUTTON_FORWARD
        } else 0
        val allowed = stylusOnlyMask or extraMask
        var mask = ev.buttonState and allowed
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M &&
            ev.actionMasked == MotionEvent.ACTION_BUTTON_PRESS) {
            val actionBtn = ev.actionButton and allowed
            if (actionBtn != 0) mask = mask or actionBtn
        }
        return mask
    }

    private fun emitNativeStylusButton(slot: String, mask: Int, raw: String) {
        if (!currentHostTrusted) return
        val now = android.os.SystemClock.uptimeMillis()
        if (now - lastNativeStylusEmitAt < 220L && lastNativeStylusEmitSlot == slot) return
        lastNativeStylusEmitAt = now
        lastNativeStylusEmitSlot = slot
        emit("stylusButton", JSONObject().put("slot", slot).put("mask", mask).put("raw", raw))
    }

    /** 上侧键默认保持原生「按住拖动/平移画布」，只有网页端明确改设为单按快捷键时才在原生层拦截。 */
    fun setStylusSecondaryShortcut(enabled: Boolean) {
        stylusSecondaryShortcut = enabled
    }

    private fun slotForNativeMask(pressed: Int): String = when {
        (pressed and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0 -> "primary"
        (pressed and MotionEvent.BUTTON_STYLUS_SECONDARY) != 0 -> "secondary"
        (pressed and MotionEvent.BUTTON_TERTIARY) != 0 -> "secondary"
        (pressed and MotionEvent.BUTTON_SECONDARY) != 0 -> "secondary"
        (pressed and MotionEvent.BUTTON_FORWARD) != 0 -> "secondary"
        (pressed and MotionEvent.BUTTON_BACK) != 0 -> "primary"
        else -> "secondary"
    }

    override fun dispatchGenericMotionEvent(ev: MotionEvent): Boolean {
        if (ev.pointerCount > 0) {
            val toolType = ev.getToolType(0)
            val isStylus = isStylusEvent(ev)
            if (isStylus) lastStylusSeenAt = android.os.SystemClock.uptimeMillis()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                if (isStylus) setHideSystemCursor(true)
                else if (toolType == MotionEvent.TOOL_TYPE_MOUSE) setHideSystemCursor(false)
            }
            val mask = stylusButtonBitmask(ev, isStylus)
            val pressed = mask and lastStylusButtonState.inv()
            lastStylusButtonState = mask
            if (pressed != 0) {
                val slot = slotForNativeMask(pressed)
                if (slot == "primary" || stylusSecondaryShortcut) {
                    emitNativeStylusButton(slot, pressed, "generic:act=${ev.actionMasked},btn=${ev.buttonState}")
                    if (ev.actionMasked == MotionEvent.ACTION_BUTTON_PRESS) return true
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M &&
                ev.actionMasked == MotionEvent.ACTION_BUTTON_RELEASE) {
                val rel = ev.actionButton
                if ((rel and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0 ||
                    (stylusSecondaryShortcut && (rel and MotionEvent.BUTTON_STYLUS_SECONDARY) != 0)) {
                    return true
                }
            }
        }
        return super.dispatchGenericMotionEvent(ev)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.pointerCount > 0) {
            val isStylus = isStylusEvent(ev)
            if (isStylus) {
                lastStylusSeenAt = android.os.SystemClock.uptimeMillis()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) setHideSystemCursor(true)
            }
            val mask = stylusButtonBitmask(ev, isStylus)
            val pressed = mask and lastStylusTouchButtonState.inv()
            lastStylusTouchButtonState = mask
            if (pressed != 0) {
                val slot = slotForNativeMask(pressed)
                if (slot == "primary" || stylusSecondaryShortcut) {
                    emitNativeStylusButton(slot, pressed, "touch:act=${ev.actionMasked},btn=${ev.buttonState}")
                    suppressingStylusButtonTouch = true
                    return true
                }
            }
            if (suppressingStylusButtonTouch) {
                if (ev.actionMasked == MotionEvent.ACTION_UP || ev.actionMasked == MotionEvent.ACTION_CANCEL) {
                    suppressingStylusButtonTouch = false
                }
                return true
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    private fun applyImmersive(on: Boolean) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        if (on) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    // ------------------------------------------------------------ 摄像头 / 麦克风权限

    private fun handleWebPermission(request: PermissionRequest) {
        if (!isTrustedHost(request.origin.host)) { request.deny(); return }
        val grant = mutableListOf<String>()
        val needed = mutableListOf<String>()
        for (resource in request.resources) {
            when (resource) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> { grant.add(resource); needed.add(Manifest.permission.CAMERA) }
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> { grant.add(resource); needed.add(Manifest.permission.RECORD_AUDIO) }
            }
        }
        if (grant.isEmpty()) { request.deny(); return }
        val missing = needed.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) { request.grant(grant.toTypedArray()); return }
        // 同一时刻只能有一个系统权限弹窗：新的请求顶掉还没返回的旧请求。
        permissionContinuation?.invoke(emptyMap())
        permissionContinuation = { result ->
            val allowed = grant.filterIndexed { index, _ -> result[needed[index]] == true ||
                ContextCompat.checkSelfPermission(this, needed[index]) == PackageManager.PERMISSION_GRANTED }
            if (allowed.isEmpty()) {
                request.deny()
                Toast.makeText(this, "未授予摄像头/麦克风权限，请在系统设置中开启", Toast.LENGTH_LONG).show()
            } else request.grant(allowed.toTypedArray())
        }
        permissionLauncher.launch(missing.toTypedArray())
    }

    // ------------------------------------------------------------ 分享 / 打开方式

    private fun handleIncoming(intent: Intent?) {
        if (intent == null) return
        if (intent.getBooleanExtra(EXTRA_OPEN_SCHEDULE, false)) {
            intent.removeExtra(EXTRA_OPEN_SCHEDULE)
            if (currentHostTrusted && webView != null) {
                main.postDelayed({ emit("openSchedule", JSONObject()) }, 200L)
            } else {
                pendingOpenSchedule = true
            }
            return
        }
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE &&
            intent.action != Intent.ACTION_VIEW) return
        thread(name = "myclass-share") {
            val result = ShareInbox.receive(applicationContext, intent)
            runOnUiThread {
                when (result) {
                    is ShareInbox.Result.Added -> {
                        val text = when {
                            result.count > 0 -> "已收到 ${result.count} 个文件，登录并连接后自动上传"
                            result.duplicates > 0 -> "该文件已在上传队列中"
                            else -> null
                        }
                        text?.let { Toast.makeText(this, it, Toast.LENGTH_LONG).show() }
                    }
                    is ShareInbox.Result.Link -> {
                        pendingSharedLinkText = result.text
                        if (currentHostTrusted && webView != null) {
                            main.removeCallbacks(scheduledClipboardCheck)
                            main.postDelayed(scheduledClipboardCheck, 200L)
                        }
                    }
                    is ShareInbox.Result.Rejected ->
                        Toast.makeText(this, result.message, Toast.LENGTH_LONG).show()
                    ShareInbox.Result.None -> Unit
                }
                // 页面已经在跑时，催一下网页立刻取件（不依赖它的轮询周期）。
                if (result is ShareInbox.Result.Added && result.count > 0) emit("share", JSONObject())
            }
        }
        // 避免旋转/重建后重复处理同一个 intent。
        setIntent(Intent(Intent.ACTION_MAIN))
    }

    // ------------------------------------------------------------ 音量键翻页

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode
        // Wacom / 手写笔专用按键（API 23+ KEYCODE_STYLUS_BUTTON_*）及实体数位板映射的 Back/Forward 键
        if (currentHostTrusted) {
            val dev = event.device
            val fromPhysicalStylus = dev != null && !dev.isVirtual &&
                (dev.sources and (InputDevice.SOURCE_STYLUS or InputDevice.SOURCE_MOUSE)) != 0
            val stylusSlot = when (code) {
                308, 311 -> "primary"   // KEYCODE_STYLUS_BUTTON_PRIMARY / TAIL
                309, 310 -> "secondary" // KEYCODE_STYLUS_BUTTON_SECONDARY / TERTIARY
                KeyEvent.KEYCODE_BACK -> if (fromPhysicalStylus) "secondary" else null
                KeyEvent.KEYCODE_FORWARD -> if (fromPhysicalStylus) "secondary" else null
                else -> null
            }
            if (stylusSlot != null && (stylusSlot == "primary" || stylusSecondaryShortcut)) {
                if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                    val mask = if (stylusSlot == "primary") 32 else 64
                    emitNativeStylusButton(stylusSlot, mask, "key:$code")
                }
                return true
            }
        }
        if (pagingKeys && (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                val key = if (code == KeyEvent.KEYCODE_VOLUME_UP) "AudioVolumeUp" else "AudioVolumeDown"
                webView?.evaluateJavascript(
                    "window.MyClassNativeEvents&&window.MyClassNativeEvents.key(${JSONObject.quote(key)})", null)
            }
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    // ------------------------------------------------------------ 屏幕共享

    /** 原生 → 网页的事件通道。type: share | state | offer | ice | orientation | status | stopped */
    fun emit(type: String, payload: JSONObject) {
        val json = JSONObject(payload.toString()).put("type", type).toString()
        val script = "window.MyClassNativeEvents&&window.MyClassNativeEvents.dispatch(${JSONObject.quote(json)})"
        runOnUiThread { webView?.evaluateJavascript(script, null) }
    }

    fun beginScreenShare(optionsJson: String) {
        endScreenShare("重新开始共享", notifyWeb = false)
        pendingScreenOptions = optionsJson
        val manager = getSystemService(MediaProjectionManager::class.java)
        screenCaptureLauncher.launch(manager.createScreenCaptureIntent())
    }

    private fun parseIceServers(optionsJson: String?): List<PeerConnection.IceServer> {
        val servers = runCatching { JSONObject(optionsJson ?: "{}").optJSONArray("iceServers") }.getOrNull()
            ?: JSONArray()
        val list = mutableListOf<PeerConnection.IceServer>()
        for (i in 0 until servers.length()) {
            val o = servers.optJSONObject(i) ?: continue
            val urls = mutableListOf<String>()
            when (val raw = o.opt("urls")) {
                is JSONArray -> for (j in 0 until raw.length()) urls.add(raw.getString(j))
                is String -> urls.add(raw)
            }
            if (urls.isEmpty()) continue
            val builder = PeerConnection.IceServer.builder(urls)
            o.optString("username").takeIf { it.isNotEmpty() }?.let { builder.setUsername(it) }
            o.optString("credential").takeIf { it.isNotEmpty() }?.let { builder.setPassword(it) }
            list.add(builder.createIceServer())
        }
        return list
    }

    private fun launchPublisher(permission: Intent) {
        val options = pendingScreenOptions
        pendingScreenOptions = null
        try {
            val publisher = ScreenPublisher(this, permission, parseIceServers(options), object : ScreenPublisher.Listener {
                override fun onOffer(sdp: String) = emit("offer", JSONObject().put("sdp", sdp))
                override fun onIceCandidate(sdpMid: String?, sdpMLineIndex: Int, candidate: String) =
                    emit("ice", JSONObject().put("sdpMid", sdpMid ?: "").put("sdpMLineIndex", sdpMLineIndex)
                        .put("candidate", candidate))
                override fun onOrientation(landscape: Boolean) =
                    emit("orientation", JSONObject().put("landscape", landscape))
                override fun onStatus(text: String) = emit("status", JSONObject().put("text", text))
                override fun onStopped(reason: String) = endScreenShare(reason, notifyWeb = true)
            })
            screenPublisher = publisher
            publisher.startOffer()
            emit("state", JSONObject().put("active", true))
            // 共享页本身是深色页面，停在前台大屏看到的就是黑底：退到后台，
            // 让老师直接切到要展示的应用；点通知可回到这里停止共享。
            main.postDelayed({
                if (screenPublisher === publisher && !isFinishing) {
                    Toast.makeText(this, "已开始共享，请切换到要展示的应用；点通知可返回停止共享", Toast.LENGTH_LONG).show()
                    moveTaskToBack(true)
                }
            }, 1500L)
        } catch (e: Throwable) {
            Log.e("MyClassShell", "screen share failed", e)
            screenPublisher?.release()
            screenPublisher = null
            ScreenProjectionService.stop(this)
            emit("state", JSONObject().put("active", false).put("reason", e.message ?: "屏幕共享启动失败"))
        }
    }

    fun endScreenShare(reason: String, notifyWeb: Boolean) {
        val publisher = screenPublisher
        pendingScreenOptions = null
        if (publisher == null) return
        screenPublisher = null
        publisher.release()
        ScreenProjectionService.stop(this)
        if (notifyWeb) emit("stopped", JSONObject().put("reason", reason))
    }

    fun currentBaseUrl(): String? = baseUrl

    fun getReminderPermissionStatusJson(): String {
        val mgr = AppWidgetManager.getInstance(this)
        val pinSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && mgr.isRequestPinAppWidgetSupported
        val weekWidgetCount = mgr.getAppWidgetIds(
            ComponentName(this, cn.edu.nb3.myclass.schedule.WeekTimetableWidgetProvider::class.java)
        ).size
        val todayWidgetCount = mgr.getAppWidgetIds(
            ComponentName(this, cn.edu.nb3.myclass.schedule.TodayScheduleWidgetProvider::class.java)
        ).size
        val nextWidgetCount = mgr.getAppWidgetIds(
            ComponentName(this, cn.edu.nb3.myclass.schedule.NextClassWidgetProvider::class.java)
        ).size
        val compactWeekWidgetCount = mgr.getAppWidgetIds(
            ComponentName(this, cn.edu.nb3.myclass.schedule.CompactWeekWidgetProvider::class.java)
        ).size
        return JSONObject()
            .put("notifications", cn.edu.nb3.myclass.schedule.ClassAlarmScheduler.hasNotificationPermission(this))
            .put("exactAlarm", cn.edu.nb3.myclass.schedule.ClassAlarmScheduler.canScheduleExactAlarms(this))
            .put("batteryUnrestricted", cn.edu.nb3.myclass.schedule.ClassAlarmScheduler.isIgnoringBatteryOptimizations(this))
            .put("pinWidgetSupported", pinSupported)
            .put("weekWidgetCount", weekWidgetCount)
            .put("todayWidgetCount", todayWidgetCount)
            .put("nextWidgetCount", nextWidgetCount)
            .put("compactWeekWidgetCount", compactWeekWidgetCount)
            .put("widgetTheme", cn.edu.nb3.myclass.schedule.ScheduleStore.getWidgetTheme(this))
            .put("widgetOpacity", cn.edu.nb3.myclass.schedule.ScheduleStore.getWidgetOpacity(this))
            .toString()
    }

    fun requestPostNotificationsPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            emit("schedulePermissionChanged", JSONObject(getReminderPermissionStatusJson()))
            return
        }
        if (cn.edu.nb3.myclass.schedule.ClassAlarmScheduler.hasNotificationPermission(this)) {
            emit("schedulePermissionChanged", JSONObject(getReminderPermissionStatusJson()))
            return
        }
        permissionContinuation?.invoke(emptyMap())
        permissionContinuation = {
            emit("schedulePermissionChanged", JSONObject(getReminderPermissionStatusJson()))
        }
        permissionLauncher.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
    }

    fun openExactAlarmSettings() {
        pendingSchedulePermReturn = true
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                data = Uri.parse("package:$packageName")
            }
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
        }
        runCatching { startActivity(intent) }.onFailure {
            Toast.makeText(this, "请在系统设置 → 应用管理 → MyClass 中开启闹钟与提醒权限", Toast.LENGTH_LONG).show()
        }
    }

    @SuppressLint("BatteryLife")
    fun openBatteryOptimizationSettings() {
        pendingSchedulePermReturn = true
        // 优先直接弹系统一键白名单确认窗（允许后立即变为无限制），部分定制系统不支持时再回退到列表页
        val direct = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:$packageName")
        }
        val openedDirect = runCatching { startActivity(direct); true }.getOrDefault(false)
        if (openedDirect) return
        val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        runCatching { startActivity(fallback) }.onFailure {
            runCatching {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            }
        }
    }

    fun openNotificationChannelSettings() {
        cn.edu.nb3.myclass.schedule.ClassAlarmScheduler.ensureChannels(this)
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            }
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
        }
        runCatching { startActivity(intent) }
    }

    fun requestPinScheduleWidget(weekWidget: Boolean): Boolean =
        requestPinScheduleWidgetByType(if (weekWidget) "week" else "today")

    fun requestPinScheduleWidgetByType(kind: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        val mgr = AppWidgetManager.getInstance(this)
        if (!mgr.isRequestPinAppWidgetSupported) return false
        val (cls, previewRes) = when (kind) {
            "week" -> cn.edu.nb3.myclass.schedule.WeekTimetableWidgetProvider::class.java to R.layout.preview_widget_week_schedule
            "compact_week" -> cn.edu.nb3.myclass.schedule.CompactWeekWidgetProvider::class.java to R.layout.preview_widget_compact_week
            "next" -> cn.edu.nb3.myclass.schedule.NextClassWidgetProvider::class.java to R.layout.preview_widget_next_class
            else -> cn.edu.nb3.myclass.schedule.TodayScheduleWidgetProvider::class.java to R.layout.preview_widget_today_schedule
        }
        val extras = Bundle().apply {
            putParcelable(
                AppWidgetManager.EXTRA_APPWIDGET_PREVIEW,
                android.widget.RemoteViews(packageName, previewRes)
            )
        }
        return runCatching { mgr.requestPinAppWidget(ComponentName(this, cls), extras, null) }.getOrDefault(false)
    }

    companion object {
        private const val SHARE_PATH = "/__myclass_native__/share/"
        const val EXTRA_OPEN_SCHEDULE = "myclass_open_schedule"
    }
}
