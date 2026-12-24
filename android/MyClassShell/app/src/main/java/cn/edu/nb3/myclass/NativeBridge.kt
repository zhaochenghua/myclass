package cn.edu.nb3.myclass

import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/**
 * 暴露给网页的原生能力（window.MyClassNative）。
 *
 * 约定：
 *  - 网页 → 原生：调用本类的方法（在 WebView 的 JS 线程，这里统一切回主线程）；
 *  - 原生 → 网页：通过 window.MyClassNativeEvents.dispatch(json)（见 MainActivity.emit）。
 *
 * 所有方法先校验当前主框架地址属于我们自己的服务器，防止被导航到别处的页面滥用。
 */
class NativeBridge(private val activity: MainActivity) {

    private fun trusted() = activity.isCurrentPageTrusted()

    @JavascriptInterface
    fun version(): String = BuildConfig.VERSION_NAME

    /** 网页据此决定要不要显示「屏幕共享」等仅壳内可用的入口。 */
    @JavascriptInterface
    fun capabilities(): String = JSONObject()
        .put("screenShare", true)
        .put("pagingKeys", true)
        .put("shares", true)
        .put("shareFile", true)
        .put("clipboard", true)
        .put("orientation", true)
        .put("fullscreen", true)
        .put("version", BuildConfig.VERSION_NAME)
        .toString()

    // ------------------------------------------------------------ 屏幕方向 / 全屏

    /** mode: "auto" | "portrait" | "landscape" */
    @JavascriptInterface
    fun setOrientation(mode: String) {
        if (!trusted()) return
        activity.runOnUiThread { activity.setPreferredOrientation(mode) }
    }

    @JavascriptInterface
    fun setFullscreen(enabled: Boolean) {
        if (!trusted()) return
        activity.runOnUiThread { activity.setNativeFullscreen(enabled) }
    }

    /** 手写笔 / Wacom 数位板悬停时隐藏安卓系统鼠标指针（API 24+ PointerIcon.TYPE_NULL）。 */
    @JavascriptInterface
    fun setHideCursor(hidden: Boolean) {
        if (!trusted()) return
        activity.runOnUiThread { activity.setHideSystemCursor(hidden) }
    }

    /** 控制上侧键在原生层是否按快捷键拦截（默认 false：保持按住拖动/平移画布，不误触快捷键）。 */
    @JavascriptInterface
    fun setStylusSecondaryShortcut(enabled: Boolean) {
        if (!trusted()) return
        activity.runOnUiThread { activity.setStylusSecondaryShortcut(enabled) }
    }

    // ------------------------------------------------------------ 音量键翻页

    /** 课件播放页可见时，网页打开它：音量键不再调系统音量，而是变成翻页键。 */
    @JavascriptInterface
    fun setPagingKeys(enabled: Boolean) {
        if (!trusted()) return
        activity.pagingKeys = enabled
    }

    // ------------------------------------------------------------ 分享收件箱

    @JavascriptInterface
    fun pendingShares(): String {
        if (!trusted()) return "[]"
        val array = JSONArray()
        ShareInbox.list(activity).forEach {
            array.put(JSONObject().put("id", it.id).put("name", it.name).put("size", it.size)
                .put("mime", it.mime))
        }
        return array.toString()
    }

    @JavascriptInterface
    fun completeShare(id: String) {
        if (!trusted()) return
        ShareInbox.complete(activity, id)
    }

    // ------------------------------------------------------------ 屏幕共享

    /** optionsJson: {"iceServers":[{"urls":["stun:..."],"username":"..","credential":".."}]} */
    @JavascriptInterface
    fun startScreenShare(optionsJson: String) {
        if (!trusted()) return
        activity.runOnUiThread { activity.beginScreenShare(optionsJson) }
    }

    @JavascriptInterface
    fun screenAnswer(sdp: String) {
        if (!trusted()) return
        activity.runOnUiThread { activity.screenPublisher?.handleAnswer(sdp) }
    }

    @JavascriptInterface
    fun screenIce(candidateJson: String) {
        if (!trusted()) return
        activity.runOnUiThread {
            val o = JSONObject(candidateJson)
            activity.screenPublisher?.addRemoteIce(
                o.optString("sdpMid").ifEmpty { null }, o.optInt("sdpMLineIndex"), o.getString("candidate"))
        }
    }

    /** 服务器重连后需要重新协商。 */
    @JavascriptInterface
    fun screenRenegotiate() {
        if (!trusted()) return
        activity.runOnUiThread { runCatching { activity.screenPublisher?.startOffer() } }
    }

    @JavascriptInterface
    fun stopScreenShare() {
        if (!trusted()) return
        activity.runOnUiThread { activity.endScreenShare("已停止共享", notifyWeb = false) }
    }

    // ------------------------------------------------------------ 杂项

    @JavascriptInterface
    fun toast(message: String) {
        if (!trusted()) return
        activity.runOnUiThread { android.widget.Toast.makeText(activity, message, android.widget.Toast.LENGTH_SHORT).show() }
    }

    @JavascriptInterface
    fun suggestDownloadName(name: String) {
        if (!trusted()) return
        activity.downloads.suggestName(name)
    }

    /** blob: 下载分块回传（见 MainActivity 的 DownloadListener）。 */
    @JavascriptInterface
    fun downloadChunk(id: Int, base64: String, last: Boolean, error: String) {
        if (!trusted()) return
        activity.downloads.chunk(id, base64, last, error)
    }

    /** 重新探测校内/校外服务器（网页端提示断网点击“重新检测”时触发）。 */
    @JavascriptInterface
    fun reconnectServer() {
        if (!trusted()) return
        activity.reconnectServer()
    }

    /** 读取安卓系统剪贴板文本与时间戳（解决 WebView 无 navigator.clipboard 权限问题）。 */
    @JavascriptInterface
    fun readClipboard(): String {
        if (!trusted()) return ""
        return activity.readClipboardJson()
    }

    /** 转发微课等本地文件：分块读取 blob 后调起安卓系统分享（微信/QQ/钉钉等）。 */
    @JavascriptInterface
    fun shareBlob(blobUrl: String, name: String, mime: String) {
        if (!trusted()) return
        activity.downloads.startShare(blobUrl, name, mime)
    }
}
