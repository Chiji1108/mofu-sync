// swift-tools-version: 6.1
import PackageDescription

let package = Package(
  name: "MofuSync",
  platforms: [.iOS(.v17), .macOS(.v14), .watchOS(.v10), .tvOS(.v17)],
  products: [
    .library(name: "MofuSync", targets: ["MofuSync"]),
    .library(name: "MofuSwiftUI", targets: ["MofuSwiftUI"]),
    .library(name: "MofuEscrow", targets: ["MofuEscrow"]),
    .library(name: "MofuSpatial", targets: ["MofuSpatial"]),
    .library(name: "MofuRichText", targets: ["MofuRichText"]),
    .library(name: "MofuOrderedList", targets: ["MofuOrderedList"]),
  ],
  dependencies: [
    .package(url: "https://github.com/apple/swift-protobuf.git", from: "1.41.0")
  ],
  targets: [
    .target(name: "MofuStorage", path: "native/sql", resources: [.copy("mofu")]),
    .target(
      name: "MofuSync",
      dependencies: ["MofuStorage", .product(name: "SwiftProtobuf", package: "swift-protobuf")],
      path: "native/swift/Sources/MofuSync",
      linkerSettings: [.linkedLibrary("sqlite3")]
    ),
    .target(name: "MofuSwiftUI", dependencies: ["MofuSync"], path: "native/swift/Sources/MofuSwiftUI"),
    .testTarget(
      name: "MofuSwiftUITests", dependencies: ["MofuSync", "MofuSwiftUI", "NotesSchema"],
      path: "native/swift/Tests/MofuSwiftUITests"
    ),
    .target(name: "MofuOperations", dependencies: ["MofuSync"], path: "native/extensions/operations/swift"),
    .target(name: "MofuEscrow", dependencies: ["MofuSync"], path: "native/extensions/escrow/swift"),
    .target(name: "MofuSpatial", dependencies: ["MofuSync"], path: "native/extensions/spatial/swift"),
    .target(name: "ExampleColor", dependencies: ["MofuSync"], path: "examples/fieldbook/color/swift"),
    .target(name: "MofuRichText", dependencies: ["MofuSync", "MofuOperations"], path: "native/extensions/rich-text/swift"),
    .target(
      name: "MofuOrderedList", dependencies: ["MofuSync", "MofuOperations"], path: "native/extensions/ordered-list/swift"),
    .target(
      name: "FieldbookSchema", dependencies: ["MofuSync", "MofuSpatial", "MofuEscrow", "MofuRichText", "MofuOrderedList", "ExampleColor"],
      path: "examples/fieldbook/generated", exclude: ["Mofu.kt", "mofu.rs", "mofu.ts", "server.ts"]
    ),
    .target(
      name: "CalendarExample", dependencies: ["MofuSync", "CalendarSchema", "MofuSwiftUI"],
      path: "examples/calendar/apple"
    ),
    .target(
      name: "CalendarSchema", dependencies: ["MofuSync"],
      path: "examples/calendar/generated", exclude: ["Mofu.kt", "mofu.rs", "mofu.ts", "server.ts"]
    ),
    .target(
      name: "NotesSchema", dependencies: ["MofuSync"],
      path: "examples/notes/generated", exclude: ["Mofu.kt", "mofu.rs", "mofu.ts", "server.ts"]
    ),
    .testTarget(
      name: "NotesWalkthrough", dependencies: ["MofuSync", "MofuSwiftUI", "NotesSchema"],
      path: "examples/notes/clients", exclude: ["NotebookTest.kt", "notebook.rs"]
    ),
    .testTarget(
      name: "MofuSyncTests",
      dependencies: [
        "MofuSync", "NotesSchema", "CalendarSchema", "CalendarExample", "FieldbookSchema", "MofuEscrow", "MofuSpatial",
        "MofuOrderedList", "MofuRichText", "ExampleColor",
      ],
      path: "native/swift/Tests/MofuSyncTests"
    ),
  ]
)
