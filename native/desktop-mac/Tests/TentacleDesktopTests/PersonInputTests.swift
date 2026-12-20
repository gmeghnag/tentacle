import AppKit
import Carbon.HIToolbox
import CoreGraphics
import XCTest
@testable import tentacle_desktop

/// feat/desktop-whole-pc P1 (the owner, 2026-12-19): WHEN a person's input takes the
/// computer back. The whole table of `touchVerdict`, the event reading around it,
/// and the one place that applies it (`tapFired`).
final class PersonInputTests: XCTestCase {
    private let kinds: [TouchKind] = [
        .press, .release, .repeated, .scroll, .navigation, .move, .nudge,
    ]
    private let apps: [TouchedApp] = [.controlled, .other, .unknown]
    private let counted: [Bool?] = [true, false, nil]

    /// Every combination of the facts (2·2·2·7·3·2·3·2 = 2016).
    private func everyFact() -> [TouchFacts] {
        var all: [TouchFacts] = []
        for ours in [false, true] {
            for kill in [false, true] {
                for armed in [false, true] {
                    for kind in kinds {
                        for pressCounted in counted {
                            for acting in [false, true] {
                                for app in apps {
                                    for asking in [false, true] {
                                        all.append(
                                            TouchFacts(
                                                ours: ours, killChord: kill, armed: armed,
                                                kind: kind, pressCounted: pressCounted,
                                                acting: acting, app: app, asking: asking))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        return all
    }

    private func facts(
        kind: TouchKind = .press, pressCounted: Bool? = nil, acting: Bool = false,
        app: TouchedApp = .other, asking: Bool = false
    ) -> TouchFacts {
        TouchFacts(
            ours: false, killChord: false, armed: true, kind: kind, pressCounted: pressCounted,
            acting: acting, app: app, asking: asking)
    }

    // The owner's sentences, one row each.
    func testTheOwnersWords() {
        // «it pauses if you touch the keyboard or trackpad while tentacle is typing or clicking»
        for kind in [TouchKind.press, .scroll, .navigation, .move] {
            for app in apps {
                XCTAssertEqual(touchVerdict(facts(kind: kind, acting: true, app: app)), .pause)
            }
        }
        // «or if you use the app it is controlling»
        XCTAssertEqual(touchVerdict(facts(app: .controlled)), .pause)
        XCTAssertEqual(touchVerdict(facts(kind: .scroll, app: .controlled)), .pause)
        // «it does not stop if you answer one of its questions»
        XCTAssertEqual(touchVerdict(facts(app: .controlled, asking: true)), .ignore)
        XCTAssertEqual(touchVerdict(facts(app: .other, asking: true)), .ignore)
        // «go back to Terminal, or work in another app between one step and the next»
        XCTAssertEqual(touchVerdict(facts(app: .other)), .ignore)
        XCTAssertEqual(touchVerdict(facts(kind: .navigation, app: .controlled)), .ignore)
        // Moving the pointer between steps uses nothing, whatever it passes over.
        XCTAssertEqual(touchVerdict(facts(kind: .move, app: .controlled)), .ignore)
        // «ctrl+option+esc always closes everything» — armed or not, acting or not.
        var kill = facts()
        kill.killChord = true
        for armed in [false, true] {
            kill.armed = armed
            XCTAssertEqual(touchVerdict(kill), .end)
        }
        // «when something cannot be known, the input counts as the person's»
        XCTAssertEqual(touchVerdict(facts(app: .unknown)), .pause)
        XCTAssertEqual(touchVerdict(facts(kind: .release, pressCounted: nil, app: .unknown)), .pause)
    }

    // The neighbours: the second key of a question answered with keys, a key held
    // across the arm, a release that never comes.
    func testAReleaseGoesWithItsPress() {
        for app in apps {
            for acting in [false, true] {
                // Its press did not count (it answered a question, or came before the arm).
                XCTAssertEqual(
                    touchVerdict(facts(kind: .release, pressCounted: false, acting: acting, app: app)),
                    .ignore, "\(app) acting=\(acting)")
            }
        }
        // A press never seen: judged as a press would be.
        XCTAssertEqual(touchVerdict(facts(kind: .release, pressCounted: nil, acting: true)), .pause)
        XCTAssertEqual(touchVerdict(facts(kind: .release, pressCounted: nil)), .ignore)
    }

    // A key still held when a step starts typing writes into what it types. Mutation:
    // a repeat follows its press while acting too → red.
    func testARepeatOfAHeldKeyCountsWhileAStepActs() {
        for app in apps {
            XCTAssertEqual(
                touchVerdict(facts(kind: .repeated, pressCounted: false, acting: true, app: app)), .pause)
            XCTAssertEqual(
                touchVerdict(facts(kind: .repeated, pressCounted: false, app: app)), .ignore)
        }
        XCTAssertEqual(
            touchVerdict(facts(kind: .repeated, pressCounted: true, app: .controlled)), .pause)
    }

    // Exhaustive invariants over all 2016 rows. Point 4 of the owner's brief: neither
    // the helper's own input nor a question the model raised can hide a real input
    // that lands while a step acts. Mutations: read `asking` before `acting` → the
    // third assertion goes red; let a marked event through → the first.
    func testTheWholeTable() {
        let all = everyFact()
        XCTAssertEqual(all.count, 2016)
        for row in all {
            let verdict = touchVerdict(row)
            if row.ours {
                XCTAssertEqual(verdict, .ignore, "ours: \(row)")
                continue
            }
            if row.killChord {
                XCTAssertEqual(verdict, .end, "kill: \(row)")
                continue
            }
            XCTAssertNotEqual(verdict, .end, "only the kill chord ends: \(row)")
            if !row.armed {
                XCTAssertEqual(verdict, .ignore, "nothing armed: \(row)")
                continue
            }
            let followsUncounted = row.kind == .release && row.pressCounted == false
            if row.acting {
                XCTAssertEqual(
                    verdict, followsUncounted || row.kind == .nudge ? .ignore : .pause, "acting: \(row)")
            }
            // A question only ever makes an input count LESS, and never while acting.
            var asked = row
            asked.asking = true
            var unasked = row
            unasked.asking = false
            if row.acting {
                XCTAssertEqual(touchVerdict(asked), touchVerdict(unasked), "acting: \(row)")
            } else if touchVerdict(asked) == .pause {
                XCTAssertEqual(touchVerdict(unasked), .pause, "a question added a pause: \(row)")
            }
            // In doubt about the front never counts less than the controlled app.
            var doubt = row
            doubt.app = .unknown
            if verdict == .pause { XCTAssertEqual(touchVerdict(doubt), .pause, "\(row)") }
        }
    }

    func testReadingAnEvent() {
        XCTAssertEqual(touchKind(type: .keyDown, keyCode: 0, flags: []), .press)
        XCTAssertEqual(touchKind(type: .keyDown, keyCode: 0, flags: [], autorepeat: true), .repeated)
        XCTAssertEqual(touchKind(type: .keyUp, keyCode: 0, flags: []), .release)
        XCTAssertEqual(touchKind(type: .leftMouseDown, keyCode: -1, flags: []), .press)
        XCTAssertEqual(touchKind(type: .scrollWheel, keyCode: -1, flags: []), .scroll)
        // A modifier: pressed while its flag is set, released when it clears.
        XCTAssertEqual(touchKind(type: .flagsChanged, keyCode: 59, flags: .maskControl), .navigation)
        XCTAssertEqual(touchKind(type: .flagsChanged, keyCode: 59, flags: []), .release)
        XCTAssertEqual(touchKind(type: .flagsChanged, keyCode: 54, flags: .maskCommand), .navigation)
        // ⌘Tab and ⌃→ move between apps and Spaces; ⌘S and a plain arrow are used in one.
        XCTAssertEqual(touchKind(type: .keyDown, keyCode: 48, flags: .maskCommand), .navigation)
        XCTAssertEqual(touchKind(type: .keyDown, keyCode: 48, flags: []), .press)
        XCTAssertEqual(touchKind(type: .keyDown, keyCode: 124, flags: .maskControl), .navigation)
        XCTAssertEqual(touchKind(type: .keyDown, keyCode: 124, flags: .maskCommand), .press)
        XCTAssertEqual(touchKind(type: .keyDown, keyCode: 1, flags: .maskCommand), .press)
        // An unknown modifier key: in doubt, a press.
        XCTAssertEqual(touchKind(type: .flagsChanged, keyCode: 99, flags: []), .press)
        let swipe = try? XCTUnwrap(CGEventType(rawValue: UInt32(NSEvent.EventType.swipe.rawValue)))
        let pinch = try? XCTUnwrap(CGEventType(rawValue: UInt32(NSEvent.EventType.magnify.rawValue)))
        if let swipe, let pinch {
            XCTAssertEqual(touchKind(type: swipe, keyCode: -1, flags: []), .navigation)
            // A pinch zooms the app under the fingers: a touch in it.
            XCTAssertEqual(touchKind(type: pinch, keyCode: -1, flags: []), .press)
        }
        XCTAssertTrue(isKillChord(type: .keyDown, keyCode: 53, flags: [.maskControl, .maskAlternate]))
        XCTAssertFalse(isKillChord(type: .keyUp, keyCode: 53, flags: [.maskControl, .maskAlternate]))
        XCTAssertFalse(
            isKillChord(type: .keyDown, keyCode: 53, flags: [.maskControl, .maskAlternate, .maskCommand]))
        XCTAssertFalse(isKillChord(type: .keyDown, keyCode: 53, flags: .maskControl))
        XCTAssertTrue(isResumeChord(type: .keyDown, keyCode: 15, flags: [.maskControl, .maskAlternate]))
        XCTAssertFalse(isResumeChord(type: .keyDown, keyCode: 15, flags: .maskAlternate))
        XCTAssertEqual(inputWord(type: .flagsChanged), "key")
        XCTAssertEqual(inputWord(type: .rightMouseDown), "click")
        XCTAssertEqual(inputWord(type: .scrollWheel), "scroll")
    }

    func testTheAppATouchGoesTo() {
        XCTAssertEqual(touchedApp(nil, controlled: [7]), .unknown)
        XCTAssertEqual(touchedApp(7, controlled: [7]), .controlled)
        XCTAssertEqual(touchedApp(8, controlled: [7]), .other)
        // A window-less token (launch, clipboard) controls no app.
        XCTAssertEqual(touchedApp(8, controlled: []), .other)
        // A token whose app could not be named: in doubt.
        XCTAssertEqual(touchedApp(8, controlled: [7, nil]), .unknown)

        func pointed(_ owner: WindowOwner?, front: pid_t?) -> TouchedApp {
            pointedApp(owner, own: 1, front: front, controlled: [7])
        }
        // Going back to Terminal (8) by its window, with the controlled app (7) in front…
        XCTAssertEqual(pointed(WindowOwner(pid: 8), front: 7), .other)
        // …and a click straight into the controlled app, with Terminal in front.
        XCTAssertEqual(pointed(WindowOwner(pid: 7), front: 8), .controlled)
        // The menu bar's menus are the front app's; our own icon is nobody's.
        XCTAssertEqual(pointed(WindowOwner(pid: 2, isWindowServer: true), front: 7), .controlled)
        XCTAssertEqual(pointed(WindowOwner(pid: 2, isWindowServer: true), front: 8), .other)
        XCTAssertEqual(pointed(WindowOwner(pid: 2, isWindowServer: true), front: nil), .unknown)
        XCTAssertEqual(pointed(WindowOwner(pid: 1), front: 7), .other)
        XCTAssertEqual(pointed(nil, front: 8), .unknown)
    }

    func testAQuestionEndsAtItsDeadline() {
        var book = QuestionBook()
        book.set("q", open: true, expiresIn: 10, now: 0)
        XCTAssertTrue(book.asking(now: 9.9))
        XCTAssertFalse(book.asking(now: 10))
        // A deadline past the cap is cut to it.
        book.set("q", open: true, expiresIn: 1e9, now: 0)
        XCTAssertFalse(book.asking(now: QuestionBook.maxOpen))
        book.set("q", open: true, expiresIn: 10, now: 0)
        book.set("q", open: false, expiresIn: 0, now: 1)
        XCTAssertFalse(book.asking(now: 1))
        // No deadline: not open.
        book.set("q", open: true, expiresIn: 0, now: 0)
        XCTAssertFalse(book.asking(now: 0))
    }

    func testAPressIsRememberedWithItsVerdict() {
        let judge = TouchJudge()
        // Enter pressed while nothing is armed (it answers the question)…
        XCTAssertEqual(
            judge.verdict(
                ours: false, killChord: false, armed: false, kind: .press, key: 36,
                app: .other, now: 0),
            .ignore)
        // …and let go while a step acts: no new touch.
        judge.beginActing()
        XCTAssertEqual(
            judge.verdict(
                ours: false, killChord: false, armed: true, kind: .release, key: 36,
                app: .controlled, now: 0),
            .ignore)
        // A key pressed while acting pauses; a second release of it is unknown again.
        XCTAssertEqual(
            judge.verdict(
                ours: false, killChord: false, armed: true, kind: .press, key: 0,
                app: .other, now: 0),
            .pause)
        judge.endActing()
        XCTAssertFalse(judge.isActing)
        // Our own release never touches the memory, nor counts.
        XCTAssertEqual(
            judge.verdict(
                ours: true, killChord: false, armed: true, kind: .release, key: 0,
                app: .unknown, now: 0),
            .ignore)
        // ⌃⌥R vouches for one resume, once, and only just after it.
        judge.noteResumeChord(now: 5)
        XCTAssertFalse(judge.takeResumeChord(now: 5 + RESUME_CHORD_WINDOW + 0.1))
        judge.noteResumeChord(now: 5)
        XCTAssertTrue(judge.takeResumeChord(now: 5.2))
        XCTAssertFalse(judge.takeResumeChord(now: 5.3))
    }

    // The one place: `tapFired` with live tokens.

    private final class Events: @unchecked Sendable {
        private let lock = NSLock()
        private var list: [DesktopEvent] = []
        func add(_ event: DesktopEvent) {
            lock.lock()
            list.append(event)
            lock.unlock()
        }
        var all: [DesktopEvent] {
            lock.lock()
            defer { lock.unlock() }
            return list
        }
    }

    private final class Seen: @unchecked Sendable {
        var judge: TouchJudge?
        var acting = false
        func look() -> TimeInterval {
            acting = acting || judge?.isActing == true
            return 0
        }
    }

    private func rig(
        front: pid_t? = 8, under: WindowOwner? = WindowOwner(pid: 8)
    ) -> (DesktopControl, Events) {
        let events = Events()
        let control = DesktopControl(
            latch: ActionLatch(clock: { 0 }), emit: { events.add($0) }, tapIsLive: { _ in true },
            inputMonitoring: { true }, frontPid: { front }, ownerAt: { _ in under })
        return (control, events)
    }

    private func arm(_ control: DesktopControl, owner: pid_t?, window: String? = "1") {
        var token = ArmedToken(token: "a", window: window, kind: "once", expiresAt: 100)
        token.ownerPid = owner
        _ = control.latch.arm(token, controls: ControlFacts(hotkey: true, inputTap: true))
    }

    private func key(
        down: Bool, code: CGKeyCode = 0, marker: Int64 = 0, flags: CGEventFlags = []
    ) throws -> CGEvent {
        let event = try XCTUnwrap(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down))
        event.setIntegerValueField(.eventSourceUserData, value: marker)
        event.flags = flags
        return event
    }

    /// The controlled app; the rig's front app is another one (8: Terminal).
    private let elsewhere: pid_t = 7

    private func click() throws -> CGEvent {
        try XCTUnwrap(
            CGEvent(
                mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: .zero,
                mouseButton: .left))
    }

    // Run A on the Mac: the key that answered the question goes up while the launch
    // it allowed runs in another app. Mutation: drop the press memory → red.
    func testTheAnsweringKeysReleaseDuringTheStepIsNoTouch() throws {
        let (control, events) = rig()
        control.tapFired(type: .keyDown, event: try key(down: true, code: 36))
        arm(control, owner: nil, window: nil)
        control.tapFired(type: .keyUp, event: try key(down: false, code: 36))
        XCTAssertNotNil(control.latch.lookup("a"))
        XCTAssertTrue(events.all.isEmpty)
    }

    // Mutation: `stopAll` without `input` → TS cannot say which input → red.
    func testAKeyWhileAStepActsPausesAndSaysWhichInput() throws {
        let (control, events) = rig()
        arm(control, owner: elsewhere)
        control.judge.beginActing()
        control.tapFired(type: .keyDown, event: try key(down: true))
        control.judge.endActing()
        XCTAssertNil(control.latch.lookup("a"))
        XCTAssertEqual(events.all.map(\.reason), ["user-input"])
        XCTAssertEqual(events.all.first?.json["input"] as? String, "key")
    }

    // A key in Terminal while `focus` waits for its window: it must not go on to it.
    // Mutation: `acts` for `input` alone, as before, or not read by `perform` → red.
    func testOnlyAStepThatTypesClicksOrBringsAWindowActs() async throws {
        XCTAssertEqual(HelperOp.allCases.filter(\.acts), [.input, .focus])
        for (op, acts) in [(HelperOp.input, true), (.focus, true), (.close, false)] {
            // The latch reads its clock when the op asks for its token: a look from inside.
            let seen = Seen()
            let control = DesktopControl(
                latch: ActionLatch(clock: { seen.look() }), emit: { _ in }, tapIsLive: { _ in true },
                inputMonitoring: { true }, frontPid: { 8 }, ownerAt: { _ in nil })
            arm(control, owner: elsewhere)
            seen.judge = control.judge
            // No such window: refused right after the token.
            _ = try? await tentacle_desktop.perform(
                op,
                request: HelperRequest(
                    id: 1, op: op.rawValue, window: "none", token: "a", input: .type("x")),
                unisolated: true, control: control
            )
            XCTAssertEqual(seen.acting, acts, op.rawValue)
            XCTAssertFalse(control.judge.isActing)
        }
    }

    // MARK: the pointer («touch the … trackpad while it is typing or clicking»)

    private func move(
        _ x: Double, _ y: Double, type: CGEventType = .mouseMoved, marker: Int64 = 0
    ) throws -> (CGEventType, CGEvent) {
        let event = try XCTUnwrap(
            CGEvent(
                mouseEventSource: nil, mouseType: type,
                mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left))
        event.setIntegerValueField(.eventSourceUserData, value: marker)
        return (type, event)
    }

    /// What a step that starts with the pointer at (100, 100) answers to `moves`.
    private func duringAStep(_ moves: [(CGEventType, CGEvent)]) -> [String] {
        let (control, events) = rig()
        arm(control, owner: elsewhere)
        control.judge.beginActing(pointer: CGPoint(x: 100, y: 100))
        for (type, event) in moves { control.tapFired(type: type, event: event) }
        control.judge.endActing()
        return events.all.map { "\($0.reason ?? ""):\($0.input ?? "")" }
    }

    // The same table as `feedPointerGate` (TS, desktop-pause.test.ts): 8 points as the
    // crow flies, forgotten after 500 ms of rest.
    func testThePointerGateTable() {
        typealias Step = (dx: Double, dy: Double, at: TimeInterval)
        let table: [(String, [Step], Bool)] = [
            ("just under", [(7.9, 0, 0)], false),
            ("exactly 8", [(8, 0, 0)], true),
            ("diagonal, 5.7 + 5.7 = 8.06", [(5.7, 5.7, 0)], true),
            ("in small steps", [(3, 0, 0), (3, 0, 0.1), (3, 0, 0.2)], true),
            ("zero length, many", Array(repeating: (0, 0, 0), count: 500), false),
            ("jitter: back and forth", (0..<500).map { ($0 % 2 == 0 ? 2 : -2, 0, Double($0) / 100) }, false),
            ("a rest in between", [(5, 0, 0), (5, 0, 0.501)], false),
            ("no rest", [(5, 0, 0), (5, 0, 0.5)], true),
        ]
        for (name, steps, trips) in table {
            var gate = PointerGate()
            XCTAssertEqual(
                steps.contains { gate.feed(dx: $0.dx, dy: $0.dy, at: $0.at) }, trips, name)
        }
    }

    // Mutation: `.move` left out of the acting rule, or the mask's move types → red.
    func testAPointerMoveWhileAStepActsPauses() throws {
        XCTAssertEqual(duringAStep([try move(108, 100)]), ["user-input:pointer"])
        XCTAssertEqual(duringAStep([try move(104, 100), try move(100, 109)]), ["user-input:pointer"])
        // A window dragged with a button already down.
        XCTAssertEqual(
            duringAStep([try move(130, 100, type: .leftMouseDragged)]), ["user-input:pointer"])
    }

    // A keep-awake tool's zero-length move, and a hand resting on the mouse.
    func testANudgeOrJitterIsNoTouch() throws {
        XCTAssertEqual(duringAStep(try (0..<200).map { _ in try move(100, 100) }), [])
        XCTAssertEqual(
            duringAStep(try (0..<200).map { try move($0 % 2 == 0 ? 102 : 99, 101) }), [])
    }

    // Our own click takes the pointer across the screen: neither it, nor the small
    // move of a resting hand right after, is the person's. A real move after it is.
    // Mutations: count a marked move; not follow the pointer after ours → red.
    func testOurOwnMovesAreNoTouchAndTheNextMoveIsMeasuredFromThem() throws {
        let ours = DESKTOP_EVENT_MARKER
        XCTAssertEqual(duringAStep([try move(900, 500, marker: ours)]), [])
        XCTAssertEqual(
            duringAStep([
                try move(900, 500, type: .leftMouseDown, marker: ours),
                try move(300, 300, type: .leftMouseDragged, marker: ours), try move(301, 300),
            ]), [])
        XCTAssertEqual(
            duringAStep([try move(900, 500, marker: ours), try move(909, 500)]),
            ["user-input:pointer"])
    }

    // Between two steps moving the pointer is using nothing, over the controlled app
    // too; and what moved before a step does not count in it.
    func testAMoveBetweenStepsIsNoTouch() throws {
        let (control, events) = rig(front: elsewhere, under: WindowOwner(pid: elsewhere))
        arm(control, owner: elsewhere)
        for x in [0.0, 400, 800] {
            let (type, event) = try move(x, 10)
            control.tapFired(type: type, event: event)
        }
        XCTAssertTrue(events.all.isEmpty)
        control.judge.beginActing(pointer: CGPoint(x: 800, y: 10))
        let (type, event) = try move(803, 10)
        control.tapFired(type: type, event: event)
        XCTAssertTrue(events.all.isEmpty)
    }

    // A move is not «someone is here»: a keep-awake tool moves the pointer all night.
    // Mutation: note every unmarked event as a person → red.
    func testAMoveIsNoPresence() throws {
        let (control, _) = rig()
        let (type, event) = try move(500, 500)
        control.tapFired(type: type, event: event)
        XCTAssertNil(control.humanInput.idle())
        control.tapFired(type: .keyDown, event: try key(down: true))
        XCTAssertNotNil(control.humanInput.idle())
    }

    // Point 4: an open question never hides an input that lands while a step acts.
    func testAQuestionDoesNotHideAnInputWhileAStepActs() throws {
        let (control, events) = rig()
        arm(control, owner: elsewhere)
        control.judge.asking("q", open: true, expiresIn: 60, now: 0)
        control.tapFired(type: .keyDown, event: try key(down: true))
        // Not acting, another app in front, a question open: no touch.
        XCTAssertNotNil(control.latch.lookup("a"))
        control.judge.beginActing()
        control.tapFired(type: .keyDown, event: try key(down: true, code: 1))
        control.judge.endActing()
        XCTAssertNil(control.latch.lookup("a"))
        XCTAssertEqual(events.all.map(\.reason), ["user-input"])
    }

    // Point 4: the helper's own input is marked, and never counts, acting or not.
    func testOurOwnInputNeverCounts() throws {
        let (control, events) = rig()
        arm(control, owner: nil)
        control.judge.beginActing()
        control.tapFired(type: .keyDown, event: try key(down: true, marker: DESKTOP_EVENT_MARKER))
        control.judge.endActing()
        XCTAssertNotNil(control.latch.lookup("a"))
        XCTAssertTrue(events.all.isEmpty)
    }

    // Mutation: the tap's ⌃⌥⎋ judged as a touch → `user-input`, a pause → red.
    func testTheKillChordSeenByTheTapIsAnEnd() throws {
        let (control, events) = rig()
        arm(control, owner: elsewhere)
        control.judge.beginActing()
        control.tapFired(
            type: .keyDown, event: try key(down: true, code: 53, flags: [.maskControl, .maskAlternate]))
        control.judge.endActing()
        XCTAssertNil(control.latch.lookup("a"))
        XCTAssertEqual(events.all.map(\.reason), ["hotkey"])
    }

    // In doubt: a token whose app could not be named counts any input.
    func testAnUnnamedAppCountsAnInput() throws {
        let (control, events) = rig()
        arm(control, owner: nil)
        control.tapFired(type: .keyDown, event: try key(down: true))
        XCTAssertEqual(events.all.map(\.reason), ["user-input"])
    }

    func testAnotherAppBetweenStepsIsNoTouch() throws {
        let (control, events) = rig()
        arm(control, owner: elsewhere)
        control.tapFired(type: .keyDown, event: try key(down: true))
        control.tapFired(type: .keyUp, event: try key(down: false))
        control.tapFired(type: .leftMouseDown, event: try click())
        XCTAssertNotNil(control.latch.lookup("a"))
        XCTAssertTrue(events.all.isEmpty)
    }

    func testAnUnreadableFrontAppOrWindowCounts() throws {
        for (type, event) in [(CGEventType.keyDown, try key(down: true)), (.leftMouseDown, try click())] {
            let (control, events) = rig(front: nil, under: nil)
            arm(control, owner: elsewhere)
            control.tapFired(type: type, event: event)
            XCTAssertEqual(events.all.map(\.reason), ["user-input"])
        }
    }

    // «go back to Terminal» with the controlled app still in front: ⌘Tab (all four
    // events), then a click on Terminal's window. Then one key in the controlled app.
    // Mutations: judge a click by the front app; not remember ⌘ or Tab → red.
    func testGoingBackToTerminalIsNoTouchUsingTheAppIs() throws {
        let (control, events) = rig(front: elsewhere)
        arm(control, owner: elsewhere)
        control.tapFired(type: .flagsChanged, event: try key(down: true, code: 55, flags: .maskCommand))
        control.tapFired(type: .keyDown, event: try key(down: true, code: 48, flags: .maskCommand))
        control.tapFired(type: .keyUp, event: try key(down: false, code: 48, flags: .maskCommand))
        control.tapFired(type: .flagsChanged, event: try key(down: false, code: 55))
        control.tapFired(type: .leftMouseDown, event: try click())
        XCTAssertTrue(events.all.isEmpty)
        control.tapFired(type: .keyDown, event: try key(down: true))
        XCTAssertEqual(events.all.map(\.reason), ["user-input"])
    }

    func testAClickIntoTheControlledAppFromTerminalCounts() throws {
        let (control, events) = rig(front: 8, under: WindowOwner(pid: elsewhere))
        arm(control, owner: elsewhere)
        control.tapFired(type: .leftMouseDown, event: try click())
        XCTAssertEqual(events.all.map { "\($0.reason ?? ""):\($0.input ?? "")" }, ["user-input:click"])
    }

    // Two tentacles: each helper hears the keys, so both stop. Mutation: register them
    // exclusive → one of the two never hears → red.
    func testTheKillKeysAreShared() {
        let (control, _) = rig()
        var asked: [(key: UInt32, modifiers: UInt32, options: OptionBits)] = []
        XCTAssertTrue(control.registerKillKeys { key, modifiers, _, _, options, _ in
            asked.append((key, modifiers, options))
            return noErr
        })
        XCTAssertEqual(asked.map(\.key), [UInt32(kVK_Escape)])
        XCTAssertEqual(asked.map(\.modifiers), [UInt32(controlKey | optionKey)])
        XCTAssertEqual(asked.map { $0.options & OptionBits(kEventHotKeyExclusive) }, [0])
        // Refused: the helper says it has no kill switch, and nothing acts.
        XCTAssertFalse(control.registerKillKeys { _, _, _, _, _, _ in -1 })
    }

    // The menu's Stop is always there. Mutation: `menuStop` without `endConsents` → between
    // two steps it says nothing, and the next step goes on → red.
    func testTheMenusStopSpeaksWithNothingArmed() {
        let (control, events) = rig()
        control.menuActed(.stop, currentEvent: nil)
        XCTAssertEqual(events.all.map { "\($0.token):\($0.reason ?? "")" }, ["*:menu"])
    }

    // Esc alone is the app's own key. Mutation: `isKillChord` without its modifiers → red.
    func testEscapeInAnotherAppDoesNothing() throws {
        let (control, events) = rig()
        arm(control, owner: elsewhere)
        control.tapFired(type: .keyDown, event: try key(down: true, code: 53))
        control.tapFired(type: .keyUp, event: try key(down: false, code: 53))
        XCTAssertNotNil(control.latch.lookup("a"))
        XCTAssertTrue(events.all.isEmpty)
    }

    // Any Stop of the menu ends a pause, and so does a tap the OS took.
    func testAMenuStopAndALostTapEndAPause() throws {
        let (control, events) = rig()
        control.showPause(ShownPause(id: "p1", app: "", input: "key", until: 120))
        control.menuActed(.stop, currentEvent: nil)
        XCTAssertEqual(events.all.map { "\($0.event):\($0.reason ?? "")" }, ["pause_answer:stop", "stopped:menu"])
        control.tapFired(type: .tapDisabledByTimeout, event: try key(down: true))
        XCTAssertEqual(events.all.count, 2, "no pause shown: the lost tap says nothing new")
        control.showPause(ShownPause(id: "p2", app: "", input: "key", until: 120))
        control.tapFired(type: .tapDisabledByTimeout, event: try key(down: true))
        XCTAssertEqual(events.all.last.map { "\($0.token):\($0.reason ?? "")" }, "*:controls-lost")
    }

    // The pause on this Mac: shown, answered once, gone at its time.
    func testThePauseIsShownAnsweredAndCleared() {
        let (control, events) = rig()
        control.showPause(ShownPause(id: "p1", app: "Notes", input: "key", until: 120))
        XCTAssertEqual(control.livePause()?.id, "p1")
        // A modelled click on Resume never resumes: it stops.
        XCTAssertEqual(menuDecision(.resume(pause: "p1"), origin: .marked), .closeAndStop)
        control.menuActed(.resume(pause: "p1"), currentEvent: nil)
        XCTAssertEqual(events.all.map { "\($0.event):\($0.token):\($0.reason ?? "")" }, ["pause_answer:p1:resume"])
        XCTAssertNil(control.livePause())
        // A second answer to the same pause says nothing; a Stop is a Stop all the same.
        control.menuActed(.resume(pause: "p1"), currentEvent: nil)
        XCTAssertEqual(events.all.count, 1)
        control.menuActed(.stopPause(pause: "p1"), currentEvent: nil)
        XCTAssertEqual(events.all.last.map { "\($0.token):\($0.reason ?? "")" }, "*:menu")
        // Another pause's clear leaves this one; its own clears it.
        control.showPause(ShownPause(id: "p2", app: "", input: "", until: 120))
        control.clearPause("p1")
        XCTAssertEqual(control.livePause()?.id, "p2")
        control.clearPause("p2")
        XCTAssertNil(control.livePause())
        // Past its time it is gone, and nothing answers for it.
        control.showPause(ShownPause(id: "p3", app: "", input: "", until: 0))
        XCTAssertNil(control.livePause())
    }

    // ⌃⌥R resumes only with a person's press seen by the tap.
    func testTheResumeKeysNeedAPersonsPress() throws {
        let (control, events) = rig()
        control.showPause(ShownPause(id: "p1", app: "", input: "key", until: 120))
        let chord: CGEventFlags = [.maskControl, .maskAlternate]
        control.tapFired(
            type: .keyDown, event: try key(down: true, code: 15, marker: DESKTOP_EVENT_MARKER, flags: chord))
        control.resumeKeysPressed()
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        XCTAssertTrue(events.all.isEmpty)
        control.tapFired(type: .keyDown, event: try key(down: true, code: 15, flags: chord))
        control.resumeKeysPressed()
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        XCTAssertEqual(events.all.map { "\($0.event):\($0.reason ?? "")" }, ["pause_answer:resume"])
    }

    func testTheMenuOffersResumeAndStopWhilePaused() {
        var view = statusView([], now: 0)
        view.paused = pausedRow(ShownPause(id: "p", app: "", input: "click", until: 90), now: 0)
        XCTAssertEqual(
            statusMenu(view),
            [.info("⏸ Paused: you clicked"), .timeLeft("1:30 left"), .resume, .stopPause])
        view.paused = pausedRow(ShownPause(id: "p", app: "", input: "\u{1b}", until: 1), now: 0)
        XCTAssertEqual(statusMenu(view).first, .info("⏸ Paused: your input"))
    }
}
