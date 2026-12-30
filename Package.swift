// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "toshell",
    platforms: [.macOS(.v13)],
    dependencies: [
        .package(
            url: "https://ghfast.top/https://github.com/migueldeicaza/SwiftTerm.git",
            revision: "edc7e020c9f49437c5bf51032a474306f3635bd8"
        )
    ],
    targets: [
        .target(name: "TerminalCore"),
        .executableTarget(
            name: "toshell",
            dependencies: ["TerminalCore", .product(name: "SwiftTerm", package: "SwiftTerm")]
        ),
        .executableTarget(name: "CoreChecks", dependencies: ["TerminalCore"], path: "Tests/TerminalCoreTests")
    ]
)
