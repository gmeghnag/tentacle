// swift-tools-version:5.9
import PackageDescription

// The desktop helper (docs/feat/desktop-control-d2.md A): one executable, no
// third-party dependency, macOS 14 because `SCScreenshotManager` (ScreenCaptureKit's
// screenshot API) needs it. It speaks the D1 wire unchanged
// (`packages/tools/src/desktop-wire.ts`) and takes its OWN TCC identity at
// start-up (decision 1), so its grants are never the terminal's.
let package = Package(
    name: "TentacleDesktop",
    platforms: [.macOS("14.0")],
    targets: [
        .executableTarget(
            name: "tentacle-desktop",
            path: "Sources/TentacleDesktop"
        ),
        .testTarget(
            name: "TentacleDesktopTests",
            dependencies: ["tentacle-desktop"],
            path: "Tests/TentacleDesktopTests"
        ),
    ]
)
