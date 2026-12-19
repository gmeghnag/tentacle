import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// feat/never-capture-origins OD6: which PAGE a window shows — facts only, so the
/// TS side can leave a password-manager site out of every read and capture.
///
/// The address bar never NAMES the page: it holds what the person is TYPING, a search
/// they may not have pressed enter on, a vault they were about to leave. What is
/// wanted is every loaded document: the `AXURL` of each OUTERMOST `AXWebArea`,
/// and the window's `AXDocument`. The bar is only asked whether it agrees with an
/// `AXDocument` no web area confirms ([`documentPages`]), and it can only refuse more.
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

/// The window's pages from the facts, and whether one of them may not be drawn yet.
/// Pure, so the rule is unit-tested without an AX tree. `AXDocument` names the window's
/// ONE page when its web area has no address; with several, it cannot say which one it
/// names. One that no web area confirms counts only as [`documentPages`] says.
func windowPages(
    document: String?, webAreas: [String], finished: Bool, fields: [FieldState], drawing: Bool = false
)
    -> (pages: [String], loading: Bool)
{
    var pages = webAreas
    var loading = false
    if let document, !document.isEmpty, !pages.contains(document),
       !(drawing && isOutdated(document, webAreas: webAreas, fields: fields))
    {
        let named = documentPages(document, fields: fields)
        pages = (pages == [""] ? [] : pages) + named.pages
        loading = named.loading
    }
    return (finished ? pages : pages + [""], loading)
}

/// Chrome's `AXDocument` is still the page before while a page that never finishes loading
/// is on screen. The window's ONE web area and the address field, which changes at once,
/// name the same other site: then the document says nothing about what is shown. Only for
/// a web area that has not loaded (`drawing`): `isDrawn` has to find it in the picture.
func isOutdated(_ document: String, webAreas: [String], fields: [FieldState]) -> Bool {
    guard webAreas.count == 1, let page = webAreas.first, !page.isEmpty else { return false }
    let names = { (address: String) in
        fields.contains { field in
            if case .text(let text) = field { return sameSite(address, text) }
            return false
        }
    }
    return names(page) && !names(document)
}

/// What an `AXDocument` is worth alone. Chrome builds no web area until something asks
/// it to, and it changes this attribute only when the next page has LOADED: until then
/// (measured: the whole load, 5 s and more) it names the page before, while the window
/// already shows the new one. So it is the page only when the address field, which
/// changes at once, names the same site. Else the window is between two pages: the
/// field's site counts too, `""` when it names none.
func documentPages(_ document: String, fields: [FieldState]) -> (pages: [String], loading: Bool) {
    let texts = fields.compactMap { field -> String? in
        switch field {
        case .empty: return ""
        case .text(let text): return text
        case .unreadable: return nil
        }
    }
    if texts.contains(where: { sameSite(document, $0) }) { return ([document], false) }
    let others = texts.filter { !$0.isEmpty }.map(siteOf)
    return ([document] + (others.isEmpty ? [""] : others), true)
}

/// Does the address field name this document's site? It may leave out the scheme and a
/// leading `www.`. An empty field is the browser's own page (a new tab), never a site.
func sameSite(_ document: String, _ field: String) -> Bool {
    if let site = hostOf(document) { return site == hostOf(siteOf(field)) }
    let bare = { (text: String) -> String in
        let path = text.range(of: "://").map { String(text[$0.upperBound...]) } ?? text
        return (path.removingPercentEncoding ?? path).lowercased()
    }
    return bare(document).hasPrefix(bare(field.trimmingCharacters(in: .whitespaces)))
}

/// The site an address field names, as an address; `""` when it names none (a search).
func siteOf(_ field: String) -> String {
    let text = field.trimmingCharacters(in: .whitespaces)
    if text.isEmpty || text.contains(where: \.isWhitespace) { return "" }
    if let host = hostOf(text.contains("://") ? text : "https://" + text) {
        return (text.lowercased().hasPrefix("http://") ? "http://" : "https://") + host + "/"
    }
    return text.contains("://") ? text : ""
}

/// The host of an http(s) address, as the network writes it, its port when it has one,
/// without a leading `www.`; `nil` for any other address.
private func hostOf(_ address: String) -> String? {
    guard let url = URLComponents(string: address),
          url.scheme?.lowercased() == "https" || url.scheme?.lowercased() == "http",
          let host = url.encodedHost?.lowercased(), !host.isEmpty
    else { return nil }
    let name = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    return url.port.map { "\(name):\($0)" } ?? name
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

/// What the browser's address field holds, for TWO questions: is it empty, and does it
/// name the site `AXDocument` does? Of the text only a site that differs leaves this
/// process, for the never-capture list; it is never logged or shown.
enum FieldState: Equatable {
    /// Read, and it is the empty text.
    case empty
    /// Read, and anything is in it (a page being loaded, a typed search).
    case text(String)
    /// The read failed, or answered something that is not text.
    case unreadable
}

/// What one walk of a window found: the pages, and the browser's own controls.
struct PageRead {
    /// The `AXURL` of every outermost web area (`""` for one with none).
    var urls: [String]
    /// False when a bound cut the walk, or any read it rests on failed.
    var finished: Bool
    /// How many elements it looked at.
    var looked: Int
    /// An `AXToolbar` was met.
    var toolbar: Bool
    /// What every text field INSIDE a toolbar holds, in walk order.
    var toolbarFields: [FieldState]
    /// A web area says it has not loaded: its address is already the new page's, the
    /// picture may still be the one before (measured in Safari: until the first draw).
    var loading = false
    /// The most tabs of one list that say they are selected. Not of all lists: Chrome's
    /// offer to translate the page has one of its own.
    var selectedTabs = 0
    /// The browser's own view lists records: an outline or a table, or a field outside the
    /// toolbar to search them. Measured: Safari's history and bookmarks, which name other
    /// pages, with the toolbar's field empty as on its start page.
    var records = false

    /// A browser window with no web page that MIGHT be the browser's own page
    /// (Safari's start page). Positive proof only, never the absence of something:
    /// the walk was whole and every read it rests on answered, there is no web
    /// area and no list of records, and the browser's address field is in the toolbar,
    /// readable, and EMPTY. A field with any text is a page being loaded; one that cannot be read,
    /// or no field in a toolbar at all (Safari's Settings window), proves nothing.
    /// Two such reads a short time apart make it `PageLook.isOwn`. Every page's
    /// content is inside a web area, which the walk never enters.
    var isOwnCandidate: Bool {
        finished && urls.isEmpty && !records
            && !toolbarFields.isEmpty && toolbarFields.allSatisfy { $0 == .empty }
    }

    /// A tree that says almost nothing (Firefox, before anything asked it: 5 or 6
    /// nodes, no web area, no toolbar). It proves nothing about the page.
    var isNearlyEmpty: Bool {
        finished && urls.isEmpty && !toolbar && looked <= PAGE_NEARLY_EMPTY
    }
}

/// A tree with no more elements than this, no web area and no toolbar is asleep.
let PAGE_NEARLY_EMPTY = 12

let PAGE_TOOLBAR_ROLE = "AXToolbar"
/// A tab of the window, whose value is 1 when it is selected.
let PAGE_TAB_ROLE = "AXRadioButton"
let PAGE_FIELD_ROLES: Set<String> = ["AXTextField", "AXComboBox"]
let PAGE_RECORD_ROLES: Set<String> = ["AXOutline", "AXTable"]

/// Every outermost web area's url (`""` when it has none), over an INJECTABLE
/// tree: the order, the limit and the deadline are unit-tested with plain
/// structs, and only the AX accessors are left untested (they need a real app).
/// `finished` is false when a bound cut the walk or `failed()` says a read did not
/// answer: «the app did not answer» is never «there is nothing here».
func pageRead<Element>(
    root: Element,
    limit: Int = PAGE_WALK_LIMIT,
    expired: () -> Bool = { false },
    failed: () -> Bool = { false },
    children: (Element) -> [Element],
    role: (Element) -> String?,
    url: (Element) -> String?,
    loaded: (Element) -> Bool? = { _ in nil },
    fieldState: (Element) -> FieldState = { _ in .unreadable },
    selected: (Element) -> Bool = { _ in false }
) -> PageRead {
    var queue: [(element: Element, inToolbar: Bool, parent: Int)] = [(root, false, 0)]
    var selectedIn: [Int: Int] = [:]
    var next = 0
    var found = PageRead(urls: [], finished: true, looked: 0, toolbar: false, toolbarFields: [])
    while next < queue.count {
        if next >= limit || expired() {
            found.finished = false
            return found
        }
        let (element, inToolbar, parent) = queue[next]
        next += 1
        found.looked = next
        let kind = role(element)
        if kind == "AXWebArea" {
            found.urls.append(url(element) ?? "")
            if loaded(element) == false { found.loading = true }
            continue
        }
        var under = inToolbar
        if kind == PAGE_TOOLBAR_ROLE {
            found.toolbar = true
            under = true
        }
        if let kind, PAGE_FIELD_ROLES.contains(kind) {
            if inToolbar { found.toolbarFields.append(fieldState(element)) } else { found.records = true }
        }
        if kind == PAGE_TAB_ROLE, selected(element) {
            selectedIn[parent, default: 0] += 1
            found.selectedTabs = max(found.selectedTabs, selectedIn[parent, default: 0])
        }
        if let kind, PAGE_RECORD_ROLES.contains(kind) { found.records = true }
        if let kind, PAGELESS_ROLES.contains(kind) { continue }
        for child in children(element) { queue.append((child, under, next)) }
        if failed() {
            found.finished = false
            return found
        }
    }
    // The last read may be the one that ran out of time: what it did not give is
    // not known to be nothing.
    found.finished = !expired() && !failed()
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
    /// How many reads in a row were an own-page candidate (set by `settledLook`).
    var ownReads = 0
    /// The web areas that say they have not loaded: see `isDrawn`.
    var unloaded: [AXUIElement] = []
    /// Every one of them is what the window draws.
    var drawn = false

    init(read: PageRead, document: String?, ownReads: Int = 0) {
        self.read = read
        self.document = document
        self.ownReads = ownReads
    }

    private var shown: (pages: [String], loading: Bool) {
        windowPages(
            document: document, webAreas: read.urls, finished: read.finished,
            fields: read.toolbarFields, drawing: read.loading
        )
    }

    /// Each selected tab has a page: a split view selects both of its tabs, and `AXDocument`
    /// names only one. So fewer pages than selected tabs means that one is not known.
    var pages: [String] {
        let missing = read.selectedTabs > max(1, read.urls.count)
        return shown.pages + (missing && !shown.pages.contains("") ? [""] : [])
    }

    /// What the window draws may still be the page before the one it names.
    var loading: Bool { (read.loading && !drawn) || shown.loading }

    /// Only `AXDocument` names the page: enough while nothing changes, not while the next
    /// page loads (`documentPages`).
    var lacksWebArea: Bool { read.finished && read.urls.isEmpty && document != nil }

    /// The browser's own page: a candidate on TWO reads a short time apart. One read
    /// is never enough: a page not built yet looks the same on the first.
    var isOwn: Bool { read.isOwnCandidate && document == nil && ownReads >= 2 }

    /// Worth one more look in a moment. A whole walk with a web area and no address
    /// (Safari's first query, Edge's first read), or with no web area where the
    /// browser's own page is not yet confirmed (a page still being built, a tree
    /// not yet asked). Never after a walk a bound cut short or a read failed:
    /// another read would only use more time.
    var needsAnotherLook: Bool {
        guard read.finished else { return false }
        return pages.contains("") || (pages.isEmpty && !isOwn)
    }
}

/// The pauses between reads, and the most the whole page op may take for them:
/// well under a second together.
let PAGE_RETRY_PAUSES: [Double] = [0.15, 0.2]
let PAGE_TOTAL_SECONDS: Double = 0.7

/// Read, and read again after a short pause while the answer may only be early.
/// `patient` is false for a browser's own panel, which has no page to wait for.
/// A tree that is nearly empty is woken (`wake`, which decides for itself whether
/// that is allowed again) before the next read. A window that gives no web area is
/// asked for it (`askForWebArea`), for the pages to come. Pure over closures, so the bound is
/// unit-tested without a clock.
func settledLook(
    patient: Bool,
    read: () -> PageLook,
    wake: (PageLook) -> Void,
    askForWebArea: () -> Void = {},
    wait: (Double) -> Void,
    elapsed: () -> Double
) -> PageLook {
    var look = read()
    look.ownReads = look.read.isOwnCandidate ? 1 : 0
    guard patient else { return look }
    var woken = false
    for pause in PAGE_RETRY_PAUSES {
        guard look.needsAnotherLook, elapsed() + pause < PAGE_TOTAL_SECONDS else { break }
        if look.read.isNearlyEmpty && !woken {
            wake(look)
            woken = true
        }
        wait(pause)
        let before = look.ownReads
        look = read()
        look.ownReads = look.read.isOwnCandidate ? before + 1 : 0
    }
    if look.lacksWebArea { askForWebArea() }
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

/// One read of one window element, within one budget. ONE `AXReads` for the whole
/// look: a read that did not answer makes the walk not finished.
func livePageLook(_ element: AXUIElement, _ reads: AXReads = AXReads()) -> PageLook {
    let deadline = Date().addingTimeInterval(PAGE_BUDGET_SECONDS)
    let document = stringAttribute(element, kAXDocumentAttribute, reads)
    var unloaded: [AXUIElement] = []
    let found = pageRead(
        root: element,
        expired: { Date() > deadline },
        failed: { reads.failure != nil },
        children: { children($0, reads) },
        role: { stringAttribute($0, kAXRoleAttribute, reads) },
        url: { urlAttribute($0, kAXURLAttribute) },
        loaded: {
            let loaded = boolAttribute($0, "AXLoaded", reads)
            if loaded == false { unloaded.append($0) }
            return loaded
        },
        fieldState: { fieldState(of: $0, reads) },
        selected: { (reads.value($0, kAXValueAttribute) as? NSNumber)?.intValue == 1 }
    )
    var look = PageLook(read: found, document: document)
    look.unloaded = unloaded
    return look
}

private func fieldState(of element: AXUIElement, _ reads: AXReads) -> FieldState {
    let (error, value) = reads.source.copy(element, kAXValueAttribute)
    return fieldState(error: error, value: value)
}

/// The decision, over what the system answered. PURE. Empty is the empty TEXT, which is
/// what a browser answers (measured: Safari): «no value» is the absence of an answer.
func fieldState(error: AXError, value: Any?) -> FieldState {
    guard error == .success, let text = value as? String else { return .unreadable }
    return text.isEmpty ? .empty : .text(text)
}

/// The look at a window, read again while it may only be early. `pid` is the
/// browser: a nearly empty tree asks it to wake, once.
private func livePageLook(_ element: AXUIElement, pid: pid_t, patient: Bool) -> PageLook {
    let started = Date()
    return settledLook(
        patient: patient,
        read: { livePageLook(element) },
        wake: { _ in
            // Only a window of the browser itself: a small alert or panel of it says
            // nothing about whether the browser's tree is asleep.
            if stringAttribute(element, kAXSubroleAttribute) == "AXStandardWindow" {
                wakeAccessibility(pid: pid)
            }
        },
        // Chrome gives its web areas once something has read its application's role, but
        // never for a page that is already loading (measured). A read: nothing is set.
        askForWebArea: { _ = stringAttribute(AXUIElementCreateApplication(pid), kAXRoleAttribute) },
        wait: { Thread.sleep(forTimeInterval: $0) },
        elapsed: { Date().timeIntervalSince(started) }
    )
}

/// The `pages`, `loading` and `unloaded` of a `page` answer for a window's own look. Pure,
/// so what goes on the wire is unit-tested without a window.
func pageSigns(_ look: PageLook?) -> [String: Any] {
    [
        "pages": look?.pages ?? [],
        "loading": look?.loading == true,
        "unloaded": look?.read.loading == true,
    ]
}

/// The `page` op: the window's app, title and pages. A browser's own panel (a save
/// panel, an alert) shows no page: it answers with the pages of the window it belongs
/// to (that window's other sheets included), and with none when that is not known.
/// `panel` says so. An extension's popup is no sheet, so it is never taken for one.
/// `loading` says that the picture may still be of the page before the one named;
/// `unloaded` that a page has not loaded, even if `isDrawn` found it drawn.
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
        "loading": false,
    ]
    warmPictureReader()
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
    var look = element.map { livePageLook($0, pid: pid, patient: host == nil) }
    if let found = look, !found.unloaded.isEmpty { look = await DrawnSource.look(found, in: target) }
    let own = look?.pages ?? []
    if !own.isEmpty {
        result.merge(pageSigns(look)) { _, new in new }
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
    let under = parent.map { livePageLook($0) }
    result["pages"] = under?.pages ?? []
    result["loading"] = under?.loading == true
    // The browser's own page: no web page in the window, only its own controls. A
    // panel is never it (its page is the one it belongs to), nor is a window that
    // has one.
    if !isPanel, parent == nil, look?.isOwn == true { result["own"] = true }
    return result
}
