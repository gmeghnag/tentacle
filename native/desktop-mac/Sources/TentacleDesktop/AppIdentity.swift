import AppKit
import Darwin

/// What an app IS, whatever language macOS shows its name in
/// (docs/fix/desktop-app-identity.md): a fact for the TS side, which classifies.
struct AppIdentity: Equatable {
    /// The bundle id; `nil` for a bare executable.
    var id: String?
    /// The bundle's file name (`Terminal` for `Terminal.app`), else the executable's.
    var file: String?
    /// The bundle declares itself a web browser (`declaresBrowser`).
    var web = false
    /// The bundle is a site installed as an app (`declaresSite`), not a browser.
    var site = false
    /// The full path of the bundle, else of the executable.
    var path: String?
    /// The process, only when `path` is not the whole story (`runsAProgram`).
    var run: pid_t?

    /// `{}` when neither the id nor the file is known: «could not be identified»,
    /// which the TS side treats as never-captured.
    var json: [String: Any] {
        var object: [String: Any] = [:]
        if let id, !id.isEmpty { object["id"] = id }
        if let file, !file.isEmpty { object["file"] = file }
        guard !object.isEmpty else { return object }
        if web { object["web"] = true }
        if site { object["site"] = true }
        if let path { object["path"] = path }
        if let run { object["run"] = Int(run) }
        return object
    }
}

private let BUNDLE_EXTENSIONS: Set<String> = ["app", "appex", "xpc"]

/// The innermost bundle an executable runs from, `nil` for a bare executable.
func bundlePath(ofExecutable path: String) -> String? {
    var url = URL(fileURLWithPath: path)
    while url.pathComponents.count > 1 {
        if BUNDLE_EXTENSIONS.contains(url.pathExtension.lowercased()) { return url.path }
        url.deleteLastPathComponent()
    }
    return nil
}

/// Does this `Info.plist` say «I am a web browser»? It claims both web schemes,
/// AND the page it shows can be handed over to another device. The schemes alone
/// are also a media player's (VLC, mpv) and a terminal's (iTerm).
func declaresBrowser(_ info: [String: Any]) -> Bool {
    let activities = info["NSUserActivityTypes"] as? [String] ?? []
    guard activities.contains(NSUserActivityTypeBrowsingWeb) else { return false }
    let types = info["CFBundleURLTypes"] as? [[String: Any]] ?? []
    let schemes = Set(
        types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }.map { $0.lowercased() }
    )
    return schemes.contains("http") && schemes.contains("https")
}

/// Is this bundle a SITE INSTALLED AS AN APP (feat/desktop-whole-pc, owner 2026-12-19)?
/// By what the bundle declares, never by a name:
/// - Chromium's app shims (Chrome, Edge, Brave, ...) carry `CrAppModeShortcutID`
///   in their `Info.plist` (`kCrAppModeShortcutIDKey`, chrome/common/mac/
///   app_mode_common.mm) and run `app_mode_loader`; seen on a real shim.
/// - Safari's web apps ("Add to Dock") have the bundle id form
///   `com.apple.Safari.WebApp.<UUID>`: the ONE place that form is spelled. Not
///   checked against a real one here.
/// Anything else, or a bundle that cannot be read: not a site (today's behaviour).
func declaresSite(_ info: [String: Any], id: String?) -> Bool {
    if let key = info["CrAppModeShortcutID"] as? String, !key.isEmpty { return true }
    return id?.hasPrefix("com.apple.Safari.WebApp.") == true
}

/// The identity of the bundle at `url`, read from disk (no cached `Bundle`: an
/// app replaced while the helper runs must not keep its old facts).
func identityOfBundle(_ url: URL, id known: String? = nil) -> AppIdentity {
    let real = url.resolvingSymlinksInPath()
    let info =
        CFBundleCopyInfoDictionaryInDirectory(real as CFURL) as? [String: Any] ?? [:]
    let id = known ?? info["CFBundleIdentifier"] as? String ?? Bundle(url: real)?.bundleIdentifier
    return AppIdentity(
        id: id,
        file: real.deletingPathExtension().lastPathComponent,
        web: declaresBrowser(info),
        // An unreadable Info.plist (a shim being rewritten) is the safe side: ask.
        site: info.isEmpty || declaresSite(info, id: id),
        path: real.path
    )
}

/// The identity from what is known of a process. PURE but for the bundle's
/// `Info.plist`. Nothing known → `{}`.
func identity(bundleID: String?, bundle: URL?, executable: String?) -> AppIdentity {
    if let bundle = bundle ?? executable.flatMap(bundlePath).map({ URL(fileURLWithPath: $0) }) {
        return identityOfBundle(bundle, id: bundleID)
    }
    return AppIdentity(
        id: bundleID, file: executable.map { ($0 as NSString).lastPathComponent }, path: executable
    )
}

/// The identity of a running process: AppKit's view of it, and the kernel's path
/// for one AppKit does not know (an extension, a process that never checked in).
func identityOfProcess(_ pid: pid_t?) -> AppIdentity {
    guard let pid else { return AppIdentity() }
    let app = NSRunningApplication(processIdentifier: pid)
    var found = identity(
        bundleID: app?.bundleIdentifier,
        bundle: app?.bundleURL,
        executable: app?.executableURL?.path ?? executablePath(pid)
    )
    if runsAProgram(arguments(of: pid)) { found.run = pid }
    return found
}

/// Was this process given something to run or open on its command line? Java,
/// Wine and Python are: the same file runs every program, so only the process
/// tells two of them apart. An app opened by a person has no plain argument.
/// Arguments that cannot be read count as one.
func runsAProgram(_ arguments: [String]?) -> Bool {
    guard let arguments else { return true }
    return arguments.dropFirst().contains { !$0.isEmpty && !$0.hasPrefix("-") }
}

/// A process's arguments, its own name first. They stay in here: they can hold
/// file names and secrets.
func arguments(of pid: pid_t) -> [String]? {
    var name: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&name, 3, nil, &size, nil, 0) == 0, size > 4 else { return nil }
    var buffer = [UInt8](repeating: 0, count: size)
    guard sysctl(&name, 3, &buffer, &size, nil, 0) == 0 else { return nil }
    return parseArguments(Array(buffer.prefix(size)))
}

/// `KERN_PROCARGS2`: the count (4 bytes), the executable's path, NUL padding, then
/// each argument ended by a NUL. `nil` when it holds fewer than it says.
func parseArguments(_ buffer: [UInt8]) -> [String]? {
    guard buffer.count > 4 else { return nil }
    let count = buffer.withUnsafeBytes { Int($0.loadUnaligned(as: Int32.self)) }
    var at = 4
    while at < buffer.count, buffer[at] != 0 { at += 1 }
    while at < buffer.count, buffer[at] == 0 { at += 1 }
    var found: [String] = []
    while found.count < count {
        guard let end = buffer[at...].firstIndex(of: 0) else { return nil }
        found.append(String(decoding: buffer[at..<end], as: UTF8.self))
        at = end + 1
    }
    return found
}

private func executablePath(_ pid: pid_t) -> String? {
    var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
    guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
    return String(cString: buffer)
}

/// `resolve`: the app `launch` would start for the same string, and nothing
/// started. No `app` when there is none (`launch` refuses it too).
func resolveResult(app: String, find: (String) -> URL? = applicationURL) -> [String: Any] {
    guard let url = find(app) else { return [:] }
    let name = FileManager.default.displayName(atPath: url.path)
    return [
        "app": [
            "name": name.hasSuffix(".app") ? String(name.dropLast(4)) : name,
            "identity": identityOfBundle(url).json,
        ] as [String: Any]
    ]
}
