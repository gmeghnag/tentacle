import { describe, expect, test } from "bun:test";
import { PURE_LAYERS } from "../src/keys/layers.ts";
import { routeKey } from "../src/keys/route.ts";
import type { KeySnapshot } from "../src/keys/snapshot.ts";
import { snap as baseSnap } from "./key-snapshot.ts";

/**
 * T10-c (docs/feat/voice-tui-conversation.md, decision 3): Esc while the
 * conversation mode SPEAKS stops the speech and nothing else; the next Esc, with
 * the speech gone, is the ordinary turn abort. Pinned through the router's own
 * `stoppedAt`, as the dictation's F7 is.
 */
const ESC = { escape: true } as const;

function snap(speaking: boolean, over: Partial<KeySnapshot> = {}): KeySnapshot {
  return baseSnap({ ...over, voice: () => "idle", voiceSpeaking: () => speaking }, "", ESC);
}

describe("T10-c: Esc while the conversation mode speaks", () => {
  test("speaking: Esc is voiceStopSpeech, consumed by the voice layer, before escAbort", () => {
    const r = routeKey(snap(true, { abortable: () => true, running: () => true }), PURE_LAYERS);
    expect(r.stoppedAt).toBe("voice");
    expect(r.effects).toEqual([{ kind: "voiceStopSpeech" }]);
  });

  test("not speaking: Esc passes the voice layer (the second Esc aborts the turn)", () => {
    const r = routeKey(snap(false, { abortable: () => true, running: () => true }), PURE_LAYERS);
    expect(r.stoppedAt).not.toBe("voice");
    expect(r.effects).not.toContainEqual({ kind: "voiceStopSpeech" });
  });

  test("behind a panel it passes: the dialog owns Esc", () => {
    const r = routeKey(snap(true, { panel: "sessions" as never }), PURE_LAYERS);
    expect(r.effects).not.toContainEqual({ kind: "voiceStopSpeech" });
  });

  test("a snapshot with no voiceSpeaking member never stops speech", () => {
    const r = routeKey(baseSnap({ voice: () => "idle" }, "", ESC), PURE_LAYERS);
    expect(r.effects).not.toContainEqual({ kind: "voiceStopSpeech" });
  });
});
