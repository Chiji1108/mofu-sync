plugins {
    `java-library`
    kotlin("jvm")
}

group = "dev.mofusync"
version = "0.0.0"
kotlin.compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
java.targetCompatibility = JavaVersion.VERSION_17
java.sourceCompatibility = JavaVersion.VERSION_17
dependencies {
    api(project(":"))
    implementation(project(":mofu-operations"))
}
