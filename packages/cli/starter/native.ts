// Use relative checkout paths in each build so the starter is portable
// between machines. The three apps use the same generated/ directory.
export function nativeFiles(checkout: string, write: (name: string, text: string) => void) {
  write('Package.swift', `// swift-tools-version: 6.1
import PackageDescription

let package = Package(
  name: "LocalApp",
  platforms: [.macOS(.v14)],
  dependencies: [
    .package(name: "MofuSync", path: ${JSON.stringify(checkout)})
  ],
  targets: [
    .target(
      name: "AppModels",
      dependencies: [.product(name: "MofuSync", package: "MofuSync")],
      path: "generated",
      exclude: ["Mofu.kt", "mofu.rs", "mofu.ts"],
      sources: ["Mofu.gen.swift"]
    ),
    .executableTarget(
      name: "LocalApp",
      dependencies: ["AppModels", .product(name: "MofuSync", package: "MofuSync")],
      path: "swift"
    )
  ]
)
`)
  const kotlinPath = JSON.stringify(checkout + '/native/kotlin').replaceAll('$', '\\$')
  write('settings.gradle.kts', `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "local-app"
includeBuild(${kotlinPath})
`)
  write('build.gradle.kts', `plugins {
    application
    kotlin("jvm") version "2.4.21"
}

dependencies {
    implementation("dev.mofusync:mofu-sync:0.0.0")
}

kotlin.sourceSets.main {
    kotlin.srcDirs("kotlin", "generated")
}

application {
    mainClass.set("MainKt")
    // AndroidX loads bundled SQLite from the class path.
    applicationDefaultJvmArgs = listOf("--enable-native-access=ALL-UNNAMED")
}
`)
  write('Cargo.toml', `[package]
name = "local-app"
version = "0.1.0"
edition = "2024"
publish = false

[[bin]]
name = "local-app"
path = "rust/main.rs"

[dependencies]
mofu-sync = { path = ${JSON.stringify(checkout + '/native/rust')} }

[workspace]
`)
}
