import XCTest

@testable import tentacle_voice

/// Review round 2, MEDIUM 1: every flag is taken out of argv before the mode
/// switch, so a `voice.*` flag can never reach it as `rest.first` and print
/// `unknown mode` (exit 2). The parse is pure, so this needs no mic and no spawn.
final class VoiceArgumentsTests: XCTestCase {
    func testEveryFlagIsTakenOutOfRest() {
        let parsed = VoiceArguments.parse([
            "--models-dir", "/models",
            "--engine", "whisper",
            "--input", "builtin",
            "--duplex", "full",
            "--tts-voice", "com.apple.speech.synthesis.voice.Alice",
            "--tts-rate", "1.5",
            "--bargein-floor", "-45",
            "--earcon", "off",
            "--no-voice-processing",
            "--lang", "it",
            "--yes",
            "status",
        ])
        XCTAssertEqual(parsed.modelsDir, "/models")
        XCTAssertEqual(parsed.engine, "whisper")
        XCTAssertEqual(parsed.input, "builtin")
        XCTAssertEqual(parsed.duplex, .full)
        XCTAssertEqual(parsed.voiceIdentifier, "com.apple.speech.synthesis.voice.Alice")
        XCTAssertEqual(parsed.rate, 1.5)
        XCTAssertEqual(parsed.bargeInFloor, -45)
        XCTAssertFalse(parsed.earcon)
        XCTAssertFalse(parsed.voiceProcessing)
        XCTAssertEqual(parsed.language, .it)
        XCTAssertTrue(parsed.yes)
        XCTAssertEqual(parsed.rest, ["status"])
    }

    /// The R1-2 regression: these four used to survive into `rest`, so the mode
    /// switch read `--tts-voice` as the mode and exited 2 with `unknown mode`.
    /// Mutation: drop one `takeValue` line above => this goes red.
    func testTheV3FlagsAloneLeaveNoMode() {
        let parsed = VoiceArguments.parse([
            "--tts-voice", "x",
            "--tts-rate", "1.1",
            "--bargein-floor", "-50",
            "--earcon", "off",
        ])
        XCTAssertEqual(parsed.rest, [])
        XCTAssertEqual(parsed.voiceIdentifier, "x")
        XCTAssertEqual(parsed.rate, 1.1)
        XCTAssertEqual(parsed.bargeInFloor, -50)
        XCTAssertFalse(parsed.earcon)
    }

    func testDefaultsWithNoArguments() {
        let parsed = VoiceArguments.parse([])
        XCTAssertEqual(parsed.engine, "apple")
        XCTAssertEqual(parsed.input, "default")
        XCTAssertEqual(parsed.duplex, .auto)
        XCTAssertTrue(parsed.voiceProcessing)
        XCTAssertNil(parsed.voiceIdentifier)
        XCTAssertNil(parsed.rate)
        XCTAssertNil(parsed.bargeInFloor)
        XCTAssertTrue(parsed.earcon)
        XCTAssertEqual(parsed.language, .auto)
        XCTAssertFalse(parsed.yes)
        XCTAssertEqual(parsed.rest, [])
    }

    func testBothYesSpellingsAndAnUnparsableRate() {
        let parsed = VoiceArguments.parse(["-y", "--tts-rate", "fast", "setup"])
        XCTAssertTrue(parsed.yes)
        // `Double("fast") ?? 1`: the flag itself is still stripped.
        XCTAssertEqual(parsed.rate, 1)
        XCTAssertEqual(parsed.rest, ["setup"])
    }
}
