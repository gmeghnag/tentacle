import { describe, expect, test } from "bun:test";
import { warning } from "@tentacle/core";
import { CLEARED_ELSEWHERE_NOTICE, CLEARED_NOTICE } from "../src/clear-command.ts";
import { autoApproves, ownRequest } from "../src/permission-ui.ts";
import { type DisplayItem, TURN_LOST_NOTICE } from "../src/state.ts";
import {
  type SessionActivity,
  WARM_THRESHOLD,
  closedNotice,
  commitWarmed,
  historyAction,
  historyNotice,
  lostSlot,
  needsWarm,
  nextStep,
  refusedBeforeStart,
} from "../src/turn-feed.ts";
import { words } from "./support/notice-plain.ts";

// docs/feat/tui-foreign-turns.md C2/C3/C6/C8: the pure decisions the App executes.

const turn: SessionActivity = {
  kind: "turn",
  turnId: "F",
  events: {
    [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }),
  },
  cancel: () => {},
};
const history = (reason: "compact" | "context_reset" | "clear" | null): SessionActivity => ({
  kind: "history",
  messages: [],
  reason,
});

describe("nextStep (C2)", () => {
  test.each([
    [false, turn, "consume"],
    [true, turn, "hold"],
    [false, history(null), "history"],
    [true, history(null), "hold"],
    [true, history("compact"), "history"], // a compaction only adds a notice: never waits
    [true, history("context_reset"), "hold"], // appended after the run it follows
    [false, history("context_reset"), "history"],
    [false, { kind: "closed", reason: "closed" } as SessionActivity, "closed"],
    [true, { kind: "closed", reason: "deleted" } as SessionActivity, "closed"],
  ] as const)("inFlight=%p %o → %s", (inFlight, activity, step) => {
    expect(nextStep({ inFlight, activity })).toBe(step);
  });
});

describe("historyAction (C6, owner QR1)", () => {
  test("a compaction keeps the transcript: a separator unless mine; any other history replaces it", () => {
    // Was `"notice"`: docs/feat/harness-notices.md S3 replaced the device-blaming
    // notice with the same grey separator an own compaction writes (owner Q6).
    expect(historyAction({ reason: "compact", ownCompaction: false })).toBe("separator");
    expect(historyAction({ reason: "compact", ownCompaction: true })).toBe("none");
    expect(historyAction({ reason: null, ownCompaction: false })).toBe("replace");
    expect(historyAction({ reason: null, ownCompaction: true })).toBe("replace");
  });

  test("a clear (clear-keeps-jobs) REPLACES the transcript, own or foreign", () => {
    // Mutation: return `none` for an own clear → the cleared chat never shows.
    expect(historyAction({ reason: "clear", ownCompaction: false })).toBe("replace");
    expect(historyAction({ reason: "clear", ownCompaction: true })).toBe("replace");
  });

  test("a context reset keeps the transcript and APPENDS the new history (context-reset decision 9)", () => {
    expect(historyAction({ reason: "context_reset", ownCompaction: false })).toBe("append");
    expect(historyAction({ reason: "context_reset", ownCompaction: true })).toBe("append");
  });
});

describe("historyNotice (docs/fix/silent-turn-end.md)", () => {
  test("a replace after a lost turn says so; a clear says it cleared; any other replace says nothing", () => {
    expect(historyNotice({ reason: null, lostTurn: true, ownClear: false })).toBe(TURN_LOST_NOTICE);
    // The owner's text, whole, as a warning (no `RpcError:` prefix, no detail).
    expect(TURN_LOST_NOTICE).toEqual(
      warning("Connection lost: turn interrupted, type to continue"),
    );
    expect(historyNotice({ reason: "clear", lostTurn: false, ownClear: true })).toBe(
      CLEARED_NOTICE,
    );
    expect(historyNotice({ reason: "clear", lostTurn: false, ownClear: false })).toBe(
      CLEARED_ELSEWHERE_NOTICE,
    );
    expect(historyNotice({ reason: null, lostTurn: false, ownClear: false })).toBeNull();
  });
});

describe("lostSlot (C3): by the error CODE, before anything streamed", () => {
  const inProgress = Object.assign(new Error("whatever text"), { code: -32004 });
  test("TurnInProgress before any event → lost; after an event, or another code → not", () => {
    expect(lostSlot(inProgress, false)).toBe(true);
    expect(lostSlot(inProgress, true)).toBe(false);
    expect(
      lostSlot(Object.assign(new Error("a turn is in progress"), { code: -32603 }), false),
    ).toBe(false);
    expect(lostSlot(new Error("TurnInProgress"), false)).toBe(false);
    expect(lostSlot(undefined, false)).toBe(false);
  });
});

describe("auto-accept answers only my own turns (C5, owner Q3)", () => {
  const tool = { tool: "shell", level: "ask", title: "t", input: {} } as const;
  test("autoApproves: never a foreign turn's request, never a hooks trust", () => {
    expect(autoApproves(tool)).toBe(true);
    expect(autoApproves(tool, false)).toBe(false);
    expect(autoApproves({ ...tool, kind: "hooks_trust" }, true)).toBe(false);
  });

  // docs/feat/session-hop-ux OD4: auto-accept answers a `session_hop` ONLY when the
  // LAPTOP's own rule marked it (`hopAuto`, set from `hopAutoAcceptable` — never by
  // a daemon, which cannot reach this field at all).
  test("a session_hop is answered only when the laptop marked it hopAuto", () => {
    const hop = { ...tool, kind: "session_hop" as const };
    // Mutation: `return true` unconditionally → the first row flips.
    expect(autoApproves(hop, true)).toBe(false);
    expect(autoApproves({ ...hop, hopAuto: true }, true)).toBe(true);
    // Still never a FOREIGN turn's move: `own` outranks the marker.
    expect(autoApproves({ ...hop, hopAuto: true }, false)).toBe(false);
  });
  test("ownRequest: no session decides → mine; under one, only a turn it owns (none → not mine)", () => {
    const owns = (id: string) => id === "own";
    expect(ownRequest(undefined, undefined)).toBe(true);
    expect(ownRequest("own", owns)).toBe(true);
    expect(ownRequest("F", owns)).toBe(false);
    expect(ownRequest(undefined, owns)).toBe(false);
  });
});

describe("warm (C8)", () => {
  test("only past the threshold", () => {
    expect(needsWarm(WARM_THRESHOLD)).toBe(false);
    expect(needsWarm(WARM_THRESHOLD + 1)).toBe(true);
  });

  test("commitWarmed: the new history, then what was appended during the warm; a replaced transcript keeps nothing", () => {
    const a: DisplayItem = { kind: "user", text: "a" };
    const n1: DisplayItem = { kind: "assistant", text: "notice" };
    const h: DisplayItem = { kind: "user", text: "history" };
    expect(commitWarmed([a], [a, n1], [h])).toEqual([h, n1]);
    expect(commitWarmed([a], [a], [h])).toEqual([h]);
    expect(commitWarmed([a], [n1], [h])).toEqual([h]);
  });
});

describe("closedNotice (docs/feat/connect-sessions.md)", () => {
  test("says the next prompt starts a new session; only a closed one (listable runtime) offers /sessions", () => {
    expect(closedNotice("closed", true)).toEqual(
      warning(
        "Closed on another device · your next message starts a new session · /sessions to reopen it",
      ),
    );
    expect(closedNotice("closed")).toEqual(
      warning("Closed on another device · your next message starts a new session"),
    );
    expect(words(closedNotice("deleted", true))).toBe(
      "Deleted on another device · your next message starts a new session",
    );
  });
});

/**
 * A prompt the daemon REFUSED before the turn started
 * (docs/feat/attachments-tui.md D8, T8i): an image prompt whose refs the
 * daemon no longer holds (`AttachmentRefused`). Its bubble goes, its text and
 * chips come back — decided by the error CODE, never its text.
 */
describe("refusedBeforeStart: a prompt refused before anything streamed", () => {
  const refused = (reason: string) =>
    Object.assign(new Error("refused"), { code: -32016, data: { reason } });

  test("an AttachmentRefused before any event is withdrawn", () => {
    expect(refusedBeforeStart(refused("not_uploaded"), false)).toBe(true);
    expect(refusedBeforeStart(refused("images_off"), false)).toBe(true);
  });

  test("after the turn streamed it is an ordinary failure, never withdrawn", () => {
    expect(refusedBeforeStart(refused("not_uploaded"), true)).toBe(false);
  });

  test("another code, or no code at all, is not this case", () => {
    expect(refusedBeforeStart(Object.assign(new Error("x"), { code: -32004 }), false)).toBe(false);
    expect(refusedBeforeStart(new Error("AttachmentRefused"), false)).toBe(false);
    expect(refusedBeforeStart(undefined, false)).toBe(false);
  });
});
