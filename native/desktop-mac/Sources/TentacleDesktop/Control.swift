import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation
import IOKit.hid

/// The latch, the kill switch and the person's own input (D3 S4, d3b O13/O14).
///
/// Two halves, on purpose:
///
/// * the PURE half — `ArmedToken`, `ActionLatch`, the hit-test / `moved`
///   predicates, human-vs-marked and the menu decision — is what the Swift tests
///   pin with no TCC grant and no OS call;
/// * `DesktopControl` is the thin OS shell around it: a session event tap (the
///   person's own keypress stops everything), the ⌃⌥⎋ hotkey (no TCC grant
///   needed) and the indicator's menu handlers.
///
/// The latch itself is NSLock-guarded: every op answers from its own detached
/// Task (`main.swift`), so two of them run truly in parallel.

// MARK: - facts

/// The two controls the ACTING tools need (D3 O4, d3b O11): the global hotkey
/// (the kill switch) and the session event tap ("any input of yours stops it").
struct ControlFacts: Equatable {
    var hotkey: Bool
    var inputTap: Bool

    /// Both, or nothing is ever armed (O13: fail closed, the helper enforces O4
    /// itself so a respawn whose controls broke cannot act).
    var ready: Bool { hotkey && inputTap }

    var json: [String: Any] { ["hotkey": hotkey, "inputTap": inputTap] }
}

/// Why the acting tools are off, in the very words the TS side prints
/// (`controlsMissingReason` in `packages/tools/src/desktop-wire.ts`).
///
/// fix/desktop-input-monitoring: a tap that macOS created but never enabled is a
/// missing Input Monitoring grant, so a refusal for a missing tap names it when the
/// grant is known to be absent (`inputMonitoring == false`).
func controlsMissingReason(_ facts: ControlFacts, inputMonitoring: Bool = true) -> String? {
    let hint = inputMonitoring ? "" : INPUT_MONITORING_HINT
    switch (facts.hotkey, facts.inputTap) {
    case (true, true):
        return nil
    case (false, true):
        return "kill switch unavailable (hotkey)"
    case (true, false):
        return "kill switch unavailable (event tap)" + hint
    default:
        return "kill switch unavailable (hotkey, event tap)" + hint
    }
}

let INPUT_MONITORING_HINT = ": grant Input Monitoring to tentacle-desktop (tentacle desktop setup)"

/// Is Input Monitoring granted to THIS process? (IOKit, macOS 10.15+.) Read only:
/// it never prompts (`requestGrants` in Setup.swift asks).
func inputMonitoringGranted() -> Bool {
    IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeGranted
}

/// What the probe reports for the controls: the LIVE read (`refreshFacts`), never
/// `start()`'s snapshot — a tap created without Input Monitoring is never enabled,
/// and `arm` refuses on that same read.
func probeControls(_ control: DesktopControl) -> ControlFacts {
    control.refreshFacts()
}

/// The stop reasons the TS side maps (`STOP_REASONS` in `desktop-leases.ts`).
enum StopReason {
    static let hotkey = "hotkey"
    static let menu = "menu"
    static let userInput = "user-input"
    // fix/desktop-background-windows D1: no `focus-lost` — a window that is not
    // in front is raised by the helper, never a stop.
    static let windowClosed = "window-closed"
    static let expired = "expired"
    /// d3b (O13): the OS took the event tap away, so no token can be trusted.
    static let controlsLost = "controls-lost"
    /// feat/desktop-live-view-manual: a newer person's view replaced this one
    /// (one view per helper, newest wins).
    static let superseded = "superseded"
    /// docs/fix/live-video-encoder.md: the screen was locked while a lease's picture
    /// was kept with the model stopped. (A person's own view only hides, and returns.)
    static let screenLocked = "screen-locked"
}

/// The trackpad gesture event types (NSEvent raw types, no CGEventType names):
/// a swipe or a pinch can switch apps without a key or a click, so since focus
/// is no longer a stop (fix/desktop-background-windows OD3) they are the
/// person's input too.
let GESTURE_EVENT_TYPES: [UInt64] = [
    UInt64(NSEvent.EventType.gesture.rawValue),
    UInt64(NSEvent.EventType.magnify.rawValue),
    UInt64(NSEvent.EventType.swipe.rawValue),
    UInt64(NSEvent.EventType.rotate.rawValue),
    UInt64(NSEvent.EventType.beginGesture.rawValue),
    UInt64(NSEvent.EventType.endGesture.rawValue),
    UInt64(NSEvent.EventType.smartMagnify.rawValue),
]

/// The pointer moving, with a button held or not: read only while a step acts.
let POINTER_MOVE_TYPES: [CGEventType] = [
    .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
]

/// PURE: what the session tap listens to — keys, button downs, the wheel, the
/// trackpad gestures and pointer moves. Any of these not marked as ours is the person.
func personEventMask() -> UInt64 {
    let interesting: [CGEventType] = [
        .keyDown, .keyUp, .flagsChanged,
        .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel,
    ] + POINTER_MOVE_TYPES
    var mask: UInt64 = 0
    for type in interesting { mask |= 1 << UInt64(type.rawValue) }
    for raw in GESTURE_EVENT_TYPES { mask |= 1 << raw }
    return mask
}

// MARK: - one armed token

/// A token TS armed: what it may touch, whose it is, and when it dies by itself.
struct ArmedToken: Equatable {
    var token: String
    /// Absent for `launch` / clipboard: such a token is not scoped to a window.
    var window: String?
    var app: String = ""
    var title: String = ""
    var session: String = ""
    /// `lease` (a window for up to 10 minutes), `once` (armed for one op) or
    /// `view` (feat/desktop-live-view-manual: a person watches one window from a
    /// paired phone — held ONLY in `DesktopControl.viewLatch`, which no acting op
    /// reads, so a view token can never act).
    var kind: String = "lease"
    /// On the monotonic clock (`ProcessInfo.systemUptime`), never wall time.
    var expiresAt: TimeInterval = 0
    /// When the latch armed it (same clock): the ring's denominator. Stamped by
    /// `ActionLatch.arm`, so a re-arm (an extend) starts a fresh span.
    var armedAt: TimeInterval = 0

    /// feat/desktop-whole-pc P1: the app a window-scoped token acts on (its host's
    /// pid, read at arm). `nil` for a window-less token — or one whose app could not
    /// be named, which the rule then reads as «in doubt».
    var ownerPid: pid_t? = nil

    /// A view that is a lease's picture kept after the person's input: it follows
    /// the lease's deadline when the lease is resumed or extended. It lives beside a
    /// view a person opened: neither ever replaces the other.
    var kept = false

    /// The same window, for the same session (a kept picture and its lease).
    func sameTarget(as other: ArmedToken) -> Bool {
        window == other.window && session == other.session
    }

    var isLease: Bool { kind == "lease" }
    var isView: Bool { kind == "view" }
}

/// How long a lease's picture is kept, counted from the person's LAST input (30 minutes,
/// owner 2026-12-19). `ViewLatchTests` pins it in literal seconds.
let KEPT_PICTURE_SECONDS: TimeInterval = 30 * 60

/// What one `arm` did. A refusal never stores anything.
enum ArmOutcome: Equatable {
    case armed(updated: Bool)
    case refused(code: String, message: String)
}

// MARK: - the latch

/// Which token may act right now — ONE session at a time, whoever asks. Across
/// processes the same rule holds through `IndicatorGroup`'s `armed` lock (a helper
/// holds it while its latch has a token or an arm is in flight), so the one armed
/// helper's own icon, menu and stop cover every live token.
final class ActionLatch: @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: [String: ArmedToken] = [:]
    private let clock: () -> TimeInterval
    /// Arms between «took `armed`» and «token stored or refused».
    private var inflight = 0
    /// Bumped by every stop (`clearAll`) and every removal of a token while an arm
    /// is in flight: an arm that began before a stop, or before a disarm of ITS
    /// token, must not store the token afterwards.
    private var seq = 0
    private var stopSeq = 0
    private var disarmSeq: [String: Int] = [:]
    /// Called (under the latch's lock; it must not block) when the latch becomes
    /// empty with no arm in flight: the group releases `armed` there.
    var onIdle: (() -> Void)?

    /// `clock` is injectable so the expiry rules are testable without waiting.
    init(clock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.clock = clock
    }

    /// The monotonic "now" every expiry comparison uses.
    var now: TimeInterval { clock() }

    /// Arm one token (O13: no live controls, no arm; one session at a time; a
    /// re-arm of a token this session already holds is only a new expiry).
    func arm(
        _ candidate: ArmedToken, controls: ControlFacts, inputMonitoring: Bool = true,
        since: Int? = nil
    ) -> ArmOutcome {
        lock.lock()
        defer { lock.unlock() }
        if let since, stopSeq > since || (disarmSeq[candidate.token] ?? 0) > since {
            return .refused(code: FailureCode.notArmed, message: "stopped while arming")
        }
        dropExpiredLocked()
        if let missing = controlsMissingReason(controls, inputMonitoring: inputMonitoring) {
            return .refused(code: FailureCode.notArmed, message: missing)
        }
        var candidate = candidate
        candidate.armedAt = clock()
        if let existing = tokens[candidate.token] {
            if existing.session != candidate.session {
                return .refused(code: FailureCode.busy, message: "armed for another session")
            }
            tokens[candidate.token] = candidate
            return .armed(updated: true)
        }
        if let owner = tokens.values.first, owner.session != candidate.session {
            return .refused(code: FailureCode.busy, message: "armed for another session")
        }
        tokens[candidate.token] = candidate
        return .armed(updated: false)
    }

    /// feat/desktop-live-view-manual: arm a person's VIEW token in the view latch.
    /// Only the kill switch (the hotkey) is required — a person's typing does not
    /// end a view, so the input tap is not. ONE view per helper: any other view
    /// token is removed and returned (newest wins, the caller says `superseded`). A
    /// KEPT picture is another kind: one per session, and neither kind replaces the
    /// other (a keystroke on the Mac must not end somebody's view).
    /// A re-arm of the same token is only a new expiry (an extend).
    func armView(
        _ candidate: ArmedToken, hotkey: Bool, since: Int? = nil
    ) -> (outcome: ArmOutcome, replaced: [ArmedToken]) {
        lock.lock()
        defer { lock.unlock() }
        if let since, stopSeq > since || (disarmSeq[candidate.token] ?? 0) > since {
            return (.refused(code: FailureCode.notArmed, message: "stopped while arming"), [])
        }
        dropExpiredLocked()
        guard candidate.isView, candidate.window != nil else {
            return (
                .refused(code: FailureCode.badRequest, message: "a view needs kind view and a window"), []
            )
        }
        guard hotkey else {
            return (.refused(code: FailureCode.notArmed, message: "kill switch unavailable (hotkey)"), [])
        }
        var candidate = candidate
        candidate.armedAt = clock()
        let updated = tokens[candidate.token] != nil
        let replaced = tokens.values
            .filter { $0.token != candidate.token && $0.kept == candidate.kept }
            .filter { !candidate.kept || $0.session == candidate.session }
            .sorted { $0.token < $1.token }
        for old in replaced { tokens.removeValue(forKey: old.token) }
        tokens[candidate.token] = candidate
        return (.armed(updated: updated), replaced)
    }

    /// An arm starts (before it takes the group's `armed` lock) / ends.
    @discardableResult
    func beginArm() -> Int {
        lock.lock()
        defer { lock.unlock() }
        inflight += 1
        return seq
    }

    /// Has a stop landed since `since` (an arm in flight gives up waiting)?
    func stoppedSince(_ since: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopSeq > since
    }

    func endArm() {
        lock.lock()
        defer { lock.unlock() }
        inflight -= 1
        if inflight == 0 { disarmSeq.removeAll() }
        idleCheckLocked()
    }

    private func idleCheckLocked() {
        if tokens.isEmpty && inflight == 0 { onIdle?() }
    }

    /// Drop one token (an unknown token is not an error: disarm is idempotent).
    func disarm(_ token: String) -> ArmedToken? {
        lock.lock()
        defer { lock.unlock() }
        if inflight > 0 {
            seq += 1
            disarmSeq[token] = seq
        }
        let removed = tokens.removeValue(forKey: token)
        if removed != nil { idleCheckLocked() }
        return removed
    }

    /// The token, when it is still alive. An expired one is dropped here and
    /// reads as `nil`, so nothing acts on a dead token.
    func lookup(_ token: String) -> ArmedToken? {
        lock.lock()
        defer { lock.unlock() }
        guard let held = tokens[token] else { return nil }
        guard held.expiresAt > clock() else {
            tokens.removeValue(forKey: token)
            idleCheckLocked()
            return nil
        }
        return held
    }

    /// Every live token, in token order (the indicator's view; stable for tests).
    func live() -> [ArmedToken] {
        lock.lock()
        defer { lock.unlock() }
        dropExpiredLocked()
        return tokens.values.sorted { $0.token < $1.token }
    }

    /// Is anything armed at all? The event tap asks before it does anything.
    var isArmed: Bool {
        lock.lock()
        defer { lock.unlock() }
        dropExpiredLocked()
        return !tokens.isEmpty
    }

    /// Remove every live token and report them: the person stopped it, or the
    /// controls are gone (O13). Empty when nothing was armed, so a repeated
    /// trigger emits nothing.
    func clearAll() -> [ArmedToken] {
        lock.lock()
        defer { lock.unlock() }
        seq += 1
        stopSeq = seq
        let cleared = tokens.values.sorted { $0.token < $1.token }
        tokens.removeAll()
        if !cleared.isEmpty { idleCheckLocked() }
        return cleared
    }

    /// The expiry backstop: remove and report the tokens whose deadline passed,
    /// so the caller can emit `stopped{expired}` (the TS side also expires, but
    /// the helper must never act on a token it considers dead).
    func collectExpired() -> [ArmedToken] {
        lock.lock()
        defer { lock.unlock() }
        let now = clock()
        let expired = tokens.values
            .filter { $0.expiresAt <= now }
            .sorted { $0.token < $1.token }
        for token in expired { tokens.removeValue(forKey: token.token) }
        if !expired.isEmpty { idleCheckLocked() }
        return expired
    }

    private func dropExpiredLocked() {
        let now = clock()
        var dropped = false
        for (token, held) in tokens where held.expiresAt <= now {
            tokens.removeValue(forKey: token)
            dropped = true
        }
        if dropped { idleCheckLocked() }
    }
}

// MARK: - the re-checks before anything is posted

/// `moved`: the frame the caller's coordinates came from is no longer the
/// window's. Two points of slack, the same tolerance the AX fallback uses.
func frameMoved(expect: CGRect?, actual: CGRect, tolerance: Double = 2) -> Bool {
    guard let expect else { return false }
    return abs(expect.origin.x - actual.origin.x) > tolerance
        || abs(expect.origin.y - actual.origin.y) > tolerance
        || abs(expect.size.width - actual.size.width) > tolerance
        || abs(expect.size.height - actual.size.height) > tolerance
}

/// `covered`: is the leased window the one that would receive a click at EVERY
/// point? `receiver` is the system's own answer, never a guess from frames: the
/// Dock and Notification Centre each own a see-through window as large as the
/// display. Fails closed: no answer, 0, or any other window (even one that is in
/// no on-screen list, like an open menu) means covered — unless `sheet` says that
/// receiver is a sheet of the leased window at that point.
func uncovered(
    _ points: [CGPoint],
    window: String,
    receiver: (CGPoint) -> Int?,
    sheet: (CGPoint, Int) -> Bool = { _, _ in false }
) -> Bool {
    points.allSatisfy { point in
        guard let number = receiver(point), number > 0 else { return false }
        return String(number) == window || sheet(point, number)
    }
}

/// What a refused mouse op is told. The wire sends this text as its detail, and the
/// tool looks for «scroll it into view» in it (`desktop-wire.ts`).
let NODE_OUT_OF_VIEW = "that node is out of view in its window: scroll it into view first"

/// What a node the hit test did not reach is told: out of view only when the
/// window itself is what is at that point (a row under the toolbar). A sheet or
/// another window there is not fixed by scrolling.
func unreachedNodeMessage(receiver: Int?, window: String) -> String {
    receiver.map(String.init) == window ? NODE_OUT_OF_VIEW : "another window covers that spot"
}

func coveredMessage(point: CGPoint, window: CGRect, aimsAtNode: Bool) -> String {
    aimsAtNode && !window.contains(point) ? NODE_OUT_OF_VIEW : "another window covers that spot"
}

/// A wire point (top-left of the primary display) in AppKit's space, whose
/// origin is the primary display's BOTTOM left (as in `displaysJSON`).
func appKitPoint(_ point: CGPoint, primaryHeight: CGFloat) -> CGPoint {
    CGPoint(x: point.x, y: primaryHeight - point.y)
}

/// The points one mouse op touches: where it lands — and, for a drag, where it
/// ends. BOTH are hit-tested: a drag that ends over a banner presses whatever
/// the banner's button is, so the end point is as much the model's to check.
func mouseReach(_ mouse: MouseAction) -> [CGPoint] {
    let start = CGPoint(x: mouse.x, y: mouse.y)
    guard mouse.action == "drag" else { return [start] }
    return [start, CGPoint(x: mouse.toX ?? mouse.x, y: mouse.toY ?? mouse.y)]
}

/// The two refusals that precede any posting into a window (D3).
struct InputRefusal: Equatable {
    var code: String
    var message: String
}

/// Secure Event Input first (it covers the whole keyboard, password field or
/// not), then a focused password field.
func inputRefusal(secureInput: Bool, passwordField: Bool) -> InputRefusal? {
    if secureInput {
        return InputRefusal(
            code: FailureCode.secureInput,
            message: "secure keyboard entry is on"
        )
    }
    if passwordField {
        return InputRefusal(
            code: FailureCode.passwordField,
            message: "the focused field is a password field"
        )
    }
    return nil
}

// MARK: - a person, or us?

/// The marker every event the helper posts carries (`eventSourceUserData`), so
/// the event tap can tell the model's typing from the person's.
let DESKTOP_EVENT_MARKER: Int64 = 0x5445_4E54

enum EventOrigin: String, Equatable {
    case human
    case marked
}

func eventOrigin(marker: Int64) -> EventOrigin {
    marker == DESKTOP_EVENT_MARKER ? .marked : .human
}

/// What one indicator menu item means, and what a click on it does.
enum MenuAction: Equatable {
    case stop
    case extend(token: String)
    /// feat/desktop-whole-pc P1: the pause's Resume and Stop (`pause` is its id).
    case resume(pause: String)
    case stopPause(pause: String)
}

enum MenuDecision: Equatable {
    /// A person's own click: do what the item says.
    case act
    /// The model reached the menu (a marked event): close it and stop, never act.
    case closeAndStop
}

/// A marked event in the menu never gets to press Stop or +10 min — it closes
/// the menu and stops instead (D3: the model cannot extend its own lease).
func menuDecision(_ action: MenuAction, origin: EventOrigin) -> MenuDecision {
    switch (action, origin) {
    case (_, .marked): return .closeAndStop
    case (_, .human): return .act
    }
}

// MARK: - the live controls

/// What macOS tells every program when the screen locks.
let SCREEN_IS_LOCKED = Notification.Name("com.apple.screenIsLocked")

/// The OS shell: one session event tap, one ⌃⌥⎋ hotkey and the indicator's
/// actions, all on the main thread (`NSApplication.run()` owns it), around the
/// lock-guarded latch every op reads.
///
/// Creating either control is allowed to fail: `facts` then reports it and the
/// TS side never offers the acting tools (O4) — and `arm` is refused besides (O13).
final class DesktopControl: @unchecked Sendable {
    let latch: ActionLatch
    /// feat/desktop-live-view-manual: the person's VIEW tokens (kind `view`), in
    /// a latch of their own. No acting op reads it (`actingToken` reads `latch`
    /// only), so a view token is `not_armed` for every op that can act. It takes
    /// no group `armed` lock: a view never makes the agent `busy`.
    let viewLatch: ActionLatch
    /// LV1c: the live streams, each bound to one lease token (docs/feat/live-lv1c.md).
    let streams: LiveStreams
    private let emitEvent: (DesktopEvent) -> Void
    private let tapIsLive: (CFMachPort?) -> Bool
    private let isScreenLocked: () -> Bool
    /// The Input Monitoring grant, read when an `arm` is refused (the reason names it).
    let inputMonitoring: () -> Bool
    /// feat/desktop-whole-pc D4: when a person last touched the keys or buttons.
    let humanInput = HumanInput()
    private let presenceNews = PresenceNews()
    private let lockCenter: NotificationCenter
    private let workspaceCenter: NotificationCenter
    private var workspaceObservers: [NSObjectProtocol] = []
    private var lockObserver: NSObjectProtocol?
    private let stoppedLock = NSLock()
    /// When the last stop happened (latch clock): the icon's 10 s strike.
    private var stoppedAt: TimeInterval?
    private let factsLock = NSLock()
    private var current = ControlFacts(hotkey: false, inputTap: false)
    private var hotKeyRef: EventHotKeyRef?
    /// ⌃⌥R, registered only while a pause is shown (feat/desktop-whole-pc P1).
    private var resumeHotKeyRef: EventHotKeyRef?
    /// The tap's memory around `touchVerdict`.
    let judge = TouchJudge()

    /// A step starts to act: the person's pointer moves are measured from where it is now.
    func beginActing() { judge.beginActing(pointer: CGEvent(source: nil)?.location) }
    private let frontPid: () -> pid_t?
    private let ownerAt: (CGPoint) -> WindowOwner?
    private var lastPointed: (point: CGPoint, at: TimeInterval, owner: WindowOwner?)?
    private let pauseLock = NSLock()
    /// The pause TS asked to show (`pause_show`), until it is cleared or runs out.
    private var shownPause: ShownPause?
    private var eventHandler: EventHandlerRef?
    private var tapPort: CFMachPort?
    private var tapSource: CFRunLoopSource?
    private var sweeper: Timer?
    weak var indicator: StatusIndicator?
    /// The cross-process rule (one armed helper, one icon). `nil` = no group:
    /// the pre-group behaviour, used by tests that do not exercise it.
    let group: IndicatorGroup?
    /// Shows the icon and says whether it is really there (an arm needs it).
    /// `nil` = ask the indicator, or nothing to wait for when there is none.
    private let iconConfirm: (() async -> Bool)?

    /// `tapIsLive` is the OS read of the session tap's state (it takes the port
    /// this helper created), injected so the tests can take the tap away without
    /// a TCC grant.
    init(
        latch: ActionLatch,
        group: IndicatorGroup? = nil,
        iconConfirm: (() async -> Bool)? = nil,
        emit: @escaping (DesktopEvent) -> Void,
        tapIsLive: @escaping (CFMachPort?) -> Bool = { port in
            guard let port else { return false }
            return CGEvent.tapIsEnabled(tap: port)
        },
        inputMonitoring: @escaping () -> Bool = inputMonitoringGranted,
        streamFactory: LiveStreamFactory = SidecarStreamFactory(),
        windowExists: @escaping (String) -> Bool = { windowFact($0) != nil },
        viewLatch: ActionLatch? = nil,
        isScreenLocked: @escaping () -> Bool = screenLocked,
        lockCenter: NotificationCenter = DistributedNotificationCenter.default(),
        workspaceCenter: NotificationCenter = NSWorkspace.shared.notificationCenter,
        frontPid: @escaping () -> pid_t? = {
            NSWorkspace.shared.frontmostApplication?.processIdentifier
        },
        ownerAt: @escaping (CGPoint) -> WindowOwner? = { point in
            MainActor.assumeIsolated { windowOwner(at: point) }
        }
    ) {
        self.latch = latch
        self.frontPid = frontPid
        self.ownerAt = ownerAt
        self.isScreenLocked = isScreenLocked
        self.lockCenter = lockCenter
        self.workspaceCenter = workspaceCenter
        // Same clock as the acting latch (tests inject one).
        let views = viewLatch ?? ActionLatch(clock: { [latch] in latch.now })
        self.viewLatch = views
        self.group = group
        self.iconConfirm = iconConfirm
        self.emitEvent = emit
        self.tapIsLive = tapIsLive
        self.inputMonitoring = inputMonitoring
        streams = LiveStreams(
            latch: latch, factory: streamFactory, emit: emit, windowExists: windowExists,
            viewLatch: views
        )
        streams.onChange = { [weak self] in self?.refresh() }
        if let group {
            latch.onIdle = { [weak group] in group?.releaseArmed() }
        }
        // A lock between two actions is seen by no op: the OS says so itself.
        lockObserver = lockCenter.addObserver(
            forName: SCREEN_IS_LOCKED, object: nil, queue: .main
        ) { [weak self] _ in self?.endConsents(reason: FailureCode.locked) }
        // Another user's session in front, or back; and a sleep, which no timer counts.
        workspaceObservers = [
            NSWorkspace.sessionDidResignActiveNotification,
            NSWorkspace.sessionDidBecomeActiveNotification,
            NSWorkspace.didWakeNotification,
        ].map { name in
            workspaceCenter.addObserver(forName: name, object: nil, queue: .main) {
                [weak self] _ in self?.presenceChanged()
            }
        }
    }

    deinit {
        if let lockObserver { lockCenter.removeObserver(lockObserver) }
        for observer in workspaceObservers { workspaceCenter.removeObserver(observer) }
    }

    /// What the probe reports. Thread-safe: the reader thread answers `probe`.
    var facts: ControlFacts {
        factsLock.lock()
        defer { factsLock.unlock() }
        return current
    }

    /// Record the controls as they are now — the ONE writer of `current`.
    func note(_ facts: ControlFacts) {
        factsLock.lock()
        current = facts
        factsLock.unlock()
    }

    /// The controls as they are RIGHT NOW (O13): `start()`'s answer is a
    /// snapshot, and the OS can take the event tap away (a timeout, another app)
    /// or refuse to give it back at any moment. Keeps the answer, so `facts`
    /// reports what `arm` decided on.
    @discardableResult
    func refreshFacts() -> ControlFacts {
        factsLock.lock()
        let hotkey = current.hotkey
        factsLock.unlock()
        let next = ControlFacts(hotkey: hotkey, inputTap: tapIsLive(tapPort))
        note(next)
        return next
    }

    /// Create the controls and the expiry backstop. MAIN THREAD ONLY, before
    /// `NSApplication.shared.run()`.
    func start() {
        // No seed from the OS's idle time (`hidSystemState`): it may count any
        // process's synthetic events. Until the tap sees a person, nobody is here.
        let hotkey = installHotKey()
        let tap = installEventTap()
        // Without Input Monitoring macOS creates the tap and never enables it: it
        // counts only when the OS says it is live.
        note(ControlFacts(hotkey: hotkey, inputTap: tap && tapIsLive(tapPort)))
        // `.common` so the clock keeps ticking while a menu is open.
        let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
            self?.tick()
        }
        RunLoop.main.add(timer, forMode: .common)
        sweeper = timer
        refresh()
    }

    // MARK: events out

    /// Tell TS one token is gone (or that a person asked for +10 minutes).
    func emit(_ event: DesktopEvent) {
        emitEvent(event)
    }

    /// The `disarm` op (idempotent: an unknown token is not an error). The
    /// lease's live stream ends with it (LV1c prompt path; `stillLeased` is the
    /// guarantee).
    func disarm(_ token: String) {
        _ = latch.disarm(token)
        _ = viewLatch.disarm(token)
        streams.stop(token: token, reason: StreamEventReason.leaseEnded)
        refresh()
    }

    /// feat/desktop-live-view-manual: arm a person's view (kind `view`) in the
    /// view latch — hotkey required (the kill switch must stop it), no input tap,
    /// no group lock. A replaced view's stream stops and it reads `superseded`.
    /// The icon must be on the bar first (as for a lease, `armOutcome`): nobody
    /// watches a Mac that cannot show it. A stop during that wait wins (`since`).
    func armView(_ candidate: ArmedToken) async -> ArmOutcome {
        let since = viewLatch.beginArm()
        defer { viewLatch.endArm() }
        guard await confirmIcon() else {
            return .refused(code: FailureCode.notArmed, message: "the indicator could not be shown")
        }
        let facts = refreshFacts()
        let (outcome, replaced) = viewLatch.armView(candidate, hotkey: facts.hotkey, since: since)
        for old in replaced {
            streams.stop(token: old.token, reason: StreamEventReason.leaseEnded)
            emitEvent(
                DesktopEvent(event: DesktopEvent.stopped, token: old.token, reason: StopReason.superseded)
            )
        }
        refresh()
        return outcome
    }

    /// Stop EVERYTHING armed, for one reason, and say so for each token. The
    /// person's views end too (the kill switch, the menu, the controls lost),
    /// except on a person's own input (`views: false`): typing on the Mac stops
    /// the agent, never the person watching.
    func stopAll(reason: String, views: Bool = true, input: String? = nil) {
        // Owner 2026-12-18: a person's input stops the MODEL, never the picture. The
        // lease's stream goes on under a view of its own; no acting op reads the view
        // latch. Held BEFORE the acting latch empties: the pipeline asks before every
        // frame, and one asked in between would end the stream.
        var kept: Set<String> = []
        if reason == StopReason.userInput {
            for token in latch.live() where keepPicture(of: token) { kept.insert(token.token) }
        }
        var stopped = latch.clearAll()
        if views { stopped += viewLatch.clearAll() }
        // Disarmed between the two steps: TS ended it, so its picture ends too.
        for token in kept.subtracting(stopped.map(\.token)) {
            _ = viewLatch.disarm(token)
            streams.stop(token: token, reason: StreamEventReason.leaseEnded)
        }
        for token in stopped {
            let news = DesktopEvent(
                event: DesktopEvent.stopped, token: token.token, reason: reason, input: input
            )
            if kept.contains(token.token) {
                emitEvent(news)
                continue
            }
            // The prompt path (LV1c): the pipeline's per-frame check is the guarantee.
            streams.stop(token: token.token, reason: StreamEventReason.leaseEnded)
            emitEvent(news)
        }
        if !stopped.isEmpty {
            noteStopped()
            closeMenuOnMain()
            refresh()
        }
    }

    /// A lease's live stream outlives the lease's CONTROL: re-held as a view token for
    /// 30 minutes from this input. `false` = this token holds no picture to keep (no
    /// stream of its own, no kill switch): stop it as before.
    private func keepPicture(of token: ArmedToken) -> Bool {
        guard token.isLease else { return false }
        let since = viewLatch.beginArm()
        defer { viewLatch.endArm() }
        let hotkey = refreshFacts().hotkey
        let expiresAt = latch.now + KEPT_PICTURE_SECONDS
        guard streams.isStreaming(token: token.token) else {
            // A resumed lease: its picture still runs under the hold of an earlier
            // input. This input counts its own 30 minutes.
            for held in viewLatch.live() where held.kept && held.sameTarget(as: token) {
                var next = held
                next.expiresAt = expiresAt
                _ = viewLatch.armView(next, hotkey: hotkey, since: since)
            }
            return false
        }
        var view = token
        view.kind = "view"
        view.kept = true
        view.expiresAt = expiresAt
        let (outcome, replaced) = viewLatch.armView(view, hotkey: hotkey, since: since)
        for old in replaced { endHeld(old, reason: StopReason.superseded) }
        if case .armed = outcome { return true }
        return false
    }

    /// A view token already out of the latch: its stream stops and TS hears why.
    private func endHeld(_ token: ArmedToken, reason: String) {
        streams.stop(token: token.token, reason: StreamEventReason.leaseEnded)
        emitEvent(DesktopEvent(event: DesktopEvent.stopped, token: token.token, reason: reason))
    }

    /// A lease was armed (resumed, extended): a picture kept for the same window and
    /// session takes its new deadline, so the phone does not go dark while the model works.
    func followKeptPicture(_ lease: ArmedToken) {
        guard lease.isLease else { return }
        // A disarm or a stop from here on wins over the re-arm below.
        let since = viewLatch.beginArm()
        defer { viewLatch.endArm() }
        for held in viewLatch.live()
        where held.kept && held.sameTarget(as: lease) && held.expiresAt < lease.expiresAt {
            var next = held
            next.expiresAt = lease.expiresAt
            _ = viewLatch.armView(next, hotkey: true, since: since)
        }
    }

    /// Owner 2026-12-19: a locked screen ENDS a picture kept with the model stopped. One
    /// whose lease is live again is that lease's, and a person's own view is theirs:
    /// both only hide while locked, as before (docs/feat/desktop-live-view-phone.md 5C).
    private func endKeptPicturesIfLocked() {
        let kept = viewLatch.live().filter(\.kept)
        guard !kept.isEmpty, isScreenLocked() else { return }
        let leases = latch.live().filter(\.isLease)
        for held in kept where !leases.contains(where: { held.sameTarget(as: $0) }) {
            guard let ended = viewLatch.disarm(held.token) else { continue }
            endHeld(ended, reason: StopReason.screenLocked)
        }
    }

    /// The 10 s «stopped» strike starts now (any stop: kill switch, input, menu,
    /// expiry, controls lost).
    private func noteStopped() {
        stoppedLock.lock()
        stoppedAt = latch.now
        stoppedLock.unlock()
    }

    /// Repaint the indicator from the latch's live tokens.
    func refresh() {
        let tokens = latch.live()
        let views = viewLatch.live()
        let now = latch.now
        var view = statusView(tokens, views: views, now: now)
        view.liveView = streams.isActive
        let pause = livePause()
        view.paused = pause.map { pausedRow($0, now: now) }
        // A held view ALWAYS shows the icon (the person must see who watches), and so
        // does a pause: its Resume lives in the menu.
        group?.setViewing(!views.isEmpty || pause != nil)
        // A live token ends the strike: a new arm clears it.
        stoppedLock.lock()
        if !tokens.isEmpty || !views.isEmpty { stoppedAt = nil }
        let stamp = stoppedAt
        stoppedLock.unlock()
        // An op answers from its own detached Task; the item is AppKit's.
        let paint = { [weak self] in
            // One icon for every tentacle process: show only if the rule says so.
            if let group = self?.group, !group.evaluate() {
                self?.indicator?.hide()
                return
            }
            self?.indicator?.show()
            // Read per render: Reduce motion can be toggled live.
            let frame = iconFrame(
                tokens,
                now: now,
                stoppedAt: stamp,
                reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
            )
            self?.indicator?.render(view, frame: frame)
        }
        if Thread.isMainThread {
            paint()
        } else {
            DispatchQueue.main.async(execute: paint)
        }
    }

    /// Show the icon and wait (at most 1 s) until it is really on the bar.
    func confirmIcon() async -> Bool {
        if let iconConfirm { return await iconConfirm() }
        guard indicator != nil else { return true }
        for _ in 0..<20 {
            let shown = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
                DispatchQueue.main.async { [weak self] in
                    self?.indicator?.show()
                    done.resume(returning: self?.indicator?.isShown ?? false)
                }
            }
            if shown { return true }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        return false
    }

    /// A marked click in the menu (or a stop) closes it, on main like the item.
    private func closeMenuOnMain() {
        if Thread.isMainThread {
            indicator?.closeMenu()
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.indicator?.closeMenu()
            }
        }
    }

    // MARK: a person's acts

    /// A click on one of the indicator's items. `currentEvent` is what AppKit
    /// saw: a marked one means the model got here, not the person.
    func menuActed(_ action: MenuAction, currentEvent: NSEvent?) {
        let marker = currentEvent?.cgEvent?.getIntegerValueField(.eventSourceUserData) ?? 0
        switch menuDecision(action, origin: eventOrigin(marker: marker)) {
        case .closeAndStop:
            closeMenuOnMain()
            // A modelled click in the menu never resumes a pause: it stops it.
            menuStop()
        case .act:
            switch action {
            case .stop:
                menuStop()
            case let .extend(token):
                // The helper never extends by itself: TS re-arms with a new
                // expiry when it sees this.
                guard latch.lookup(token) != nil else { return }
                emitEvent(DesktopEvent(event: DesktopEvent.extend, token: token, reason: nil))
            case let .resume(pause):
                guard livePause()?.id == pause else { return }
                answerPause("resume")
            case .stopPause:
                // Also when its pause is over meanwhile: a Stop pressed is a Stop.
                menuStop()
            }
        }
    }

    /// The menu's Stop closes everything, as ⌃⌥⎋: it is always there, so also between two
    /// steps, when nothing is armed and only `*` can say it.
    private func menuStop() {
        stopAll(reason: StopReason.menu)
        answerPause("stop")
        endConsents(reason: StopReason.menu)
    }

    // MARK: the periodic backstop

    func tick() {
        // The `armed` file under me was replaced or deleted: the lock no longer
        // means anything, so every token ends.
        if group?.armedReplaced() == true { stopAll(reason: StopReason.controlsLost) }
        let expired = latch.collectExpired() + viewLatch.collectExpired()
        if !expired.isEmpty { noteStopped() }
        for token in expired {
            streams.stop(token: token.token, reason: StreamEventReason.leaseEnded)
            emitEvent(
                DesktopEvent(event: DesktopEvent.stopped, token: token.token, reason: StopReason.expired)
            )
        }
        endKeptPicturesIfLocked()
        refresh()
    }

    // MARK: the session event tap

    private func installEventTap() -> Bool {
        let mask = personEventMask()
        guard
            let port = CGEvent.tapCreate(
                tap: .cgSessionEventTap,
                place: .headInsertEventTap,
                options: .listenOnly,
                eventsOfInterest: CGEventMask(mask),
                callback: { _, type, event, info in
                    guard let info else { return Unmanaged.passUnretained(event) }
                    Unmanaged<DesktopControl>.fromOpaque(info)
                        .takeUnretainedValue()
                        .tapFired(type: type, event: event)
                    return Unmanaged.passUnretained(event)
                },
                userInfo: Unmanaged.passUnretained(self).toOpaque()
            ),
            let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
        else { return false }
        // The main run loop: AppKit and the indicator live there too, so nothing
        // races them.
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: port, enable: true)
        tapPort = port
        tapSource = source
        return true
    }

    /// One event the tap saw. Called on the main thread.
    func tapFired(type: CGEventType, event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            // O13: with the tap gone no token can be trusted, so clear them all
            // BEFORE re-enabling it — a respawned or recovered helper holds nothing.
            // O2: the person's views end too — the kill switch may be dead (fail closed).
            let cleared = latch.clearAll() + viewLatch.clearAll()
            if !cleared.isEmpty { noteStopped() }
            judge.forgetPresses()
            // A paused session holds no token, and a lost tap is a real end for it too.
            if livePause() != nil { endConsents(reason: StopReason.controlsLost) }
            for token in cleared {
                streams.stop(token: token.token, reason: StreamEventReason.leaseEnded)
                emitEvent(
                    DesktopEvent(
                        event: DesktopEvent.stopped,
                        token: token.token,
                        reason: StopReason.controlsLost
                    )
                )
            }
            if let tapPort {
                CGEvent.tapEnable(tap: tapPort, enable: true)
                // The re-enable can be refused (the OS keeps it off): record the
                // answer, so the next `arm` is refused instead of trusted.
                refreshFacts()
            }
            presenceChanged()
            refresh()
            return
        }
        // The model's own events are marked: they are not "the person".
        let ours = eventOrigin(marker: event.getIntegerValueField(.eventSourceUserData)) != .human
        let moved = POINTER_MOVE_TYPES.contains(type)
        // A hundred a second while a hand is on the mouse: between steps none is read.
        if moved, !judge.isActing { return }
        // A move says nothing about someone being here: a keep-awake tool sends them too.
        if !ours, !moved {
            // feat/desktop-whole-pc D4: only THAT someone is here, never what they did.
            humanInput.note()
            if presenceNews.personIsHere() { emitPresence() }
        }
        let keyEvent = type == .keyDown || type == .keyUp || type == .flagsChanged
        let keyCode = keyEvent ? event.getIntegerValueField(.keyboardEventKeycode) : -1
        let flags = event.flags
        if !ours, isResumeChord(type: type, keyCode: keyCode, flags: flags) {
            judge.noteResumeChord(now: latch.now)
        }
        // Our drag starts with a button down, not a move: any of our mouse events says
        // where the pointer is.
        let travel = moved || (ours && !keyEvent)
            ? judge.pointerAt(event.location, ours: ours, now: latch.now) : nil
        // feat/desktop-whole-pc P1: the ONE place the rule is applied.
        let armed = latch.isArmed
        let verdict = judge.verdict(
            ours: ours,
            killChord: isKillChord(type: type, keyCode: keyCode, flags: flags),
            armed: armed,
            kind: moved ? travel ?? .nudge : touchKind(
                type: type, keyCode: keyCode, flags: flags,
                autorepeat: keyEvent && event.getIntegerValueField(.keyboardEventAutorepeat) != 0
            ),
            key: keyEvent ? keyCode : nil,
            app: armed && !moved
                ? touchedNow(type: type, event: event, keyEvent: keyEvent) : .other,
            now: latch.now
        )
        switch verdict {
        case .ignore:
            return
        case .end:
            // The kill chord is never a pause: the Carbon hotkey ends the consents too.
            stopAll(reason: StopReason.hotkey)
        case .pause:
            // Only the ACTING latch: a person's own input never ends a view.
            stopAll(reason: StopReason.userInput, views: false, input: inputWord(type: type))
        }
    }

    /// The app this touch goes to, against the apps the live tokens act on. MAIN THREAD
    /// (the tap's source is on the main run loop).
    private func touchedNow(type: CGEventType, event: CGEvent, keyEvent: Bool) -> TouchedApp {
        let controlled = latch.live().filter { $0.window != nil }.map(\.ownerPid)
        // A launch or the clipboard controls no app, so nothing needs reading.
        if controlled.isEmpty { return .other }
        let front = frontPid()
        if keyEvent { return touchedApp(front, controlled: controlled) }
        // A scroll comes a hundred times a second: the window under it is read at most
        // ten times, while the pointer stays where it is.
        let point = event.location
        let now = latch.now
        if type == .scrollWheel, let last = lastPointed, last.point == point, now - last.at < 0.1 {
            return pointedApp(last.owner, own: getpid(), front: front, controlled: controlled)
        }
        let owner = ownerAt(point)
        lastPointed = (point, now, owner)
        return pointedApp(owner, own: getpid(), front: front, controlled: controlled)
    }

    // MARK: the person's pause (feat/desktop-whole-pc P1)

    /// `pause_show`: TS paused; the menu offers Resume and Stop, ⌃⌥R resumes, and the
    /// icon stays on the bar until it is cleared or its time runs out.
    func showPause(_ pause: ShownPause) {
        pauseLock.lock()
        shownPause = pause
        pauseLock.unlock()
        onMain { [weak self] in self?.registerResumeHotKey() }
        refresh()
    }

    /// `pause_clear` (idempotent; another pause's id changes nothing).
    func clearPause(_ id: String) {
        pauseLock.lock()
        let cleared = shownPause?.id == id
        if cleared { shownPause = nil }
        pauseLock.unlock()
        guard cleared else { return }
        onMain { [weak self] in self?.unregisterResumeHotKey() }
        refresh()
    }

    /// The pause still shown (one past its time is gone).
    func livePause() -> ShownPause? {
        pauseLock.lock()
        defer { pauseLock.unlock() }
        if let pause = shownPause, pause.until <= latch.now {
            shownPause = nil
            // ⌃⌥R is everyone's again (`tick` reads this every second).
            onMain { [weak self] in self?.unregisterResumeHotKey() }
        }
        return shownPause
    }

    /// A person answered the pause on this Mac: TS decides (`pause_answer`).
    private func answerPause(_ answer: String) {
        guard let pause = livePause() else { return }
        clearPause(pause.id)
        emitEvent(DesktopEvent(event: DesktopEvent.pauseAnswer, token: pause.id, reason: answer))
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    private func registerResumeHotKey() {
        guard resumeHotKeyRef == nil, eventHandler != nil else { return }
        let identifier = EventHotKeyID(signature: OSType(0x5445_4E54), id: RESUME_HOTKEY_ID)
        let registered = RegisterEventHotKey(
            UInt32(kVK_ANSI_R), UInt32(controlKey | optionKey), identifier,
            GetApplicationEventTarget(), 0, &resumeHotKeyRef
        )
        if registered != noErr { resumeHotKeyRef = nil }
    }

    private func unregisterResumeHotKey() {
        guard let ref = resumeHotKeyRef else { return }
        UnregisterEventHotKey(ref)
        resumeHotKeyRef = nil
    }

    /// ⌃⌥R: it resumes only when the tap saw a PERSON press it (a posted one is
    /// marked, and a helper that saw nothing resumes nothing: fail closed).
    func resumeKeysPressed() {
        // The tap may see the key after the hotkey fires: look once it had its turn.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            guard let self, self.judge.takeResumeChord(now: self.latch.now) else { return }
            self.answerPause("resume")
        }
    }

    // MARK: the kill switch

    private func installHotKey() -> Bool {
        var spec = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let installed = InstallEventHandler(
            GetApplicationEventTarget(),
            { _, event, info in
                guard let info else { return noErr }
                let control = Unmanaged<DesktopControl>.fromOpaque(info).takeUnretainedValue()
                var pressed = EventHotKeyID()
                let read = GetEventParameter(
                    event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                    nil, MemoryLayout<EventHotKeyID>.size, nil, &pressed
                )
                // Only ⌃⌥R is told apart: anything else is the kill switch (fail closed).
                if read == noErr, pressed.id == RESUME_HOTKEY_ID {
                    control.resumeKeysPressed()
                } else {
                    control.hotKeyPressed()
                }
                return noErr
            },
            1,
            &spec,
            Unmanaged.passUnretained(self).toOpaque(),
            &eventHandler
        )
        return installed == noErr && registerKillKeys()
    }

    /// ⌃⌥⎋: the one chord TS refuses to post, and no TCC grant is needed. It is registered
    /// SHARED, never exclusive: with several tentacles open macOS tells every helper, armed
    /// or not, and all of them stop. `register` is Carbon's; a test passes its own.
    func registerKillKeys(_ register: HotKeyRegister = RegisterEventHotKey) -> Bool {
        let identifier = EventHotKeyID(signature: OSType(0x5445_4E54), id: 1)
        let registered = register(
            UInt32(kVK_Escape),
            UInt32(controlKey | optionKey),
            identifier,
            GetApplicationEventTarget(),
            OptionBits(kEventHotKeyNoOptions),
            &hotKeyRef
        )
        return registered == noErr
    }

    func hotKeyPressed() {
        stopAll(reason: StopReason.hotkey)
        endConsents(reason: StopReason.hotkey)
    }

    /// The `presence` op: facts only, and no TCC grant needed; a dead tap knows no
    /// one's input.
    func presence(session: () -> SessionFacts) -> [String: Any] {
        presenceNews.willAnswer()
        let idle = refreshFacts().inputTap ? humanInput.idle() : nil
        let session = session()
        presenceNews.answered(onConsole: session.onConsole, idle: idle)
        return presenceResult(session: session, idle: idle)
    }

    private func presenceChanged() {
        if presenceNews.wanted { emitPresence() }
    }

    private func emitPresence() {
        emitEvent(
            DesktopEvent(event: DesktopEvent.presence, token: DesktopEvent.everything, reason: nil)
        )
    }

    /// feat/desktop-whole-pc D5: the kill switch, the menu's Stop and a locked screen
    /// speak also with nothing armed. TS ends what each of them ends: everything, or at
    /// a lock the whole-computer consent alone. `*` is no token.
    func endConsents(reason: String) {
        emitEvent(
            DesktopEvent(
                event: DesktopEvent.stopped, token: DesktopEvent.everything, reason: reason
            )
        )
    }
}

// MARK: - arm's O13 gate

/// `arm`'s O13 gate: the latch's answer against the controls as they are NOW
/// (`refreshFacts`), never `start()`'s snapshot — a tap the OS revoked, or would
/// not give back, refuses the arm instead of promising "any input of yours stops
/// it" with the kill switch dead.
///
/// With a group the order is: take `armed` (a refusal is `busy`, a lock error
/// `not_armed`), show the icon and wait for it, then the latch. Any failure
/// undoes the earlier steps (the latch releases `armed` once it is empty and no
/// arm is in flight). The wait never holds the latch's lock.
func armOutcome(_ candidate: ArmedToken, control: DesktopControl) async -> ArmOutcome {
    guard let group = control.group else {
        let facts = control.refreshFacts()
        return control.latch.arm(
            candidate, controls: facts,
            inputMonitoring: facts.inputTap || control.inputMonitoring())
    }
    let since = control.latch.beginArm()
    defer { control.latch.endArm() }
    let facts = control.refreshFacts()
    if let missing = controlsMissingReason(
        facts, inputMonitoring: facts.inputTap || control.inputMonitoring())
    {
        return .refused(code: FailureCode.notArmed, message: missing)
    }
    do {
        if try await group.takeArmed(cancelled: { control.latch.stoppedSince(since) }) == .busy {
            return .refused(
                code: FailureCode.busy,
                message: "another tentacle process is controlling the desktop"
            )
        }
    } catch {
        return .refused(code: FailureCode.notArmed, message: "the desktop lock is unavailable")
    }
    guard await control.confirmIcon() else {
        return .refused(code: FailureCode.notArmed, message: "the indicator could not be shown")
    }
    let last = control.refreshFacts()
    return control.latch.arm(
        candidate, controls: last, inputMonitoring: last.inputTap || control.inputMonitoring(),
        since: since)
}

// MARK: - reading one event (pure)

/// The trackpad gestures that move between apps and Spaces (raw NSEvent types).
let NAVIGATION_GESTURE_TYPES: Set<UInt64> = [
    UInt64(NSEvent.EventType.swipe.rawValue),
    UInt64(NSEvent.EventType.gesture.rawValue),
    UInt64(NSEvent.EventType.beginGesture.rawValue),
    UInt64(NSEvent.EventType.endGesture.rawValue),
]

/// The device flag each modifier key sets while it is down (left and right).
let MODIFIER_KEY_FLAGS: [Int64: CGEventFlags] = [
    56: .maskShift, 60: .maskShift,
    59: .maskControl, 62: .maskControl,
    58: .maskAlternate, 61: .maskAlternate,
    55: .maskCommand, 54: .maskCommand,
    57: .maskAlphaShift,
    63: .maskSecondaryFn,
]

/// Carbon's `RegisterEventHotKey`: key, modifiers, id, target, options, the reference.
typealias HotKeyRegister = (
    UInt32, UInt32, EventHotKeyID, EventTargetRef?, OptionBits,
    UnsafeMutablePointer<EventHotKeyRef?>
) -> OSStatus

/// Escape's virtual key code.
let ESCAPE_KEY_CODE: Int64 = 53

/// ⌘Tab, ⌃ with an arrow, and the Mission Control key: the keys that only move
/// between apps and Spaces. (TS refuses to post any of them for the model.)
func isNavigationChord(keyCode: Int64, flags: CGEventFlags) -> Bool {
    switch keyCode {
    case 48: return flags.contains(.maskCommand)
    case 123, 124, 125, 126: return flags.contains(.maskControl)
    case 160: return true
    default: return false
    }
}

/// One tap event's kind. `flagsChanged` is a modifier going down when its flag is now
/// set; an unknown modifier key reads as a press (in doubt: a touch).
func touchKind(
    type: CGEventType, keyCode: Int64, flags: CGEventFlags, autorepeat: Bool = false
) -> TouchKind {
    switch type {
    case .keyDown:
        if autorepeat { return .repeated }
        return isNavigationChord(keyCode: keyCode, flags: flags) ? .navigation : .press
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
        return .press
    case .keyUp:
        return .release
    case .flagsChanged:
        guard let flag = MODIFIER_KEY_FLAGS[keyCode] else { return .press }
        return flags.contains(flag) ? .navigation : .release
    case .scrollWheel:
        return .scroll
    default:
        return NAVIGATION_GESTURE_TYPES.contains(UInt64(type.rawValue)) ? .navigation : .press
    }
}

/// ⌃⌥⎋ pressed, with no ⌘ or ⇧ (the Carbon hotkey's exact chord).
func isKillChord(type: CGEventType, keyCode: Int64, flags: CGEventFlags) -> Bool {
    guard type == .keyDown, keyCode == ESCAPE_KEY_CODE else { return false }
    return flags.contains(.maskControl) && flags.contains(.maskAlternate)
        && !flags.contains(.maskCommand) && !flags.contains(.maskShift)
}

/// The `input` word of a `stopped{user-input}` event (the TS `DesktopInputKind`).
func inputWord(type: CGEventType) -> String {
    switch type {
    case .keyDown, .keyUp, .flagsChanged:
        return "key"
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
        return "click"
    case .scrollWheel:
        return "scroll"
    case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
        return "pointer"
    default:
        return "gesture"
    }
}

/// ⌃⌥R pressed, with no ⌘ or ⇧.
func isResumeChord(type: CGEventType, keyCode: Int64, flags: CGEventFlags) -> Bool {
    guard type == .keyDown, keyCode == RESUME_KEY_CODE else { return false }
    return flags.contains(.maskControl) && flags.contains(.maskAlternate)
        && !flags.contains(.maskCommand) && !flags.contains(.maskShift)
}
