import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// feat/never-capture-origins OD6: which PAGE a window shows — facts only, so the
/// TS side can leave a password-manager site out of every read and capture.
///
/// Never the address bar: that field holds what the person is TYPING, a search
/// they may not have pressed enter on, a vault they were about to leave. What is
/// wanted is every loaded document: the `AXURL` of each OUTERMOST `AXWebArea`,
/// and the window's `AXDocument`.
///
/// EVERY page side by side in the window counts (a split view, a side panel), and
/// one with no address answers `""`: nothing inside it may speak for it, because a
/// frame's address is not its page's. So the walk never enters a web area.
///
/// The search is bounded twice: at most `PAGE_WALK_LIMIT` elements and
/// `PAGE_BUDGET_SECONDS` of wall clock. A walk cut short may have missed a page,
/// so it adds an `""`: the TS side then does not look at that window.

/// How many AX elements one page read may touch (the browser's own controls only:
/// what is inside a page is never walked).
let PAGE_WALK_LIMIT = 2000

/// How long one page read may take.
let PAGE_BUDGET_SECONDS: Double = 0.5

/// Controls a page is never inside of. A hundred tabs are a hundred elements, not
/// a hundred subtrees.
let PAGELESS_ROLES: Set<String> = [
    "AXRadioButton", "AXButton", "AXMenuButton", "AXPopUpButton", "AXStaticText", "AXTextField",
    "AXImage", "AXMenuBar", "AXMenu",
]

/// The window's pages from the two facts. Pure, so the rule is unit-tested without
/// an AX tree. `AXDocument` names the window's ONE page when its web area has no
/// address; with several, it cannot say which one it names.
func windowPages(document: String?, webAreas: [String], finished: Bool) -> [String] {
    var pages = webAreas
    if let document, !document.isEmpty {
        if pages.isEmpty || pages == [""] {
            pages = [document]
        } else if !pages.contains(document) {
            pages.append(document)
        }
    }
    return finished ? pages : pages + [""]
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

/// Every outermost web area's url (`""` when it has none), over an INJECTABLE
/// tree: the order, the limit and the deadline are unit-tested with plain
/// structs, and only the AX accessors are left untested (they need a real app).
/// `finished` is false when a bound cut the walk.
func outermostWebAreas<Element>(
    root: Element,
    limit: Int = PAGE_WALK_LIMIT,
    expired: () -> Bool = { false },
    children: (Element) -> [Element],
    role: (Element) -> String?,
    url: (Element) -> String?
) -> (urls: [String], finished: Bool) {
    var queue: [Element] = [root]
    var next = 0
    var urls: [String] = []
    while next < queue.count {
        if next >= limit || expired() { return (urls, false) }
        let element = queue[next]
        next += 1
        let kind = role(element)
        if kind == "AXWebArea" {
            urls.append(url(element) ?? "")
            continue
        }
        if let kind, PAGELESS_ROLES.contains(kind) { continue }
        queue.append(contentsOf: children(element))
    }
    // The last read may be the one that ran out of time: what it did not give is
    // not known to be nothing.
    return (urls, !expired())
}

// MARK: - a browser's own panel (review round 6, finding 1)

/// One sheet as the accessibility tree reports it.
struct SheetFact {
    var number: CGWindowID?
    var frame: CGRect?
}

/// The window a panel belongs to: the one that has it as its sheet. `nil` when no
/// window, or more than one, can be: never a guess, never a title.
///
/// The sheet with the panel's own window number is the panel. A save or open panel
/// is drawn by a system service, so the app's sheet has another number: it is then
/// the app's ONE sheet with exactly the panel's frame, and no other panel may have
/// that frame (`alone`).
func panelParent<Window>(
    number: CGWindowID, frame: CGRect, alone: Bool, sheets: [(window: Window, sheet: SheetFact)]
) -> Window? {
    let same = sheets.filter { $0.sheet.number == number }
    if let found = same.first { return same.count == 1 ? found.window : nil }
    guard alone else { return nil }
    let framed = sheets.filter { closeEnough($0.sheet.frame, frame) }
    return framed.count == 1 ? framed[0].window : nil
}

/// Every sheet of these windows, a sheet's own sheets too, each with the window at the
/// bottom of the pile. Over an INJECTABLE tree, like the walk.
func sheetsOf<Element>(
    _ windows: [Element], children: (Element) -> [Element], role: (Element) -> String?
) -> [(window: Element, sheet: Element)] {
    var found: [(window: Element, sheet: Element)] = []
    for window in windows {
        var open = [window]
        while let here = open.popLast(), found.count < MAX_PARENTS {
            for child in children(here) where role(child) == "AXSheet" {
                found.append((window, child))
                open.append(child)
            }
        }
    }
    return found
}

/// `panelParent` on the live desktop, among the windows of the app the panel works for.
/// An app that did not answer is never «it has no such sheet».
private func livePanelParent(app pid: pid_t, number: CGWindowID, frame: CGRect, alone: Bool)
    -> AXUIElement?
{
    let reads = AXReads()
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
    let raw = reads.value(application, kAXWindowsAttribute) as? [Any] ?? []
    let sheets = sheetsOf(
        raw.compactMap { asAXElement($0 as CFTypeRef) },
        children: { children($0, reads) },
        role: { stringAttribute($0, kAXRoleAttribute, reads) }
    )
    let facts = sheets.map { pair -> (window: AXUIElement, sheet: SheetFact) in
        let answer = reads.source.number?(pair.sheet)
        return (
            pair.window,
            SheetFact(
                number: answer?.0 == .success ? answer?.1 : nil,
                frame: frameOf(pair.sheet, reads)
            )
        )
    }
    guard reads.failure == nil else { return nil }
    return panelParent(number: number, frame: frame, alone: alone, sheets: facts)
}

/// The pages of one window element, within one budget.
private func livePages(_ element: AXUIElement) -> [String] {
    let deadline = Date().addingTimeInterval(PAGE_BUDGET_SECONDS)
    let areas = outermostWebAreas(
        root: element,
        expired: { Date() > deadline },
        children: { children($0) },
        role: { stringAttribute($0, kAXRoleAttribute) },
        url: { urlAttribute($0, kAXURLAttribute) }
    )
    return windowPages(
        document: stringAttribute(element, kAXDocumentAttribute),
        webAreas: areas.urls,
        finished: areas.finished
    )
}

/// The `page` op: the window's app, title and pages. A browser's own panel (a save
/// panel, an alert) shows no page: it answers with the pages of the window it belongs
/// to (that window's other sheets included), and with none when that is not known.
/// `panel` says so. An extension's popup is no sheet, so it is never taken for one.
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
        "pages": [String](),
        "panel": false,
    ]
    let host = hostOfProcess(pid, regularApps: regularRunningApps())?.pid
    // No AX window (or no accessibility grant): the facts above still answer,
    // with no page: what that means is decided on the TS side.
    let element = findWindowElement(
        owner: pid,
        host: host,
        id: wanted,
        fallbackTitle: target.title ?? "",
        fallbackFrame: target.frame
    )
    let own = element.map(livePages) ?? []
    if !own.isEmpty {
        result["pages"] = own
        return result
    }
    // Only what is on screen now can be told apart by its frame.
    let twins = content.windows.filter {
        $0.isOnScreen && $0.owningApplication?.processID == pid
            && closeEnough($0.frame, target.frame)
    }
    let parent = livePanelParent(
        app: host ?? pid, number: wanted, frame: target.frame,
        alone: target.isOnScreen && twins.count == 1
    )
    result["panel"] = host != nil || parent != nil
    result["pages"] = parent.map(livePages) ?? []
    return result
}
