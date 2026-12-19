import XCTest

@testable import tentacle_desktop

/// The start/stop handshake (docs/feat/live-lv1.md Review #2). `start()` awaits
/// ScreenCaptureKit for a while and `stop()` can land anywhere in the middle —
/// LV1c calls it from the lease latch's thread, the watchdog from the pipeline's
/// own queue. What is asserted is the property the leak needed: a `startCapture`
/// that finishes AFTER `stop()` adopts nothing, and the first `stop()` is the
/// only one that tears anything down.
///
/// Generic over the handle, so no screen capture and no TCC grant is needed.
final class StreamLifecycleTests: XCTestCase {
    private final class Handle {}

    // Mutation: adopt the started capture regardless of `stopped` (exactly what
    // the pre-fix `start()` did — `self.stream = stream` after the await) → a
    // `stop()` during `startCapture()` leaves capture, the tick timer and the
    // power assertion running for the life of the helper (this is red).
    func testACaptureThatFinishesStartingAfterStopIsNotAdopted() {
        let lifecycle = StreamLifecycle<Handle>()
        let started = Handle()
        lifecycle.arm()
        XCTAssertTrue(lifecycle.markStopped(), "the stop() that landed mid-start wins")
        XCTAssertFalse(
            lifecycle.adopt(started),
            "a capture that finished starting after stop() must not be adopted"
        )
        XCTAssertNil(lifecycle.takeResources().handle)
        XCTAssertFalse(lifecycle.isRunning, "nothing is left running")
    }

    // The tick timer and the assertion are the other two resources the leak held.
    func testTheTickTimerAndTheAssertionAreRefusedAfterStop() {
        let lifecycle = StreamLifecycle<Handle>()
        lifecycle.arm()
        XCTAssertTrue(lifecycle.markStopped())
        // Resumed before it is cancelled: a suspended dispatch source traps when
        // it is released, and `start()` resumes its timer before adopting it.
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.resume()
        defer { timer.cancel() }
        XCTAssertFalse(lifecycle.adopt(tick: timer), "no tick after stop()")
        XCTAssertFalse(lifecycle.adopt(assertion: 4242), "no NoDisplaySleep after stop()")
        let taken = lifecycle.takeResources()
        XCTAssertNil(taken.timer)
        XCTAssertEqual(taken.assertion, 0)
    }

    // The armed→running→stopped order the pipeline uses, and the rule that a
    // second stop path finds nothing left to release.
    func testStopTearsDownExactlyOnce() {
        let lifecycle = StreamLifecycle<Handle>()
        lifecycle.arm()
        let handle = Handle()
        XCTAssertTrue(lifecycle.adopt(handle))
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.resume()
        XCTAssertTrue(lifecycle.adopt(tick: timer))
        XCTAssertTrue(lifecycle.adopt(assertion: 4242))
        XCTAssertTrue(lifecycle.isRunning)
        XCTAssertTrue(lifecycle.markStopped())
        let first = lifecycle.takeResources()
        XCTAssertTrue(first.handle === handle, "the capture is stopped by the winner")
        XCTAssertNotNil(first.timer)
        XCTAssertEqual(first.assertion, 4242)
        first.timer?.cancel()
        // Every later stop path is a no-op: nothing left to cancel or release.
        XCTAssertFalse(lifecycle.markStopped())
        let second = lifecycle.takeResources()
        XCTAssertNil(second.handle)
        XCTAssertNil(second.timer)
        XCTAssertEqual(second.assertion, 0)
        XCTAssertFalse(lifecycle.isRunning)
    }

    // A `stop()` that lands BEFORE `start()` (a lease that dies during setup,
    // LV1c's `stream_stop`, LV1b's sidecar gone) is RECORDED, and the `start()`
    // that follows refuses to arm — so nothing is adopted and nothing runs.
    // Review round 2: `arm()` used to clear the stop unconditionally, so the
    // stage was re-armed and capture, the tick timer and `NoDisplaySleep` all
    // started for a pipeline that had already been stopped.
    func testAStopBeforeStartIsRecordedAndRefusesToArm() {
        let lifecycle = StreamLifecycle<Handle>()
        XCTAssertTrue(lifecycle.isStopped, "idle counts as stopped: nothing runs yet")
        XCTAssertTrue(lifecycle.markStopped(), "the stop is recorded, not dropped")
        XCTAssertFalse(lifecycle.arm(), "a later start() may not arm over a stop")
        XCTAssertTrue(lifecycle.isStopped)
        XCTAssertFalse(lifecycle.adopt(Handle()), "a later start() adopts nothing")
        XCTAssertFalse(lifecycle.isRunning)
    }

    // The handshake is on the latch thread AND on `queue`: exactly one of many
    // concurrent stops may win, or one capture would be stopped twice.
    func testConcurrentStopsHaveExactlyOneWinner() {
        let lifecycle = StreamLifecycle<Handle>()
        lifecycle.arm()
        let handle = Handle()
        XCTAssertTrue(lifecycle.adopt(handle))
        let lock = NSLock()
        var winners = 0
        DispatchQueue.concurrentPerform(iterations: 64) { _ in
            if lifecycle.markStopped() {
                lock.lock()
                winners += 1
                lock.unlock()
            }
        }
        XCTAssertEqual(winners, 1, "one stop wins")
        XCTAssertTrue(lifecycle.takeResources().handle === handle)
    }

    // MARK: - the capture-stopped path (Review #3)

    private func makePipeline() -> StreamPipeline {
        StreamPipeline(
            token: "token",
            window: 1,
            stillLeased: { true },
            sink: { _ in },
            onVisibility: { _ in }
        )
    }

    // Mutation: drop the `SCStreamDelegate` callback → `responds(to:)` is false
    // and a capture that died (grant revoked, display reconfigured) is streamed
    // as a frozen «live» window off the repeat timer, assertion held (red
    // before the fix: the method did not exist).
    func testTheCaptureAnswersTheCaptureStoppedCallback() {
        XCTAssertTrue(
            ScreenKitCapture.instancesRespond(to: NSSelectorFromString("stream:didStopWithError:")),
            "a capture that died must reach the pipeline"
        )
    }

    // The pipeline-level property of Review round 2: `start()` arms at its
    // ENTRY point, before its first await, so a `stop()` that lands before it
    // is reached wins and the pipeline never starts (no capture, no tick, no
    // power assertion). Mutation: arm after the first await, or let `arm()`
    // clear a recorded stop → `start()` goes on to ScreenCaptureKit and throws
    // here (red).
    func testAPipelineStoppedBeforeStartNeverStarts() async throws {
        let pipeline = makePipeline()
        pipeline.stop()
        try await pipeline.start()
        XCTAssertTrue(pipeline.lifecycle.isStopped, "the stop before start() still wins")
        XCTAssertFalse(pipeline.isRunning, "a pipeline stopped before start() stays stopped")
        XCTAssertNil(pipeline.lifecycle.takeResources().handle, "no capture was adopted")
    }

    // …and the callback does the thing the leak needed: it stops, so no tick,
    // no repeat-encoded frozen frame and no power assertion survive it.
    // Mutation: empty `captureStopped()` → this is red.
    func testACaptureThatStopsUnderUsStopsThePipeline() {
        let pipeline = makePipeline()
        pipeline.lifecycle.arm()
        XCTAssertFalse(pipeline.lifecycle.isStopped)
        pipeline.captureStopped()
        XCTAssertTrue(pipeline.lifecycle.isStopped)
        XCTAssertFalse(pipeline.isRunning)
    }

    // MARK: - LV1b: the stop callback and the peer's bitrate

    private func makePipeline(onStop: @escaping () -> Void) -> StreamPipeline {
        StreamPipeline(
            token: "token", window: 1, stillLeased: { true }, sink: { _ in },
            onVisibility: { _ in }, onStop: onStop
        )
    }

    // Mutation: call `onStop` outside the `markStopped()` winner → count is 2.
    func testOnStopFiresExactlyOnce() {
        var calls = 0
        let pipeline = makePipeline(onStop: { calls += 1 })
        pipeline.lifecycle.arm()
        pipeline.stop()
        pipeline.captureStopped()
        XCTAssertEqual(calls, 1)
    }

    func testAStopBeforeStartStillTellsTheOwner() async throws {
        var calls = 0
        let pipeline = makePipeline(onStop: { calls += 1 })
        pipeline.stop()
        try await pipeline.start()
        XCTAssertEqual(calls, 1)
    }

    func testSetTargetBitrateIsClampedAndReadByThePolicy() {
        let pipeline = makePipeline()
        XCTAssertEqual(pipeline.policyTargetBitrate, STREAM_TARGET_BITRATE)
        pipeline.setTargetBitrate(2_500_000)
        XCTAssertEqual(pipeline.policyTargetBitrate, 2_500_000)
        pipeline.setTargetBitrate(10)
        XCTAssertEqual(pipeline.policyTargetBitrate, STREAM_MIN_BITRATE)
        pipeline.setTargetBitrate(99_000_000)
        XCTAssertEqual(pipeline.policyTargetBitrate, STREAM_MAX_BITRATE)
    }
}

// live-video-encoder: a stream that ends reports WHY, not a default.
final class StreamStopCauseTests: XCTestCase {
    private func pipeline(leased: @escaping () -> Bool = { true }) -> StreamPipeline {
        StreamPipeline(
            token: "t", window: 1, stillLeased: leased, sink: { _ in }, onVisibility: { _ in }
        )
    }

    func testACaptureTheOsEndedNamesItsErrorCode() {
        let p = pipeline()
        p.lifecycle.arm()
        p.captureStopped(NSError(domain: "com.apple.ScreenCaptureKit.SCStreamErrorDomain", code: -3821))
        XCTAssertEqual(p.stopCause, "capture-3821")
    }

    // 19/12: the owner's failure (4097), and how ScreenCaptureKit says it (-3805).
    func testALostConnectionIsNamedSo() {
        XCTAssertEqual(captureCause(NSError(domain: NSCocoaErrorDomain, code: 4097)), "capture-connection-4097")
        XCTAssertEqual(
            captureCause(NSError(domain: "com.apple.ScreenCaptureKit.SCStreamErrorDomain", code: -3805)),
            "capture-connection-3805"
        )
        XCTAssertEqual(captureCause(CaptureTimeout()), "capture-timeout")
        // Another domain's 4097 says nothing about the capture service.
        XCTAssertFalse(captureConnectionLost(NSError(domain: "x", code: 4097)))
    }

    func testTheFirstStopKeepsItsCause() {
        let p = pipeline()
        p.lifecycle.arm()
        p.captureStopped(NSError(domain: "x", code: -3815))
        p.captureStopped(NSError(domain: "x", code: 1))
        p.stop()
        XCTAssertEqual(p.stopCause, "capture-3815")
    }

    func testAnOutsideStopHasNoCause() {
        let p = pipeline()
        p.lifecycle.arm()
        p.stop()
        XCTAssertNil(p.stopCause)
    }

    func testAnEndedLeaseIsNamedLease() {
        let p = pipeline(leased: { false })
        p.lifecycle.arm()
        p.requestKeyframe()
        let done = expectation(description: "stopped")
        DispatchQueue.global().async {
            while p.stopCause == nil { usleep(1000) }
            done.fulfill()
        }
        wait(for: [done], timeout: 2)
        XCTAssertEqual(p.stopCause, "lease")
    }
}
