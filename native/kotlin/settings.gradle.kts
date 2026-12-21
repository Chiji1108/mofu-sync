pluginManagement {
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
rootProject.name = "mofu-sync"

include(":color")
project(":color").projectDir = file("../../examples/fieldbook/color/kotlin")

for (extension in listOf("operations", "escrow", "spatial", "ordered-list", "rich-text")) {
    val name = ":mofu-$extension"
    include(name)
    project(name).projectDir = file("../extensions/$extension/kotlin")
}
