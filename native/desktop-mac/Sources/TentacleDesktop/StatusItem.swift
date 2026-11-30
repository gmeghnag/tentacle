import AppKit
import Foundation

/// The menu-bar item (D3 S5): renders a `StatusView` and forwards a person's
/// clicks to `DesktopControl`, which owns every decision (including whether a
/// click really was a person's, see `menuActed`).
///
/// Nothing here decides anything — the title text, the rows and their order come
/// from `StatusModel.swift`. D3 O7: the look is text + glyph, never colour alone.
final class StatusIndicator: NSObject, NSMenuDelegate {
    private let control: DesktopControl
    private let item: NSStatusItem
    private let menu = NSMenu()
    private var view = StatusView(
        isActive: false,
        title: "tentacle",
        sessionLabel: "",
        windowTitle: "",
        timeLeft: "",
        canExtend: false,
        token: nil
    )

    init(control: DesktopControl) {
        self.control = control
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        super.init()
        menu.delegate = self
        item.menu = menu
        if let button = item.button {
            button.title = "tentacle"
            // Digits keep the width steady while the timer counts down.
            button.font = NSFont.monospacedDigitSystemFont(
                ofSize: NSFont.smallSystemFontSize,
                weight: .regular
            )
        }
        item.isVisible = true
    }

    /// Paint the view model. MAIN THREAD ONLY (a timer and the tap both call it).
    func render(_ view: StatusView) {
        self.view = view
        item.button?.title = view.title
        item.button?.toolTip = view.isActive
            ? "tentacle is controlling \(view.windowTitle.isEmpty ? "a window" : view.windowTitle)"
            : "tentacle is not controlling anything"
        rebuildMenu()
    }

    /// Close the menu without acting — a modelled click in it must not get to
    /// press anything (D3: `stopped{menu}`, never `extend`).
    func closeMenu() {
        menu.cancelTracking()
    }

    private func rebuildMenu() {
        menu.removeAllItems()
        let rows = statusMenu(view)
        for row in rows {
            switch row {
            case let .info(text):
                menu.addItem(disabled(text))
            case let .window(text):
                menu.addItem(disabled("window: \(text)"))
            case let .timeLeft(text):
                menu.addItem(disabled(text))
            case .separator:
                menu.addItem(.separator())
            case .stop:
                let stop = menuItem("Stop", action: #selector(stopTapped(_:)))
                stop.isEnabled = view.isActive
                menu.addItem(stop)
            case .extend:
                menu.addItem(menuItem("+10 min", action: #selector(extendTapped(_:))))
            }
        }
    }

    private func disabled(_ title: String) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        entry.isEnabled = false
        return entry
    }

    private func menuItem(_ title: String, action: Selector) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: action, keyEquivalent: "")
        entry.target = self
        return entry
    }

    @objc private func stopTapped(_ sender: Any?) {
        control.menuActed(.stop, currentEvent: NSApp.currentEvent)
    }

    @objc private func extendTapped(_ sender: Any?) {
        guard let token = view.token else { return }
        control.menuActed(.extend(token: token), currentEvent: NSApp.currentEvent)
    }
}
