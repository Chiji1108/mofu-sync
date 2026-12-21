import type { ExtensionIR } from '@mofu-sync/definition/schema'

// Both the models target and the app can use extension values.
export function nativeDependency(checkout: string, e: ExtensionIR) {
  const folder = checkout + '/native/extensions/' + e.typescript.slice('@mofu-sync/'.length)
  return {
    'Package.swift': `.product(name: "${e.swift}", package: "MofuSync")`,
    'build.gradle.kts': `implementation("${e.artifact}:0.0.0")`,
    'Cargo.toml': `${e.rust} = { path = ${JSON.stringify(folder)} }`,
  }
}

// Use relative checkout paths in each build so the starter is portable
// between machines. The three apps use the same generated/ directory.
export function nativeFiles(checkout: string, extensions: ExtensionIR[] = []) {
  const files = new Map<string, string>()
  const extra = extensions.map(e => nativeDependency(checkout, e))
  const products = ['.product(name: "MofuSync", package: "MofuSync")', ...extra.map(x => x['Package.swift'])]
  const swift = (prefix: string[]) => {
    const list = [...prefix, ...products]
    return extra.length ? '[\n        ' + list.join(',\n        ') + '\n      ]' : '[' + list.join(', ') + ']'
  }
  files.set('Package.swift', `// swift-tools-version: 6.1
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
      dependencies: ${swift([])},
      path: "generated",
      exclude: ["Mofu.kt", "mofu.rs", "mofu.ts"],
      sources: ["Mofu.gen.swift"]
    ),
    .executableTarget(
      name: "LocalApp",
      dependencies: ${swift(['"AppModels"'])},
      path: "swift"
    )
  ]
)
`)
  const kotlinPath = JSON.stringify(checkout + '/native/kotlin').replaceAll('$', '\\$')
  files.set('settings.gradle.kts', `pluginManagement {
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
  files.set('build.gradle.kts', `plugins {
    application
    kotlin("jvm") version "2.4.21"
}

dependencies {
    implementation("dev.mofusync:mofu-sync:0.0.0")${extra.map(x => '\n    ' + x['build.gradle.kts']).join('')}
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
  files.set('Cargo.toml', `[package]
name = "local-app"
version = "0.1.0"
edition = "2024"
publish = false

[[bin]]
name = "local-app"
path = "rust/main.rs"

[dependencies]
mofu-sync = { path = ${JSON.stringify(checkout + '/native/rust')} }${extra.map(x => '\n' + x['Cargo.toml']).join('')}

[workspace]
`)
  return files
}
