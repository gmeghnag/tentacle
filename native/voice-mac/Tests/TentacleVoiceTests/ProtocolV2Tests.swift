import XCTest

@testable import tentacle_voice

/// Protocol v2 (docs/feat/voice-mac-engine.md): a strict superset of v1.
final class ProtocolV2Tests: XCTestCase {
    func testEveryV2CommandRoundTrips() {
        let cases: [Command] = [
            .listen(id: 7, lang: .auto),
            .listen(id: 7, lang: .it),
            .listen(id: 7, lang: .en),
            .unlisten(id: 7),
            .speak(seq: 3, text: "Ciao, \"mondo\"\nsecond line", lang: .it),
            .speak(seq: 4, text: "hello", lang: .en),
            .hush,
        ]
        for command in cases {
            XCTAssertEqual(decodeCommand(encodeCommandForTest(command)), .success(command))
        }
    }

    func testReadyCarriesTheVersion() {
        XCTAssertEqual(VOICE_PROTOCOL_VERSION, 4)
        XCTAssertTrue(encode(.ready(engine: "e", device: "d")).contains("\"v\":4"))
    }

    /// fix/voice-listen-language: a conversation listens in the language the TUI
    /// sent, as a dictation does. It used to be `.auto` whatever was configured,
    /// so Italian on an English Mac was transcribed as English.
    func testAListenOpensItsTakeInTheLanguageItCarries() throws {
        for language in Language.allCases {
            let line = "{\"t\":\"listen\",\"id\":7,\"mode\":\"continuous\",\"lang\":\"\(language.rawValue)\"}"
            XCTAssertEqual(
                try decodeCommand(line).get().take,
                TakeRequest(id: 7, language: language, continuous: true))
            XCTAssertEqual(
                Command.start(id: 8, lang: language).take,
                TakeRequest(id: 8, language: language, continuous: false))
        }
        XCTAssertNil(Command.stop(id: 7).take)
    }

    func testV3DuplexCommandAndFields() {
        XCTAssertEqual(decodeCommand(encodeCommandForTest(.duplex(mode: .half))), .success(.duplex(mode: .half)))
        XCTAssertEqual(decodeCommand(encodeCommandForTest(.duplex(mode: .auto))), .success(.duplex(mode: .auto)))
        // `full` is not requestable from the TUI; a missing mode is a bad request.
        for bad in ["{\"t\":\"duplex\",\"mode\":\"full\"}", "{\"t\":\"duplex\"}"] {
            if case .success = decodeCommand(bad) { XCTFail("accepted \(bad)") }
        }
        XCTAssertEqual(
            encode(.listening(id: 1, device: "Mic", duplex: "full")),
            "{\"t\":\"listening\",\"id\":1,\"device\":\"Mic\",\"duplex\":\"full\"}\n")
        XCTAssertEqual(
            encode(.route(reason: "duplex", vp: true, output: "X", duplex: "half")),
            "{\"t\":\"route\",\"reason\":\"duplex\",\"vp\":true,\"output\":\"X\",\"duplex\":\"half\"}\n")
    }

    func testV2MessagesEncodeWithStableKeyOrder() {
        XCTAssertEqual(encode(.utter(id: 5)), "{\"t\":\"utter\",\"id\":5}\n")
        XCTAssertEqual(encode(.speaking(seq: 2)), "{\"t\":\"speaking\",\"seq\":2}\n")
        XCTAssertEqual(encode(.spoken(seq: 2)), "{\"t\":\"spoken\",\"seq\":2}\n")
        XCTAssertEqual(encode(.bargein(seq: 2, ms: 96)), "{\"t\":\"bargein\",\"seq\":2,\"ms\":96}\n")
        XCTAssertEqual(
            encode(.route(reason: "config_change", vp: false, output: "AirPods")),
            "{\"t\":\"route\",\"reason\":\"config_change\",\"vp\":false,\"output\":\"AirPods\"}\n"
        )
        XCTAssertTrue(encode(.error(id: nil, code: .ttsFailed, message: "x")).contains("\"tts_failed\""))
        XCTAssertTrue(encode(.error(id: nil, code: .voiceMissing, message: "x")).contains("\"voice_missing\""))
    }

    /// The v1 lines are byte-identical to what the V1 helper wrote (golden).
    func testV1LinesAreUnchangedByteForByte() {
        XCTAssertEqual(encode(.listening(id: 1, device: "Mic")), "{\"t\":\"listening\",\"id\":1,\"device\":\"Mic\"}\n")
        XCTAssertEqual(encode(.vad(id: 1, ms: 32, p: 0.5)), "{\"t\":\"vad\",\"id\":1,\"ms\":32,\"p\":0.5000}\n")
        XCTAssertEqual(encode(.level(id: 1, dbfs: -40)), "{\"t\":\"level\",\"id\":1,\"dbfs\":-40.0000}\n")
        XCTAssertEqual(encode(.partial(id: 1, text: "a")), "{\"t\":\"partial\",\"id\":1,\"text\":\"a\"}\n")
        XCTAssertEqual(
            encode(.final(id: 1, text: "a", lang: "it", audioMs: 10, sttMs: 5)),
            "{\"t\":\"final\",\"id\":1,\"text\":\"a\",\"lang\":\"it\",\"audioMs\":10,\"sttMs\":5}\n"
        )
        XCTAssertEqual(
            encode(.error(id: 1, code: .noInput, message: "m")),
            "{\"t\":\"error\",\"id\":1,\"code\":\"no_input\",\"message\":\"m\"}\n"
        )
    }

    func testMalformedV2CommandsAreBadRequest() {
        let bad = [
            "{\"t\":\"listen\",\"id\":1}",  // no mode
            "{\"t\":\"listen\",\"id\":1,\"mode\":\"continuous\"}",  // v3: no language
            "{\"t\":\"listen\",\"id\":1,\"mode\":\"continuous\",\"lang\":\"fr\"}",
            "{\"t\":\"listen\",\"id\":1,\"mode\":\"push\"}",
            "{\"t\":\"speak\",\"text\":\"x\",\"lang\":\"it\"}",  // no seq
            "{\"t\":\"speak\",\"seq\":1,\"lang\":\"it\"}",  // no text
            "{\"t\":\"speak\",\"seq\":1,\"text\":\"x\",\"lang\":\"auto\"}",  // auto is not speakable
            "{\"t\":\"speak\",\"seq\":1,\"text\":\"x\",\"lang\":\"fr\"}",
            "{\"t\":\"unlisten\"}",
            "{\"t\":\"turn\",\"id\":1}",  // v4: the helper has no turn model to ask
            "{\"t\":\"teleport\",\"id\":1}",
        ]
        for line in bad {
            guard case .failure(.badRequest) = decodeCommand(line) else {
                return XCTFail("expected badRequest for \(line)")
            }
        }
    }
}
