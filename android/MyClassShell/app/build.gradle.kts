plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

fun String.asBuildConfigString(): String =
    "\"" + replace("\\", "\\\\").replace("\"", "\\\"") + "\""

val internalServerUrl = providers.gradleProperty("MYCLASS_SERVER_URL")
    .orElse("https://10.30.13.1/myclass").get().trimEnd('/')
val externalServerUrl = providers.gradleProperty("MYCLASS_EXTERNAL_SERVER_URL")
    .orElse("https://myclass.imst.xyz/myclass").get().trimEnd('/')

android {
    // 与原生版保持同一个包名和签名：安装后直接覆盖升级，老师不用卸载。
    namespace = "cn.edu.nb3.myclass"
    compileSdk = 35
    buildToolsVersion = "36.0.0"

    buildFeatures { buildConfig = true }

    defaultConfig {
        applicationId = "cn.edu.nb3.myclass"
        minSdk = 26
        targetSdk = 35
        // 必须大于原生版（2.0.0 / 2026120701），否则系统拒绝覆盖安装。
        versionCode = 2027010110
        versionName = "2.2.10-2027010110"

        // 服务端 /api/config 的 apkVersion 与这里比较；SERVER_BASE_URL 同时也是网页入口。
        buildConfigField("String", "SERVER_BASE_URL", internalServerUrl.asBuildConfigString())
        buildConfigField("String", "EXTERNAL_SERVER_BASE_URL", externalServerUrl.asBuildConfigString())
    }

    val keystorePath = providers.gradleProperty("MYCLASS_KEYSTORE_FILE").orNull
    val keystorePassword = providers.gradleProperty("MYCLASS_KEYSTORE_PASSWORD").orNull
    val keyAliasValue = providers.gradleProperty("MYCLASS_KEY_ALIAS").orNull
    val keyPasswordValue = providers.gradleProperty("MYCLASS_KEY_PASSWORD").orNull
    val canSignRelease = keystorePath != null && keystorePassword != null &&
        keyAliasValue != null && keyPasswordValue != null

    if (canSignRelease) {
        signingConfigs {
            create("release") {
                storeFile = file(keystorePath!!)
                storePassword = keystorePassword
                keyAlias = keyAliasValue
                keyPassword = keyPasswordValue
            }
        }
    }

    buildTypes {
        debug { isCrunchPngs = false }
        release {
            isMinifyEnabled = false
            if (canSignRelease) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // 仅用于屏幕共享（WebView 不支持 getDisplayMedia），与原生版同一个版本。
    implementation("io.github.webrtc-sdk:android:125.6422.07")
}
