package cn.edu.nb3.myclass.schedule

import android.content.Context
import cn.edu.nb3.myclass.BuildConfig
import cn.edu.nb3.myclass.Net
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

object ScheduleStore {
    private const val PREF_NAME = "myclass_schedule_v1"
    private const val KEY_SCHEDULE_JSON = "schedule_json"
    private const val KEY_PROGRESS_JSON = "class_progress_json"
    private const val KEY_AUTH_TOKEN = "sync_auth_token"
    private const val KEY_BASE_URLS = "sync_base_urls"
    private const val KEY_WIDGET_OFFSET_PREFIX = "widget_week_offset_"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)

    fun loadRawJson(context: Context): String {
        val saved = prefs(context).getString(KEY_SCHEDULE_JSON, null)
        return if (saved.isNullOrBlank()) ScheduleJson.toJson(defaultZhejiangSchedule()) else saved
    }

    fun load(context: Context): TeacherSchedule =
        ScheduleJson.parseSchedule(prefs(context).getString(KEY_SCHEDULE_JSON, null))

    fun saveRawJson(context: Context, json: String): TeacherSchedule {
        val parsed = ScheduleJson.parseSchedule(json)
        val normalized = ScheduleJson.toJson(parsed)
        prefs(context).edit().putString(KEY_SCHEDULE_JSON, normalized).apply()
        return parsed
    }

    fun saveSyncContext(context: Context, token: String?, baseUrls: List<String>, progressJson: String?) {
        val editor = prefs(context).edit()
        if (!token.isNullOrBlank()) editor.putString(KEY_AUTH_TOKEN, token.trim())
        if (baseUrls.isNotEmpty()) {
            val arr = JSONArray()
            baseUrls.filter { it.isNotBlank() }.distinct().forEach { arr.put(it.trimEnd('/')) }
            editor.putString(KEY_BASE_URLS, arr.toString())
        }
        if (!progressJson.isNullOrBlank()) {
            editor.putString(KEY_PROGRESS_JSON, progressJson)
        }
        editor.apply()
    }

    fun saveClassProgressJson(context: Context, progressJson: String) {
        if (progressJson.isBlank()) return
        prefs(context).edit().putString(KEY_PROGRESS_JSON, progressJson).apply()
    }

    fun getWidgetWeekOffset(context: Context, appWidgetId: Int): Int =
        prefs(context).getInt(KEY_WIDGET_OFFSET_PREFIX + appWidgetId, 0)

    fun setWidgetWeekOffset(context: Context, appWidgetId: Int, offset: Int) {
        prefs(context).edit().putInt(KEY_WIDGET_OFFSET_PREFIX + appWidgetId, offset.coerceIn(-30, 30)).apply()
    }

    fun clearWidgetWeekOffset(context: Context, appWidgetId: Int) {
        prefs(context).edit().remove(KEY_WIDGET_OFFSET_PREFIX + appWidgetId).apply()
    }

    fun normalizeClassName(name: String?): String =
        (name ?: "")
            .trim()
            .lowercase()
            .replace(Regex("[\\s()（）【】\\[\\]\\-－_·•]"), "")
            .replace(Regex("班$"), "")

    fun lookupClassProgress(context: Context, classId: String, className: String): ClassProgressInfo? {
        val raw = prefs(context).getString(KEY_PROGRESS_JSON, null) ?: return null
        val root = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        val byId = root.optJSONObject("byClassId")
        val byName = root.optJSONObject("byClassName")
        val byNorm = root.optJSONObject("byNormalizedName")

        val hit: JSONObject? = when {
            classId.isNotBlank() && byId?.has(classId) == true -> byId.optJSONObject(classId)
            className.isNotBlank() && byName?.has(className) == true -> byName.optJSONObject(className)
            className.isNotBlank() -> {
                val norm = normalizeClassName(className)
                if (norm.isNotEmpty() && byNorm?.has(norm) == true) {
                    byNorm.optJSONObject(norm)
                } else {
                    // 兜底模糊匹配（如课表填「高三1」，班级名「高三1班」）
                    var matched: JSONObject? = null
                    val keys = byName?.keys()
                    while (keys != null && keys.hasNext()) {
                        val k = keys.next()
                        if (normalizeClassName(k) == norm) {
                            matched = byName.optJSONObject(k)
                            break
                        }
                    }
                    matched
                }
            }
            else -> null
        }
        return hit?.let { parseProgress(it) }
    }

    private fun parseProgress(obj: JSONObject): ClassProgressInfo {
        val page = obj.optInt("page", 1).coerceAtLeast(1)
        val pageCount = obj.optInt("pageCount", 0).coerceAtLeast(0)
        val remaining = if (obj.has("remaining") && !obj.isNull("remaining")) {
            obj.optInt("remaining", 0).coerceAtLeast(0)
        } else if (pageCount > 0) {
            (pageCount - page).coerceAtLeast(0)
        } else null
        return ClassProgressInfo(
            classId = obj.optString("classId", ""),
            className = obj.optString("className", ""),
            coursewareId = obj.optString("coursewareId", ""),
            title = obj.optString("title", ""),
            fileName = obj.optString("fileName", ""),
            page = page,
            pageCount = pageCount,
            remaining = remaining,
            updatedAt = obj.optString("updatedAt", "")
        )
    }

    /**
     * 课前闹钟触发时，在后台线程以短超时尝试拉取最新班级课件进度（兼容在电脑/iPad 上刚讲完课的场景）；
     * 若离线或超时则无缝回退至本地缓存。
     */
    fun refreshLiveClassProgress(context: Context, timeoutMs: Long = 2800L): Boolean {
        val p = prefs(context)
        val token = p.getString(KEY_AUTH_TOKEN, null)?.trim()
        if (token.isNullOrBlank()) return false

        val urls = mutableListOf<String>()
        val savedArr = p.getString(KEY_BASE_URLS, null)?.let { runCatching { JSONArray(it) }.getOrNull() }
        if (savedArr != null) {
            for (i in 0 until savedArr.length()) {
                val u = savedArr.optString(i, "").trim().trimEnd('/')
                if (u.isNotEmpty()) urls.add(u)
            }
        }
        urls.add(BuildConfig.SERVER_BASE_URL.trimEnd('/'))
        urls.add(BuildConfig.EXTERNAL_SERVER_BASE_URL.trimEnd('/'))

        for (base in urls.filter { it.isNotBlank() }.distinct()) {
            val url = "$base/api/schedule/class-progress"
            val client = Net.clientFor(url, connectSeconds = 2, readSeconds = 3).newBuilder()
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .retryOnConnectionFailure(false)
                .build()
            val req = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $token")
                .get()
                .build()
            val body: String? = runCatching {
                client.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) resp.body?.string() else null
                }
            }.getOrNull()
            if (!body.isNullOrBlank() && body.trimStart().startsWith("{")) {
                saveClassProgressJson(context, body)
                return true
            }
        }
        return false
    }
}
