import java.net.URI
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val siteUrl: String = (findProperty("siteUrl") as String?) ?: "https://tom-s-training-hub-6z2s.vercel.app"
val siteHost: String = URI(siteUrl).host

// Release signing: the upload key, from keystore.properties (local builds) or
// the environment (CI). Google Play re-signs with its own key, so losing the
// upload key is recoverable: Play support resets it.
val keyProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signing(name: String): String? = keyProps.getProperty(name) ?: System.getenv("TTH_" + name.uppercase())

android {
    namespace = "com.tomstraininghub.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.dialed.training"
        minSdk = 26
        targetSdk = 37
        // CI sets the version from the run number, so every build installs over the last.
        versionCode = (System.getenv("TTH_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("TTH_VERSION_NAME") ?: "1.0"
        buildConfigField("String", "SITE_URL", "\"$siteUrl\"")
        manifestPlaceholders["siteUrl"] = siteUrl
        manifestPlaceholders["siteHost"] = siteHost
        // Ties the app to the site for full-screen mode; the site's half is /.well-known/assetlinks.json.
        resValue(
            "string",
            "asset_statements",
            "[{\\\"relation\\\": [\\\"delegate_permission/common.handle_all_urls\\\"], \\\"target\\\": {\\\"namespace\\\": \\\"web\\\", \\\"site\\\": \\\"$siteUrl\\\"}}]"
        )
    }

    signingConfigs {
        val store = signing("storeFile")
        if (store != null) {
            create("upload") {
                storeFile = file(store)
                storePassword = signing("storePassword")
                keyAlias = signing("keyAlias")
                keyPassword = signing("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("upload")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
        resValues = true
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
    implementation("androidx.glance:glance-appwidget:1.2.0")
    implementation("androidx.glance:glance-material3:1.2.0")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("androidx.glance:glance-appwidget-testing:1.2.0")
    testImplementation("org.json:json:20261213")
}

// Classes the system or a library creates by reflection must keep their constructors through
// R8. Unit tests run the unshrunk debug build, so they can't see a missing one: the Play build
// once lost LogWaterAction's and every widget water tap failed (Dec 2026). This reads R8's list
// of what it kept and fails the release build if one is gone.
val reflectiveConstructors = listOf(
    "com.tomstraininghub.app.widget.LogWaterAction: LogWaterAction()",
    "com.tomstraininghub.app.widget.RefreshWorker: RefreshWorker(android.content.Context,androidx.work.WorkerParameters)",
    "com.tomstraininghub.app.widget.WaterWorker: WaterWorker(android.content.Context,androidx.work.WorkerParameters)",
    "com.tomstraininghub.app.widget.TodayWidgetReceiver: TodayWidgetReceiver()",
    "com.tomstraininghub.app.PairActivity: PairActivity()",
)
val verifyReleaseKeeps by tasks.registering {
    val seeds = layout.buildDirectory.file("outputs/mapping/release/seeds.txt")
    inputs.file(seeds)
    doLast {
        val kept = seeds.get().asFile.readLines().toSet()
        val missing = reflectiveConstructors.filterNot { it in kept }
        check(missing.isEmpty()) {
            "R8 removed constructors that are called by reflection:\n" + missing.joinToString("\n") +
                "\nAdd a keep rule to proguard-rules.pro."
        }
    }
}
tasks.matching { it.name == "minifyReleaseWithR8" }.configureEach { finalizedBy(verifyReleaseKeeps) }
