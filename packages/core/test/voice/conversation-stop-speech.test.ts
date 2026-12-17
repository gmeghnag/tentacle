/**
 * C4 core rules (docs/feat/voice-tui-conversation.md, decision 2): `stopSpeech`,
 * a steer re-opening speech, `toggle{atMs}` and the idle minutes as a setting.
 *
 * Mutation targets: `stopSpeech` keeping `inFlight`; the steer not resetting the
 * pipeline; ignoring `atMs` at switch-on.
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

function only(commands: readonly ConversationCommand[], kind: string) {
  return commands.filter((c) => c.cmd === kind);
}

const ownTurn = (turnId: string) => ({ type: "turnStarted", turnId, own: true }) as const;

const speaking = () =>
  drive([
    { type: "toggle" },
    ownTurn("t1"),
    { type: "textDelta", turnId: "t1", text: "Hello there. " },
    { type: "speaking", seq: 0 },
  ]);

describe("C4: stopSpeech", () => {
  test("user: hush, inFlight empty, listening, the rest of the reply is silent", () => {
    const start = speaking();
    expect(start.model.state).toBe("speaking");
    expect(start.model.speech.inFlight.length).toBeGreaterThan(0);
    const stopped = drive([{ type: "stopSpeech", source: "user" }], start.model);
    expect(stopped.commands).toEqual([{ cmd: "hush" }]);
    expect(stopped.model.speech.inFlight).toEqual([]);
    expect(stopped.model.state).toBe("listening");
    const more = drive(
      [{ type: "textDelta", turnId: "t1", text: "And a second sentence. " }],
      stopped.model,
    );
    expect(only(more.commands, "speak")).toHaveLength(0);
  });

  test("edge: no hush, still empties inFlight", () => {
    const stopped = drive([{ type: "stopSpeech", source: "edge" }], speaking().model);
    expect(only(stopped.commands, "hush")).toHaveLength(0);
    expect(stopped.model.speech.inFlight).toEqual([]);
    expect(stopped.model.state).toBe("listening");
  });

  test("an ask stays pending; off mode is a no-op", () => {
    const asked = drive(
      [{ type: "askPending", ask: { tool: "shell", title: "ls" }, turnId: "t1" }],
      speaking().model,
    );
    const stopped = drive([{ type: "stopSpeech", source: "user" }], asked.model);
    expect(stopped.model.state).toBe("askPending");
    const off = drive([{ type: "stopSpeech", source: "user" }]);
    expect(off.commands).toEqual([]);
    expect(off.model.state).toBe("off");
  });

  test("never trips the echo rule (F1)", () => {
    let model = speaking().model;
    for (let i = 0; i < 6; i++) {
      model = drive([{ type: "stopSpeech", source: "edge" }], model).model;
    }
    expect(model.bargeIn).toBe(true);
    expect(model.bargeIns).toEqual([]);
  });

  test("a steer after stopSpeech: the continuation is spoken", () => {
    const stopped = drive([{ type: "stopSpeech", source: "user" }], speaking().model);
    const steered = drive(
      [
        { type: "utter", atMs: 1000 },
        { type: "final", text: "actually do this instead" },
        { type: "textDelta", turnId: "t1", text: "Sure, doing it. " },
      ],
      stopped.model,
    );
    expect(only(steered.commands, "enqueue")).toHaveLength(1);
    expect(only(steered.commands, "speak")).toHaveLength(1);
  });
});

describe("C4: the idle clock", () => {
  test("toggle{atMs} re-arms it: a second mode-on survives its first tick", () => {
    const T = 30 * 60_000;
    const { model } = drive([
      { type: "toggle", atMs: 0 },
      { type: "toggle", atMs: 0 },
      { type: "toggle", atMs: T },
      { type: "tick", atMs: T + 9 * 60_000 },
    ]);
    expect(model.state).toBe("listening");
  });

  test("idleOffMinutes is a setting and the notice says the number", () => {
    const stillOn = drive(
      [
        { type: "toggle", atMs: 0 },
        { type: "tick", atMs: 119_000 },
      ],
      conversationStart({ idleOffMinutes: 2 }),
    );
    expect(stillOn.model.state).toBe("listening");
    const off = drive([{ type: "tick", atMs: 120_000 }], stillOn.model);
    expect(off.model.state).toBe("off");
    const notice = only(off.commands, "notice")[0];
    expect(notice && "text" in notice ? notice.text : "").toContain("2 minutes");
  });
});
