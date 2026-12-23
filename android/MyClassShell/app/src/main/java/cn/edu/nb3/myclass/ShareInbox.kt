package cn.edu.nb3.myclass

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID

/**
 * 「分享给 MyClass」的收件箱。
 *
 * 外部应用交给我们的是临时授权的 content:// Uri，Activity 一退出授权就可能失效，
 * 所以收到后立刻复制到私有目录并落盘登记；网页那边什么时候登录好、什么时候有空，
 * 再来取（见 NativeBridge.pendingShares / completeShare）。
 * 元数据锁只保护登记表，复制文件不持锁。
 */
object ShareInbox {
    data class Item(val id: String, val name: String, val size: Long, val mime: String,
                    val hash: String, val addedAt: Long)

    sealed class Result {
        data class Added(val count: Int, val duplicates: Int) : Result()
        data class Link(val text: String) : Result()
        data class Rejected(val message: String) : Result()
        object None : Result()
    }

    /** 与原生版一致的白名单；网页端上传接口只认这些格式。 */
    private val extensions = setOf("pdf", "ppt", "pptx", "doc", "docx", "zip", "html", "htm",
        "mp4", "mov", "avi", "webm", "mkv", "3gp", "jpg", "jpeg", "png", "gif", "webp", "bmp")
    private const val MAX_AGE_MS = 7L * 24 * 3600 * 1000

    private val items = mutableListOf<Item>()
    private var restored = false

    private fun prefs(context: Context) =
        context.getSharedPreferences("myclass_shell_shares", Context.MODE_PRIVATE)

    fun file(context: Context, id: String) = File(context.filesDir, "shares/$id/payload")

    @Synchronized private fun restore(context: Context) {
        if (restored) return
        restored = true
        val saved = prefs(context).getString("items", null) ?: return
        runCatching {
            val array = JSONArray(saved)
            for (i in 0 until array.length()) {
                val o = array.getJSONObject(i)
                val item = Item(o.getString("id"), o.getString("name"), o.optLong("size"),
                    o.optString("mime"), o.optString("hash"), o.optLong("addedAt"))
                if (file(context, item.id).exists()) items.add(item)
            }
        }
        val cutoff = System.currentTimeMillis() - MAX_AGE_MS
        items.filter { it.addedAt in 1 until cutoff }.forEach { removeLocked(context, it.id) }
    }

    @Synchronized private fun persist(context: Context) {
        val array = JSONArray()
        items.forEach {
            array.put(JSONObject().put("id", it.id).put("name", it.name).put("size", it.size)
                .put("mime", it.mime).put("hash", it.hash).put("addedAt", it.addedAt))
        }
        // 登记表必须先落盘再通知网页，否则进程被杀后文件成了孤儿。
        prefs(context).edit().putString("items", array.toString()).commit()
    }

    @Synchronized fun list(context: Context): List<Item> {
        restore(context)
        return items.toList()
    }

    @Synchronized fun find(context: Context, id: String): Item? {
        restore(context)
        return items.firstOrNull { it.id == id }
    }

    @Synchronized fun complete(context: Context, id: String) {
        restore(context)
        removeLocked(context, id)
        persist(context)
    }

    private fun removeLocked(context: Context, id: String) {
        items.removeAll { it.id == id }
        file(context, id).parentFile?.deleteRecursively()
    }

    /** 处理 SEND / SEND_MULTIPLE / VIEW。把文件复制进私有目录并登记。 */
    fun receive(context: Context, intent: Intent?): Result {
        intent ?: return Result.None
        val uris = collectUris(intent)
        if (uris.isEmpty()) {
            if (intent.action == Intent.ACTION_SEND && intent.hasExtra(Intent.EXTRA_TEXT)) {
                val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim()
                if (Regex("https?://", RegexOption.IGNORE_CASE).containsMatchIn(sharedText)) {
                    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().trim()
                    val combined = if (subject.isNotBlank() && !sharedText.contains(subject)) "$subject\n$sharedText" else sharedText
                    return Result.Link(combined)
                }
                return Result.Rejected("分享内容中未找到有效链接，请分享文件或网页链接")
            }
            return Result.None
        }
        var added = 0
        var duplicates = 0
        var firstError: String? = null
        for (uri in uris) {
            try {
                if (copyIn(context, uri, intent.type)) added++ else duplicates++
            } catch (e: Exception) {
                if (firstError == null) firstError = e.message ?: "无法读取分享的文件"
            }
        }
        return if (added == 0 && duplicates == 0 && firstError != null) Result.Rejected(firstError)
        else Result.Added(added, duplicates)
    }

    @Suppress("DEPRECATION")
    private fun collectUris(intent: Intent): List<Uri> {
        val result = mutableListOf<Uri>()
        when (intent.action) {
            Intent.ACTION_SEND -> {
                val uri = if (Build.VERSION.SDK_INT >= 33)
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
                if (uri != null) result.add(uri)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val list = if (Build.VERSION.SDK_INT >= 33)
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                list?.let { result.addAll(it) }
            }
            Intent.ACTION_VIEW -> intent.data?.let { result.add(it) }
        }
        return result
    }

    /** @return true 新增，false 内容重复（已在队列里） */
    private fun copyIn(context: Context, uri: Uri, hintMime: String?): Boolean {
        var name = displayName(context, uri)
        var ext = name.substringAfterLast('.', "").lowercase()
        if (ext !in extensions) {
            // 有些来源取不到带后缀的文件名：先按 MIME 类型推断，再看文件头。
            val mime = context.contentResolver.getType(uri) ?: hintMime
            val byMime = mime?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
            val guessed = byMime?.takeIf { it in extensions } ?: sniffExtension(context, uri)
            if (guessed == null) throw IOException("不支持该格式：$name\n请选择文档、网页、图片、视频或 ZIP")
            ext = guessed
            name = "$name.$ext"
        }
        val id = UUID.randomUUID().toString()
        val target = file(context, id)
        target.parentFile?.mkdirs()
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            var size = 0L
            context.contentResolver.openInputStream(uri)?.use { input ->
                target.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                        size += count
                    }
                    output.fd.sync()
                }
            } ?: throw IOException("无法打开文件：$name")
            val hash = digest.digest().joinToString("") { "%02x".format(it) }
            synchronized(this) {
                restore(context)
                if (items.any { it.hash == hash }) {
                    target.parentFile?.deleteRecursively()
                    return false
                }
                val mime = context.contentResolver.getType(uri).orEmpty()
                items.add(Item(id, name, size, mime, hash, System.currentTimeMillis()))
                persist(context)
            }
            return true
        } catch (e: Exception) {
            target.parentFile?.deleteRecursively()
            throw e
        }
    }

    /** 按文件头识别常见课件格式；只用于文件名缺少后缀的兜底。 */
    private fun sniffExtension(context: Context, uri: Uri): String? = runCatching {
        val head = ByteArray(12)
        val n = context.contentResolver.openInputStream(uri)?.use { it.read(head) } ?: return null
        if (n < 4) return null
        fun starts(vararg b: Int) = b.indices.all { head[it] == b[it].toByte() }
        when {
            starts(0x25, 0x50, 0x44, 0x46) -> "pdf"
            starts(0x50, 0x4B, 0x03, 0x04) -> "zip"
            starts(0xFF, 0xD8, 0xFF) -> "jpg"
            starts(0x89, 0x50, 0x4E, 0x47) -> "png"
            starts(0x47, 0x49, 0x46, 0x38) -> "gif"
            starts(0xD0, 0xCF, 0x11, 0xE0) -> "doc"
            n >= 12 && head[4] == 0x66.toByte() && head[5] == 0x74.toByte() && head[6] == 0x79.toByte() && head[7] == 0x70.toByte() -> "mp4"
            else -> null
        }
    }.getOrNull()

    private fun displayName(context: Context, uri: Uri): String {
        var name: String? = null
        if (uri.scheme == "content") {
            runCatching {
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                    ?.use { if (it.moveToFirst()) name = it.getString(0) }
            }
        }
        val raw = name ?: uri.lastPathSegment ?: "shared"
        return raw.substringAfterLast('/').substringAfterLast('\\').replace(Regex("[\\r\\n]"), "_")
    }
}
