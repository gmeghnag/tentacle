import CoreGraphics
import Foundation
import XCTest

@testable import tentacle_desktop

/// LV1c (docs/feat/live-lv1c.md): a stream lives only inside a live LEASE token,
/// on that token's window, and every way the lease ends stops it. A fake factory:
/// no SCStream, no VideoToolbox, no sidecar, no TCC grant.
final class LiveStreamsTests: XCTestCase {
    private let ready = ControlFacts(hotkey: true, inputTap: true)

    // MARK: - fakes

    final class FakeHandle: LiveStreamHandle, @unchecked Sendable {
        let window: CGWindowID
        let stillLeased: () -> Bool
        let callbacks: LiveStreamCallbacks
        private let lock = NSLock()
        private var _offers: [String] = []
        private var _captures = 0
        private var _stops = 0
        var answer: String? = "v=0 answer"
        var captureRuns = true
        var captureError: Error?

        init(window: CGWindowID, stillLeased: @escaping () -> Bool, callbacks: LiveStreamCallbacks) {
            self.window = window
            self.stillLeased = stillLeased
            self.callbacks = callbacks
        }

        var offers: [String] { lock.lock(); defer { lock.unlock() }; return _offers }
        var captures: Int { lock.lock(); defer { lock.unlock() }; return _captures }
        var stops: Int { lock.lock(); defer { lock.unlock() }; return _stops }

        func start(offer: String) {
            lock.lock()
            _offers.append(offer)
            lock.unlock()
            if let answer { callbacks.onAnswer(answer) }
        }

        func startCapture() async throws -> Bool {
            lock.lock()
            _captures += 1
            lock.unlock()
            if let captureError { throw captureError }
            return captureRuns
        }

        /// Like the real pair: idempotent (`stops` counts the effective one), and
        /// the pipeline's `onStop` AND the sidecar's end both fire.
        func stop() {
            lock.lock()
            let first = _stops == 0
            if first { _stops = 1 }
            lock.unlock()
            guard first else { return }
            callbacks.onEncoderStop(nil)
            callbacks.onEnd(.stopped)
        }
    }

    final class FakeFactory: LiveStreamFactory, @unchecked Sendable {
        var available = true
        var answer: String? = "v=0 answer"
        var captureRuns = true
        var captureError: Error?
        /// Runs inside `make` (after the checks, before adoption): a race hook.
        var onMake: (() -> Void)?
        private(set) var made: [FakeHandle] = []

        /// live-video-hd: the profile each stream was made with.
        private(set) var profiles: [StreamProfile] = []

        func make(
            token: String,
            window: CGWindowID,
            profile: StreamProfile,
            stillLeased: @escaping () -> Bool,
            callbacks: LiveStreamCallbacks
        ) -> LiveStreamHandle {
            profiles.append(profile)
            return make(token: token, window: window, stillLeased: stillLeased, callbacks: callbacks)
        }

        func make(
            token: String,
            window: CGWindowID,
            stillLeased: @escaping () -> Bool,
            callbacks: LiveStreamCallbacks
        ) -> LiveStreamHandle {
            let handle = FakeHandle(window: window, stillLeased: stillLeased, callbacks: callbacks)
            handle.answer = answer
            handle.captureRuns = captureRuns
            handle.captureError = captureError
            made.append(handle)
            onMake?()
            return handle
        }
    }

    final class Notes: @unchecked Sendable {
        private let lock = NSLock()
        private var list: [String] = []
        func add(_ line: String) { lock.lock(); list.append(line); lock.unlock() }
        var lines: [String] { lock.lock(); defer { lock.unlock() }; return list }
    }

    final class Events: @unchecked Sendable {
        private let lock = NSLock()
        private var list: [DesktopEvent] = []
        func add(_ event: DesktopEvent) { lock.lock(); list.append(event); lock.unlock() }
        var stream: [DesktopEvent] {
            lock.lock()
            defer { lock.unlock() }
            return list.filter { $0.event == DesktopEvent.stream }
        }
    }

    final class Clock: @unchecked Sendable {
        var now: TimeInterval = 0
    }

    private func token(_ name: String, window: String? = "42", kind: String = "lease") -> ArmedToken {
        ArmedToken(
            token: name, window: window, app: "TextEdit", title: "Untitled",
            session: "s", kind: kind, expiresAt: 600
        )
    }

    private struct Rig {
        let clock: Clock
        let latch: ActionLatch
        let factory: FakeFactory
        let events: Events
        let control: DesktopControl
        var streams: LiveStreams { control.streams }
    }

    private func rig() -> Rig {
        let clock = Clock()
        let latch = ActionLatch(clock: { clock.now })
        let factory = FakeFactory()
        let events = Events()
        let control = DesktopControl(
            latch: latch,
            emit: { events.add($0) },
            tapIsLive: { _ in true },
            streamFactory: factory,
            windowExists: { _ in true }
        )
        return Rig(clock: clock, latch: latch, factory: factory, events: events, control: control)
    }

    private func code(_ body: () async throws -> Void) async -> String? {
        do {
            try await body()
            return nil
        } catch let failure as HelperError {
            return failure.code
        } catch {
            return "other"
        }
    }

    private func until(_ what: String, _ condition: @escaping () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(2)
        while !condition() {
            if Date() > deadline { XCTFail("timed out waiting for \(what)"); return }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
    }

    private func started(_ r: Rig, _ name: String = "a") async throws -> FakeHandle {
        _ = r.latch.arm(token(name), controls: ready)
        let answer = try await r.streams.start(token: name, offer: "v=0 offer")
        XCTAssertEqual(answer, "v=0 answer")
        guard let handle = r.factory.made.last else {
            XCTFail("no stream made")
            throw HelperError(code: "x", message: "x")
        }
        return handle
    }

    // MARK: - live-video-hd

    func testStartStreamReportsTheQualityItStartedWith() async throws {
        for (asked, applied) in [("hd", "hd"), (nil, "auto"), ("x", "auto"), ("HD", "auto")] as [(String?, String)] {
            let r = rig()
            _ = r.latch.arm(token("a"), controls: ready)
            let started = try await r.streams.startStream(token: "a", offer: "o", quality: asked)
            XCTAssertEqual(started.answer, "v=0 answer")
            XCTAssertEqual(started.quality, applied, "asked \(String(describing: asked))")
            XCTAssertEqual(r.factory.profiles, [streamProfile(applied)])
        }
    }

    // MARK: - the front door

    func testStartRefusesAnUnarmedOnceOrExpiredToken() async {
        let r = rig()
        let unarmed = await code { _ = try await r.streams.start(token: "a", offer: "o") }
        XCTAssertEqual(unarmed, "not_armed")
        _ = r.latch.arm(token("once", kind: "once"), controls: ready)
        let once = await code { _ = try await r.streams.start(token: "once", offer: "o") }
        XCTAssertEqual(once, "not_armed")
        _ = r.latch.arm(token("old"), controls: ready)
        r.clock.now = 601
        let expired = await code { _ = try await r.streams.start(token: "old", offer: "o") }
        XCTAssertEqual(expired, "not_armed")
        _ = r.latch.arm(token("nowin", window: nil), controls: ready)
        let noWindow = await code { _ = try await r.streams.start(token: "nowin", offer: "o") }
        XCTAssertEqual(noWindow, "not_armed")
        XCTAssertTrue(r.factory.made.isEmpty)
    }

    func testNoSidecarIsUnsupported() async {
        let r = rig()
        r.factory.available = false
        _ = r.latch.arm(token("a"), controls: ready)
        let failure = await code { _ = try await r.streams.start(token: "a", offer: "o") }
        XCTAssertEqual(failure, "unsupported")
    }

    func testTheWindowComesFromTheToken() async throws {
        let r = rig()
        let handle = try await started(r)
        XCTAssertEqual(handle.window, 42)
        XCTAssertEqual(handle.offers, ["v=0 offer"])
    }

    // Mutation: start capture on the answer → pixels before a peer exists → red.
    func testCaptureStartsOnlyAfterConnected() async throws {
        let r = rig()
        let handle = try await started(r)
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertEqual(handle.captures, 0)
        handle.callbacks.onConnected()
        try await until("capture") { handle.captures == 1 }
    }

    // MARK: - every lease end stops it

    func testStopAllStopsTheStreamWithOneEvent() async throws {
        let r = rig()
        let handle = try await started(r)
        r.control.stopAll(reason: StopReason.hotkey)
        XCTAssertEqual(handle.stops, 1)
        XCTAssertFalse(r.streams.isActive)
        XCTAssertEqual(
            r.events.stream,
            [DesktopEvent(event: "stream", token: "a", reason: "lease-ended", state: "stopped")]
        )
    }

    // Mutation: `stillLeased = { true }` → the closure still says leased after
    // expiry → red.
    func testExpiryEndsTheLeaseForThePipelineAndTickStopsIt() async throws {
        let r = rig()
        let handle = try await started(r)
        XCTAssertTrue(handle.stillLeased())
        r.clock.now = 601
        r.control.tick()
        XCTAssertEqual(handle.stops, 1)
        XCTAssertEqual(r.events.stream.map(\.reason), ["lease-ended"])
        // The per-frame guarantee: the pipeline's own check is false too.
        XCTAssertFalse(handle.stillLeased())
    }

    func testTheDisarmOpStopsTheStream() async throws {
        let r = rig()
        let handle = try await started(r)
        r.control.disarm("a")
        XCTAssertEqual(handle.stops, 1)
        XCTAssertFalse(handle.stillLeased())
        XCTAssertEqual(r.events.stream.map(\.reason), ["lease-ended"])
        // Idempotent: a second disarm (and a `stream_stop`) changes nothing.
        r.control.disarm("a")
        r.streams.stop(token: "a", tombstone: true)
        XCTAssertEqual(handle.stops, 1)
        XCTAssertEqual(r.events.stream.count, 1)
    }

    // OD-C8. Mutation: check only that the token is alive → red.
    func testStillLeasedIsFalseOnceTheTokenIsReArmedForAnotherWindow() async throws {
        let r = rig()
        let handle = try await started(r)
        XCTAssertTrue(handle.stillLeased())
        _ = r.latch.arm(token("a", window: "43"), controls: ready)
        XCTAssertFalse(handle.stillLeased())
        _ = r.latch.arm(token("a", window: "42", kind: "once"), controls: ready)
        XCTAssertFalse(handle.stillLeased())
        // An extend (same token, same window, new expiry) keeps it.
        var extended = token("a")
        extended.expiresAt = 1_200
        _ = r.latch.arm(extended, controls: ready)
        XCTAssertTrue(handle.stillLeased())
    }

    // MARK: - races and ownership

    // Mutation: drop the tombstone check → the overtaken start adopts → red.
    func testAStopDuringStartAdoptsNothing() async {
        let r = rig()
        _ = r.latch.arm(token("a"), controls: ready)
        r.factory.onMake = { r.streams.stop(token: "a", tombstone: true) }
        let failure = await code { _ = try await r.streams.start(token: "a", offer: "o") }
        XCTAssertEqual(failure, "stopped")
        XCTAssertFalse(r.streams.isActive)
        XCTAssertEqual(r.factory.made.first?.offers, [])
        XCTAssertEqual(r.events.stream, [])
    }

    func testAStopWhileAwaitingTheAnswerFailsTheStart() async throws {
        let r = rig()
        r.factory.answer = nil
        _ = r.latch.arm(token("a"), controls: ready)
        let pending = Task { await self.code { _ = try await r.streams.start(token: "a", offer: "o") } }
        try await until("the stream made") { !r.factory.made.isEmpty }
        r.streams.stop(token: "a", tombstone: true)
        let failure = await pending.value
        XCTAssertEqual(failure, "internal")
        XCTAssertEqual(r.factory.made.first?.stops, 1)
    }

    func testAnAnswerTimeoutFailsAndStops() async throws {
        let clock = Clock()
        let latch = ActionLatch(clock: { clock.now })
        let factory = FakeFactory()
        factory.answer = nil
        let events = Events()
        let streams = LiveStreams(
            latch: latch, factory: factory, emit: { events.add($0) },
            windowExists: { _ in true }, answerTimeout: 0.05
        )
        _ = latch.arm(token("a"), controls: ready)
        let failure = await code { _ = try await streams.start(token: "a", offer: "o") }
        XCTAssertEqual(failure, "internal")
        XCTAssertEqual(factory.made.first?.stops, 1)
        XCTAssertFalse(streams.isActive)
        XCTAssertEqual(events.stream, [])
    }

    // live-video-hd gap 3: the encoder's REAL profile + size reach TS as a
    // `stream` event; a superseded generation's report is dropped.
    // Mutation: emit `format` for a superseded generation, or never → red.
    func testTheEncodersRealFormatIsReportedForTheCurrentGenerationOnly() async throws {
        let r = rig()
        let first = try await started(r)
        let second = try await started(r)
        first.callbacks.onFormat("hd", 2560, 1600)
        XCTAssertEqual(r.events.stream, [])
        second.callbacks.onFormat("auto", 1440, 900)
        XCTAssertEqual(
            r.events.stream,
            [
                DesktopEvent(
                    event: "stream", token: "a", state: "format", quality: "auto", width: 1440, height: 900
                )
            ]
        )
    }

    // Mutation: emit for a superseded generation → the old stream's `stopped`
    // makes TS forget the NEW one → red.
    func testTheLatestStartWinsAndTheSupersededStreamEmitsNothing() async throws {
        let r = rig()
        let first = try await started(r)
        let second = try await started(r)
        XCTAssertEqual(first.stops, 1)
        XCTAssertEqual(second.stops, 0)
        first.callbacks.onVisibility(.hidden(.windowHidden))
        XCTAssertEqual(r.events.stream, [])
        second.callbacks.onVisibility(.hidden(.screenLocked))
        second.callbacks.onVisibility(.visible)
        XCTAssertEqual(
            r.events.stream,
            [
                DesktopEvent(event: "stream", token: "a", reason: "screen-locked", state: "hidden"),
                DesktopEvent(event: "stream", token: "a", state: "visible"),
            ]
        )
        XCTAssertTrue(r.streams.isActive)
    }

    func testExactlyOneStoppedEventPerStream() async throws {
        let r = rig()
        let handle = try await started(r)
        r.streams.stop(token: "a")
        handle.callbacks.onEnd(.failed(detail: "ice"))
        handle.callbacks.onEncoderStop(nil)
        XCTAssertEqual(
            r.events.stream,
            [DesktopEvent(event: "stream", token: "a", reason: "stopped", state: "stopped")]
        )
    }

    func testASidecarFailureStopsThePipelineAndSaysFailed() async throws {
        let r = rig()
        let handle = try await started(r)
        handle.callbacks.onEnd(.failed(detail: "ice"))
        XCTAssertEqual(handle.stops, 1)
        XCTAssertEqual(
            r.events.stream,
            [DesktopEvent(event: "stream", token: "a", reason: "failed", state: "stopped", detail: "ice")]
        )
        XCTAssertFalse(r.streams.isActive)
    }

    // live-video-enc-fix: an end with no cause is «unknown»; it used to say
    // «encoder», also for a capture that had failed.
    func testAnEndWithNoCauseNeverSaysEncoder() async throws {
        let r = rig()
        let handle = try await started(r)
        handle.callbacks.onEncoderStop(nil)
        XCTAssertEqual(r.events.stream.map(\.detail), ["unknown"])
    }

    // live-video-encoder: the cause of a failed end is in the helper log, not only
    // on the wire. Mutation: drop the `note` in `finish` → red.
    func testAFailedEndIsNotedWithItsCause() async throws {
        let clock = Clock()
        let latch = ActionLatch(clock: { clock.now })
        let factory = FakeFactory()
        let notes = Notes()
        let streams = LiveStreams(
            latch: latch, factory: factory, emit: { _ in },
            windowExists: { _ in true }, note: { notes.add($0) }
        )
        _ = latch.arm(token("a"), controls: ready)
        _ = try await streams.start(token: "a", offer: "v=0 offer")
        factory.made.last?.callbacks.onEncoderStop("capture-3821")
        XCTAssertEqual(notes.lines, ["helper live stop failed detail=capture-3821"])
    }

    // The sidecar's end stops the encoder BEFORE its own `onEnd` is delivered.
    func testAnEncoderStopCausedByASidecarFailureKeepsTheSidecarsDetail() async throws {
        let r = rig()
        let handle = try await started(r)
        handle.callbacks.onEncoderStop("sidecar-exit")
        handle.callbacks.onEnd(.failed(detail: "sidecar-exit"))
        XCTAssertEqual(r.events.stream.map(\.detail), ["sidecar-exit"])
    }

    func testAnAnswerThatNeverComesIsNoted() async throws {
        let clock = Clock()
        let latch = ActionLatch(clock: { clock.now })
        let factory = FakeFactory()
        factory.answer = nil
        let notes = Notes()
        let streams = LiveStreams(
            latch: latch, factory: factory, emit: { _ in },
            windowExists: { _ in true }, answerTimeout: 0.05,
            note: { line in notes.add(line) }
        )
        _ = latch.arm(token("a"), controls: ready)
        _ = await code { _ = try await streams.start(token: "a", offer: "o") }
        XCTAssertEqual(notes.lines, ["helper live start failed detail=answer-timeout"])
    }

    func testACaptureThatNeverRunsSaysFailed() async throws {
        let r = rig()
        r.factory.captureRuns = false
        let handle = try await started(r)
        handle.callbacks.onConnected()
        try await until("the failed end") { r.events.stream.count == 1 }
        XCTAssertEqual(r.events.stream.map(\.reason), ["failed"])
        XCTAssertEqual(r.events.stream.map(\.detail), ["capture"])
        XCTAssertEqual(handle.stops, 1)
    }

    // Mutation: keep the fixed «capture» detail in `connected` → red.
    func testACaptureThatFailsToStartSaysWhy() async throws {
        let r = rig()
        r.factory.captureError = CaptureFailed(detail: "capture-connection-4097")
        let handle = try await started(r)
        handle.callbacks.onConnected()
        try await until("the failed end") { r.events.stream.count == 1 }
        XCTAssertEqual(r.events.stream.map(\.reason), ["failed"])
        XCTAssertEqual(r.events.stream.map(\.detail), ["capture-connection-4097"])
    }

    // MARK: - the indicator

    func testTheStatusMenuSaysSoWhileAStreamRuns() {
        var view = statusView([token("a")], now: 0)
        XCTAssertFalse(statusMenu(view).contains(.info(LIVE_VIEW_MENU_TEXT)))
        view.liveView = true
        let menu = statusMenu(view)
        XCTAssertTrue(menu.contains(.info("◉ Live view on a phone")))
        // Stop stays reachable.
        XCTAssertTrue(menu.contains(.stop))
    }

    // Each live view left its capture pipeline behind for the life of the helper: the
    // pipeline's own `onStop` held it (`PipelineBox`). What only the pipeline keeps
    // (`stillLeased`) must go when the stream is stopped and dropped.
    // Mutation: a strong `PipelineBox.pipeline` → red.
    func testAStoppedStreamLeavesNoPipelineBehind() {
        final class Canary {}
        weak var alive: Canary?
        autoreleasepool {
            let canary = Canary()
            alive = canary
            let stream = SidecarLiveStream(
                executable: "/nonexistent", token: "t", window: 1,
                stillLeased: { withExtendedLifetime(canary) { true } },
                callbacks: LiveStreamCallbacks(
                    onAnswer: { _ in }, onConnected: {}, onVisibility: { _ in },
                    onEnd: { _ in }, onEncoderStop: { _ in })
            )
            XCTAssertNotNil(alive)
            stream.stop()
        }
        let deadline = Date().addingTimeInterval(5)
        while alive != nil, Date() < deadline { RunLoop.current.run(until: Date() + 0.01) }
        XCTAssertNil(alive, "the pipeline outlived its stream")
    }
}
