import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    `java-library`
    kotlin("jvm") version "2.4.21"
}
group = "dev.mofusync"
version = "0.0.0"

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin {
    compilerOptions.jvmTarget.set(JvmTarget.JVM_17)
}

val protoc = configurations.create("protoc")
val system = System.getProperty("os.name").lowercase()
val platform = when {
    "mac" in system -> "osx"
    "windows" in system -> "windows"
    else -> "linux"
}
val arch = when (System.getProperty("os.arch")) {
    "aarch64", "arm64" -> "aarch_64"
    else -> "x86_64"
}
dependencies {
    api("androidx.sqlite:sqlite-bundled:2.7.1")
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
    api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
    api("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("com.google.protobuf:protobuf-javalite:4.36.2")
    protoc("com.google.protobuf:protoc:4.36.2:$platform-$arch@exe") { isTransitive = false }
    testImplementation(kotlin("test-junit"))
    testImplementation(project(":mofu-escrow"))
    testImplementation(project(":mofu-spatial"))
    testImplementation(project(":mofu-rich-text"))
    testImplementation(project(":mofu-ordered-list"))
    testImplementation(project(":color"))
}

val proto = file("../../packages/definition/proto")
val generated = layout.buildDirectory.dir("generated/proto")
val generator = tasks.register<Exec>("generateProtobuf") {
    val source = proto.resolve("mofu/v1/sync.proto")
    val executableFile = layout.buildDirectory.file("tools/protoc" + if (platform == "windows") ".exe" else "")
    inputs.files(protoc, source)
    outputs.dir(generated)
    doFirst {
        val compiler = executableFile.get().asFile
        compiler.parentFile.mkdirs()
        protoc.singleFile.copyTo(compiler, overwrite = true)
        compiler.setExecutable(true)
        generated.get().asFile.mkdirs()
        commandLine(compiler, "-I$proto", "--java_out=lite:${generated.get().asFile}", source)
    }
}
sourceSets.main {
    java.srcDir(generator)
    resources.srcDir("../sql")
    resources.include("mofu/*.sql")
}
kotlin.sourceSets.test {
    kotlin.srcDir("../../examples/calendar/generated")
    kotlin.srcDir("../../examples/notes/generated")
    kotlin.srcDir("../../examples/notes/clients")
    kotlin.srcDir("../../examples/fieldbook/generated")
}
tasks.test {
    // The Cloudflare runner has a private temporary directory. Its live
    // smoke tests can overlap a local test without deleting its reports.
    providers.environmentVariable("MOFU_TEST_REPORTS").orNull?.let { root ->
        binaryResultsDirectory.set(file(root).resolve("binary"))
        reports.junitXml.outputLocation.set(file(root).resolve("junit"))
        reports.html.outputLocation.set(file(root).resolve("html"))
    }
    jvmArgs("--enable-native-access=ALL-UNNAMED")
    inputs.property("calendar", providers.environmentVariable("MOFU_CALENDAR").orElse(""))
    inputs.property("importRoom", providers.environmentVariable("MOFU_ADOPT_ROOM").orElse(""))
    inputs.property("concurrent", providers.environmentVariable("MOFU_CONCURRENT").orElse(""))
    inputs.property("fieldbook", providers.environmentVariable("MOFU_TEST_FIELD").orElse(""))
    inputs.property("syncActor", providers.environmentVariable("MOFU_TEST_SERVER").orElse(""))
    testLogging {
        events("passed", "failed", "skipped")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
