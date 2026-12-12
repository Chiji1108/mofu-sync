// swift-tools-version: 6.0
import PackageDescription

// The example app on an iPhone: Alice's. It compiles against the proposed API; nothing runs yet.
let package = Package(
  name: "Workspace",
  platforms: [.iOS(.v17), .macOS(.v14)],
  dependencies: [
    .package(url: "https://github.com/pointfreeco/sqlite-data", from: "1.0.0"),
    .package(path: "../../../packages/api/swift"),
  ],
  targets: [
    .target(
      name: "Workspace",
      dependencies: [
        .product(name: "SQLiteData", package: "sqlite-data"),
        .product(name: "MofuSQLiteData", package: "swift"),
      ]
    )
  ]
)
