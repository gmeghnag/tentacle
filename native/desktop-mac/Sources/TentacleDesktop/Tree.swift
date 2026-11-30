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

    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
    guard
        let windowElement = findWindowElement(
            application,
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

/// One element as a fact. A password field's value is never read.
func fact(_ element: AXUIElement, index: Int, depth: Int) -> NodeFact {
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    let subrole = stringAttribute(element, kAXSubroleAttribute) ?? ""
    let password = subrole == "AXSecureTextField" || role == "AXSecureTextField"
    let name =
        stringAttribute(element, kAXTitleAttribute)
        ?? stringAttribute(element, kAXDescriptionAttribute)
        ?? ""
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
