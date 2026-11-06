package cn.edu.nb3.myclass

import android.app.Activity
import android.app.Dialog
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebChromeClient
import android.webkit.JsResult
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject

/** Only our dedicated editor is navigable. Credentials are injected in memory after load. */
internal class CoursewareAdjustmentDialog(
    private val activity: Activity,
    private val coursewareId: String,
    private val title: String,
    private val slide: Int,
    private val first: Int,
    private val last: Int,
    private val token: String,
    private val baseUrl: String,
    private val onDismiss: (String?) -> Unit
) {
    private var revision: String? = null
    private var initialized = false
    private var closed = false
    private lateinit var dialog: Dialog
    private lateinit var web: WebView
    private val editorUrl get() = "${baseUrl.trimEnd('/')}/ios/adjust.html"

    inner class Bridge {
        @JavascriptInterface fun saved(value: String) {
            if (!Regex("^[a-f0-9-]{36}$").matches(value)) return
            activity.runOnUiThread { if (!closed) revision = value }
        }
        @JavascriptInterface fun close() { activity.runOnUiThread { dismiss() } }
    }

    fun show() {
        web = WebView(activity).apply {
            contentDescription = "课件位置调整"
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.domStorageEnabled = false
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            addJavascriptInterface(Bridge(), "MyClassAdjustment")
            webChromeClient = object : WebChromeClient() {
                override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean {
                    android.app.AlertDialog.Builder(activity).setMessage(message)
                        .setPositiveButton("放弃") { _, _ -> result.confirm() }
                        .setNegativeButton("继续调整") { _, _ -> result.cancel() }
                        .setOnCancelListener { result.cancel() }.show()
                    return true
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    request.url.toString() != editorUrl
                override fun onPageFinished(view: WebView, url: String) {
                    if (closed || initialized || url != editorUrl) return
                    initialized = true
                    val options = JSONObject().put("item", JSONObject().put("id", coursewareId)
                        .put("title", this@CoursewareAdjustmentDialog.title))
                        .put("entry", JSONObject().put("slide", slide).put("first", first).put("last", last))
                        .put("session", JSONObject().put("apiBase", "${baseUrl.trimEnd('/')}/api").put("token", token))
                    view.evaluateJavascript("window.startAdjustment($options)", null)
                }
            }
        }
        // Resize the WebView viewport itself: padding on WebView does not inset
        // CSS position:fixed controls, which would sit under Android's bars.
        val root = android.widget.FrameLayout(activity).apply {
            setBackgroundColor(android.graphics.Color.WHITE)
            addView(web, android.widget.FrameLayout.LayoutParams(-1, -1))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        dialog = Dialog(activity, android.R.style.Theme_Material_Light_NoActionBar).apply {
            setContentView(root)
            // System Back asks the shared editor to confirm unsaved changes.
            setOnKeyListener { _, keyCode, event ->
                if (keyCode != android.view.KeyEvent.KEYCODE_BACK) false else {
                    if (event.action == android.view.KeyEvent.ACTION_UP) web.evaluateJavascript(
                        "(()=>{const b=document.querySelector('.slide-adjust header button');if(b)b.click();else window.MyClassAdjustment.close();})()", null)
                    if (!initialized && event.action == android.view.KeyEvent.ACTION_UP) dismiss()
                    true
                }
            }
            setOnDismissListener {
                closed = true
                web.removeJavascriptInterface("MyClassAdjustment")
                web.stopLoading()
                web.destroy()
                onDismiss(revision)
            }
        }
        dialog.window?.let { WindowCompat.setDecorFitsSystemWindows(it, false) }
        dialog.show()
        dialog.window?.setLayout(-1, -1)
        ViewCompat.requestApplyInsets(root)
        web.loadUrl(editorUrl)
    }

    fun dismiss() { if (::dialog.isInitialized && !closed) dialog.dismiss() }
}
