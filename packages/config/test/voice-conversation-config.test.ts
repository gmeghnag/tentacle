import { describe, expect, test } from "bun:test";
import { FileConfigSchema } from "../src/schema.ts";

/** The conversation-mode keys of the `voice` block (docs/feat/voice-tui-conversation.md). */
const ok = (voice: unknown): boolean => FileConfigSchema.safeParse({ voice }).success;

describe("voice conversation keys", () => {
  test("every key is accepted at a valid value", () => {
    expect(
      ok({
        enabled: true,
        reasoningOff: false,
        conversationKey: "ctrl+g",
        tts: "off",
        ttsVoice: "com.apple.voice.compact.it-IT.Alice",
        ttsRate: 1.25,
        bargeIn: false,
        bargeInThreshold: -45,
        earcon: false,
        conversationIdleMinutes: 30,
        conversationSilenceMs: 2000,
      }),
    ).toBe(true);
  });

  test("out-of-range and malformed values are refused, not clamped", () => {
    expect(ok({ ttsRate: 0.4 })).toBe(false);
    expect(ok({ ttsRate: 2.1 })).toBe(false);
    expect(ok({ bargeInThreshold: -71 })).toBe(false);
    expect(ok({ bargeInThreshold: -19 })).toBe(false);
    expect(ok({ bargeInThreshold: -45.5 })).toBe(false);
    expect(ok({ conversationIdleMinutes: 0 })).toBe(false);
    expect(ok({ conversationIdleMinutes: 121 })).toBe(false);
    expect(ok({ conversationSilenceMs: 299 })).toBe(false);
    expect(ok({ conversationSilenceMs: 10_001 })).toBe(false);
    expect(ok({ tts: "cloud" })).toBe(false);
    expect(ok({ conversationKey: "ctrl+" })).toBe(false);
    expect(ok({ conversationKey: "alt+g" })).toBe(false);
    expect(ok({ ttsVoice: "" })).toBe(false);
  });

  test("the block stays strict: an unknown key is still refused", () => {
    expect(ok({ conversationMode: true })).toBe(false);
  });
});
