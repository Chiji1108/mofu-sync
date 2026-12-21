plugins {
    id("org.jetbrains.kotlin.android") version "2.4.21" apply false
    id("com.android.library") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21"
}
group = "dev.mofusync"
version = "0.0.0"

android {
    namespace = "dev.mofusync.compose"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig {
        minSdk = 26
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildFeatures { compose = true }
    sourceSets["androidTest"].kotlin.directories.add("../../examples/calendar/generated")
    sourceSets["androidTest"].kotlin.directories.add("../../examples/calendar/android")
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    api("dev.mofusync:mofu-sync:0.0.0")
    api(platform("androidx.compose:compose-bom:2026.12.00"))
    api("androidx.compose.runtime:runtime")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    androidTestImplementation("androidx.activity:activity-compose:1.13.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
