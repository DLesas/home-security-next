// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "HomePushRules",
  platforms: [.macOS(.v13), .iOS(.v16)],
  targets: [
    .target(name: "HomePushRules", path: "Shared"),
    .testTarget(name: "HomePushRulesTests", dependencies: ["HomePushRules"], path: "Tests"),
  ]
)
