// swift-tools-version:5.9
// The Notification Service Extension's LOGIC, under `swift test` on macOS
// (docs/feat/mobile-notifications.md N5, decision 20). The extension's own
// `PushCore/*.swift` files depend on Foundation + CryptoKit only (never UIKit),
// so this package compiles THEM — one implementation, no copy — through the
// `Sources/PushCore` symlink, which points at the extension's folder.
//
// `bun run test:swift` runs it (macOS only; part of `bun run e2e:mobile`'s
// preflight, mandatory before merge). The vector files are symlinks too, to the
// ONE copy each: `packages/transport/test/vectors/push-v2.json` (task 16) and
// `apps/mobile/test/fixtures/push-render-v1.json` (N2).
import PackageDescription

let package = Package(
    name: "PushCoreTests",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "PushCore"),
        // Task 18's widget logic, in the same package for the same reason: it is
        // UIKit-free, so `swift test` runs it on macOS against the SAME vectors
        // the TypeScript spec asserts (one spec, two implementations).
        .target(name: "LACore", dependencies: ["PushCore"]),
        // The owned clock's format (docs/feat/mobile-ui-fluidity-s2.md): Foundation
        // only, compiled from the module's own sources through `Sources/ClockCore`,
        // pinned to `apps/mobile/test/fixtures/clock-format-v1.json`.
        .target(name: "ClockCore"),
        // The iPhone's post-quantum primitives (docs/feat/pq-ios-cryptokit.md):
        // Foundation + CryptoKit only, compiled from `modules/tentacle-pq/ios/PqCore`
        // and run against the NIST ACVP tables and the cross-check fixtures in
        // `packages/transport/test/vectors/`. Its APIs need macOS 26: the suite
        // FAILS on an older host, never a vacuous green. Its aws-lc backend
        // (docs/feat/pq-ios-awslc.md) links the macOS slice of the SAME
        // xcframework the app ships, through the `Vendor` symlink to the
        // module's gitignored `ios/vendor/`; `bun run test:swift` builds it first.
        // The sensor module's parsers and batcher (docs/feat/mobile-sensors.md, S4):
        // Foundation only, compiled from `modules/tentacle-sensors/ios/SensorCore`
        // and pinned to `apps/mobile/test/fixtures/hrm-2a37-v1.json`.
        .target(name: "SensorCore"),
        .binaryTarget(name: "TentacleAwsLc", path: "Vendor/TentacleAwsLc.xcframework"),
        .target(name: "PqCore", dependencies: ["TentacleAwsLc"]),
        .testTarget(
            name: "PushCoreTests",
            dependencies: ["PushCore", "LACore", "ClockCore", "PqCore", "SensorCore"],
            path: "Tests/PushCoreTests"
        ),
    ]
)
