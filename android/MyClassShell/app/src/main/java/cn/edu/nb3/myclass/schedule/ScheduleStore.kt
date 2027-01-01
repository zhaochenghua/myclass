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
    private const val KEY_WIDGET_THEME = "widget_theme"
    private const val KEY_WIDGET_OPACITY = "widget_opacity"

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

    fun getWidgetTheme(context: Context): String =
        prefs(context).getString(KEY_WIDGET_THEME, WidgetStyle.THEME_PORCELAIN_LIGHT) ?: WidgetStyle.THEME_PORCELAIN_LIGHT

    fun getWidgetOpacity(context: Context): String =
        prefs(context).getString(KEY_WIDGET_OPACITY, WidgetStyle.OPACITY_MEDIUM) ?: WidgetStyle.OPACITY_MEDIUM

    fun setWidgetStyle(context: Context, theme: String, opacity: String) {
        val cleanTheme = when (theme) {
            WidgetStyle.THEME_AUTO,
            WidgetStyle.THEME_MATERIAL_YOU,
            WidgetStyle.THEME_GLASS_DARK,
            WidgetStyle.THEME_PORCELAIN_LIGHT,
            WidgetStyle.THEME_TRANSPARENT -> theme
            else -> WidgetStyle.THEME_PORCELAIN_LIGHT
        }
        val cleanOpacity = when (opacity) {
            WidgetStyle.OPACITY_LOW,
            WidgetStyle.OPACITY_MEDIUM,
            WidgetStyle.OPACITY_HIGH -> opacity
            else -> WidgetStyle.OPACITY_MEDIUM
        }
        prefs(context).edit()
            .putString(KEY_WIDGET_THEME, cleanTheme)
            .putString(KEY_WIDGET_OPACITY, cleanOpacity)
            .apply()
    }

    fun normalizeClassName(name: String?): String =
        (name ?: "")
            .trim()
            .replace(Regex("[０-９]")) { (it.value[0].code - 0xfee0).toChar().toString() }
            .replace("高1", "高一").replace("高2", "高二").replace("高3", "高三")
            .lowercase()
            .replace(Regex("[\\s()（）【】\\[\\]\\-－_·•]"), "")
            .replace(Regex("班$"), "")

    private data class ClassSig(val norm: String, val grade: String, val track: String, val num: Int?, val cohort: String)

    private fun parseClassSig(raw: String?): ClassSig {
        val norm = normalizeClassName(raw)
        if (norm.isEmpty()) return ClassSig("", "", "", null, "")
        var rest = norm
        var grade = ""
        val gm = Regex("^(高一|高二|高三|初一|初二|初三)").find(rest)
        if (gm != null) {
            grade = gm.groupValues[1]
            rest = rest.substring(grade.length)
        } else if (Regex("^[一二三]\\d").containsMatchIn(rest)) {
            grade = "高${rest[0]}"
            rest = rest.substring(1)
        }
        rest = rest.replace(Regex("(?:选考|学考)$"), "").replace(Regex("班$"), "")
        if (Regex("^\\d+(?:通学|信学|物学|化学|生学|政学|史学|地学)$").containsMatchIn(rest)) {
            rest = rest.replace(Regex("(?:通学|信学|物学|化学|生学|政学|史学|地学)$"), "")
        }
        var track = ""
        val techRe = Regex("通用技术选考|通用选考|通技选考|通选|通技|技选|技术选考|技术|通用|^通(?=\\d)")
        val infoRe = Regex("信息选考|信选|信息技术|^信(?=\\d)")
        when {
            techRe.containsMatchIn(rest) -> {
                track = "通选"
                rest = techRe.replaceFirst(rest, "")
            }
            infoRe.containsMatchIn(rest) -> {
                track = "信选"
                rest = infoRe.replaceFirst(rest, "")
            }
            else -> {
                val nonNum = rest.replace(Regex("\\d+"), "")
                if (nonNum.isNotEmpty()) track = nonNum
            }
        }
        var num: Int? = null
        var cohort = ""
        val nm = Regex("(\\d+)").find(rest)
        if (nm != null) {
            val digits = nm.groupValues[1]
            if (track.isEmpty() && digits.length == 4 && digits.startsWith("2")) {
                cohort = digits.substring(0, 2)
                num = digits.substring(2).toIntOrNull()
            } else if (track.isEmpty() && digits.length == 3 && digits[0] in '1'..'3') {
                if (grade.isEmpty()) grade = when (digits[0]) { '1' -> "高一"; '2' -> "高二"; else -> "高三" }
                num = digits.substring(1).toIntOrNull()
            } else {
                num = digits.toIntOrNull()
            }
        }
        return ClassSig(norm, grade, track, num, cohort)
    }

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
                    // 浙江高中班级结构化匹配（高二(4)班 ↔ 高二2804、高二通1 ↔ 高二通选1、德语班 ↔ 高二德语班）
                    val qSig = parseClassSig(className)
                    val scored = mutableListOf<Pair<JSONObject, Int>>()
                    val keys = byName?.keys()
                    while (keys != null && keys.hasNext()) {
                        val k = keys.next()
                        val entry = byName.optJSONObject(k) ?: continue
                        val cSig = parseClassSig(k)
                        if (qSig.grade.isNotEmpty() && cSig.grade.isNotEmpty() && qSig.grade != cSig.grade) continue
                        if (qSig.track != cSig.track) continue
                        if (qSig.num != cSig.num) continue
                        if (qSig.track.isEmpty() && qSig.num == null) continue
                        val score = (if (qSig.grade.isNotEmpty() && qSig.grade == cSig.grade) 10 else 0) +
                            (if (qSig.cohort.isNotEmpty() && qSig.cohort == cSig.cohort) 5 else 0) +
                            (if (qSig.track.isNotEmpty()) 3 else 0) +
                            (if (qSig.num != null) 3 else 0)
                        scored.add(entry to score)
                    }
                    scored.sortByDescending { it.second }
                    if (scored.size == 1 || (scored.size > 1 && scored[0].second > scored[1].second)) {
                        scored[0].first
                    } else null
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
