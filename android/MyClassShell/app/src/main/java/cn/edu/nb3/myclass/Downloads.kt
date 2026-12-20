package cn.edu.nb3.myclass

import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import android.webkit.WebView
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.io.OutputStream

/**
 * WebView 默认不处理下载。网页里「保存微课」是 <a download href="blob:...">，
 * 这里把 blob 在页面里分块读出来交给原生写文件；普通 http(s) 下载交给系统 DownloadManager。
 */
class Downloads(private val context: Context, private val webView: () -> WebView?,
                private val runOnUi: (Runnable) -> Unit) {

    private class Sink(val name: String, val mime: String) {
        var out: OutputStream? = null
        var uri: Uri? = null
        var file: File? = null
    }

    private val sinks = HashMap<Int, Sink>()
    private var nextId = 1

    /** 网页点击 <a download="xx.mp4"> 时先告诉我们文件名（blob 下载回调里拿不到）。 */
    @Volatile private var suggested: Pair<String, Long>? = null

    fun suggestName(name: String) {
        suggested = name to System.currentTimeMillis()
    }

    fun start(url: String, userAgent: String?, contentDisposition: String?, mime: String?) {
        val type = mime?.takeIf { it.isNotBlank() && it != "application/octet-stream" } ?: guessMime(url)
        val hint = suggested?.takeIf { System.currentTimeMillis() - it.second < 10_000 }?.first
        val name = if (hint != null && (url.startsWith("blob:") || url.startsWith("data:")))
            hint.replace(Regex("""[\\/:*?"<>|]"""), "_") else fileName(url, contentDisposition, type)
        if (url.startsWith("blob:") || url.startsWith("data:")) startBlob(url, name, type) else startHttp(url, userAgent, name, type)
    }

    private fun startHttp(url: String, userAgent: String?, name: String, mime: String) {
        runCatching {
            val request = DownloadManager.Request(Uri.parse(url))
                .setMimeType(mime)
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, name)
            CookieManager.getInstance().getCookie(url)?.let { request.addRequestHeader("Cookie", it) }
            userAgent?.let { request.addRequestHeader("User-Agent", it) }
            context.getSystemService(DownloadManager::class.java).enqueue(request)
            toast("开始下载：$name")
        }.onFailure { toast("下载失败：${it.message}") }
    }

    private fun startBlob(url: String, name: String, mime: String) {
        val id = synchronized(this) { nextId++ }
        synchronized(this) { sinks[id] = Sink(name, mime) }
        val js = """
            (async () => {
              const bridge = window.MyClassNative;
              try {
                const blob = await (await fetch(${JSONObject.quote(url)})).blob();
                const CHUNK = 1 << 20;
                if (blob.size === 0) { bridge.downloadChunk($id, '', true, ''); return; }
                for (let offset = 0; offset < blob.size; offset += CHUNK) {
                  const bytes = new Uint8Array(await blob.slice(offset, offset + CHUNK).arrayBuffer());
                  let binary = '';
                  for (let i = 0; i < bytes.length; i += 0x8000) {
                    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
                  }
                  bridge.downloadChunk($id, btoa(binary), offset + CHUNK >= blob.size, '');
                }
              } catch (e) { bridge.downloadChunk($id, '', true, String(e && e.message || e)); }
            })();
        """.trimIndent()
        runOnUi(Runnable {
            webView()?.evaluateJavascript(js, null)
            toast("正在保存：$name")
        })
    }

    @Synchronized
    fun chunk(id: Int, base64: String, last: Boolean, error: String) {
        val sink = sinks[id] ?: return
        try {
            if (error.isNotEmpty()) throw IllegalStateException(error)
            if (sink.out == null) open(sink)
            if (base64.isNotEmpty()) sink.out!!.write(Base64.decode(base64, Base64.DEFAULT))
            if (last) finish(id, sink)
        } catch (e: Exception) {
            abort(id, sink)
            toast("保存失败：${e.message}")
        }
    }

    private fun open(sink: Sink) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val video = sink.mime.startsWith("video/")
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, sink.name)
                put(MediaStore.MediaColumns.MIME_TYPE, sink.mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH,
                    (if (video) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_DOWNLOADS) + "/MyClass")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val collection = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI
            else MediaStore.Downloads.EXTERNAL_CONTENT_URI
            val uri = context.contentResolver.insert(collection, values)
                ?: throw IllegalStateException("无法创建文件")
            sink.uri = uri
            sink.out = context.contentResolver.openOutputStream(uri)
                ?: throw IllegalStateException("无法写入文件")
        } else {
            val dir = File(context.getExternalFilesDir(Environment.DIRECTORY_MOVIES), "MyClass").apply { mkdirs() }
            val file = File(dir, sink.name)
            sink.file = file
            sink.out = file.outputStream()
        }
    }

    private fun finish(id: Int, sink: Sink) {
        sink.out?.close()
        sinks.remove(id)
        sink.uri?.let {
            val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            context.contentResolver.update(it, values, null, null)
        }
        val where = if (sink.uri != null) {
            if (sink.mime.startsWith("video/")) "相册 / 影片/MyClass" else "下载/MyClass"
        } else sink.file?.parentFile?.path ?: ""
        toast("已保存：${sink.name}\n$where")
    }

    private fun abort(id: Int, sink: Sink) {
        runCatching { sink.out?.close() }
        sinks.remove(id)
        sink.uri?.let { runCatching { context.contentResolver.delete(it, null, null) } }
        sink.file?.delete()
    }

    private fun toast(text: String) =
        runOnUi(Runnable { Toast.makeText(context, text, Toast.LENGTH_LONG).show() })

    private fun guessMime(url: String): String {
        val ext = MimeTypeMap.getFileExtensionFromUrl(url)
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }

    private fun fileName(url: String, contentDisposition: String?, mime: String): String {
        var name = URLUtil.guessFileName(url, contentDisposition, mime)
        if (name.endsWith(".bin") || !name.contains('.')) {
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
            if (ext != null) name = name.substringBeforeLast('.') + "." + ext
        }
        return name.replace(Regex("""[\\/:*?"<>|]"""), "_")
    }
}
