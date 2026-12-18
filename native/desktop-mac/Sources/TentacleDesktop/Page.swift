import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// feat/never-capture-origins OD6: which PAGE a window shows — facts only, so the
/// TS side can leave a password-manager site out of every read and capture.
///
/// Never the address bar: that field holds what the person is TYPING, a search
/// they may not have pressed enter on, a vault they were about to leave. What is
/// wanted is the loaded document: the window's `AXDocument`, else the `AXURL` of
/// the OUTERMOST `AXWebArea` (breadth-first: an iframe's document never shadows
/// the page's own).
///
/// The search is bounded twice, because a big page's AX tree is unbounded: at
/// most `PAGE_WALK_LIMIT` elements and `PAGE_BUDGET_SECONDS` of wall clock. Past
/// either bound there is NO `url`; the TS side then falls back to the title
/// floor, which can only refuse.

/// How many AX elements one page read may touch.
let PAGE_WALK_LIMIT = 400

/// How long one page read may take before it answers with no url.
let PAGE_BUDGET_SECONDS: Double = 0.5

/// The url from the two facts, `AXDocument` first (OD6). Pure, so the rule is
/// unit-tested without an AX tree.
func pageURL(document: String?, webAreaURL: String?) -> String? {
    if let document, !document.isEmpty { return document }
    if let webAreaURL, !webAreaURL.isEmpty { return webAreaURL }
    return nil
}

/// One attribute's value as text. `AXURL` is a CFURL (bridged to `NSURL`) and
/// NOT a string, so a String-only cast answers nil (Review round 1, finding 4).
func urlText(_ value: Any?) -> String? {
    if let url = value as? URL {
        let text = url.absoluteString
        return text.isEmpty ? nil : text
    }
    guard let text = value as? String, !text.isEmpty else { return nil }
    return text
}

/// An `AXURL`-style attribute, read as its address.
func urlAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success
    else { return nil }
    return urlText(value)
}

/// Breadth-first search for the outermost web area's url, over an INJECTABLE
/// tree: the order, the limit and the deadline are unit-tested with plain
/// structs, and only the AX accessors are left untested (they need a real app).
func firstWebAreaURL<Element>(
    root: Element,
    limit: Int = PAGE_WALK_LIMIT,
    expired: () -> Bool = { false },
    children: (Element) -> [Element],
    role: (Element) -> String?,
    url: (Element) -> String?
) -> String? {
    var queue: [Element] = [root]
    var visited = 0
    while !queue.isEmpty, visited < limit {
        if expired() { return nil }
        let element = queue.removeFirst()
        visited += 1
        if role(element) == "AXWebArea", let found = pageURL(document: nil, webAreaURL: url(element)) {
            return found
        }
        queue.append(contentsOf: children(element))
    }
    return nil
}

/// The `page` op: the window's app, title and (when the platform gives one) url.
func pageResult(window: String, unisolated: Bool) async throws -> [String: Any] {
    _ = try requireUsableDesktop(unisolated: unisolated)
    guard let wanted = CGWindowID(window) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "not a window id: \(window)")
    }
    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    } catch {
        throw captureFailure(error)
    }
    guard let target = content.windows.first(where: { $0.windowID == wanted }),
          let pid = target.owningApplication?.processID
    else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) is gone")
    }
    var result: [String: Any] = [
        "window": String(target.windowID),
        "app": target.owningApplication?.applicationName ?? "",
        "title": target.title ?? "",
    ]
    // No AX window (or no accessibility grant): the facts above still answer; the
    // TS side falls back to the title floor rather than refusing to look at all.
    guard
        let element = findWindowElement(
            owner: pid,
            host: hostOfProcess(pid, regularApps: regularRunningApps())?.pid,
            id: wanted,
            fallbackTitle: target.title ?? "",
            fallbackFrame: target.frame
        )
    else { return result }
    let deadline = Date().addingTimeInterval(PAGE_BUDGET_SECONDS)
    let found = pageURL(
        document: stringAttribute(element, kAXDocumentAttribute),
        webAreaURL: firstWebAreaURL(
            root: element,
            expired: { Date() > deadline },
            children: { children($0) },
            role: { stringAttribute($0, kAXRoleAttribute) },
            url: { urlAttribute($0, kAXURLAttribute) }
        )
    )
    if let found { result["url"] = found }
    return result
}
