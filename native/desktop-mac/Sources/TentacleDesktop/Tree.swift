import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// One window's accessibility tree (D2 A): a depth-first walk of the owning
/// app's AX tree from the window element, capped at `maxNodes`.
///
/// A password field is reported as `password: true` and its `value` is never
/// even read off the element — the TS side drops the value as a second net.
///
/// The window element is found by the private `_AXUIElementGetWindow` (the SPI
/// Chromium uses), which maps an AX window to its `CGWindowID`; when that is
/// unavailable the fallback is a frame + title match, and a miss is
/// `no_such_window`.

typealias AXWindowNumberFn = @convention(c) (
    AXUIElement, UnsafeMutablePointer<CGWindowID>
) -> AXError

/// The SPI that answers "which `CGWindowID` is this AX window?". `nil` when this
/// macOS stopped exporting it (the frame + title fallback then applies).
func axWindowNumberFunction() -> AXWindowNumberFn? {
    guard
        let symbol = dlsym(
            UnsafeMutableRawPointer(bitPattern: -2),
            "_AXUIElementGetWindow"
        )
    else { return nil }
    return unsafeBitCast(symbol, to: AXWindowNumberFn.self)
}

/// An AX element from a copied attribute, when it really is one.
func asAXElement(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    // After the type-id check the dynamic type IS AXUIElement; Swift has no
    // conditional cast for CF types.
    return (value as! AXUIElement)
}

/// How long one AX call may take: a wedged app must not wedge the helper.
let AX_MESSAGING_TIMEOUT_SECONDS: Float = 5

func treeResult(window: String, maxNodes: Int, unisolated: Bool) async throws -> [String: Any] {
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

    guard
        let windowElement = findWindowElement(
            owner: pid,
            host: hostOfProcess(pid, regularApps: regularRunningApps())?.pid,
            id: wanted,
            fallbackTitle: target.title ?? "",
            fallbackFrame: target.frame
        )
    else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) has no AX window")
    }

    var nodes: [NodeFact] = []
    var truncated = false
    walk(windowElement, depth: 0, maxNodes: max(maxNodes, 1), into: &nodes, truncated: &truncated)
    return [
        "window": String(target.windowID),
        "app": target.owningApplication?.applicationName ?? "",
        "pid": Int(pid),
        "nodes": nodes.map { $0.json },
        "truncated": truncated,
    ]
}

/// The AX window of this app whose `CGWindowID` is `id`, or (no SPI) the one
/// whose frame and title match the CGWindow fact we already hold.
func findWindowElement(
    _ application: AXUIElement,
    id: CGWindowID,
    fallbackTitle: String,
    fallbackFrame: CGRect
) -> AXUIElement? {
    var value: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(application, kAXWindowsAttribute as CFString, &value)
            == .success,
        let raw = value as? [Any]
    else { return nil }
    let windows = raw.compactMap { asAXElement($0 as CFTypeRef) }
    if let number = axWindowNumberFunction() {
        for window in windows {
            var found: CGWindowID = 0
            if number(window, &found) == .success, found == id { return window }
        }
        return nil
    }
    return windows.first { window in
        let frame = frameOf(window)
        let title = stringAttribute(window, kAXTitleAttribute) ?? ""
        return title == fallbackTitle && closeEnough(frame, fallbackFrame)
    }
}

func closeEnough(_ a: CGRect?, _ b: CGRect) -> Bool {
    guard let a else { return false }
    return abs(a.origin.x - b.origin.x) < 2
        && abs(a.origin.y - b.origin.y) < 2
        && abs(a.size.width - b.size.width) < 2
        && abs(a.size.height - b.size.height) < 2
}

/// Depth-first, pre-order, until `maxNodes` (then `truncated`).
func walk(
    _ element: AXUIElement,
    depth: Int,
    maxNodes: Int,
    into nodes: inout [NodeFact],
    truncated: inout Bool
) {
    if nodes.count >= maxNodes {
        truncated = true
        return
    }
    nodes.append(fact(element, index: nodes.count, depth: depth))
    for child in children(element) {
        walk(child, depth: depth + 1, maxNodes: maxNodes, into: &nodes, truncated: &truncated)
        if nodes.count >= maxNodes {
            // Only a real, unseen child makes the tree truncated.
            truncated = true
            return
        }
    }
}

/// The tree's name for an element: ONE function, so the re-check compares
/// like with like (feat/desktop-target-recheck D2).
func nodeName(_ element: AXUIElement) -> String {
    stringAttribute(element, kAXTitleAttribute)
        ?? stringAttribute(element, kAXDescriptionAttribute)
        ?? ""
}

/// One element as a fact. A password field's value is never read.
func fact(_ element: AXUIElement, index: Int, depth: Int) -> NodeFact {
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    let subrole = stringAttribute(element, kAXSubroleAttribute) ?? ""
    let password = subrole == "AXSecureTextField" || role == "AXSecureTextField"
    let name = nodeName(element)
    var node = NodeFact(i: index, depth: depth, role: role, name: name)
    node.password = password
    if !password {
        node.value = stringAttribute(element, kAXValueAttribute)
    }
    node.bounds = frameOf(element).map { boundsJSON($0) }
    node.enabled = boolAttribute(element, kAXEnabledAttribute) ?? true
    node.focused = boolAttribute(element, kAXFocusedAttribute) ?? false
    return node
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    for attribute in [kAXChildrenAttribute, kAXVisibleChildrenAttribute] {
        var value: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
           let raw = value as? [Any]
        {
            let found = raw.compactMap { asAXElement($0 as CFTypeRef) }
            if !found.isEmpty { return found }
        }
    }
    return []
}

func stringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success
    else { return nil }
    if let text = value as? String { return text }
    if let number = value as? NSNumber { return number.stringValue }
    return nil
}

func boolAttribute(_ element: AXUIElement, _ attribute: String) -> Bool? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success
    else { return nil }
    return (value as? NSNumber)?.boolValue
}

/// An element's frame in global points (position and size are two AX values).
func frameOf(_ element: AXUIElement) -> CGRect? {
    var positionValue: CFTypeRef?
    var sizeValue: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &positionValue)
            == .success,
        AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeValue) == .success
    else { return nil }
    var origin = CGPoint.zero
    var size = CGSize.zero
    if let raw = positionValue, CFGetTypeID(raw) == AXValueGetTypeID() {
        AXValueGetValue(raw as! AXValue, .cgPoint, &origin)
    }
    if let raw = sizeValue, CFGetTypeID(raw) == AXValueGetTypeID() {
        AXValueGetValue(raw as! AXValue, .cgSize, &size)
    }
    return CGRect(origin: origin, size: size)
}

// MARK: - a node by index (fix/desktop-background-windows D2)

/// The node an `input` names: its index in the caller's last tree, the role and
/// bounds, name and owner pid that tree reported, and the cap it was walked with.
struct NodeRef: Equatable {
    var i: Int
    var pid: Int
    var role: String
    var name: String
    var bounds: CGRect
    var maxNodes: Int
}

/// The wire's `input.node` → a reference (nil when absent or malformed).
func nodeRef(_ object: [String: Any]?) -> NodeRef? {
    guard
        let object,
        let index = (object["i"] as? NSNumber)?.intValue, index >= 0,
        let pid = (object["pid"] as? NSNumber)?.intValue,
        let role = object["role"] as? String,
        let name = object["name"] as? String,
        let bounds = rectFromBounds(object["bounds"] as? [String: Any]),
        let maxNodes = (object["maxNodes"] as? NSNumber)?.intValue, maxNodes > 0
    else { return nil }
    return NodeRef(i: index, pid: pid, role: role, name: name, bounds: bounds, maxNodes: maxNodes)
}

/// The node frame tolerance (pt) on each of x, y, w, h: the owner's +-1.
let NODE_FRAME_TOLERANCE = 1.0

/// PURE: WHICH of pid, role, name, frame differ between the node the caller
/// saw and the element found now (empty = the same node). The vocabulary is
/// fixed; no app text is ever returned.
func nodeDifference(
    _ ref: NodeRef,
    pid: Int,
    role: String,
    name: String,
    frame: CGRect?
) -> [String] {
    var differs: [String] = []
    if pid != ref.pid { differs.append("pid") }
    if role != ref.role { differs.append("role") }
    if name != ref.name { differs.append("name") }
    if !frameWithin(frame, ref.bounds, NODE_FRAME_TOLERANCE) { differs.append("frame") }
    return differs
}

func frameWithin(_ a: CGRect?, _ b: CGRect, _ tolerance: Double) -> Bool {
    guard let a else { return false }
    return abs(a.origin.x - b.origin.x) <= tolerance
        && abs(a.origin.y - b.origin.y) <= tolerance
        && abs(a.size.width - b.size.width) <= tolerance
        && abs(a.size.height - b.size.height) <= tolerance
}

/// PURE: the `index`-th element of the same depth-first, pre-order walk `walk`
/// does, capped at `cap` (an index at or past the cap is not in that tree).
func preorderNth<T>(_ root: T, index: Int, cap: Int, children: (T) -> [T]) -> T? {
    guard index >= 0, index < max(cap, 1) else { return nil }
    var seen = 0
    var stack: [T] = [root]
    while let next = stack.popLast() {
        if seen == index { return next }
        seen += 1
        stack.append(contentsOf: children(next).reversed())
    }
    return nil
}

/// The window's element for `ref`, re-found and fingerprinted, or a refusal:
/// `no_such_window` (no AX window), `moved` (the tree changed since).
func nodeElement(_ fact: WindowFact, ref: NodeRef) throws -> AXUIElement {
    guard
        let number = CGWindowID(fact.id),
        let window = findWindowElement(
            owner: fact.pid,
            host: fact.hostPid,
            id: number,
            fallbackTitle: fact.title,
            fallbackFrame: fact.frame
        )
    else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(fact.id) has no AX window")
    }
    guard let element = preorderNth(window, index: ref.i, cap: ref.maxNodes, children: children) else {
        throw HelperError(code: FailureCode.targetChanged, message: "gone")
    }
    let differs = nodeDifference(
        ref,
        pid: Int(fact.pid),
        role: stringAttribute(element, kAXRoleAttribute) ?? "",
        name: nodeName(element),
        frame: frameOf(element)
    )
    if !differs.isEmpty {
        throw HelperError(code: FailureCode.targetChanged, message: differs.joined(separator: ", "))
    }
    return element
}

/// A secure text field, by role or subrole (the tree's own test).
func isPasswordElement(_ element: AXUIElement) -> Bool {
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    let subrole = stringAttribute(element, kAXSubroleAttribute) ?? ""
    return role == "AXSecureTextField" || subrole == "AXSecureTextField"
}
