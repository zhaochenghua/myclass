plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

fun String.asBuildConfigString(): String =
    "\"" + replace("\\", "\\\\").replace("\"", "\\\"") + "\""

fun String.asBuildConfigBoolean(name: String): String {
    val normalized = trim().lowercase()
    require(normalized == "true" || normalized == "false") {
        "$name must be true or false"
    }
    return normalized
}

val myClassServerUrl = providers
    .gradleProperty("MYCLASS_SERVER_URL")
    .orElse("http://10.30.13.1/myclass")
    .get()

val myClassExternalServerUrl = providers
    .gradleProperty("MYCLASS_EXTERNAL_SERVER_URL")
    .orElse("https://sz.imst.xyz/myclass")
    .get()

val disableWebRtcNetworkMonitor = providers
    .gradleProperty("MYCLASS_WEBRTC_DISABLE_NETWORK_MONITOR")
    .orElse("false")
    .get()
    .asBuildConfigBoolean("MYCLASS_WEBRTC_DISABLE_NETWORK_MONITOR")

android {
    namespace = "cn.edu.nb3.myclass"
    compileSdk = 35

    buildFeatures {
        buildConfig = true
    }

    defaultConfig {
        applicationId = "cn.edu.nb3.myclass"
        minSdk = 26
        targetSdk = 35
        testInstrumentationRunner = "cn.edu.nb3.myclass.ImportFlowInstrumentation"
        versionCode = 2026112303
        versionName = "1.11.6-2026112303"

        buildConfigField("String", "SERVER_BASE_URL", myClassServerUrl.asBuildConfigString())
        buildConfigField("String", "EXTERNAL_SERVER_BASE_URL", myClassExternalServerUrl.asBuildConfigString())
        buildConfigField("int", "VIDEO_WIDTH", "1920")
        buildConfigField("int", "VIDEO_HEIGHT", "1440")
        buildConfigField("int", "VIDEO_FPS", "24")
        buildConfigField("boolean", "WEBRTC_DISABLE_NETWORK_MONITOR", disableWebRtcNetworkMonitor)
    }

    signingConfigs {
        create("release") {
            storeFile = rootProject.file("myclass.keystore")
            storePassword = providers.gradleProperty("MYCLASS_KEYSTORE_PASSWORD").get()
            keyAlias = providers.gradleProperty("MYCLASS_KEY_ALIAS").get()
            keyPassword = providers.gradleProperty("MYCLASS_KEY_PASSWORD").get()
        }
    }

    buildTypes {
        debug {
            // 调试包不做 PNG 压缩，缩短打包时间（不影响 release）
            isCrunchPngs = false
        }

        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    // 调试期按 ABI 拆包：WebRTC 的 so 约占 40MB，只打当前设备架构可把安装体积
    // 从 ~46MB 降到 ~10MB，安装耗时大幅下降。release 默认不拆分，产物不变。
    // 用法：gradle :app:installDebug -PdebugAbi=x86_64（dev.ps1 会自动传入）
    val debugAbi = providers.gradleProperty("debugAbi").orNull
    if (!debugAbi.isNullOrBlank()) {
        splits {
            abi {
                isEnable = true
                reset()
                include(*debugAbi.split(",").map { it.trim() }.toTypedArray())
                isUniversalApk = false
            }
        }
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("com.google.android.material:material:1.12.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // 应用内拍照投屏：CameraX 自带预览 + 连拍，避免系统相机拍一张就要"打勾确认"
    implementation("androidx.camera:camera-core:1.4.2")
    implementation("androidx.camera:camera-camera2:1.4.2")
    implementation("androidx.camera:camera-lifecycle:1.4.2")
    implementation("androidx.camera:camera-view:1.4.2")
    implementation("io.github.webrtc-sdk:android:125.6422.07")
}






