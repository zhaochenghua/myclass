package cn.edu.nb3.myclass

import okhttp3.OkHttpClient
import java.net.URI
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/**
 * 网络与地址工具。
 *
 * 校内服务器 10.30.13.1 用的是学校自签的 CA（Panel-CA），手机系统不信任它。
 * 原生版走 http 不受影响，但网页版必须 https（摄像头/麦克风只在安全上下文开放），
 * 所以对「内网地址」放宽证书校验；公网域名仍然走系统的正常校验。
 * 放宽只针对 [isLanHost] 判定的私有网段，且只用在本应用自己的服务器上。
 */
object Net {
    private val privateHost = Regex("""^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|localhost|127\.0\.0\.1)$""")

    fun isLanHost(host: String?): Boolean = host != null && privateHost.matches(host)

    fun hostOf(url: String): String? = runCatching { URI(url).host }.getOrNull()

    private val trustAll = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = Unit
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) = Unit
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    private fun builder(connectSeconds: Long, readSeconds: Long) = OkHttpClient.Builder()
        .connectTimeout(connectSeconds, TimeUnit.SECONDS)
        .readTimeout(readSeconds, TimeUnit.SECONDS)

    private fun lenient(connectSeconds: Long, readSeconds: Long): OkHttpClient {
        val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trustAll), SecureRandom()) }
        return builder(connectSeconds, readSeconds)
            .sslSocketFactory(context.socketFactory, trustAll)
            .hostnameVerifier { host, _ -> isLanHost(host) }
            .build()
    }

    private val strictCache = HashMap<Pair<Long, Long>, OkHttpClient>()
    private val lenientCache = HashMap<Pair<Long, Long>, OkHttpClient>()
    private var lanProbeClient: OkHttpClient? = null
    private var wanProbeClient: OkHttpClient? = null

    /** 快速探测专用客户端：带总超时 callTimeout 且关闭重试，保证校外探测内网 1.5 秒内快速失败切换。 */
    @Synchronized
    fun probeClient(url: String): OkHttpClient {
        return if (isLanHost(hostOf(url))) {
            lanProbeClient ?: run {
                val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trustAll), SecureRandom()) }
                OkHttpClient.Builder()
                    .connectTimeout(1500, TimeUnit.MILLISECONDS)
                    .readTimeout(1500, TimeUnit.MILLISECONDS)
                    .callTimeout(1800, TimeUnit.MILLISECONDS)
                    .retryOnConnectionFailure(false)
                    .sslSocketFactory(context.socketFactory, trustAll)
                    .hostnameVerifier { host, _ -> isLanHost(host) }
                    .build()
                    .also { lanProbeClient = it }
            }
        } else {
            wanProbeClient ?: OkHttpClient.Builder()
                .connectTimeout(5000, TimeUnit.MILLISECONDS)
                .readTimeout(5000, TimeUnit.MILLISECONDS)
                .callTimeout(6000, TimeUnit.MILLISECONDS)
                .retryOnConnectionFailure(false)
                .build()
                .also { wanProbeClient = it }
        }
    }

    /** 按目标地址挑选客户端：内网放宽证书，其余走系统校验。 */
    @Synchronized
    fun clientFor(url: String, connectSeconds: Long = 15, readSeconds: Long = 60): OkHttpClient {
        val key = connectSeconds to readSeconds
        return if (isLanHost(hostOf(url))) {
            lenientCache.getOrPut(key) { lenient(connectSeconds, readSeconds) }
        } else {
            strictCache.getOrPut(key) { builder(connectSeconds, readSeconds).build() }
        }
    }
}
