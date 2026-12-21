import com.android.build.api.variant.BuildConfigField
import groovy.json.JsonSlurper
import java.net.IDN
import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val manifest = JsonSlurper().parse(rootProject.file("../package.json")) as Map<*, *>
val sparkVersion = providers.environmentVariable("SPARK_RELEASE_VERSION").orNull ?: manifest["version"] as String
val components = sparkVersion.split('.')
require(components.size == 3 && components.all { it.matches(Regex("0|[1-9][0-9]{0,3}")) }) {
    "Spark version must have three decimal components without leading zeros"
}
val (major, minor, patch) = components.map { it.toInt() }
require(major <= 2099 && minor <= 999 && patch <= 999) { "Spark version exceeds Android versionCode range" }

// Match the desktop installer's HTTPS origin boundary. Never include a rejected
// value in Gradle diagnostics and never coerce shortened or octal IP literals.
fun teamOrigin(value: String): String {
    fun reject(): Nothing = throw GradleException("SPARK_INSTALLER_RELAY_URL must be a valid HTTPS origin")
    val match = Regex("""https://(\[[a-f\d:.]+]|[^\\/:?#@\s%]+)(?::(\d+))?/?""", RegexOption.IGNORE_CASE)
        .matchEntire(value) ?: reject()
    val host = match.groupValues[1]
    val port = match.groupValues[2].ifEmpty { "443" }.toIntOrNull()?.takeIf { it in 1..65535 } ?: reject()
    val ascii = if (host.startsWith("[")) {
        try {
            URI("https://" + host).host?.lowercase() ?: reject()
        } catch (_: java.net.URISyntaxException) { reject() }
    } else {
        val name = try {
            IDN.toASCII(host, IDN.USE_STD3_ASCII_RULES).lowercase()
        } catch (_: IllegalArgumentException) { reject() }
        val dns = name.removeSuffix(".")
        val labels = dns.split('.')
        if (dns.length > 253 || labels.any { !it.matches(Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")) }) reject()
        if (labels.last().matches(Regex("[0-9]+|0x[0-9a-f]*"))) {
            if (host != dns || labels.size != 4 || labels.any {
                    it.toIntOrNull()?.takeIf { n -> n in 0..255 }?.toString() != it
                }) reject()
        }
        name
    }
    return "https://" + ascii + if (port == 443) "" else ":" + port
}

android {
    namespace = "com.sparkharness.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.sparkharness.android"
        minSdk = 26
        targetSdk = 36
        versionName = sparkVersion
        versionCode = 1 // Debug only; release variants require an explicit code below.
    }

    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        // Release signing is a separate, protected step, never a Gradle input.
        release {
            signingConfig = null
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

androidComponents.onVariants { variant ->
    val debug = variant.buildType == "debug"
    if (!debug) {
        // Lazily require a code for release artifacts, not for debug tests or IDE sync.
        val code = providers.environmentVariable("SPARK_ANDROID_VERSION_CODE").orElse("").map { value ->
            value.toIntOrNull()?.takeIf { it in 1..2_100_000_000 && it.toString() == value }
                ?: throw GradleException("SPARK_ANDROID_VERSION_CODE must be a decimal integer from 1 to 2100000000 without leading zeros")
        }
        variant.outputs.forEach { it.versionCode.set(code) }
    }
    val origin = providers.environmentVariable("SPARK_INSTALLER_RELAY_URL").orElse("")
    requireNotNull(variant.buildConfigFields).put("RELAY_URL", origin.map { value ->
        val url = if (debug && value.isEmpty()) "http://127.0.0.1:18849" else teamOrigin(value)
        BuildConfigField("String", "\"" + url + "\"", null)
    })
}

dependencies {
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.compose.ui:ui:1.9.4")
    implementation("androidx.compose.foundation:foundation:1.9.4")
    implementation("androidx.compose.material3:material3:1.4.0")
    implementation("androidx.compose.material:material-icons-extended:1.7.8")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.exifinterface:exifinterface:1.4.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.code.gson:gson:2.13.2")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}
