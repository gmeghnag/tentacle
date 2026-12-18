import XCTest

@testable import tentacle_desktop

/// fix/desktop-app-identity: what an app IS must not depend on the language
/// macOS shows its name in. The bundles are made here, on disk.
final class AppIdentityTests: XCTestCase {
    private var root = URL(fileURLWithPath: "/")

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("app-identity-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: root)
    }

    /// `file.app` with this `Info.plist`, and a localized name per language.
    @discardableResult
    private func app(
        _ file: String, _ info: [String: Any], names: [String: String] = [:]
    ) throws -> URL {
        let url = root.appendingPathComponent("\(file).app")
        let contents = url.appendingPathComponent("Contents")
        try FileManager.default.createDirectory(
            at: contents.appendingPathComponent("MacOS"), withIntermediateDirectories: true
        )
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
            .write(to: contents.appendingPathComponent("Info.plist"))
        for (language, name) in names {
            let folder = contents.appendingPathComponent("Resources/\(language).lproj")
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try "CFBundleDisplayName = \"\(name)\";\nCFBundleName = \"\(name)\";\n"
                .write(
                    to: folder.appendingPathComponent("InfoPlist.strings"),
                    atomically: true, encoding: .utf8
                )
        }
        return url
    }

    private let web: [[String: Any]] = [["CFBundleURLSchemes": ["HTTP", "https"]]]

    // Mutation: report the localized name as `file` → red on a non-English Mac
    // (the languages below make one of the two names differ on ANY Mac).
    func testATranslatedAppKeepsItsIdAndFileName() throws {
        let url = try app(
            "Terminal",
            ["CFBundleIdentifier": "com.apple.Terminal", "CFBundleDisplayName": "Terminal"],
            names: ["en": "Shell", "it": "Terminale", "ja": "ターミナル"]
        )
        XCTAssertEqual(
            identityOfBundle(url), AppIdentity(id: "com.apple.Terminal", file: "Terminal")
        )
    }

    // Mutation: require any ONE scheme → a link helper is a browser → red.
    // Mutation: compare the scheme's case → red on the first.
    func testABrowserDeclaresBothWebSchemes() throws {
        XCTAssertTrue(declaresWeb(["CFBundleURLTypes": web]))
        XCTAssertTrue(
            declaresWeb([
                "CFBundleURLTypes": [
                    ["CFBundleURLSchemes": ["http"]], ["CFBundleURLSchemes": ["https", "ftp"]],
                ]
            ])
        )
        XCTAssertFalse(declaresWeb(["CFBundleURLTypes": [["CFBundleURLSchemes": ["https"]]]]))
        XCTAssertFalse(declaresWeb(["CFBundleURLTypes": [["CFBundleURLSchemes": ["mailto"]]]]))
        XCTAssertFalse(declaresWeb(["CFBundleURLTypes": "http https"]))
        XCTAssertFalse(declaresWeb([:]))
        let url = try app("Nuovo", ["CFBundleIdentifier": "org.x.b", "CFBundleURLTypes": web])
        XCTAssertEqual(identityOfBundle(url).json["web"] as? Bool, true)
    }

    // Mutation: send the empty strings → TS reads a name and does not fail closed.
    func testNothingKnownIsAnEmptyObject() {
        XCTAssertTrue(identity(bundleID: nil, bundle: nil, executable: nil).json.isEmpty)
        XCTAssertTrue(AppIdentity(id: "", file: "", web: true).json.isEmpty)
        XCTAssertTrue(identityOfProcess(nil).json.isEmpty)
        // A pid no process can have: gone before it was read.
        XCTAssertTrue(identityOfProcess(pid_t.max).json.isEmpty)
    }

    func testABareExecutableIsItsFileName() {
        XCTAssertEqual(
            identity(bundleID: nil, bundle: nil, executable: "/opt/bin/python3.12"),
            AppIdentity(file: "python3.12")
        )
    }

    // A process AppKit does not know (an extension) is read from its path.
    // Mutation: take the OUTER bundle → the extension passes as its host → red.
    func testAnExecutableBelongsToItsInnermostBundle() throws {
        XCTAssertEqual(
            bundlePath(ofExecutable: "/Applications/A.app/Contents/PlugIns/B.appex/Contents/MacOS/B"),
            "/Applications/A.app/Contents/PlugIns/B.appex"
        )
        XCTAssertNil(bundlePath(ofExecutable: "/usr/bin/yes"))
        let url = try app("Passwords", ["CFBundleIdentifier": "com.apple.Passwords"])
        XCTAssertEqual(
            identity(
                bundleID: nil, bundle: nil,
                executable: url.appendingPathComponent("Contents/MacOS/Passwords").path
            ),
            AppIdentity(id: "com.apple.Passwords", file: "Passwords")
        )
    }

    // This very process, through the kernel. Mutation: drop the path fallback → red.
    func testALiveProcessHasAnIdentity() {
        XCTAssertFalse(identityOfProcess(getpid()).json.isEmpty)
    }

    // Mutation: read the link's own name → a renamed link hides what it opens → red.
    func testResolveNamesWhatALaunchWouldStart() throws {
        let url = try app("Terminal", ["CFBundleIdentifier": "com.apple.Terminal"])
        let link = root.appendingPathComponent("Notes.app")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: url)
        let found = resolveResult(app: "Notes", find: { _ in link })["app"] as? [String: Any]
        XCTAssertEqual(
            found?["identity"] as? [String: String],
            ["id": "com.apple.Terminal", "file": "Terminal"]
        )
        XCTAssertTrue(resolveResult(app: "Nope", find: { _ in nil }).isEmpty)
    }

    // Read-only: it starts nothing, so it needs no token, but it needs a target.
    func testResolveNeedsAnApp() async throws {
        guard case let .request(request) = decodeRequest(#"{"id":1,"op":"resolve"}"#) else {
            return XCTFail("expected a request")
        }
        do {
            _ = try await tentacle_desktop.perform(
                .resolve, request: request, unisolated: true, control: DesktopControl(latch: ActionLatch(), emit: { _ in })
            )
            XCTFail("resolved nothing")
        } catch let failure as HelperError {
            XCTAssertEqual(failure.code, FailureCode.badRequest)
        }
    }
}
