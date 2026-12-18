import ApplicationServices
import CoreGraphics
import Foundation

/// The accessibility reads behind one dialog check, and whether any of them FAILED
/// (docs/fix/desktop-sheet-dialog.md, round 4): «the app has no such thing» is an
/// answer, «the app did not answer» is not, and it must never pass for «no dialog here».

/// The system's own calls. A test answers for them.
struct AXSource {
    var copy: (AXUIElement, String) -> (AXError, CFTypeRef?) = { element, attribute in
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        return (error, value)
    }
    /// What the system finds at a wire point.
    var at: (CGPoint) -> (AXError, AXUIElement?) = { point in
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, AX_MESSAGING_TIMEOUT_SECONDS)
        var found: AXUIElement?
        let error = AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &found)
        return (error, found)
    }
    /// A window's number; nil when this macOS does not tell it.
    var number: ((AXUIElement) -> (AXError, CGWindowID))? = axWindowNumberFunction().map { read in
        { element in
            var number: CGWindowID = 0
            let error = read(element, &number)
            return (error, number)
        }
    }
}

/// Attributes an ordinary app fails to compute now and then while it answers everything
/// else (measured: Finder), and which hide no dialog: what a person reads, and the
/// subrole, which every native dialog's role or `AXModal` backs up.
private let MAY_FAIL: Set<String> = [
    kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
]

/// Did the app ANSWER? Yes: it has no such attribute, no value, or no accessibility at
/// all. Everything else (a timeout, a dead process, an element that is gone, an app that
/// refuses, an error with no name here) says nothing about what is on screen.
func isAnswer(_ error: AXError, to attribute: String) -> Bool {
    switch error {
    case .success, .noValue, .attributeUnsupported, .notImplemented: return true
    case .failure: return MAY_FAIL.contains(attribute)
    default: return false
    }
}

final class AXReads {
    let source: AXSource
    /// The first read that failed. Nothing more is asked after it: the press is refused
    /// already, and each read of a hung app costs the whole AX deadline.
    private(set) var failure: String?

    init(_ source: AXSource = AXSource()) { self.source = source }

    func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        guard failure == nil else { return nil }
        let (error, value) = source.copy(element, attribute)
        note(error, attribute)
        return error == .success ? value : nil
    }

    func at(_ point: CGPoint) -> AXUIElement? {
        let (error, element) = source.at(point)
        note(error, "element at a point")
        return error == .success ? element : nil
    }

    func note(_ error: AXError, _ attribute: String) {
        if failure == nil, !isAnswer(error, to: attribute) {
            failure = "\(attribute) \(error.rawValue)"
        }
    }

    /// The first attempt that finds something. One that failed before it does not
    /// count: either process of a service-owned panel may be the one that knows.
    func first<T>(_ attempts: [() -> T?]) -> T? {
        guard failure == nil else { return nil }
        var missed: String?
        for attempt in attempts {
            let found = attempt()
            missed = missed ?? failure
            failure = nil
            if let found { return found }
        }
        failure = missed
        return nil
    }

    /// Refuses the press when a read failed: nothing is known about what it would do.
    func requireAllAnswered() throws {
        guard let failure else { return }
        throw HelperError(
            code: FailureCode.internalError,
            message: "the app did not answer (\(failure)), so nothing was pressed: look again"
        )
    }
}
