import AVFoundation
import XCTest

@testable import tentacle_voice

/// docs/fix/voice-mode-stops-after-tool.md: the synthesizer hands MONO buffers
/// (22.05 kHz, sometimes Int16) to a player node wired to a STEREO mixer
/// (`Capture.startedEngine` connects it with `format: nil`). `scheduleBuffer`
/// raised `_outputFormat.channelCount == buffer.format.channelCount` — an
/// uncatchable NSException that killed the helper on the first `speak` (the
/// tool narration), so the conversation mode went off after every tool call.
/// An offline engine reproduces the exact wiring without audio hardware.
final class PlayerNodeOutTests: XCTestCase {
    private func ttsBuffer(_ common: AVAudioCommonFormat, rate: Double = 22050, frames: Int = 2205)
        -> AVAudioPCMBuffer
    {
        guard let format = AVAudioFormat(commonFormat: common, sampleRate: rate, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames))
        else { fatalError("cannot build a TTS-shaped buffer") }
        buffer.frameLength = AVAudioFrameCount(frames)
        for index in 0..<frames {
            let value = sin(Double(index) * 0.2) * 0.5
            if let data = buffer.floatChannelData {
                data[0][index] = Float(value)
            } else if let data = buffer.int16ChannelData {
                data[0][index] = Int16(value * Double(Int16.max))
            }
        }
        return buffer
    }

    /// The capture engine's wiring, on an offline stereo 48 kHz engine.
    private func engine(_ out: PlayerNodeOut) throws -> AVAudioEngine {
        let engine = AVAudioEngine()
        guard let render = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2) else {
            fatalError("no render format")
        }
        try engine.enableManualRenderingMode(.offline, format: render, maximumFrameCount: 4096)
        engine.attach(out.node)
        engine.connect(out.node, to: engine.mainMixerNode, format: nil)
        try engine.start()
        return engine
    }

    /// Render until `done` or a bound; returns the peak sample heard.
    private func render(_ engine: AVAudioEngine, until done: () -> Bool) throws -> Float {
        guard let out = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 4096)
        else { fatalError("no render buffer") }
        var peak: Float = 0
        for _ in 0..<64 where !done() {
            _ = try engine.renderOffline(4096, to: out)
            if let data = out.floatChannelData {
                for index in 0..<Int(out.frameLength) { peak = max(peak, abs(data[0][index])) }
            }
        }
        return peak
    }

    /// The exact property: a TTS-shaped buffer is scheduled without the
    /// channel-count exception AND is heard. (`.dataPlayedBack` completions are
    /// tied to a device clock and do not fire on an offline engine, so the
    /// render's peak is the "played" evidence.)
    private func assertPlays(_ common: AVAudioCommonFormat) throws {
        let out = PlayerNodeOut()
        let engine = try engine(out)
        defer { engine.stop() }
        let source = ttsBuffer(common)
        if let playable = out.playable(source) {
            XCTAssertEqual(playable.format, out.node.outputFormat(forBus: 0))
            XCTAssertGreaterThan(playable.frameLength, 0)
        } else {
            XCTFail("a TTS-shaped buffer was not convertible")
        }
        out.schedule(source) {}
        var rendered = 0
        let peak = try render(engine) {
            rendered += 1
            return rendered > 4
        }
        XCTAssertGreaterThan(peak, 0.05, "the TTS buffer was not heard")
    }

    func testMonoFloatTTSBufferPlaysOnAStereoMixer() throws {
        try assertPlays(.pcmFormatFloat32)
    }

    func testMonoInt16TTSBufferPlaysOnAStereoMixer() throws {
        try assertPlays(.pcmFormatInt16)
    }

    /// A buffer the converter yields nothing for is refused, not "completed".
    func testAnEmptyBufferIsRefusedAndNeverCompletes() throws {
        let out = PlayerNodeOut()
        let engine = try engine(out)
        defer { engine.stop() }
        var completed = false
        let accepted = out.schedule(ttsBuffer(.pcmFormatFloat32, frames: 0)) { completed = true }
        XCTAssertFalse(accepted)
        XCTAssertFalse(completed)
    }
}
