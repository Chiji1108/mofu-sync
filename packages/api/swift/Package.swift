// swift-tools-version: 6.0
import PackageDescription

// The proposed API of the SQLiteData client, as declarations. Nothing behind them is built.
let package = Package(
  name: "MofuSQLiteData",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [.library(name: "MofuSQLiteData", targets: ["MofuSQLiteData"])],
  dependencies: [
    .package(url: "https://github.com/pointfreeco/sqlite-data", from: "1.0.0")
  ],
  targets: [
    .target(name: "MofuSQLiteData", dependencies: [.product(name: "SQLiteData", package: "sqlite-data")])
  ]
)
