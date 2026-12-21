// swift-tools-version: 6.1
import PackageDescription

let package = Package(
  name: "Workspace",
  platforms: [.iOS(.v17), .macOS(.v14), .watchOS(.v10)],
  products: [.library(name: "Workspace", targets: ["Workspace"])],
  dependencies: [.package(name: "MofuSync", path: "../../..")],
  targets: [
    .target(
      name: "Workspace",
      dependencies: [
        .product(name: "MofuSync", package: "MofuSync"),
        .product(name: "MofuSwiftUI", package: "MofuSync"),
        .product(name: "MofuRichText", package: "MofuSync"),
      ]),
    .testTarget(name: "WorkspaceTests", dependencies: ["Workspace"]),
  ]
)
