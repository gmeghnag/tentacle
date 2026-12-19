import { describe, expect, test } from "bun:test";
import {
  VOICE_PROTOCOL_VERSION,
  duplexCommand,
  encodeHelperLine,
  hushCommand,
  listenCommand,
  parseCommandLine,
  parseHelperLine,
  speakCommand,
  unlistenCommand,
} from "../src/voice-protocol.ts";

/** T10-a: protocol v3 — the conversation commands and messages (docs/feat/voice-tui-conversation.md). */
describe("T10-a voice-protocol v4", () => {
  test("the TUI speaks v4: `listen` carries the language", () => {
    expect(VOICE_PROTOCOL_VERSION).toBe(4);
  });

  test("the builders encode the exact lines the helper decodes (golden strings, Protocol.swift)", () => {
    expect(encodeHelperLine(listenCommand(4, "it"))).toBe(
      '{"t":"listen","id":4,"mode":"continuous","lang":"it"}\n',
    );
    expect(encodeHelperLine(unlistenCommand(4))).toBe('{"t":"unlisten","id":4}\n');
    expect(encodeHelperLine(speakCommand(7, 'say "hi"\n', "en"))).toBe(
      '{"t":"speak","seq":7,"text":"say \\"hi\\"\\n","lang":"en"}\n',
    );
    expect(encodeHelperLine(hushCommand())).toBe('{"t":"hush"}\n');
    expect(encodeHelperLine(duplexCommand("half"))).toBe('{"t":"duplex","mode":"half"}\n');
  });

  test("every command round-trips through the helper-side decoder", () => {
    for (const command of [
      listenCommand(1, "auto"),
      listenCommand(1, "it"),
      listenCommand(1, "en"),
      unlistenCommand(1),
      speakCommand(2, "ciao", "it"),
      hushCommand(),
      duplexCommand("auto"),
    ]) {
      const back = parseCommandLine(encodeHelperLine(command));
      expect(back).toEqual({ ok: true, message: command });
    }
  });

  test("a malformed conversation command is an error value", () => {
    for (const line of [
      '{"t":"listen","id":1}',
      // No language, or one the recogniser has no setting for: never a guess.
      '{"t":"listen","id":1,"mode":"continuous"}',
      '{"t":"listen","id":1,"mode":"continuous","lang":"fr"}',
      '{"t":"speak","seq":1,"text":"x","lang":"auto"}',
      '{"t":"speak","text":"x","lang":"it"}',
      '{"t":"duplex","mode":"full"}',
    ]) {
      expect(parseCommandLine(`${line}\n`)?.ok).toBe(false);
    }
  });

  test("every new helper message parses", () => {
    const parse = (o: unknown) => parseHelperLine(`${JSON.stringify(o)}\n`);
    expect(parse({ t: "utter", id: 3 })).toEqual({ ok: true, message: { t: "utter", id: 3 } });
    expect(parse({ t: "speaking", seq: 5 })).toEqual({
      ok: true,
      message: { t: "speaking", seq: 5 },
    });
    expect(parse({ t: "spoken", seq: 5 })).toEqual({ ok: true, message: { t: "spoken", seq: 5 } });
    expect(parse({ t: "bargein", seq: 5, ms: 220 })).toEqual({
      ok: true,
      message: { t: "bargein", seq: 5, ms: 220 },
    });
    expect(
      parse({ t: "route", reason: "config_change", vp: false, output: "AirPods", duplex: "full" }),
    ).toEqual({
      ok: true,
      message: {
        t: "route",
        reason: "config_change",
        vp: false,
        output: "AirPods",
        duplex: "full",
      },
    });
    expect(parse({ t: "listening", id: 1, device: "Mic", duplex: "half" })).toEqual({
      ok: true,
      message: { t: "listening", id: 1, device: "Mic", duplex: "half" },
    });
  });

  test("`duplex` is optional and an unknown value is dropped, not refused", () => {
    const back = parseHelperLine(
      `${JSON.stringify({ t: "listening", id: 1, device: "Mic", duplex: "both" })}\n`,
    );
    expect(back).toEqual({ ok: true, message: { t: "listening", id: 1, device: "Mic" } });
  });

  test("an incomplete new message is an error value", () => {
    for (const o of [{ t: "utter" }, { t: "spoken" }, { t: "bargein", seq: 1 }, { t: "route" }]) {
      expect(parseHelperLine(`${JSON.stringify(o)}\n`)?.ok).toBe(false);
    }
  });
});
