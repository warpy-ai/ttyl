// swift-tools-version:5.9
// The phone app's core: the session server's API types, the live stream
// reducer, the honeycomb layout and the clip glyphs. Foundation only, so it
// builds and tests with `swift test` on a Mac without Xcode's simulators.
import PackageDescription

let package = Package(
    name: "TtylKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "TtylKit", targets: ["TtylKit"])],
    targets: [
        .target(name: "TtylKit"),
        .testTarget(name: "TtylKitTests", dependencies: ["TtylKit"]),
    ]
)
