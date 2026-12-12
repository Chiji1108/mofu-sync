// The example app on Android: Charlie's. It compiles against the proposed
// API; nothing runs yet. Build with JDK 21 and the Android SDK:
//   ANDROID_HOME=~/Library/Android/sdk gradle compileDebugKotlin
plugins {
    id("com.android.library") version "9.5.3"
    id("com.google.devtools.ksp") version "2.3.15"
}

android {
    namespace = "dev.mofusync.example.workspace"
    compileSdk = 37
    defaultConfig { minSdk = 26 }
    // The proposed API of the Room client, compiled with the example.
    sourceSets["main"].kotlin.srcDir("../../../packages/api/kotlin")
}

dependencies {
    implementation("androidx.room3:room3-runtime:3.0.3")
    implementation("androidx.sqlite:sqlite-bundled:2.7.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
    ksp("androidx.room3:room3-compiler:3.0.3")
}
