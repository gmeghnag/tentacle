import AppKit
import Darwin

/// What an app IS, whatever language macOS shows its name in
/// (docs/fix/desktop-app-identity.md): a fact for the TS side, which classifies.
struct AppIdentity: Equatable {
    /// The bundle id; `nil` for a bare executable.
    var id: String?
    /// The bundle's file name (`Terminal` for `Terminal.app`), else the executable's.
    var file: String?
    /// The bundle declares that it opens BOTH `http` and `https` links.
    var web = false

    /// `{}` when neither the id nor the file is known: «could not be identified»,
    /// which the TS side treats as never-captured.
    var json: [String: Any] {
        var object: [String: Any] = [:]
        if let id, !id.isEmpty { object["id"] = id }
        if let file, !file.isEmpty { object["file"] = file }
        if web, !object.isEmpty { object["web"] = true }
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

/// Does this `Info.plist` claim both web schemes? What Launch Services reads to
/// offer an app as the default browser; a claim of only one is not a browser's.
func declaresWeb(_ info: [String: Any]) -> Bool {
    let types = info["CFBundleURLTypes"] as? [[String: Any]] ?? []
    let schemes = Set(
        types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }.map { $0.lowercased() }
    )
    return schemes.contains("http") && schemes.contains("https")
}

/// The identity of the bundle at `url`, read from disk (no cached `Bundle`: an
/// app replaced while the helper runs must not keep its old facts).
func identityOfBundle(_ url: URL, id known: String? = nil) -> AppIdentity {
    let real = url.resolvingSymlinksInPath()
    let info =
        CFBundleCopyInfoDictionaryInDirectory(real as CFURL) as? [String: Any] ?? [:]
    return AppIdentity(
        id: known ?? info["CFBundleIdentifier"] as? String ?? Bundle(url: real)?.bundleIdentifier,
        file: real.deletingPathExtension().lastPathComponent,
        web: declaresWeb(info)
    )
}

/// The identity from what is known of a process. PURE but for the bundle's
/// `Info.plist`. Nothing known → `{}`.
func identity(bundleID: String?, bundle: URL?, executable: String?) -> AppIdentity {
    if let bundle = bundle ?? executable.flatMap(bundlePath).map({ URL(fileURLWithPath: $0) }) {
        return identityOfBundle(bundle, id: bundleID)
    }
    return AppIdentity(id: bundleID, file: executable.map { ($0 as NSString).lastPathComponent })
}

/// The identity of a running process: AppKit's view of it, and the kernel's path
/// for one AppKit does not know (an extension, a process that never checked in).
func identityOfProcess(_ pid: pid_t?) -> AppIdentity {
    guard let pid else { return AppIdentity() }
    let app = NSRunningApplication(processIdentifier: pid)
    return identity(
        bundleID: app?.bundleIdentifier,
        bundle: app?.bundleURL,
        executable: app?.executableURL?.path ?? executablePath(pid)
    )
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
