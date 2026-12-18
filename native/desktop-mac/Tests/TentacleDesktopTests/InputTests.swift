import Foundation
import XCTest

@testable import tentacle_desktop

/// A mutable clock and the list of what was posted, shared by the fake latch and
/// the fake poster, so a "stop" can land exactly mid-gesture.
private final class StopBox {
    var now: TimeInterval = 0
    var posted: [CGEventType] = []
}

/// The keycode table, the input decode and the status view model (d3b S4/S5).
/// PURE: a wrong table here posts the wrong key on a person's Mac, so the table
/// is pinned by name, and O12's F-keys are in it like every other key.
final class InputTests: XCTestCase {
    // MARK: - the keycode table

    // Mutation: shift a code by one row (`f1` → 120) → every F-key presses its
    // neighbour → red.
    func testEveryFunctionKeyHasItsOwnCode() {
        let expected: [String: CGKeyCode] = [
            "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
            "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
            "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64, "f18": 79,
            "f19": 80, "f20": 90,
        ]
        for (name, code) in expected {
            XCTAssertEqual(keyCode(name)?.code, code, name)
        }
        // O12 (d3b): F-keys reach the helper as ordinary chords (TS already
        // refuses to lease them, but F11 must not be refused here).
        XCTAssertEqual(chordKeys("f11")?.keyCode, 103)
        XCTAssertEqual(chordKeys("shift+f1")?.keyCode, 122)
        XCTAssertTrue(chordKeys("shift+f1")?.flags.contains(.maskShift) ?? false)
    }

    // Mutation: drop a named key from the table → its chord is `bad_request` (an
    // unreachable key) → red.
    func testTheNamedKeysAreAllThere() {
        let expected: [String: CGKeyCode] = [
            "enter": 36, "tab": 48, "esc": 53, "space": 49, "backspace": 51,
            "forwarddelete": 117, "up": 126, "down": 125, "left": 123, "right": 124,
            "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
        ]
        for (name, code) in expected {
            XCTAssertEqual(keyCode(name)?.code, code, name)
        }
        // Every canonical name in this table round-trips as a chord.
        for name in expected.keys {
            XCTAssertNotNil(chordKeys(name), name)
        }
    }

    // Mutation: forget that `!` is Shift+1 → a typed `!` posts `1` → red.
    func testShiftedPunctuationCarriesShift() {
        XCTAssertEqual(chordKeys("1"), ChordKeys(keyCode: 18, flags: []))
        XCTAssertEqual(chordKeys("!"), ChordKeys(keyCode: 18, flags: [.maskShift]))
        XCTAssertEqual(chordKeys("="), ChordKeys(keyCode: 24, flags: []))
        XCTAssertEqual(chordKeys("?"), ChordKeys(keyCode: 44, flags: [.maskShift]))
        XCTAssertEqual(chordKeys("_"), ChordKeys(keyCode: 27, flags: [.maskShift]))
        // `+` is not a key name on the wire: TS refuses it before any helper call
        // (`parseChord` cannot spell it), so the table must not invent one either.
        XCTAssertNil(chordKeys("+"))
        XCTAssertNil(chordKeys("cmd++"))
    }

    // Mutation: lower-case/upper-case assumption flipped → `a` posts `A`.
    func testPlainLettersAndTheAllowlistedChords() {
        XCTAssertEqual(chordKeys("a"), ChordKeys(keyCode: 0, flags: []))
        XCTAssertEqual(chordKeys("z"), ChordKeys(keyCode: 6, flags: []))
        XCTAssertEqual(
            chordKeys("cmd+shift+z"),
            ChordKeys(keyCode: 6, flags: [.maskCommand, .maskShift])
        )
        XCTAssertEqual(
            chordKeys("cmd+s"),
            ChordKeys(keyCode: 1, flags: [.maskCommand])
        )
        XCTAssertEqual(
            chordKeys("ctrl+alt+esc"),
            ChordKeys(keyCode: 53, flags: [.maskControl, .maskAlternate])
        )
        XCTAssertEqual(
            chordKeys("alt+right"),
            ChordKeys(keyCode: 124, flags: [.maskAlternate])
        )
    }

    // Mutation: guess an unknown name into some key → red (a guess types
    // something the person never approved).
    func testUnknownNamesAndModifiersAreRefused() {
        XCTAssertNil(chordKeys(""))
        XCTAssertNil(chordKeys("cmd+"))
        XCTAssertNil(chordKeys("hyper+a"))
        XCTAssertNil(chordKeys("cmd+menu"))
        XCTAssertNil(chordKeys("notakey"))
    }

    // MARK: - the input decode

    func testDecodesTheThreeInputShapes() {
        XCTAssertEqual(inputPayload(["kind": "type", "text": "hello"]), .type("hello"))
        XCTAssertEqual(
            inputPayload(["kind": "keys", "chords": ["cmd+s", "down"]]),
            .keys(["cmd+s", "down"])
        )
        XCTAssertEqual(
            inputPayload([
                "kind": "mouse",
                "action": "drag",
                "x": 10.0,
                "y": 20.0,
                "toX": 30.0,
                "toY": 40.0,
            ]),
            .mouse(MouseAction(action: "drag", x: 10, y: 20, toX: 30, toY: 40))
        )
        XCTAssertEqual(
            inputPayload(["kind": "mouse", "action": "scroll", "x": 1.0, "y": 2.0, "deltaY": -3.0]),
            .mouse(MouseAction(action: "scroll", x: 1, y: 2, deltaY: -3))
        )
    }

    // Mutation: default a malformed body to something postable → an empty
    // `desktop_type` would post a stray key → red.
    func testMalformedInputBodiesAreRefused() {
        XCTAssertNil(inputPayload(nil))
        XCTAssertNil(inputPayload(["kind": "type"]))
        XCTAssertNil(inputPayload(["kind": "type", "text": ""]))
        XCTAssertNil(inputPayload(["kind": "keys", "chords": []]))
        XCTAssertNil(inputPayload(["kind": "mouse", "action": "click"]))
        XCTAssertNil(inputPayload(["kind": "nope"]))
    }

    func testOnlyTextualPayloadsNeedTheSecureInputChecks() {
        XCTAssertTrue(InputPayload.type("x").isTextual)
        XCTAssertTrue(InputPayload.keys(["cmd+a"]).isTextual)
        XCTAssertFalse(InputPayload.mouse(MouseAction(action: "move", x: 0, y: 0)).isTextual)
    }

    func testBoundsDecode() {
        XCTAssertEqual(
            rectFromBounds(["x": 1.0, "y": 2.0, "w": 3.0, "h": 4.0]),
            CGRect(x: 1, y: 2, width: 3, height: 4)
        )
        XCTAssertNil(rectFromBounds(nil))
        XCTAssertNil(rectFromBounds(["x": 1.0]))
    }

    // MARK: - a stop mid-gesture never leaves a key or a button held down
    //
    // O3's stop can land between a `down` and its `up` (a hotkey, the person's
    // own keypress, the tap being taken away). A held synthetic button turns the
    // person's next mouse move into a drag inside the leased window; a held key
    // turns their next keystroke into a chord. So: once a down is posted, its up
    // is posted too, without another latch check.
    //
    // Mutation: check the latch before every SINGLE event (the pre-fix shape) →
    // the up is skipped after a stop → these go red on the balance they assert.

    private func armedLatch(_ box: StopBox) -> ActionLatch {
        let latch = ActionLatch(clock: { box.now })
        XCTAssertEqual(
            latch.arm(
                ArmedToken(
                    token: "a",
                    window: "42",
                    app: "TextEdit",
                    title: "Untitled",
                    session: "tentacle-desktop · 1a2b3c4d",
                    kind: "once",
                    expiresAt: 100
                ),
                controls: ControlFacts(hotkey: true, inputTap: true)
            ),
            .armed(updated: false)
        )
        return latch
    }

    /// Records what was posted and stops the model after the FIRST event it sees:
    /// the mid-gesture case a per-event latch check gets wrong.
    private func stoppingPoster(_ box: StopBox) -> EventPoster {
        { event in
            box.posted.append(event.type)
            box.now = 1000
        }
    }

    func testAStopMidChordStillReleasesTheKey() {
        let box = StopBox()
        let latch = armedLatch(box)
        // `b` is never posted: the stop is honoured before the next down.
        XCTAssertThrowsError(
            try postChords(["a", "b"], latch: latch, token: "a", post: stoppingPoster(box))
        )
        XCTAssertEqual(box.posted, [.keyDown, .keyUp])
    }

    func testAStopMidTypingStillReleasesTheKey() {
        let box = StopBox()
        let latch = armedLatch(box)
        // Two chunks' worth of text: the second chunk never starts.
        XCTAssertThrowsError(
            try postText(
                "a line long enough to be two chunks",
                latch: latch,
                token: "a",
                post: stoppingPoster(box)
            )
        )
        XCTAssertEqual(box.posted, [.keyDown, .keyUp])
    }

    func testAStopMidDragStillReleasesTheButton() {
        let box = StopBox()
        let latch = armedLatch(box)
        // A drag already begun is FINISHED (dragged + up), then the stop holds
        // for the next op: it must never return with the button down.
        try? postMouse(
            MouseAction(action: "drag", x: 10, y: 20, toX: 30, toY: 40),
            latch: latch,
            token: "a",
            post: stoppingPoster(box)
        )
        XCTAssertEqual(box.posted, [.leftMouseDown, .leftMouseDragged, .leftMouseUp])
    }

    // MARK: - the status view model (S5)

    private func token(
        _ name: String = "a",
        app: String = "TextEdit",
        title: String = "Untitled",
        window: String? = "42",
        kind: String = "lease",
        expiresIn: TimeInterval
    ) -> ArmedToken {
        ArmedToken(
            token: name,
            window: window,
            app: app,
            title: title,
            session: "tentacle-desktop · 1a2b3c4d",
            kind: kind,
            expiresAt: expiresIn
        )
    }

    func testTimeLeftIsAClock() {
        XCTAssertEqual(timeLeftText(until: 60, now: 0), "1:00")
        XCTAssertEqual(timeLeftText(until: 65, now: 0), "1:05")
        XCTAssertEqual(timeLeftText(until: 600, now: 0), "10:00")
        XCTAssertEqual(timeLeftText(until: 3600, now: 0), "1:00:00")
        // A deadline in the past reads 0:00, never a negative timer.
        XCTAssertEqual(timeLeftText(until: 0, now: 10), "0:00")
        // Rounded up: a lease is never shown as expired a tick early.
        XCTAssertEqual(timeLeftText(until: 10.2, now: 10), "0:01")
    }

    // Mutation: show the colour only (or an empty title) → the owner (colour-blind)
    // cannot tell whether anything is controlling the Mac → red.
    func testIdleTitleSaysTentacle() {
        let view = statusView([], now: 0)
        XCTAssertFalse(view.isActive)
        XCTAssertEqual(view.title, "tentacle")
        XCTAssertNil(view.token)
        XCTAssertFalse(view.canExtend)
        let menu = statusMenu(view)
        XCTAssertTrue(menu.contains(.stop), "Stop is always reachable")
        XCTAssertFalse(menu.contains(.extend))
    }

    func testActiveTitleNamesTheAppAndTheClock() {
        let view = statusView([token(expiresIn: 298)], now: 0)
        XCTAssertTrue(view.isActive)
        XCTAssertEqual(view.title, "▶ tentacle · TextEdit · 4:58")
        XCTAssertEqual(view.timeLeft, "4:58")
        XCTAssertEqual(view.sessionLabel, "tentacle-desktop · 1a2b3c4d")
        XCTAssertEqual(view.windowTitle, "Untitled")
        XCTAssertEqual(view.token, "a")
    }

    // Mutation: offer +10 min for a one-shot token → a single click would lengthen
    // an op that is already over → red.
    func testExtendOnlyForALeaseToken() {
        let once = statusView([token(window: nil, kind: "once", expiresIn: 60)], now: 0)
        XCTAssertFalse(once.canExtend)
        XCTAssertTrue(statusMenu(once).contains(.stop))
        XCTAssertFalse(statusMenu(once).contains(.extend))
        // A token with no window is not scoped to one, so the menu says nothing.
        XCTAssertEqual(once.windowTitle, "")

        let lease = statusView([token(expiresIn: 600)], now: 0)
        XCTAssertTrue(lease.canExtend)
        XCTAssertTrue(statusMenu(lease).contains(.extend))
    }

    func testTheSoonestExpiryIsTheOneShown() {
        let view = statusView(
            [
                token("a", app: "Notes", expiresIn: 500),
                token("b", app: "TextEdit", expiresIn: 100),
            ],
            now: 0
        )
        XCTAssertEqual(view.token, "b")
        XCTAssertEqual(view.title, "▶ tentacle · TextEdit · 1:40")
    }

    func testTheMenuRowsReadTopDown() {
        let view = statusView([token(expiresIn: 600)], now: 0)
        XCTAssertEqual(
            statusMenu(view),
            [
                .info("session tentacle-desktop · 1a2b3c4d"),
                .window("Untitled"),
                .timeLeft("10:00 left"),
                .separator,
                .stop,
                .extend,
            ]
        )
        // A one-shot with no window title still names its session and time.
        let once = statusView([token(window: nil, kind: "once", expiresIn: 30)], now: 0)
        XCTAssertEqual(
            statusMenu(once),
            [
                .info("session tentacle-desktop · 1a2b3c4d"),
                .timeLeft("0:30 left"),
                .separator,
                .stop,
            ]
        )
    }

    // Mutation: keep showing an expired token → the indicator claims control after
    // the lease died → red.
    func testAnExpiredTokenLeavesTheItemIdle() {
        let view = statusView([token(expiresIn: 100)], now: 200)
        XCTAssertFalse(view.isActive)
        XCTAssertEqual(view.title, "tentacle")
    }

    // MARK: - a node the hit test missed is scrolled into view, then judged again

    private let window = CGRect(x: 400, y: 170, width: 920, height: 436)

    // Mutation: always `nil` (never aim again) → red; take the old centre → red.
    func testTheNewPointIsTheMiddleOfTheFrameAfterTheScroll() {
        let before = CGRect(x: 1300, y: 300, width: 100, height: 20)
        let after = CGRect(x: 900, y: 300, width: 100, height: 20)
        XCTAssertEqual(pointAfterScroll(before: before, after: after, window: window), CGPoint(x: 950, y: 310))
    }

    // A node that did not move was missed for another reason: no second try, so the
    // old message stands. Mutation: ignore «did not move» → red.
    func testANodeThatDidNotMoveIsNotAimedAgain() {
        let frame = CGRect(x: 900, y: 300, width: 100, height: 20)
        XCTAssertNil(pointAfterScroll(before: frame, after: frame, window: window))
        XCTAssertNil(pointAfterScroll(before: nil, after: nil, window: window))
    }

    // Still outside the window after the scroll (the app could not): refused as before.
    // Mutation: drop the window check → red.
    func testANodeStillOutsideTheWindowIsNotAimedAt() {
        let before = CGRect(x: 1500, y: 300, width: 100, height: 20)
        XCTAssertNil(pointAfterScroll(before: before, after: CGRect(x: 1400, y: 300, width: 100, height: 20), window: window))
        XCTAssertNil(pointAfterScroll(before: before, after: .zero, window: window))
    }

    // Mutation: return the first read → the click lands where the node was → red.
    func testTheFrameIsReadUntilItStopsMoving() async {
        let frames = [CGRect(x: 1300, y: 300, width: 100, height: 20), CGRect(x: 1100, y: 300, width: 100, height: 20),
                      CGRect(x: 900, y: 300, width: 100, height: 20), CGRect(x: 900, y: 300, width: 100, height: 20)]
        var index = 0
        var sleeps = 0
        let settled = await settledFrame(
            read: { defer { index += 1 }; return frames[min(index, frames.count - 1)] },
            sleep: { sleeps += 1 },
            attempts: 8
        )
        XCTAssertEqual(settled, frames[3])
        XCTAssertGreaterThan(sleeps, 0)
    }

    // A frame that keeps moving, or cannot be read, is not a position to click.
    // Mutation: give up the read limit (return the last) → red.
    func testAFrameThatNeverSettlesOrCannotBeReadIsNil() async {
        var x = 0.0
        let moving = await settledFrame(
            read: { x += 10; return CGRect(x: x, y: 0, width: 10, height: 10) }, sleep: {}, attempts: 5
        )
        XCTAssertNil(moving)
        let unreadable = await settledFrame(read: { nil }, sleep: {}, attempts: 5)
        XCTAssertNil(unreadable)
    }
}
