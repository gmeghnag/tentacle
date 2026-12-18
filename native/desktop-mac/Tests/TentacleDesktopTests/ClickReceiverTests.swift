import AppKit
import XCTest

@testable import tentacle_desktop

/// `clickReceiver` against the real window server, with windows this test opens.
/// Needs no TCC grant. It puts windows on the screen, so it is opt-in:
/// `TENTACLE_DESKTOP_WINDOW_TESTS=1`, on a test Mac only.
/// Mutation: answer with the first frame that contains the point → red.
@MainActor
final class ClickReceiverTests: XCTestCase {
    private var windows: [NSWindow] = []

    override func setUp() async throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["TENTACLE_DESKTOP_WINDOW_TESTS"] == "1",
            "opens windows: set TENTACLE_DESKTOP_WINDOW_TESTS=1 on a test Mac"
        )
        NSApplication.shared.setActivationPolicy(.accessory)
    }

    override func tearDown() async throws {
        for window in windows { window.orderOut(nil) }
        windows = []
    }

    /// A 300×200 panel in the middle of the primary display, above the last one.
    private func panel(opaque: Bool) throws -> NSPanel {
        let screen = try XCTUnwrap(NSScreen.screens.first).frame
        let panel = NSPanel(
            contentRect: NSRect(x: screen.midX - 150, y: screen.midY - 100, width: 300, height: 200),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isOpaque = opaque
        panel.backgroundColor = opaque ? .systemTeal : .clear
        windows.append(panel)
        return panel
    }

    /// A point of the panels, in wire coordinates, `dx` from their centre.
    private func wirePoint(dx: CGFloat) throws -> CGPoint {
        let screen = try XCTUnwrap(NSScreen.screens.first).frame
        return CGPoint(x: screen.midX + dx, y: screen.height - screen.midY)
    }

    /// Waits until the window server names `expected` at the point; fails with
    /// what it named instead.
    private func expectReceiver(
        _ expected: NSWindow,
        at point: CGPoint,
        line: UInt = #line
    ) {
        let deadline = Date().addingTimeInterval(5)
        while clickReceiver(point) != expected.windowNumber, Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        XCTAssertEqual(clickReceiver(point), expected.windowNumber, line: line)
    }

    // The shape of Notification Centre: see-through, with one drawn square.
    func testASeeThroughWindowReceivesOnlyWhereItDraws() throws {
        let lower = try panel(opaque: true)
        lower.orderFrontRegardless()
        expectReceiver(lower, at: try wirePoint(dx: 0))
        let upper = try panel(opaque: false)
        let square = NSBox(frame: NSRect(x: 130, y: 80, width: 40, height: 40))
        square.boxType = .custom
        square.borderWidth = 0
        square.fillColor = .systemRed
        upper.contentView?.addSubview(square)
        upper.orderFrontRegardless()
        // The square first: it proves the upper window is up and drawn.
        expectReceiver(upper, at: try wirePoint(dx: 0))
        expectReceiver(lower, at: try wirePoint(dx: 100))
    }

    func testAPanelThatIgnoresTheMouseDoesNotReceive() throws {
        let lower = try panel(opaque: true)
        lower.orderFrontRegardless()
        let upper = try panel(opaque: true)
        upper.ignoresMouseEvents = false
        upper.orderFrontRegardless()
        expectReceiver(upper, at: try wirePoint(dx: 0))
        upper.ignoresMouseEvents = true
        expectReceiver(lower, at: try wirePoint(dx: 0))
    }
}
