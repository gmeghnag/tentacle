import AppKit
import ApplicationServices
import CoreGraphics

/// A window includes its sheets (docs/fix/desktop-sheet-dialog.md D1).
///
/// A sheet is a window of its own in the window server, so the two gates that
/// compare window numbers (the focus, the hit test) refuse it. The AX tree says
/// whose sheet it is. Window NUMBERS do not: the one AX gives an `NSAlert` sheet
/// is an off-screen window, not the one that receives the click.

/// Does this element belong to a sheet of the leased window? Up to the first
/// `AXSheet`, then through sheets only, and the next element is that window.
func sheetBelongs<E: DialogElement>(_ element: E?, isWindow: (E) -> Bool) -> Bool {
    var current = element
    var inSheet = false
    for _ in 0...MAX_PARENTS {
        guard let here = current else { return false }
        if here.role == "AXSheet" {
            inSheet = true
        } else if inSheet {
            return isWindow(here)
        }
        current = here.parent
    }
    return false
}

/// `uncovered`'s second chance: the receiver is an on-screen window of the leased
/// window's own process (or of a service that works for it), and what is under
/// the point is in a sheet of the leased window. `inSheet` is read last.
func sheetReceives(_ receiver: WindowFact?, leased: WindowFact, inSheet: () -> Bool) -> Bool {
    guard let receiver, receiver.pid == leased.pid || receiver.hostPid == leased.pid
    else { return false }
    return inSheet()
}

// MARK: - live

/// `sheetBelongs` on the live desktop.
private func belongsToSheet(of fact: WindowFact, _ element: LiveElement?) -> Bool {
    guard
        let number = CGWindowID(fact.id),
        let window = findWindowElement(
            owner: fact.pid,
            host: fact.hostPid,
            id: number,
            fallbackTitle: fact.title,
            fallbackFrame: fact.frame
        )
    else { return false }
    return sheetBelongs(element) { CFEqual($0.element, window) }
}

/// Is this app's focused window a sheet of the leased one?
func focusedSheetBelongs(_ pid: pid_t, to fact: WindowFact) -> Bool {
    let application = LiveElement(AXUIElementCreateApplication(pid))
    return belongsToSheet(of: fact, application.focusedWindow)
}

/// `sheetReceives` for a click at this wire point that window `receiver` takes.
func sheetReceivesNow(_ point: CGPoint, receiver: Int, leased: WindowFact) -> Bool {
    sheetReceives(
        windowFact(String(receiver)),
        leased: leased,
        inSheet: { belongsToSheet(of: leased, elementAt(point)) }
    )
}
