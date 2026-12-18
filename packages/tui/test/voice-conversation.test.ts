import { describe, expect, test } from "bun:test";
import {
  type AdapterEffect,
  type AdapterInput,
  type AdapterSettings,
  type AdapterState,
  adapterStart,
  foldConversation,
} from "../src/voice-conversation.ts";
import type { HelperMessage } from "../src/voice-protocol.ts";
import { VOICE_DEFAULTS } from "../src/voice-session.ts";

/**
 * T10-c: the conversation adapter — the load-bearing table of
 * docs/feat/voice-tui-conversation.md, one test per row.
 */
const SETTINGS: AdapterSettings = {
  reasoningOff: true,
  bargeIn: true,
  tts: "system",
  idleOffMinutes: 10,
  language: "auto",
  silenceMs: 1500,
};

function drive(
  inputs: readonly AdapterInput[],
  from: AdapterState = adapterStart(SETTINGS),
): { state: AdapterState; effects: AdapterEffect[] } {
  let state = from;
  const effects: AdapterEffect[] = [];
  for (const input of inputs) {
    const step = foldConversation(state, input);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

const helper = (message: HelperMessage, atMs = 0): AdapterInput => ({
  kind: "helper",
  message,
  atMs,
});
const on = (settings: AdapterSettings = SETTINGS) =>
  drive([{ kind: "toggle", atMs: 0 }], adapterStart(settings));
const helperCmds = (effects: readonly AdapterEffect[]) =>
  effects.flatMap((e) => (e.kind === "helper" ? [e.command] : []));
const kinds = (effects: readonly AdapterEffect[], kind: AdapterEffect["kind"]) =>
  effects.filter((e) => e.kind === kind);
const utterFinal = (id: number, text: string, atMs = 100): AdapterInput[] => [
  helper({ t: "utter", id }, atMs),
  helper({ t: "final", id, text }, atMs + 10),
];
const ownTurn = (turnId: string): AdapterInput => ({ kind: "turnStarted", turnId, own: true });

describe("T10-c adapter: toggle", () => {
  test("on → duplex auto, then listen{1}; off → hush then unlisten{1}", () => {
    const started = on();
    expect(helperCmds(started.effects)).toEqual([
      { t: "duplex", mode: "auto" },
      { t: "listen", id: 1, mode: "continuous", lang: "auto" },
    ]);
    const stopped = drive([{ kind: "toggle", atMs: 5 }], started.state);
    expect(helperCmds(stopped.effects)).toEqual([{ t: "hush" }, { t: "unlisten", id: 1 }]);
    expect(stopped.state.model.state).toBe("off");
  });

  test("listen carries the configured language, on every (re)listen (fix/voice-listen-language)", () => {
    const listens = (effects: readonly AdapterEffect[]) =>
      helperCmds(effects).filter((c) => c.t === "listen");
    for (const language of ["auto", "it", "en"] as const) {
      const started = on({ ...SETTINGS, language });
      expect(listens(started.effects)).toEqual([
        { t: "listen", id: 1, mode: "continuous", lang: language },
      ]);
      // Off and on again: a new listen, the same language.
      const again = drive(
        [
          { kind: "toggle", atMs: 5 },
          { kind: "toggle", atMs: 10 },
        ],
        started.state,
      );
      expect(listens(again.effects)).toEqual([
        { t: "listen", id: 2, mode: "continuous", lang: language },
      ]);
    }
  });

  test("a message for another id (a dictation's) is ignored", () => {
    const { state } = on();
    const r = drive([helper({ t: "utter", id: 99 })], state);
    expect(r.state.model.state).toBe("listening");
  });
});

describe("T10-c adapter: final → send/steer with the voice profile", () => {
  test("final → send{voice:{reasoning:off}}; reasoningOff:false → keep", () => {
    const a = drive(utterFinal(1, "ciao"), on().state);
    expect(kinds(a.effects, "send")).toEqual([
      { kind: "send", text: "ciao", voice: { reasoning: "off" } },
    ]);
    const b = drive(utterFinal(1, "ciao"), on({ ...SETTINGS, reasoningOff: false }).state);
    expect(kinds(b.effects, "send")).toEqual([
      { kind: "send", text: "ciao", voice: { reasoning: "keep" } },
    ]);
  });

  test("while a turn runs → steer{voice}", () => {
    const r = drive([ownTurn("t1"), ...utterFinal(1, "no, the other one")], on().state);
    expect(kinds(r.effects, "steer")).toEqual([
      { kind: "steer", text: "no, the other one", voice: { reasoning: "off" } },
    ]);
    expect(kinds(r.effects, "send")).toHaveLength(0);
  });

  test("an ask up → no send, the text goes to the field", () => {
    const r = drive(
      [
        ownTurn("t1"),
        { kind: "askPending", ask: { tool: "shell", title: "rm x" }, turnId: "t1" },
        ...utterFinal(1, "yes"),
      ],
      on().state,
    );
    expect(kinds(r.effects, "send")).toHaveLength(0);
    expect(kinds(r.effects, "steer")).toHaveLength(0);
    expect(kinds(r.effects, "fieldInsert")).toEqual([{ kind: "fieldInsert", text: "yes" }]);
  });
});

describe("T10-c adapter: speech", () => {
  const speakingState = () =>
    drive(
      [ownTurn("t1"), { kind: "text", turnId: "t1", text: "First sentence. Second one. " }],
      on().state,
    );

  test("deltas → ordered speak{seq}", () => {
    const r = speakingState();
    const speaks = helperCmds(r.effects).filter((c) => c.t === "speak");
    expect(speaks.length).toBeGreaterThan(0);
    const seqs = speaks.map((c) => (c.t === "speak" ? c.seq : -1));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  test("a foreign turn → no speak", () => {
    const r = drive(
      [
        { kind: "turnStarted", turnId: "other", own: false },
        { kind: "text", turnId: "other", text: "Not for this edge. " },
      ],
      on().state,
    );
    expect(helperCmds(r.effects).filter((c) => c.t === "speak")).toHaveLength(0);
  });

  test("tts:off → no helper speak, and the mode returns to listening", () => {
    const r = drive(
      [ownTurn("t1"), { kind: "text", turnId: "t1", text: "A whole sentence here. " }],
      on({ ...SETTINGS, tts: "off" }).state,
    );
    expect(helperCmds(r.effects).filter((c) => c.t === "speak")).toHaveLength(0);
    expect(r.state.model.speech.inFlight).toEqual([]);
    expect(r.state.model.state).toBe("listening");
  });

  test("spoken{seq} empties inFlight and returns to listening", () => {
    const s = speakingState();
    const seqs = s.state.model.speech.inFlight;
    const r = drive(
      [
        helper({ t: "speaking", seq: seqs[0] ?? 0 }),
        ...seqs.map((seq) => helper({ t: "spoken", seq })),
      ],
      s.state,
    );
    expect(r.state.model.speech.inFlight).toEqual([]);
    expect(r.state.model.state).toBe("listening");
  });

  test("route{config_change} while speaking → inFlight empty (no stuck `speaking`)", () => {
    const s = speakingState();
    const r = drive(
      [
        helper({ t: "speaking", seq: s.state.model.speech.inFlight[0] ?? 0 }),
        helper({ t: "route", reason: "config_change", vp: false, output: "AirPods" }),
      ],
      s.state,
    );
    expect(r.state.model.speech.inFlight).toEqual([]);
    expect(r.state.model.state).toBe("listening");
    // No hush: the helper dropped the playback itself.
    expect(helperCmds(r.effects).filter((c) => c.t === "hush")).toHaveLength(0);
  });

  test("Esc → hush, inFlight empty, the rest of the reply silent", () => {
    const s = speakingState();
    const r = drive(
      [{ kind: "stopSpeech" }, { kind: "text", turnId: "t1", text: "More text. And more. " }],
      s.state,
    );
    expect(helperCmds(r.effects)).toEqual([{ t: "hush" }]);
    expect(r.state.model.speech.inFlight).toEqual([]);
  });
});

describe("T10-c adapter: barge-in", () => {
  const speaking = () =>
    drive(
      [ownTurn("t1"), { kind: "text", turnId: "t1", text: "A long answer is here. " }],
      on().state,
    ).state;

  test("bargein → stopSpeech{edge} now (no hush), then bargein{transcriptEmpty:false} before the steer", () => {
    const afterBarge = drive([helper({ t: "bargein", seq: 0, ms: 200 }, 1000)], speaking());
    expect(afterBarge.state.model.speech.inFlight).toEqual([]);
    expect(helperCmds(afterBarge.effects).filter((c) => c.t === "hush")).toHaveLength(0);
    expect(afterBarge.state.pendingBargeAt).toBe(1000);
    const steered = drive(utterFinal(1, "stop, do this"), afterBarge.state);
    expect(kinds(steered.effects, "steer")).toHaveLength(1);
    expect(steered.state.pendingBargeAt).toBeNull();
    // A real sentence is never an echo: nothing counted toward F1.
    expect(steered.state.model.bargeIns.every((b) => !b.empty)).toBe(true);
  });

  test("four empty barge-ins in 30 s → duplex{half} once (the echo rule)", () => {
    let state = speaking();
    const all: AdapterEffect[] = [];
    for (let i = 0; i < 4; i++) {
      const r = drive(
        [
          helper({ t: "bargein", seq: i, ms: 100 }, 1000 + i * 2000),
          helper({ t: "utter", id: 1 }, 1100 + i * 2000),
          helper({ t: "final", id: 1, text: "" }, 1200 + i * 2000),
        ],
        state,
      );
      state = r.state;
      all.push(...r.effects);
    }
    const halves = helperCmds(all).filter((c) => c.t === "duplex" && c.mode === "half");
    expect(halves).toHaveLength(1);
    expect(state.model.bargeIn).toBe(false);
    expect(state.bargeInSent).toBe(false);
  });

  test("a barge-in with no utter in 3 s resolves as empty at the next tick", () => {
    const afterBarge = drive([helper({ t: "bargein", seq: 0, ms: 100 }, 1000)], speaking());
    const r = drive([{ kind: "tick", atMs: 4100 }], afterBarge.state);
    expect(r.state.pendingBargeAt).toBeNull();
    expect(r.state.model.bargeIns).toHaveLength(1);
    expect(r.state.model.bargeIns[0]?.empty).toBe(true);
  });

  test("a barge-in longer than 3 s waits for its own transcript: never counted as an echo", () => {
    const talking = drive(
      [
        helper({ t: "bargein", seq: 0, ms: 100 }, 1000),
        helper({ t: "utter", id: 1 }, 1100),
        ...vads(0, 640, 0),
        { kind: "tick", atMs: 4200 },
        { kind: "tick", atMs: 5200 },
      ],
      speaking(),
    );
    expect(talking.state.model.bargeIns).toEqual([]);
    const said = drive([helper({ t: "final", id: 1, text: "no, the other one" })], talking.state);
    expect(said.state.model.bargeIns.map((b) => b.empty)).toEqual([false]);
    expect(kinds(said.effects, "steer")).toHaveLength(1);
  });

  test("with barge-in off (race after duplex half) a bargein is only stopSpeech", () => {
    const off = on({ ...SETTINGS, bargeIn: false }).state;
    const r = drive(
      [
        ownTurn("t1"),
        { kind: "text", turnId: "t1", text: "An answer here. " },
        helper({ t: "bargein", seq: 0, ms: 100 }, 1000),
      ],
      off,
    );
    expect(r.state.pendingBargeAt).toBeNull();
    expect(r.state.model.bargeIns).toEqual([]);
  });
});

describe("T10-c adapter: errors", () => {
  test("mic_denied → a notice and the mode off (hush + unlisten)", () => {
    const r = drive(
      [helper({ t: "error", id: 1, code: "mic_denied", message: "no mic" })],
      on().state,
    );
    expect(r.state.model.state).toBe("off");
    expect(kinds(r.effects, "notice")).toHaveLength(1);
    expect(helperCmds(r.effects).map((c) => c.t)).toEqual(["hush", "unlisten"]);
  });

  test("tts_failed / voice_missing: one notice per code, the mode stays on", () => {
    const e = (code: string) => helper({ t: "error", code, message: "x" });
    const r = drive([e("tts_failed"), e("tts_failed"), e("voice_missing")], on().state);
    expect(kinds(r.effects, "notice")).toHaveLength(2);
    expect(r.state.model.state).toBe("listening");
  });
});

/** `speechMs` of speech, then `quietMs` below the speech level, as the helper's cumulative `vad`. */
function vads(from: number, speechMs: number, quietMs: number): AdapterInput[] {
  const frames: AdapterInput[] = [];
  for (let ms = from + 32; ms <= from + speechMs + quietMs; ms += 32) {
    const p = ms <= from + speechMs ? 0.98 : 0.02;
    frames.push(helper({ t: "vad", id: 1, ms, p }, 100 + ms));
  }
  return frames;
}

describe("T10-c adapter: the end of a turn is the person's silence (voice.conversationSilenceMs)", () => {
  const stops = (effects: readonly AdapterEffect[]) =>
    helperCmds(effects).filter((c) => c.t === "stop");
  const utter = helper({ t: "utter", id: 1 }, 100);

  test("the configured silence closes the take by itself: no answer from the helper is needed", () => {
    const start = on({ ...SETTINGS, silenceMs: 1500 }).state;
    const before = drive([utter, ...vads(0, 640, 1440)], start);
    expect(stops(before.effects)).toHaveLength(0);
    const after = drive([utter, ...vads(0, 640, 1600)], start);
    expect(helperCmds(after.effects)).toEqual([{ t: "stop", id: 1 }]);
  });

  test("a pause of 0.4, 0.8 or 1.2 s inside a sentence never closes it with the default", () => {
    const start = on({ ...SETTINGS, silenceMs: VOICE_DEFAULTS.conversationSilenceMs }).state;
    for (const pause of [400, 800, 1200]) {
      const said = drive([utter, ...vads(0, 640, pause), ...vads(640 + pause, 640, 0)], start);
      expect(stops(said.effects)).toHaveLength(0);
    }
  });

  test("the setting is honoured above the 3 s hard stop too", () => {
    const start = on({ ...SETTINGS, silenceMs: 4000 }).state;
    expect(stops(drive([utter, ...vads(0, 640, 3500)], start).effects)).toHaveLength(0);
    expect(stops(drive([utter, ...vads(0, 640, 4100)], start).effects)).toHaveLength(1);
  });
});

/**
 * The safety case (review of fix/voice-listen-language, finding 1): «chiudi
 * TextEdit» … «senza salvare». The helper announces the new speech from its
 * audio queue while it still finishes the transcript of the first part, so the
 * order is `stop`, `utter`, `final`.
 */
describe("T10-c adapter: speech that resumes as the turn closes", () => {
  const stops = (effects: readonly AdapterEffect[]) =>
    helperCmds(effects).filter((c) => c.t === "stop");
  const utter = helper({ t: "utter", id: 1 }, 100);
  const final = (text: string, audioMs?: number) =>
    helper({ t: "final", id: 1, text, ...(audioMs === undefined ? {} : { audioMs }) }, 200);
  const closed = () => drive([utter, ...vads(0, 640, 1504)], on().state);

  test("the second half has its own end: a second stop, then its own steer, nothing left over", () => {
    const first = closed();
    expect(stops(first.effects)).toHaveLength(1);
    const sent = drive([utter, final("chiudi TextEdit", 2200), ownTurn("t1")], first.state);
    expect(kinds(sent.effects, "send")).toMatchObject([{ text: "chiudi TextEdit" }]);

    // The helper's clock goes on from the finished take's length.
    const second = drive(vads(2200, 640, 1504), sent.state);
    expect(stops(second.effects)).toHaveLength(1);
    const steered = drive([final("senza salvare", 2200)], second.state);
    expect(kinds(steered.effects, "steer")).toMatchObject([{ text: "senza salvare" }]);

    // The next command opens, and closes, a take of its own.
    expect(steered.state.endpoint).toBeNull();
    const next = drive([utter, ...vads(2200, 640, 1504)], steered.state);
    expect(stops(next.effects)).toHaveLength(1);
    expect(kinds(drive([final("apri Mail")], next.state).effects, "steer")).toMatchObject([
      { text: "apri Mail" },
    ]);
  });

  test("a pause inside the second half does not close it, when the helper's clock went back", () => {
    // Speech already counted before the cut (ms 9000), then the finished take's
    // length (2200): the first window after it is 32 ms, not 2232 ms of silence.
    const resumed = drive(
      [utter, helper({ t: "vad", id: 1, ms: 9000, p: 0.98 }), final("chiudi TextEdit", 2200)],
      closed().state,
    );
    const soft = drive([helper({ t: "vad", id: 1, ms: 2232, p: 0.02 })], resumed.state);
    expect(stops(soft.effects)).toHaveLength(0);
    expect(stops(drive(vads(2232, 640, 1504), soft.state).effects)).toHaveLength(1);
  });

  test("a failed transcript of the first half does not lose the second", () => {
    const failed = drive(
      [utter, helper({ t: "error", id: 1, code: "stt_failed", message: "x" })],
      closed().state,
    );
    const second = drive(vads(2200, 640, 1504), failed.state);
    expect(stops(second.effects)).toHaveLength(1);
    expect(kinds(drive([final("senza salvare")], second.state).effects, "send")).toHaveLength(1);
  });
});

/** Built-in speakers are half-duplex: the helper mutes the mic while the reply plays. */
describe("T10-c adapter: the reply never talks over the person", () => {
  const speaks = (effects: readonly AdapterEffect[]) =>
    helperCmds(effects).filter((c) => c.t === "speak");
  const utter = helper({ t: "utter", id: 1 }, 100);
  const reply: AdapterInput = { kind: "text", turnId: "t1", text: "First sentence. " };
  const more: AdapterInput = {
    kind: "text",
    turnId: "t1",
    text: "This is the second sentence of the reply. And here is the third one, as long. ",
  };
  const talking = () => drive([ownTurn("t1"), utter, ...vads(0, 640, 0)], on().state).state;

  test("a reply that starts mid-sentence waits for the sentence to be sent, then is spoken in order", () => {
    const held = drive([reply, more], talking());
    expect(speaks(held.effects)).toHaveLength(0);
    const after = drive(
      [...vads(640, 0, 1504), helper({ t: "final", id: 1, text: "senza salvare" })],
      held.state,
    );
    expect(kinds(after.effects, "steer")).toHaveLength(1);
    // The same chunks, in the same order, as with nobody talking.
    const quiet = speaks(drive([ownTurn("t1"), reply, more], on().state).effects);
    expect(quiet.length).toBeGreaterThan(1);
    expect(speaks(after.effects)).toEqual(quiet);
    expect(after.state.model.speech.inFlight).toEqual([...quiet.keys()]);
  });

  test("a held reply stopped by Esc is never spoken", () => {
    const stopped = drive([reply, { kind: "stopSpeech" }], talking());
    const after = drive(
      [...vads(640, 0, 1504), helper({ t: "final", id: 1, text: "" })],
      stopped.state,
    );
    expect(speaks([...stopped.effects, ...after.effects])).toHaveLength(0);
  });

  test("a noisy room does not silence the replies: after 15 s they are spoken anyway", () => {
    const held = drive([reply, { kind: "tick", atMs: 15_000 }], talking());
    expect(speaks(held.effects)).toHaveLength(0);
    const over = drive([{ kind: "tick", atMs: 15_100 }], held.state);
    expect(speaks(over.effects).length).toBeGreaterThan(0);
    // And the next chunk does not wait again for the same noise.
    expect(speaks(drive([more], over.state).effects).length).toBeGreaterThan(0);
  });
});
