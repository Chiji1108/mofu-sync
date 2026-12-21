plugins {
    id("org.jetbrains.kotlin.android") version "2.4.21" apply false
    id("com.android.library") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21"
}

android {
    namespace = "dev.mofusync.example.workspace"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig { minSdk = 26 }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    api("dev.mofusync:mofu-sync:0.0.0")
    api("dev.mofusync:mofu-rich-text:0.0.0")
    implementation("dev.mofusync:mofu-compose:0.0.0")
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    testImplementation("junit:junit:4.13.2")
}

tasks.withType<Test>().configureEach {
    inputs.property("server", providers.environmentVariable("MOFU_WORKSPACE_URL").orElse(""))
    inputs.property("workspace", providers.environmentVariable("MOFU_WORKSPACE").orElse(""))
    jvmArgs("--enable-native-access=ALL-UNNAMED")
    testLogging { events("passed", "failed", "skipped") }
}

// Host-side tests need the JVM SQLite loader. APKs use the Android AAR.
configurations.configureEach {
    if (name.contains("UnitTest")) {
        resolutionStrategy.dependencySubstitution {
            substitute(module("androidx.sqlite:sqlite-bundled")).using(module("androidx.sqlite:sqlite-bundled-jvm:2.7.1"))
            substitute(module("androidx.sqlite:sqlite")).using(module("androidx.sqlite:sqlite-jvm:2.7.1"))
        }
    }
}
