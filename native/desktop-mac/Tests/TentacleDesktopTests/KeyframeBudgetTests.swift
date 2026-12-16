import CoreMedia
import CoreText
import CoreVideo
import Foundation
import VideoToolbox
import XCTest

@testable import tentacle_desktop

/// E10, in-repo (docs/feat/live-lv1.md LV1a step 3): the REAL VideoToolbox
/// session, on the synthetic E9 page (1920×1080 text scrolled 4 px/frame, the
/// worst case), start + 2 forced IDRs + a resume, asserting the shipped default
/// keeps EVERY keyframe inside `idrBudgetBytes` at 6 Mbit/s — including both
/// half→full-resolution ramp ends (Review #1).
///
/// Bytes out are the assertion, never a property's `status`: E9 measured VT
/// accepting `DataRateLimits` and ignoring it for keyframes.
///
/// `TENTACLE_KEYFRAME_SWEEP=1 bun run desktop:test --filter KeyframeBudgetTests`
/// prints the candidate (i) QP-floor sweep that chose `STREAM_START_QP_FLOOR`.
/// On a machine with no hardware encoder (a VM, CI) the test `XCTSkip`s.
final class KeyframeBudgetTests: XCTestCase {
    private let bitrate = 6_000_000
    private let budget = idrBudgetBytes(targetBitrate: 6_000_000)

    // The shipped default: EVERY keyframe that leaves the encoder fits 200 ms of
    // a 6 Mbit/s link — not only the ones the policy asks for, but any the
    // encoder produces on its own, and at BOTH half→full-res ramp ends
    // (docs/feat/live-lv1.md Review #1, HIGH: the start ramp end was an unasked,
    // floorless IDR and the resume ramp end a P-frame under an older SPS).
    func testEveryKeyframeFitsTheBudgetAtSixMegabits() throws {
        let run = try encode(floor: STREAM_START_QP_FLOOR)
        XCTAssertEqual(
            run.idrs.map(\.label),
            ["start", "ramp@30", "forced@50", "forced@70", "resume", "ramp@125"],
            "start, the start ramp end, 2 forced, resume, the resume ramp end"
        )
        // …and it is not vacuous: an IDR really was produced each time.
        XCTAssertEqual(run.keyframeMisses, 0, "a forced IDR came out as a non-keyframe")
        XCTAssertTrue(
            run.unforcedScaleChanges.isEmpty,
            "a resolution change with no IDR: \(run.unforcedScaleChanges)"
        )
        XCTAssertGreaterThanOrEqual(run.keyframes.count, run.idrs.count)
        for keyframe in run.keyframes {
            XCTAssertLessThanOrEqual(
                keyframe.bytes, budget,
                "\(keyframe.label) at scale \(keyframe.scale) is "
                    + "\(keyframe.bytes) B > budget \(budget) B"
            )
        }
    }

    // live-video-hd: the HD profile (2560 px, 20 Mbit/s, no half-res start) keeps
    // EVERY keyframe inside 200 ms of ITS link (500 KB) at the HD start floor.
    func testEveryKeyframeFitsTheBudgetAtTwentyMegabitsHd() throws {
        let hd = StreamProfile.hd
        let hdBudget = idrBudgetBytes(targetBitrate: hd.targetBps)
        let run = try encode(floor: hd.startQpFloor, profile: hd)
        XCTAssertEqual(
            run.idrs.map(\.label), ["start", "forced@50", "forced@70", "resume"],
            "no half-res ramp: start, 2 forced, resume"
        )
        XCTAssertEqual(run.keyframeMisses, 0)
        XCTAssertTrue(run.keyframes.allSatisfy { $0.scale == 1.0 })
        for keyframe in run.keyframes {
            XCTAssertLessThanOrEqual(
                keyframe.bytes, hdBudget,
                "\(keyframe.label) is \(keyframe.bytes) B > budget \(hdBudget) B"
            )
        }
    }

    // TENTACLE_KEYFRAME_SWEEP=1: the HD floor sweep that chose HD_STREAM_START_QP_FLOOR.
    func testTheHdSweepIsPrintedWhenAsked() throws {
        guard ProcessInfo.processInfo.environment["TENTACLE_KEYFRAME_SWEEP"] != nil else {
            throw XCTSkip("set TENTACLE_KEYFRAME_SWEEP=1 to print the HD QP-floor sweep")
        }
        let hdBudget = idrBudgetBytes(targetBitrate: StreamProfile.hd.targetBps)
        for floor in [0, 14, 18, 22, 26, 30, 34] {
            let run = try encode(floor: floor, profile: .hd)
            let sizes = run.keyframes.map { "\($0.label)=\($0.bytes)" }.joined(separator: " ")
            FileHandle.standardError.write(
                Data("HDSWEEP floor=\(floor) over=\(run.keyframes.filter { $0.bytes > hdBudget }.count) \(sizes)\n".utf8)
            )
        }
    }

    // Mutation check for the budget test itself (E9's 133–865 KB): with the
    // control disabled — floor 0, full resolution — the assertion above fails.
    // Run with `TENTACLE_KEYFRAME_SWEEP=1` and read the printed table.
    func testTheSweepIsPrintedWhenAsked() throws {
        guard ProcessInfo.processInfo.environment["TENTACLE_KEYFRAME_SWEEP"] != nil else {
            throw XCTSkip("set TENTACLE_KEYFRAME_SWEEP=1 to print the QP-floor sweep")
        }
        for floor in [0, 28, 34, 38, 40, 44] {
            let run = try encode(floor: floor)
            let sizes = run.keyframes.map { "\($0.label)=\($0.bytes)" }.joined(separator: " ")
            FileHandle.standardError.write(
                Data("SWEEP floor=\(floor) over=\(run.keyframes.filter { $0.bytes > budget }.count) \(sizes)\n".utf8)
            )
        }
    }

    // MARK: - the run

    private struct Idr {
        var label: String
        var bytes: Int
        var scale: Double
    }

    private struct Run {
        /// The keyframes the policy asked for, in submission order.
        var idrs: [Idr] = []
        /// EVERY access unit that came out as a keyframe, asked or not: the
        /// bytes a receiver pays for, which is what the budget is about.
        var keyframes: [Idr] = []
        var keyframeMisses = 0
        /// Frames whose scale changed with no IDR on the new session.
        var unforcedScaleChanges: [String] = []
    }

    /// Drive the real encoder through the real policy: the same decisions the
    /// pipeline makes, on the same geometry (`STREAM_MAX_EDGE` of the E9 page),
    /// so the number measured is the number shipped.
    private func encode(floor: Int, profile: StreamProfile = .auto) throws -> Run {
        let bitrate = profile.targetBps
        let pageWidth = 1920.0
        let page = SyntheticPage(width: 1920, height: 1080)
        let full = targetPixelSize(
            frame: CGRect(x: 0, y: 0, width: pageWidth, height: 1080), maxEdge: profile.maxEdge,
            scale: profile == .auto ? nil : 2
        )
        // The capture buffer is the page; the encoder's is the stream's size.
        let captureScale = full.width / pageWidth
        var encoders: [Int: VideoEncoder] = [:]
        func encoder(_ scale: Double) -> VideoEncoder? {
            let key = Int((scale * 100).rounded())
            if let existing = encoders[key] { return existing }
            let size = scaledSize(full, scale: scale)
            guard let made = VideoEncoder(size: size, bitrate: bitrate, fps: STREAM_FPS) else {
                return nil
            }
            encoders[key] = made
            return made
        }
        guard encoder(1) != nil else {
            throw XCTSkip("no hardware H.264 encoder on this machine")
        }

        var run = Run()
        let scaler = PixelScaler()
        var state = KeyframeState(qpFloor: floor)
        // Requests ≥ 0.5 s apart (20 frames), so none is coalesced away, and
        // none sits on a ramp end (frame 30, and 125 after the resume at 95).
        let events: [Int: StreamKeyEvent] = [50: .keyframeRequest, 70: .keyframeRequest,
                                             95: .resume]
        let totalFrames = 140
        var lastScale: Double?
        for frame in 0..<totalFrames {
            let now = Double(frame) / Double(STREAM_FPS)
            let label: String?
            let event: StreamKeyEvent
            if frame == 0 {
                event = .start
                label = "start"
            } else if let forced = events[frame] {
                event = forced
                label = forced == .resume ? "resume" : "forced@\(frame)"
            } else if frame == 30 || frame == 125 {
                // A ramp end reaches the pipeline as an ORDINARY frame
                // (`encodeLast(.frame)`): the policy owes the full-res IDR.
                event = .frame
                label = "ramp@\(frame)"
            } else {
                event = .frame
                label = nil
            }
            let (decision, nextState) = keyframeDecision(
                event, state: state, targetBitrate: bitrate, now: now,
                halfResSeconds: profile.halfResSeconds
            )
            state = nextState
            guard let active = encoder(decision.scale), let buffer = page.next(scroll: frame * 4),
                let source = scaler.scale(buffer, to: decision.scale * captureScale)
            else { return run }
            var output: (keyframe: Bool, bytes: Int)?
            let asked = decision.forceIdr
            let scale = decision.scale
            let produced = expectation(description: "frame \(frame)")
            let accepted = active.encode(
                source,
                pts: CMTime(value: Int64(now * 1000), timescale: 1000),
                forceIdr: asked,
                qpFloor: decision.qpFloor
            ) { unit in
                output = (unit.isKeyframe, unit.data.count)
                produced.fulfill()
            }
            XCTAssertTrue(accepted, "frame \(frame) was not accepted by the encoder")
            let waited = XCTWaiter.wait(for: [produced], timeout: 5)
            XCTAssertEqual(waited, XCTWaiter.Result.completed, "no access unit for frame \(frame)")
            guard waited == XCTWaiter.Result.completed else { return run }
            guard let output else { continue }
            if let previous = lastScale, previous != scale, !output.keyframe {
                // A resolution change with no IDR: the receiver's last picture
                // was coded under another SPS, so it cannot decode this one.
                run.unforcedScaleChanges.append("frame@\(frame) \(previous)→\(scale)")
            }
            lastScale = scale
            if output.keyframe {
                run.keyframes.append(
                    Idr(label: label ?? "unasked@\(frame)", bytes: output.bytes, scale: scale)
                )
            }
            if let label, asked {
                if output.keyframe {
                    run.idrs.append(Idr(label: label, bytes: output.bytes, scale: scale))
                } else {
                    run.keyframeMisses += 1
                }
            }
            // The pipeline feeds EVERY access unit to the policy (`deliver`), so
            // the floor this run learns with is the one the pipeline would have.
            let (_, learned) = keyframeDecision(
                .accessUnit(bytes: output.bytes, keyframe: output.keyframe),
                state: state,
                targetBitrate: bitrate,
                now: now,
                halfResSeconds: profile.halfResSeconds
            )
            state = learned
        }
        encoders.values.forEach { $0.invalidate() }
        return run
    }
}

// MARK: - the synthetic E9 page

/// 1920×1080 of small text, scrolled a few pixels per frame: the content E9
/// measured 133–865 KB IDRs on. Rendered into a BGRA buffer and transferred to
/// the encoder's 420v format, exactly like the capture path's buffers.
final class SyntheticPage {
    private let width: Int
    private let height: Int
    private let source: CVPixelBuffer?
    private let destination: CVPixelBuffer?
    private let transfer: VTPixelTransferSession?
    private let lines: [CTLine]

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
        let word = "the quick brown fox jumps over the lazy dog 0123456789 ][{}"
        var made: [CTLine] = []
        let font = CTFontCreateWithName("Menlo" as CFString, 18, nil)
        for index in 0..<42 {
            let text = String(format: "%03d %@ %@", index, word, word)
            let attributes: [NSAttributedString.Key: Any] = [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String):
                    CGColor(red: 0, green: 0, blue: 0, alpha: 1),
            ]
            made.append(
                CTLineCreateWithAttributedString(
                    NSAttributedString(string: text, attributes: attributes)
                )
            )
        }
        lines = made
        source = Self.make(width, height, kCVPixelFormatType_32BGRA)
        destination = Self.make(
            width, height, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        )
        var session: VTPixelTransferSession?
        VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &session)
        transfer = session
    }

    private static func make(_ width: Int, _ height: Int, _ format: OSType) -> CVPixelBuffer? {
        var buffer: CVPixelBuffer?
        let created = CVPixelBufferCreate(
            nil, width, height, format,
            [
                kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
                kCVPixelBufferCGImageCompatibilityKey: true,
            ] as CFDictionary, &buffer
        )
        return created == kCVReturnSuccess ? buffer : nil
    }

    /// The page scrolled down by `scroll` pixels, as a 420v buffer.
    func next(scroll: Int) -> CVPixelBuffer? {
        guard let source, let destination, let transfer else { return nil }
        CVPixelBufferLockBaseAddress(source, [])
        defer { CVPixelBufferUnlockBaseAddress(source, []) }
        guard
            let base = CVPixelBufferGetBaseAddress(source),
            let context = CGContext(
                data: base,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: CVPixelBufferGetBytesPerRow(source),
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
                    | CGBitmapInfo.byteOrder32Little.rawValue
            )
        else { return nil }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.textMatrix = .identity
        let offset = CGFloat(scroll % max(1, height))
        for (index, line) in lines.enumerated() {
            let y = CGFloat(height - 30 - index * 24) + offset
            guard y > -30, y < CGFloat(height) + 30 else { continue }
            context.textPosition = CGPoint(x: 8, y: y)
            CTLineDraw(line, context)
        }
        guard VTPixelTransferSessionTransferImage(transfer, from: source, to: destination) == noErr
        else { return nil }
        return destination
    }
}
