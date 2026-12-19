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
    /// feat/desktop-live-view-manual: a person watches a window from a paired
    /// phone (a `view` token). `nil` = nobody watches.
    var watching: Watching? = nil
    /// feat/desktop-whole-pc P1: TS paused control on the person's input (`pause_show`).
    var paused: PausedRow? = nil
}

/// A pause TS asked the helper to show (`pause_show`): its id, the app, the input,
/// and when it runs out on the latch's clock (TS's 2-minute cap ends it there too).
struct ShownPause: Equatable {
    var id: String
    var app: String
    var input: String
    var until: TimeInterval
}

/// What the menu says about a pause.
struct PausedRow: Equatable {
    var id: String
    var text: String
    var timeLeft: String
}

/// The Carbon hotkey id of ⌃⌥R (the kill switch is id 1).
let RESUME_HOTKEY_ID: UInt32 = 2

/// The person's input, in the menu's words (an unknown word: «your input»).
func pausedRow(_ pause: ShownPause, now: TimeInterval) -> PausedRow {
    let words = [
        "key": "you pressed a key", "click": "you clicked", "pointer": "you moved the pointer",
        "scroll": "you scrolled", "gesture": "you used the trackpad",
    ]
    return PausedRow(
        id: pause.id,
        text: "⏸ Paused: \(words[pause.input] ?? "your input")",
        timeLeft: timeLeftText(until: pause.until, now: now)
    )
}

/// The pause's menu texts (English: the helper has no localisation, O8).
let RESUME_TEXT = "Resume ⌃⌥R"
let STOP_PAUSE_TEXT = "Stop ⌃⌥⎋"

/// Who watches what, and for how long (4b-A / 4a). The token's `session` label
/// is the device name the daemon set (`<device> · <app>`); never a window title.
struct Watching: Equatable {
    var device: String
    var app: String
    var timeLeft: String
    var token: String

    /// The inverted capsule's text: an eye glyph (a shape, never only colour),
    /// the device, the app and the time left.
    var capsule: String { "◉ \(device) · \(app) \(timeLeft)" }
}

/// The menu's watched-row texts (English: the helper has no localisation, O8).
let WATCHED_FROM_PREFIX = "✓ Watched from "
let STOP_WATCHING_TEXT = "Stop watching ⌃⌥⎋"

/// The device name out of a view token's `<device> · <app>` label.
func watchingDevice(_ token: ArmedToken) -> String {
    let label = token.session
    let suffix = " · \(token.app)"
    let device = label.hasSuffix(suffix) ? String(label.dropLast(suffix.count)) : ""
    return device.isEmpty ? "a phone" : device
}

/// The newest live view (one per helper; newest wins), as the menu shows it.
func watching(_ views: [ArmedToken], now: TimeInterval) -> Watching? {
    guard let view = views.filter({ $0.isView && $0.expiresAt > now })
        .max(by: { $0.armedAt < $1.armedAt })
    else { return nil }
    return Watching(
        device: watchingDevice(view),
        app: view.app.isEmpty ? "a window" : view.app,
        timeLeft: timeLeftText(until: view.expiresAt, now: now),
        token: view.token
    )
}

/// The indicator's whole look with the person's views (feat/desktop-live-view-manual).
func statusView(_ tokens: [ArmedToken], views: [ArmedToken], now: TimeInterval) -> StatusView {
    var view = statusView(tokens, now: now)
    view.watching = watching(views, now: now)
    return view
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
    /// «Stop watching ⌃⌥⎋»: ends the person's view (and everything armed).
    case stopWatching
    /// The pause's Resume and Stop (feat/desktop-whole-pc P1).
    case resume
    case stopPause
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
    // A pause goes first: the person came to the menu for its Resume.
    guard let paused = view.paused else { return activeMenu(view) }
    var withoutPause = view
    withoutPause.paused = nil
    let rest = activeMenu(withoutPause)
    let pauseRows: [MenuEntry] = [
        .info(paused.text), .timeLeft("\(paused.timeLeft) left"), .resume, .stopPause,
    ]
    // Idle otherwise: «not controlling anything» and a dead Stop would only confuse.
    guard view.isActive || view.watching != nil else { return pauseRows }
    return pauseRows + [.separator] + rest
}

private func activeMenu(_ view: StatusView) -> [MenuEntry] {
    var watched: [MenuEntry] = []
    if let watching = view.watching {
        watched = [
            .info(WATCHED_FROM_PREFIX + watching.device),
            .info(watching.app),
            .timeLeft("\(watching.timeLeft) left"),
        ]
    }
    guard view.isActive else {
        // Only when NEITHER latch holds a token (StatusModel's early return).
        guard view.watching != nil else {
            return [.info("not controlling anything"), .separator, .stop]
        }
        return watched + [.separator, .stopWatching]
    }
    var entries: [MenuEntry] = []
    if !watched.isEmpty { entries += watched + [.separator] }
    if !view.sessionLabel.isEmpty { entries.append(.info("session \(view.sessionLabel)")) }
    if !view.windowTitle.isEmpty { entries.append(.window(view.windowTitle)) }
    entries.append(.timeLeft("\(view.timeLeft) left"))
    if view.liveView { entries.append(.info(LIVE_VIEW_MENU_TEXT)) }
    entries.append(.separator)
    entries.append(.stop)
    if view.canExtend { entries.append(.extend) }
    return entries
}
