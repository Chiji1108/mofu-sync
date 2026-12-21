plugins {
    id("org.jetbrains.kotlin.android") version "2.4.21" apply false
    id("com.android.application") version "9.5.3"
}

android {
    namespace = "dev.mofusync.notes.app"
    compileSdk = 37
    defaultConfig {
        minSdk = 26
        targetSdk = 37
        applicationId = "dev.mofusync.notes.app"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildTypes["debug"].applicationIdSuffix = ".debug"
    sourceSets["main"].kotlin.directories.add("../generated")
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("dev.mofusync:mofu-sync:0.0.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
