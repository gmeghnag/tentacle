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
        let found = identityOfBundle(url)
        XCTAssertEqual(found.id, "com.apple.Terminal")
        XCTAssertEqual(found.file, "Terminal")
        XCTAssertEqual(found.path, url.resolvingSymlinksInPath().path)
    }

    // Mutation: look at the display name → a shim named anything else is lent → red.
    func testASiteInstalledAsAnAppIsKnownByWhatItsBundleDeclares() throws {
        // A Chromium shim: its own Info.plist key, a name and id of any language.
        let shim = try app(
            "Qualunque",
            [
                "CFBundleIdentifier": "com.example.Browser.app.abcdefghijklmnop",
                "CrAppModeShortcutID": "abcdefghijklmnop",
                "CFBundleExecutable": "app_mode_loader",
            ]
        )
        XCTAssertTrue(identityOfBundle(shim).site)
        XCTAssertEqual(identityOfBundle(shim).json["site"] as? Bool, true)
        // Safari's form, by the bundle id alone.
        let safari = try app("Sito", ["CFBundleIdentifier": "com.apple.Safari.WebApp.0123-4567"])
        XCTAssertTrue(identityOfBundle(safari).site)
        // A browser and an ordinary app are not sites; the key can be empty.
        let chrome = try app(
            "Chrome",
            ["CFBundleIdentifier": "com.google.Chrome", "CFBundleURLTypes": web]
        )
        XCTAssertFalse(identityOfBundle(chrome).site)
        let empty = try app("Vuoto", ["CFBundleIdentifier": "x.y", "CrAppModeShortcutID": ""])
        XCTAssertFalse(identityOfBundle(empty).site)
        XCTAssertNil(identityOfBundle(empty).json["site"])
        // A bundle whose Info.plist cannot be read may be a shim being rewritten: ask.
        let broken = root.appendingPathComponent("Rotto.app")
        try FileManager.default.createDirectory(
            at: broken.appendingPathComponent("Contents"), withIntermediateDirectories: true
        )
        try "not a plist".write(
            to: broken.appendingPathComponent("Contents/Info.plist"), atomically: true,
            encoding: .utf8
        )
        XCTAssertTrue(identityOfBundle(broken, id: "x.app.running").site)
    }

    // Mutation: ask for the schemes alone → VLC, mpv and iTerm are browsers → red.
    // Mutation: ask for the activity alone → pgAdmin is one → red.
    func testABrowserClaimsTheLinksAndThePage() throws {
        let page = ["NSUserActivityTypeBrowsingWeb"]
        XCTAssertTrue(
            declaresBrowser(["CFBundleURLTypes": web, "NSUserActivityTypes": page])
        )
        XCTAssertTrue(
            declaresBrowser([
                "CFBundleURLTypes": [
                    ["CFBundleURLSchemes": ["http"]], ["CFBundleURLSchemes": ["https", "ftp"]],
                ],
                "NSUserActivityTypes": page,
            ])
        )
        XCTAssertFalse(declaresBrowser(["CFBundleURLTypes": web]))
        XCTAssertFalse(declaresBrowser(["NSUserActivityTypes": page]))
        XCTAssertFalse(
            declaresBrowser([
                "CFBundleURLTypes": [["CFBundleURLSchemes": ["https"]]], "NSUserActivityTypes": page,
            ])
        )
        XCTAssertFalse(
            declaresBrowser(["CFBundleURLTypes": "http https", "NSUserActivityTypes": page])
        )
        XCTAssertFalse(declaresBrowser([:]))
        let url = try app(
            "Nuovo",
            ["CFBundleIdentifier": "org.x.b", "CFBundleURLTypes": web, "NSUserActivityTypes": page]
        )
        XCTAssertEqual(identityOfBundle(url).json["web"] as? Bool, true)
    }

    // The wire boundary: every reply about a window says what its owner is.
    // Mutation: drop `identity` from any of them → red.
    func testEveryReplyCarriesTheIdentity() {
        let identity: [String: Any] = ["id": "com.apple.Terminal"]
        let replies = [
            ownedReply(window: 7, app: "Terminale", identity: identity),
            hostReply(RunningAppFact(name: "Terminale", pid: 1), identity: identity),
            launchReply(app: "Terminal", pid: 1, name: "Terminale", identity: identity),
        ]
        for reply in replies {
            XCTAssertEqual(reply["identity"] as? [String: String], ["id": "com.apple.Terminal"])
        }
        XCTAssertEqual(replies[0]["window"] as? String, "7")
        XCTAssertEqual(replies[0]["app"] as? String, "Terminale")
    }

    // Two Java programs are one file: only the process tells them apart.
    // Mutation: look at the count alone → an app with a flag asks at each start → red.
    func testAProgramGivenToARuntimeIsToldApartByItsProcess() throws {
        XCTAssertTrue(runsAProgram(["java", "-jar", "jabref.jar"]))
        XCTAssertTrue(runsAProgram(["wine64-preloader", "notepad.exe"]))
        XCTAssertTrue(runsAProgram(nil), "unreadable arguments count as a program")
        XCTAssertFalse(runsAProgram(["/Applications/TextEdit.app/Contents/MacOS/TextEdit"]))
        XCTAssertFalse(runsAProgram(["Slack", "--hidden", ""]))
        XCTAssertFalse(runsAProgram([]))

        // Two real processes of one file (`sleep` is the runtime, `60` its program).
        let path = "/bin/sleep"
        let running = try (0..<2).map { _ in
            try Process.run(URL(fileURLWithPath: path), arguments: ["60"])
        }
        defer { running.forEach { $0.terminate() } }
        let found = running.map { identityOfProcess($0.processIdentifier) }
        XCTAssertEqual(found.map(\.path), [path, path])
        XCTAssertEqual(found.map(\.run), running.map(\.processIdentifier))
    }

    // Mutation: return what was read so far → a cut buffer hides the program → red.
    func testArgumentsAreReadWholeOrNotAtAll() {
        func buffer(_ count: Int32, _ text: String) -> [UInt8] {
            withUnsafeBytes(of: count) { Array($0) } + Array(text.utf8)
        }
        XCTAssertEqual(parseArguments(buffer(2, "/bin/x\0\0\0x\0a b\0PATH=1\0")), ["x", "a b"])
        XCTAssertEqual(parseArguments(buffer(2, "/bin/x\0x\0\0")), ["x", ""])
        XCTAssertNil(parseArguments(buffer(3, "/bin/x\0x\0a")))
        XCTAssertNil(parseArguments([1, 0]))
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
            AppIdentity(file: "python3.12", path: "/opt/bin/python3.12")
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
        let found = identity(
            bundleID: nil, bundle: nil,
            executable: url.appendingPathComponent("Contents/MacOS/Passwords").path
        )
        XCTAssertEqual(found.id, "com.apple.Passwords")
        XCTAssertEqual(found.file, "Passwords")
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
        let identity = found?["identity"] as? [String: Any]
        XCTAssertEqual(identity?["id"] as? String, "com.apple.Terminal")
        XCTAssertEqual(identity?["file"] as? String, "Terminal")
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
