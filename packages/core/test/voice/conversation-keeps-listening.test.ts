/**
 * docs/fix/voice-mode-stops-after-tool.md — the conversation mode keeps the mic
 * across a whole agent turn: tool calls (each narrated), a permission ask, its
 * answer and the turn's end never release it; only the person's explicit off
 * does. (The live failure was the helper dying on the narration's `speak`; this
 * pins that the DECISION side never asks for the mic to go away.)
 */
import { describe, expect, test } from "bun:test";
import {
  type ConversationCommand,
  type ConversationEvent,
  type ConversationModel,
  conversationReducer,
  conversationStart,
} from "../../src/voice/index.ts";

function drive(
  events: readonly ConversationEvent[],
  from: ConversationModel = conversationStart(),
): { model: ConversationModel; commands: ConversationCommand[] } {
  let model = from;
  const commands: ConversationCommand[] = [];
  for (const event of events) {
    const step = conversationReducer(model, event);
    model = step.model;
    commands.push(...step.commands);
  }
  return { model, commands };
}

const turn: readonly ConversationEvent[] = [
  { type: "toggle", atMs: 0 },
  { type: "utter", atMs: 100 },
  { type: "final", text: "apri la calcolatrice e calcola cinque per quattro", lang: "it" },
  { type: "turnStarted", turnId: "t1", own: true },
  { type: "toolCall", tool: "desktop_open", atMs: 1_000 },
  { type: "speaking", seq: 1 },
  { type: "spoken", seq: 1 },
  { type: "toolCall", tool: "desktop_click", atMs: 5_000 },
  { type: "toolCall", tool: "desktop_type", atMs: 9_000 },
  { type: "askPending", ask: { tool: "desktop_type", title: "Type in Calculator" }, turnId: "t1" },
  { type: "askCleared" },
  { type: "toolCall", tool: "desktop_read", atMs: 14_000 },
  { type: "textDelta", turnId: "t1", text: "Fa venti. " },
  { type: "turnEnded", turnId: "t1" },
  { type: "spoken", seq: 2 },
  { type: "spoken", seq: 3 },
  { type: "spoken", seq: 4 },
  { type: "tick", atMs: 20_000 },
];

describe("the conversation mode keeps listening across a turn with tools", () => {
  test("tool calls, an ask and the turn's end never release the mic", () => {
    const { model, commands } = drive(turn);
    expect(commands.some((c) => c.cmd === "listen")).toBe(true);
    expect(commands.filter((c) => c.cmd === "unlisten")).toEqual([]);
    expect(model.state).not.toBe("off");
    expect(model.state).not.toBe("paused");
    // The tool lines were really said (the `speak` that killed the live helper).
    expect(commands.some((c) => c.cmd === "speak")).toBe(true);
  });

  test("after the turn the next utterance is sent with no new toggle", () => {
    const { model } = drive(turn);
    const next = drive(
      [
        { type: "utter", atMs: 21_000 },
        { type: "final", text: "grazie", lang: "it" },
      ],
      model,
    );
    expect(next.commands.some((c) => c.cmd === "prompt" || c.cmd === "enqueue")).toBe(true);
  });

  test("the explicit off still releases the mic", () => {
    const { model } = drive(turn);
    const off = conversationReducer(model, { type: "toggle", atMs: 30_000 });
    expect(off.model.state).toBe("off");
    expect(off.commands.map((c) => c.cmd)).toEqual(["hush", "unlisten"]);
  });
});
