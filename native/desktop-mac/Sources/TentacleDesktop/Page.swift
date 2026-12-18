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

/// What one walk of a window found: the pages, and the browser's own controls.
struct PageRead {
    /// The `AXURL` of every outermost web area (`""` for one with none).
    var urls: [String]
    /// False when a bound cut the walk.
    var finished: Bool
    /// How many elements it looked at.
    var looked: Int
    /// An `AXToolbar` was met, and an address field (`AXTextField` or `AXComboBox`).
    var toolbar: Bool
    var field: Bool

    /// The browser's OWN page (Safari's start page): no web page at all, and the
    /// browser's own controls. Told by structure, never by a title: a real page
    /// always has a web area, even while its address is not readable. Every page's
    /// own content sits inside a web area, which the walk never enters, so a page
    /// cannot draw this.
    var isOwnPage: Bool { finished && urls.isEmpty && toolbar && field }

    /// A tree that says almost nothing (Firefox, before anything asked it: 5 or 6
    /// nodes, no web area, no toolbar). It proves nothing about the page.
    var isNearlyEmpty: Bool {
        finished && urls.isEmpty && !toolbar && looked <= PAGE_NEARLY_EMPTY
    }
}

/// A tree with no more elements than this, no web area and no toolbar is asleep.
let PAGE_NEARLY_EMPTY = 12

let PAGE_TOOLBAR_ROLE = "AXToolbar"
let PAGE_FIELD_ROLES: Set<String> = ["AXTextField", "AXComboBox"]

/// Every outermost web area's url (`""` when it has none), over an INJECTABLE
/// tree: the order, the limit and the deadline are unit-tested with plain
/// structs, and only the AX accessors are left untested (they need a real app).
/// `finished` is false when a bound cut the walk.
func pageRead<Element>(
    root: Element,
    limit: Int = PAGE_WALK_LIMIT,
    expired: () -> Bool = { false },
    children: (Element) -> [Element],
    role: (Element) -> String?,
    url: (Element) -> String?
) -> PageRead {
    var queue: [Element] = [root]
    var next = 0
    var found = PageRead(urls: [], finished: true, looked: 0, toolbar: false, field: false)
    while next < queue.count {
        if next >= limit || expired() {
            found.finished = false
            return found
        }
        let element = queue[next]
        next += 1
        found.looked = next
        let kind = role(element)
        if kind == "AXWebArea" {
            found.urls.append(url(element) ?? "")
            continue
        }
        if kind == PAGE_TOOLBAR_ROLE { found.toolbar = true }
        if let kind, PAGE_FIELD_ROLES.contains(kind) { found.field = true }
        if let kind, PAGELESS_ROLES.contains(kind) { continue }
        queue.append(contentsOf: children(element))
    }
    // The last read may be the one that ran out of time: what it did not give is
    // not known to be nothing.
    found.finished = !expired()
    return found
}

/// The walk's pages only (the first two facts of `pageRead`).
func outermostWebAreas<Element>(
    root: Element,
    limit: Int = PAGE_WALK_LIMIT,
    expired: () -> Bool = { false },
    children: (Element) -> [Element],
    role: (Element) -> String?,
    url: (Element) -> String?
) -> (urls: [String], finished: Bool) {
    let found = pageRead(
        root: root, limit: limit, expired: expired, children: children, role: role, url: url
    )
    return (found.urls, found.finished)
}

/// One read of a window: the walk and the window's `AXDocument`.
struct PageLook {
    var read: PageRead
    var document: String?

    var pages: [String] {
        windowPages(document: document, webAreas: read.urls, finished: read.finished)
    }

    /// Worth one more look in a moment. A whole walk with a web area and no address
    /// (Safari's first query, Edge's first read), or with no web area where the
    /// browser's own page is not what it shows (a page still being built, a tree
    /// not yet asked). Never after a walk a bound cut short: another read would
    /// only use more time.
    var needsAnotherLook: Bool {
        guard read.finished else { return false }
        return pages.contains("") || (pages.isEmpty && !read.isOwnPage)
    }
}

/// The pauses between reads, and the most the whole page op may take for them:
/// well under a second together.
let PAGE_RETRY_PAUSES: [Double] = [0.15, 0.2]
let PAGE_TOTAL_SECONDS: Double = 0.7

/// Read, and read again after a short pause while the answer may only be early.
/// `patient` is false for a browser's own panel, which has no page to wait for.
/// A tree that is nearly empty is woken (`wake`, which decides for itself whether
/// that is allowed again) before the next read. Pure over closures, so the bound is
/// unit-tested without a clock.
func settledLook(
    patient: Bool,
    read: () -> PageLook,
    wake: (PageLook) -> Void,
    wait: (Double) -> Void,
    elapsed: () -> Double
) -> PageLook {
    var look = read()
    guard patient else { return look }
    var woken = false
    for pause in PAGE_RETRY_PAUSES {
        guard look.needsAnotherLook, elapsed() + pause < PAGE_TOTAL_SECONDS else { break }
        if look.read.isNearlyEmpty && !woken {
            wake(look)
            woken = true
        }
        wait(pause)
        look = read()
    }
    return look
}

/// The applications whose accessibility was asked to wake, by process: each at
/// most once for the life of the helper.
final class WakeLedger {
    private let lock = NSLock()
    private var claimed = Set<pid_t>()

    /// True the first time only.
    func claim(pid: pid_t) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return claimed.insert(pid).inserted
    }
}

let wakeLedger = WakeLedger()

/// Ask an application to build its accessibility tree (`AXEnhancedUserInterface`,
/// the switch assistive tools use; Gecko builds nothing until a client says so).
/// Applied to a recognised browser whose tree is nearly empty, never by name, and
/// at most once per process. Side effects (docs/feat/never-capture-origins.md): the
/// setting stays in that browser until it quits; some apps animate their windows
/// more slowly while it is on. It posts no input and moves nothing. A value that
/// is already on is left alone.
private func wakeAccessibility(pid: pid_t) {
    guard wakeLedger.claim(pid: pid) else { return }
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
    var current: CFTypeRef?
    let key = "AXEnhancedUserInterface" as CFString
    if AXUIElementCopyAttributeValue(application, key, &current) == .success,
       (current as? Bool) == true
    {
        return
    }
    _ = AXUIElementSetAttributeValue(application, key, kCFBooleanTrue)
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

/// One read of one window element, within one budget.
private func livePageLook(_ element: AXUIElement) -> PageLook {
    let deadline = Date().addingTimeInterval(PAGE_BUDGET_SECONDS)
    let found = pageRead(
        root: element,
        expired: { Date() > deadline },
        children: { children($0) },
        role: { stringAttribute($0, kAXRoleAttribute) },
        url: { urlAttribute($0, kAXURLAttribute) }
    )
    return PageLook(read: found, document: stringAttribute(element, kAXDocumentAttribute))
}

/// The look at a window, read again while it may only be early. `pid` is the
/// browser: a nearly empty tree asks it to wake, once.
private func livePageLook(_ element: AXUIElement, pid: pid_t, patient: Bool) -> PageLook {
    let started = Date()
    return settledLook(
        patient: patient,
        read: { livePageLook(element) },
        wake: { _ in wakeAccessibility(pid: pid) },
        wait: { Thread.sleep(forTimeInterval: $0) },
        elapsed: { Date().timeIntervalSince(started) }
    )
}

/// The pages of the window element a panel belongs to (a single read: it is a sheet
/// of a window already read, and a panel has no page to wait for).
private func livePages(_ element: AXUIElement) -> [String] {
    livePageLook(element).pages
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
    // A service's panel (`host`) has no page to wait for; any other window may be
    // read again while its page is only early.
    let look = element.map { livePageLook($0, pid: pid, patient: host == nil) }
    let own = look?.pages ?? []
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
    let isPanel = host != nil || parent != nil
    result["panel"] = isPanel
    result["pages"] = parent.map(livePages) ?? []
    // The browser's own page: no web page in the window, only its own controls. A
    // panel is never it (its page is the one it belongs to), nor is a window that
    // has one.
    if !isPanel, parent == nil, look?.read.isOwnPage == true { result["own"] = true }
    return result
}
