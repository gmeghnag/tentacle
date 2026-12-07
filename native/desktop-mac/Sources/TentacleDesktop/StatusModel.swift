import Foundation

/// What the menu-bar item shows, from the latch's live tokens. PURE: no AppKit,
/// no clock of its own (`now` comes in), so the whole look is unit-tested and
/// `StatusItem.swift` only renders it.
///
/// Text, never only colour: the owner is colour-blind (D3 O7), so the glyph and
/// the words carry the state and a hue would be decoration at most.
struct StatusView: Equatable {
    var isActive: Bool
    /// The button's title: `tentacle` when idle, `▶ tentacle · TextEdit · 4:58`
    /// while a token is armed.
    var title: String
    /// The store's session label (`tentacle-desktop · 1a2b3c4d`).
    var sessionLabel: String
    var windowTitle: String
    var timeLeft: String
    /// Only a LEASE may be extended: a one-shot token dies with its one op.
    var canExtend: Bool
    /// Which token the menu's Stop and +10 min act on.
    var token: String?
    /// LV1c: a paired phone is watching a leased window live.
    var liveView: Bool = false
}

/// The status menu's live-view line: a shape AND words, never colour alone.
let LIVE_VIEW_MENU_TEXT = "◉ Live view on a phone"

/// One row of the indicator's menu.
enum MenuEntry: Equatable {
    case info(String)
    case window(String)
    case timeLeft(String)
    case separator
    case stop
    case extend
}

/// `m:ss` (and `h:mm:ss` past an hour) — the same shape a person reads on a timer.
func timeLeftText(until: TimeInterval, now: TimeInterval) -> String {
    let remaining = max(0, Int((until - now).rounded(.up)))
    let hours = remaining / 3600
    let minutes = (remaining % 3600) / 60
    let seconds = remaining % 60
    if hours > 0 {
        return String(format: "%d:%02d:%02d", hours, minutes, seconds)
    }
    return String(format: "%d:%02d", minutes, seconds)
}

/// The indicator's whole look: idle, or the SOONEST-expiring live token (the one
/// the person needs to see running out).
func statusView(_ tokens: [ArmedToken], now: TimeInterval) -> StatusView {
    let live = tokens.filter { $0.expiresAt > now }
    guard let token = live.min(by: { $0.expiresAt < $1.expiresAt }) else {
        return StatusView(
            isActive: false,
            title: "tentacle",
            sessionLabel: "",
            windowTitle: "",
            timeLeft: "",
            canExtend: false,
            token: nil
        )
    }
    let app = token.app.isEmpty ? "the desktop" : token.app
    let left = timeLeftText(until: token.expiresAt, now: now)
    return StatusView(
        isActive: true,
        title: "▶ tentacle · \(app) · \(left)",
        sessionLabel: token.session,
        windowTitle: token.window == nil ? "" : token.title,
        timeLeft: left,
        canExtend: token.isLease,
        token: token.token
    )
}

/// The menu's rows. Stop is ALWAYS there (a person must not have to hunt for the
/// kill switch); +10 min only for a lease (a one-shot token is already gone by
/// the time the menu could be read).
func statusMenu(_ view: StatusView) -> [MenuEntry] {
    guard view.isActive else {
        return [.info("not controlling anything"), .separator, .stop]
    }
    var entries: [MenuEntry] = []
    if !view.sessionLabel.isEmpty { entries.append(.info("session \(view.sessionLabel)")) }
    if !view.windowTitle.isEmpty { entries.append(.window(view.windowTitle)) }
    entries.append(.timeLeft("\(view.timeLeft) left"))
    if view.liveView { entries.append(.info(LIVE_VIEW_MENU_TEXT)) }
    entries.append(.separator)
    entries.append(.stop)
    if view.canExtend { entries.append(.extend) }
    return entries
}
