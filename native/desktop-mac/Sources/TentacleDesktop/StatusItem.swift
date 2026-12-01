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
            // Icon only: the app name and the time live in the menu.
            button.title = ""
            button.imagePosition = .imageOnly
            paintIcon(.idle)
        }
        item.isVisible = true
    }

    /// The last icon painted (frame + bar appearance): an unchanged bar is never redrawn.
    private var painted: (frame: IconFrame, appearance: IconAppearance)?

    /// The bar the icon sits on: its button's effective appearance (follows the
    /// wallpaper-driven light/dark bar), polled by the 0.5 s tick.
    private var barAppearance: IconAppearance {
        let match = item.button?.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua])
        return match == .darkAqua ? .dark : .light
    }

    /// Paint the view model. MAIN THREAD ONLY (a timer and the tap both call it).
    func render(_ view: StatusView, frame: IconFrame) {
        self.view = view
        paintIcon(frame)
        item.button?.toolTip = view.isActive
            ? "tentacle is controlling \(view.windowTitle.isEmpty ? "a window" : view.windowTitle)"
            : "tentacle is not controlling anything"
        rebuildMenu()
    }

    /// One 20 pt colour image from a 20 px (@1x) and a 40 px (@2x) rep.
    private func paintIcon(_ frame: IconFrame) {
        let appearance = barAppearance
        if let painted, painted.frame == frame, painted.appearance == appearance { return }
        painted = (frame, appearance)
        let image = NSImage(size: NSSize(width: 20, height: 20))
        for px in [20, 40] {
            let rgba = iconRGBA(frame, px: px, appearance: appearance)
            guard
                let rep = NSBitmapImageRep(
                    bitmapDataPlanes: nil,
                    pixelsWide: px,
                    pixelsHigh: px,
                    bitsPerSample: 8,
                    samplesPerPixel: 4,
                    hasAlpha: true,
                    isPlanar: false,
                    colorSpaceName: .deviceRGB,
                    bytesPerRow: px * 4,
                    bitsPerPixel: 32
                ),
                let data = rep.bitmapData
            else { continue }
            // Alpha is 0 or 255 only, so straight and premultiplied agree.
            for i in 0..<(px * px * 4) { data[i] = rgba[i] }
            rep.size = NSSize(width: 20, height: 20)
            image.addRepresentation(rep)
        }
        image.isTemplate = false
        item.button?.image = image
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
