/**
 * The screen's data feed (docs/feat/mobile-session-view.md 12c): the turn
 * bracket's outcome is decided HERE, once — the plan's F8/F9/F10/F19 hinge on
 * an "interrupted" turn being told apart from an ended, cancelled or lost one,
 * and on this phone's own turn folding exactly like another device's.
 */
import { describe, expect, test } from "bun:test";
import type { SessionActivity, SessionEvent } from "@tentacle/client";
import type { ChatMessage } from "@tentacle/core";
import { DomainErrorCode, RpcError } from "@tentacle/transport";
import type { QueueTraceEvent } from "../src/queue-trace.ts";
import { type ForeignTurn, createSessionFeed, turnOutcome } from "../src/session-feed.ts";
import { SLICE_MS } from "../src/stream-batch.ts";
import { type State, TURN_LOST_NOTICE, initialState } from "../src/transcript.ts";

/** A feed over a mutable state, with a way to await the streams it started. */
function harness() {
  let state: State = initialState;
  let foreign: ForeignTurn | null = null;
  const feed = createSessionFeed({
    state: () => state,
    put: (next) => {
      state = next;
    },
    setForeign: (turn) => {
      foreign = turn;
    },
  });
  return {
    feed,
    states: () => state,
    foreign: () => foreign,
    /** An activity, with the stream it starts awaited (it runs to completion). */
    async activity(a: SessionActivity): Promise<void> {
      feed.activity(a);
      await settle();
    },
    own: (turnId: string, events: readonly SessionEvent[]): Promise<void> =>
      feed.ownTurn(turnId, gen(events)),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

async function* gen(events: readonly SessionEvent[]): AsyncIterable<SessionEvent> {
  for (const event of events) {
    yield event;
  }
}

const HISTORY: readonly ChatMessage[] = [
  { role: "user", content: "Alpha" },
  { role: "assistant", content: "Hello from the mock model." },
];

function turnActivity(turnId: string, events: readonly SessionEvent[]): SessionActivity {
  return {
    kind: "turn",
    turnId,
    events: gen(events),
    cancel: () => {},
  };
}

/** What one fold costs on the budget driver's clock (a binary fraction: sums are exact). */
const COST = 0.125;

/**
 * The ingestion budget's driver: a fake clock every `put` advances by its fold
 * cost, and a fake timer queue. One TASK is a call plus the microtasks it leaves,
 * run to quiescence; the next queued timer is the next task.
 */
function budgetHarness(sliced = true) {
  let state: State = initialState;
  let at = 1000;
  let streamPuts = 0;
  let armed = 0;
  const timers: { fn: () => void; live: boolean }[] = [];
  const outcomes: string[] = [];
  const brackets: string[] = [];
  let foreign: string | null = null;
  const feed = createSessionFeed({
    state: () => state,
    put: (next, cause) => {
      state = next;
      at += COST;
      if (cause === "stream") {
        streamPuts += 1;
      }
    },
    setForeign: (turn) => {
      foreign = turn?.turnId ?? null;
    },
    trace: (event) => {
      if (event.kind === "turn-start") {
        brackets.push(`start ${event.turnId}`);
      }
      if (event.kind === "turn-end") {
        outcomes.push(event.outcome);
        brackets.push(`end ${event.turnId}`);
      }
    },
    ...(sliced
      ? {
          slice: {
            clock: () => at,
            schedule: (fn: () => void) => {
              const timer = { fn, live: true };
              timers.push(timer);
              armed += 1;
              return () => {
                timer.live = false;
              };
            },
          },
        }
      : {}),
  });
  /**
   * Run `first`, then `frames` (each its own task, landing BEFORE any timer, as a
   * socket frame can), then every timer they queue. Answers each task's clock span.
   */
  const drive = async (first: () => void, ...frames: (() => void)[]): Promise<number[]> => {
    const spans: number[] = [];
    let task: (() => void) | undefined = first;
    while (task !== undefined) {
      const from = at;
      task();
      await new Promise((resolve) => setImmediate(resolve));
      spans.push(at - from);
      task = frames.shift();
      if (task === undefined) {
        let next = timers.shift();
        while (next !== undefined && !next.live) {
          next = timers.shift();
        }
        task = next?.fn;
      }
    }
    return spans;
  };
  return {
    feed,
    drive,
    state: () => state,
    streamPuts: () => streamPuts,
    armed: () => armed,
    outcomes,
    brackets,
    foreign: () => foreign,
    /** The generator's own wait: time passes with nothing to fold. */
    wait: (ms: number) => {
      at += ms;
    },
  };
}

const deltas = (n: number, type: "text" | "reasoning" = "reasoning"): SessionEvent[] =>
  Array.from({ length: n }, (_, i) => ({ type, delta: `${i % 10} ` }));

const joined = (events: readonly SessionEvent[]): string =>
  events.map((e) => (e.type === "text" || e.type === "reasoning" ? e.delta : "")).join("");

const textOf = (state: State, kind: "assistant" | "reasoning"): string =>
  state.rows.map((r) => (r.kind === kind ? r.text : "")).join("");

describe("ingestion budget (a backlog is folded in slices, prose merged)", () => {
  /** The same events through the sliced feed and through one with no `slice`. */
  async function both(events: readonly SessionEvent[]) {
    const plain = budgetHarness(false);
    await plain.drive(() => void plain.feed.ownTurn("t1", gen(events)));
    const sliced = budgetHarness();
    const spans = await sliced.drive(() => void sliced.feed.ownTurn("t1", gen(events)));
    return { plain, sliced, spans };
  }

  test("B1: 5000 queued deltas: no task exceeds the slice, and the rows are the unbatched fold", async () => {
    const { plain, sliced, spans } = await both(deltas(5000));
    // The bracket's own put and the fold that crosses the budget ride on a slice.
    expect(Math.max(...spans)).toBeLessThanOrEqual(SLICE_MS + 2 * COST);
    expect(sliced.state().rows).toEqual(plain.state().rows);
    expect(sliced.state().turn).toBeNull();
  });

  test("B2: the backlog's prose is merged", async () => {
    const { plain, sliced } = await both(deltas(5000));
    expect(plain.streamPuts()).toBe(5000);
    expect(sliced.streamPuts()).toBeLessThan(500);
  });

  test("B3: a live stream arms no timer and folds every delta at once", async () => {
    const h = budgetHarness();
    async function* live(): AsyncIterable<SessionEvent> {
      for (const event of deltas(50)) {
        h.wait(11);
        yield event;
      }
    }
    await h.drive(() => void h.feed.ownTurn("t1", live()));
    expect(h.armed()).toBe(0);
    expect(h.streamPuts()).toBe(50);
  });

  test("B4: a backlog that drains into silence shows every delta with no further event", async () => {
    const h = budgetHarness();
    const events = deltas(5000);
    async function* idle(): AsyncIterable<SessionEvent> {
      yield* events;
      await new Promise(() => {});
    }
    await h.drive(() => void h.feed.ownTurn("t1", idle()));
    expect(textOf(h.state(), "reasoning")).toBe(joined(events));
    expect(h.state().turn?.turnId).toBe("t1");
  });

  test("B5: non-prose events keep their place in a backlog", async () => {
    const events: SessionEvent[] = [
      ...deltas(3000, "reasoning"),
      { type: "tool_start", id: "c1", name: "shell", arguments: "{}" },
      { type: "tool_result", id: "c1", name: "shell", result: { content: "ok" } },
      ...deltas(3000, "text"),
      { type: "turn_end", reason: "end_turn" },
    ];
    const { plain, sliced } = await both(events);
    expect(sliced.state().rows).toEqual(plain.state().rows);
    expect(sliced.outcomes).toEqual(["ended"]);
    expect(sliced.streamPuts()).toBeLessThan(500);
  });

  test("B6: a stream that throws mid-backlog: the held prose lands before the LOST notice", async () => {
    const h = budgetHarness();
    const events = deltas(3000);
    const boom = new Error("link cut");
    async function* cut(): AsyncIterable<SessionEvent> {
      yield* events;
      throw boom;
    }
    let caught: unknown = null;
    await h.drive(
      () =>
        void h.feed.ownTurn("t1", cut()).catch((error: unknown) => {
          caught = error;
        }),
    );
    expect(caught).toBe(boom);
    expect(h.state().rows.map((r) => r.kind)).toEqual(["reasoning", "notice"]);
    expect(textOf(h.state(), "reasoning")).toBe(joined(events));
    expect(h.outcomes).toEqual(["lost"]);
  });

  test("B7: the own prompt row precedes a backlog's prose", async () => {
    const h = budgetHarness();
    const events = deltas(3000);
    await h.drive(() => void h.feed.ownTurn("t1", gen(events), { text: "go" }));
    expect(
      h
        .state()
        .rows.map((r) => r.kind)
        .slice(0, 2),
    ).toEqual(["user", "reasoning"]);
    expect(textOf(h.state(), "reasoning")).toBe(joined(events));
  });
});

describe("ingestion budget: arrival order (a later input waits for a stream catching up)", () => {
  /** Turn A as a resync leaves it: its whole reply AND its end already buffered. */
  const turnA: SessionEvent[] = [...deltas(3000), { type: "turn_end", reason: "end_turn" }];
  /** A turn still running: one delta, then silence. */
  async function* running(): AsyncIterable<SessionEvent> {
    yield { type: "text", delta: "B-answer" };
    await new Promise(() => {});
  }
  const foreignTurn = (turnId: string, events: AsyncIterable<SessionEvent>): SessionActivity => ({
    kind: "turn",
    turnId,
    events,
    cancel: () => {},
  });
  const snapshot: SessionActivity = { kind: "history", messages: HISTORY, reason: null };
  const end: SessionEvent[] = [{ type: "turn_end", reason: "end_turn" }];
  const kinds = (state: State) => state.rows.map((r) => r.kind);

  test("O1: a new turn waits for the older one's end: its bracket and Stop survive", async () => {
    const h = budgetHarness();
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () => h.feed.activity(foreignTurn("B", running())),
    );
    expect(h.brackets).toEqual(["start A", "end A", "start B"]);
    expect(h.state().turn?.turnId).toBe("B");
    expect(h.foreign()).toBe("B");
    expect(kinds(h.state())).toEqual(["reasoning", "assistant"]);
    expect(textOf(h.state(), "reasoning")).toBe(joined(turnA));
  });

  test("O2: a history snapshot is not followed by the older turn's stale prose", async () => {
    const h = budgetHarness();
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () => h.feed.activity(snapshot),
    );
    expect(kinds(h.state())).toEqual(["user", "assistant"]);
  });

  test("O3: `closed` lands after the older turn's reply and end", async () => {
    const h = budgetHarness();
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () => h.feed.activity({ kind: "closed", reason: "deleted" }),
    );
    expect(kinds(h.state())).toEqual(["reasoning", "notice"]);
    expect(textOf(h.state(), "reasoning")).toBe(joined(turnA));
  });

  test("O4: an own turn opens its bracket after the older turn closed, and settles", async () => {
    const h = budgetHarness();
    let settled = false;
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () =>
        void h.feed.ownTurn("mine", gen(end), { text: "go" }).then(() => {
          settled = true;
        }),
    );
    expect(h.brackets).toEqual(["start A", "end A", "start mine", "end mine"]);
    expect(kinds(h.state())).toEqual(["reasoning", "user"]);
    expect(settled).toBe(true);
  });

  test("O5: a waiting own turn's refusal still rejects its caller", async () => {
    const h = budgetHarness();
    const refusal = new Error("turn in progress");
    const broken: AsyncIterable<SessionEvent> = {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(refusal) }),
    };
    let caught: unknown = null;
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () =>
        void h.feed.ownTurn("mine", broken).catch((error: unknown) => {
          caught = error;
        }),
    );
    expect(caught).toBe(refusal);
    expect(h.brackets).toEqual(["start A", "end A", "start mine", "end mine"]);
  });

  test("O6: waiting inputs keep their order when a waiting turn is a backlog too", async () => {
    const h = budgetHarness();
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () => h.feed.activity(foreignTurn("B", gen(turnA))),
      () => h.feed.activity(snapshot),
      () => h.feed.activity(foreignTurn("C", running())),
    );
    expect(h.brackets).toEqual(["start A", "end A", "start B", "end B", "start C"]);
    // C's text extends the snapshot's last reply; nothing of A or B follows it.
    expect(kinds(h.state())).toEqual(["user", "assistant"]);
    expect(textOf(h.state(), "assistant").endsWith("B-answer")).toBe(true);
  });

  test("O10: an input landing after the stream caught up still queues behind the waiting ones", async () => {
    const h = budgetHarness();
    await h.drive(
      () =>
        // Runs as A settles: the gate is open, the snapshot not yet let through.
        void h.feed.ownTurn("A", gen(turnA)).then(() => {
          h.feed.activity(foreignTurn("C", running()));
        }),
      () => h.feed.activity(snapshot),
    );
    expect(h.state().turn?.turnId).toBe("C");
    expect(textOf(h.state(), "assistant").endsWith("B-answer")).toBe(true);
  });

  test("A1: abandon stops folding a turn, and releases the stream waiting behind it", async () => {
    // docs/fix/mobile-stale-running.md: the screen stops a stream the daemon says
    // is over. Its remaining events and its own end put NOTHING, and its gate
    // slot is freed at once — otherwise every later turn waits behind a stream
    // that never settles. Mutation: make `abandon` a no-op → red (A's end folds,
    // and B never starts).
    const h = budgetHarness();
    const abandoned: SessionEvent[] = [...deltas(3000), { type: "turn_end", reason: "end_turn" }];
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(abandoned))),
      () => h.feed.activity(foreignTurn("B", gen(end))),
      () => h.feed.abandon("A"),
    );
    expect(h.brackets).toEqual(["start A", "start B", "end B"]);
    // A's held prose was dropped with it: the reply A never finished is not drawn.
    expect(textOf(h.state(), "reasoning").length).toBeLessThan(joined(abandoned).length);
    expect(h.state().turn).toBe(null);
  });

  test("O7: a successor turn waits for a turn that arrived before it and is waiting", async () => {
    const h = budgetHarness();
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () => h.feed.activity(foreignTurn("B", gen(turnA))),
      () => void h.feed.successorTurn("S", gen(end)),
    );
    expect(h.brackets).toEqual(["start A", "end A", "start B", "end B", "start S", "end S"]);
  });

  test("O11: a successor turn does not overtake a waiting snapshot", async () => {
    const h = budgetHarness();
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () => h.feed.activity(snapshot),
      () => void h.feed.successorTurn("S", running()),
    );
    // Opened after the snapshot, so the snapshot cannot wipe its reply.
    expect(h.state().turn?.turnId).toBe("S");
    expect(textOf(h.state(), "assistant").endsWith("B-answer")).toBe(true);
  });

  test("O12: a successor turn waits for the END of a turn that was waiting when it was asked", async () => {
    const h = budgetHarness();
    let finish: () => void = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    async function* open(): AsyncIterable<SessionEvent> {
      yield { type: "text", delta: "B" };
      await finished;
      yield* end;
    }
    await h.drive(
      () => h.feed.activity(foreignTurn("A", gen(turnA))),
      () => h.feed.activity(foreignTurn("B", open())),
      () => void h.feed.successorTurn("S", gen(end)),
    );
    expect(h.brackets).toEqual(["start A", "end A", "start B"]);
    await h.drive(finish);
    expect(h.brackets).toEqual(["start A", "end A", "start B", "end B", "start S", "end S"]);
  });

  test("O8: a slice spent on the last buffered event, then silence, holds nothing back", async () => {
    const h = budgetHarness();
    // 64 folds of 0.125 ms: the budget trips on the last one, with nothing held.
    async function* boundary(): AsyncIterable<SessionEvent> {
      yield* deltas(64);
      await new Promise(() => {});
    }
    await h.drive(() => h.feed.activity(foreignTurn("A", boundary())));
    expect(h.armed()).toBeGreaterThan(0); // non-vacuity: the budget did trip
    await h.drive(() => h.feed.activity(snapshot));
    expect(kinds(h.state())).toEqual(["user", "assistant"]);
  });

  test("O9: a catching-up stream that THROWS releases what waited behind it", async () => {
    const h = budgetHarness();
    async function* cut(): AsyncIterable<SessionEvent> {
      yield* deltas(3000);
      throw new TypeError("link cut");
    }
    await h.drive(
      () => h.feed.activity(foreignTurn("A", cut())),
      () => h.feed.activity(foreignTurn("B", running())),
    );
    expect(h.brackets).toEqual(["start A", "end A", "start B"]);
    expect(h.outcomes).toEqual(["lost"]);
    expect(h.state().turn?.turnId).toBe("B");
  });
});

describe("turnOutcome (the whole table)", () => {
  test("a stated end: cancelled → cancelled, anything else → ended", () => {
    expect(turnOutcome({ ended: true, reason: "end_turn" })).toBe("ended");
    expect(turnOutcome({ ended: true, reason: "max_iterations" })).toBe("ended");
    expect(turnOutcome({ ended: true, reason: "cancelled" })).toBe("cancelled");
  });

  test("a stream that closed with no end event → interrupted (never a silent stop)", () => {
    expect(turnOutcome({ ended: false })).toBe("interrupted");
    expect(turnOutcome({ ended: false, reason: "end_turn" })).toBe("interrupted");
  });

  test("a stream that threw → lost (even over a stated end that never arrived)", () => {
    expect(turnOutcome({ ended: false, threw: true })).toBe("lost");
    expect(turnOutcome({ ended: true, reason: "end_turn", threw: true })).toBe("lost");
  });

  test("a turn the daemon STATED as a model failure → failed, never lost", () => {
    // docs/fix/mobile-turn-error.md: the client raises that one as a typed
    // `TurnFailedError`, and the feed's `failed` fact is what says so.
    expect(turnOutcome({ ended: false, failed: { message: "429" } })).toBe("failed");
    // Precedence: a real cut still wins over a stated failure.
    expect(turnOutcome({ ended: false, threw: true, failed: { message: "429" } })).toBe("lost");
  });
});

/**
 * The ONE throw that is not a cut link (docs/fix/mobile-turn-error.md): the
 * daemon stated the failure on `turn_end{stopReason:"error"}` and the client
 * raises it as `TurnFailedError`. Every other throw a stream can make keeps the
 * LOST line — pinned here, because a discriminator that swallowed a real loss
 * would hide a dropped link behind a fake model error.
 */
describe("a stream that threw: which kind of failure it was", () => {
  /** The client's discriminator, reached through a cast (absent before the fix). */
  async function turnFailed(): Promise<new (code: number, message: string) => Error> {
    const live = (await import("@tentacle/client")) as unknown as {
      readonly TurnFailedError?: new (code: number, message: string) => Error;
    };
    expect(typeof live.TurnFailedError).toBe("function");
    return live.TurnFailedError as new (
      code: number,
      message: string,
    ) => Error;
  }

  async function* failing(error: unknown): AsyncIterable<SessionEvent> {
    yield { type: "user_message", text: "ask" };
    yield { type: "text", delta: "half an ans" };
    throw error;
  }

  const shownText = (state: State): string | undefined => {
    const last = state.rows.at(-1);
    return last?.kind === "notice" ? last.text : undefined;
  };

  test("the client's TurnFailedError folds the model's error, and still throws", async () => {
    const Failed = await turnFailed();
    const reason = "model request failed with status 429: rate limited";
    const h = harness();
    const stream = h.feed.ownTurn("t1", failing(new Failed(0, reason)));
    // The caller learns the failure's own words (a refusal's text is the awaiter's).
    await expect(stream).rejects.toThrow(reason);
    // What arrived before the throw is kept: the prompt and the half answer.
    expect(h.states().rows.map((r) => r.kind)).toEqual(["user", "assistant", "notice"]);
    expect(shownText(h.states())).toBe("The model returned an error");
    const last = h.states().rows.at(-1);
    expect(last?.kind === "notice" ? last.detail : undefined).toBe(reason);
    expect(last?.kind === "notice" ? last.level : undefined).toBe("warn");
    expect(h.states().turn).toBeNull(); // the bracket closed either way
  });

  test("a plain transport error is still a LOST stream", async () => {
    const h = harness();
    await expect(h.feed.ownTurn("t1", failing(new TypeError("link cut")))).rejects.toThrow(
      "link cut",
    );
    expect(shownText(h.states())).toBe(TURN_LOST_NOTICE);
  });

  test("another RpcError (the daemon lost the session) is still LOST, never a model error", async () => {
    const h = harness();
    const lost = new RpcError(
      DomainErrorCode.UnknownSession,
      "the daemon lost the session; the turn in flight was not re-run",
    );
    await expect(h.feed.ownTurn("t1", failing(lost))).rejects.toThrow("the daemon lost");
    expect(shownText(h.states())).toBe(TURN_LOST_NOTICE);
  });

  test("a turn the DAEMON cut (a serve restart) is LOST, not a model error", async () => {
    // Review round 1, finding 1: the client keeps `DaemonRestarted` a plain
    // `RpcError` (a restart is no model failure), and the phone must not sniff
    // the code into a model error either — it is a cut turn.
    const h = harness();
    const cut = new RpcError(
      DomainErrorCode.DaemonRestarted,
      "interrupted: the daemon restarted during this turn",
    );
    await expect(h.feed.ownTurn("t1", failing(cut))).rejects.toThrow("daemon restarted");
    expect(shownText(h.states())).toBe(TURN_LOST_NOTICE);
  });

  test("the turn-end trace carries the CLASS, never the message (F16)", async () => {
    const Failed = await turnFailed();
    let state: State = initialState;
    const traces: QueueTraceEvent[] = [];
    const feed = createSessionFeed({
      state: () => state,
      put: (next) => {
        state = next;
      },
      setForeign: () => {},
      trace: (event) => traces.push(event),
    });
    const secret = "model request failed with status 401: Invalid API Key sk-not-a-real-key";
    await expect(feed.ownTurn("t1", failing(new Failed(0, secret)))).rejects.toThrow("status 401");
    const end = traces.find((event) => event.kind === "turn-end");
    expect(end?.kind === "turn-end" ? end.outcome : undefined).toBe("failed");
    // The log is text-free: the class and the numeric code, never the words.
    expect(JSON.stringify(end)).not.toContain("sk-not-a-real-key");
  });
});

describe("createSessionFeed", () => {
  test("a history activity replaces the transcript (a fresh attach)", async () => {
    const h = harness();
    await h.activity({ kind: "history", messages: HISTORY, reason: null });
    expect(h.states().rows.map((r) => r.kind)).toEqual(["user", "assistant"]);
  });

  test("a FOREIGN turn opens a bracket, folds its events, and closes as ended", async () => {
    const h = harness();
    await h.activity(
      turnActivity("t-foreign", [
        { type: "user_message", text: "do it" },
        { type: "text", delta: "done" },
        { type: "turn_end", reason: "end_turn" },
      ]),
    );
    expect(h.states().turn).toBeNull(); // the bracket closed
    expect(h.states().rows.map((r) => r.kind)).toEqual(["user", "assistant"]);
    expect(h.foreign()).toBeNull(); // nothing left to Stop
  });

  test("an OWN turn produces the SAME rows as a foreign one (F10: one fold)", async () => {
    const events: readonly SessionEvent[] = [
      { type: "user_message", text: "same prompt" },
      { type: "text", delta: "same answer" },
      { type: "turn_end", reason: "end_turn" },
    ];
    const foreign = harness();
    await foreign.activity(turnActivity("t1", events));
    const own = harness();
    await own.own("t1", events);
    expect(own.states().rows).toEqual(foreign.states().rows);
    expect(own.states().turn).toBeNull();
  });

  test("a foreign turn's cancel is handed out for Stop, and cleared once it ends (decision 15)", async () => {
    const h = harness();
    const events: readonly SessionEvent[] = [{ type: "text", delta: "streaming" }];
    h.feed.activity(turnActivity("t-foreign", events));
    expect(h.foreign()?.turnId).toBe("t-foreign");
    await settle();
    // Its stream closed with no turn_end: the bracket says interrupted (F19's cousin).
    expect(h.foreign()).toBeNull();
    expect(h.states().rows.some((r) => r.kind === "notice")).toBe(true);
    expect(h.states().turn).toBeNull();
  });

  test("a cancelled turn's end is CANCELLED, with no interrupted notice on top", async () => {
    const h = harness();
    await h.activity(
      turnActivity("t1", [
        { type: "user_message", text: "HOLD" },
        { type: "turn_end", reason: "cancelled" },
      ]),
    );
    // `endTurn` says nothing for cancelled/ended: the transcript speaks for itself.
    expect(h.states().rows.map((r) => r.kind)).toEqual(["user"]);
  });

  test("a stream that throws is LOST, and says so once", async () => {
    const h = harness();
    const broken: AsyncIterable<SessionEvent> = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error("the link died")),
      }),
    };
    h.feed.activity({ kind: "turn", turnId: "t1", events: broken, cancel: () => {} });
    await settle();
    const notices = h.states().rows.filter((r) => r.kind === "notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: "notice" });
    expect((notices[0] as { text: string }).text).toContain("lost");
    expect(h.foreign()).toBeNull();
  });

  test("an OWN stream that throws folds LOST and REJECTS with its error", async () => {
    // The caller owns this turn: a refusal before the ack (`TurnInProgress`) must
    // reach it, so the person's text can come back (12c F13 / 13d F7). Swallowing
    // it here is what made a refused send vanish (review round 1, finding 1).
    // Mutation: `return` instead of `throw` in `foldStream`'s catch → red.
    const h = harness();
    const refusal = new Error("turn in progress");
    const broken: AsyncIterable<SessionEvent> = {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(refusal) }),
    };
    await expect(h.feed.ownTurn("t1", broken)).rejects.toBe(refusal);
    // The transcript still says LOST (the fold happened before the rejection).
    expect(h.states().rows.some((r) => r.kind === "notice")).toBe(true);
  });

  test("closed folds the end and clears the stoppable turn (F14)", async () => {
    const h = harness();
    h.feed.activity(turnActivity("t1", [{ type: "text", delta: "x" }]));
    expect(h.foreign()).not.toBeNull();
    await h.activity({ kind: "closed", reason: "deleted" });
    expect(h.states().closed).toBe("deleted");
    expect(h.foreign()).toBeNull();
  });

  test("the link status folds into the transcript state (F8's banner input)", async () => {
    const h = harness();
    h.feed.link(false);
    expect(h.states().link).toBe("down");
    h.feed.link(true);
    expect(h.states().link).toBe("up");
  });
});

describe("the LOST cause reaches the app log (docs/fix/mobile-stream-lost-repeat.md, slice 2)", () => {
  /** A feed whose trace lines are collected, so the `turn-end` line can be read. */
  function traced() {
    let state: State = initialState;
    const lines: QueueTraceEvent[] = [];
    const feed = createSessionFeed({
      state: () => state,
      put: (next) => {
        state = next;
      },
      setForeign: () => {},
      trace: (event) => lines.push(event),
    });
    return { feed, lines, end: () => lines.filter((line) => line.kind === "turn-end") };
  }

  /** A stream that yields `events`, then throws `error`. */
  async function* throwing(
    events: readonly SessionEvent[],
    error: unknown,
  ): AsyncIterable<SessionEvent> {
    for (const event of events) {
      yield event;
    }
    throw error;
  }

  test("a stream that throws an RpcError → the turn-end line names its CLASS and CODE, never its message", async () => {
    // The app log is a file a person shares (app-log F16): the class and the
    // numeric code are ours and safe, the message is daemon text and must not
    // reach the ring. This line is the whole point of slice 2 — the next
    // occurrence on a device names the trigger that made the stream throw.
    // Mutation: pass the raw `error` through, or log `error.message` → red.
    const t = traced();
    const failure = new RpcError(DomainErrorCode.UnknownSession, "the daemon lost the session");
    t.feed.activity({
      kind: "turn",
      turnId: "t1",
      events: throwing([{ type: "text", delta: "half" }], failure),
      cancel: () => {},
    });
    await settle();
    const [end] = t.end();
    expect(end?.kind === "turn-end" ? end.outcome : undefined).toBe("lost");
    expect(end?.kind === "turn-end" ? end.cause : undefined).toEqual({
      error: "RpcError",
      code: DomainErrorCode.UnknownSession,
    });
    // Non-vacuity: the message really was available to the call site.
    expect(failure.message).toContain("lost the session");
  });

  test("a plain Error carries its class and no code (there is none to name)", async () => {
    const t = traced();
    t.feed.activity({
      kind: "turn",
      turnId: "t1",
      events: throwing([], new TypeError("malformed text update from the daemon")),
      cancel: () => {},
    });
    await settle();
    const [end] = t.end();
    expect(end?.kind === "turn-end" ? end.cause : undefined).toEqual({ error: "TypeError" });
  });

  test("a clean end carries NO cause (nothing threw)", async () => {
    const t = traced();
    t.feed.activity(
      turnActivity("t1", [
        { type: "text", delta: "done" },
        { type: "turn_end", reason: "end_turn" },
      ]),
    );
    await settle();
    const [end] = t.end();
    expect(end?.kind === "turn-end" ? end.outcome : undefined).toBe("ended");
    expect(end?.kind === "turn-end" ? end.cause : undefined).toBeUndefined();
  });
});

describe("owner B4: this phone's OWN prompt is a user row", () => {
  // The real client never re-delivers the sender's own prompt (`remote-session.ts`:
  // "Our own prompt is already on screen"), so the feed shows it — at the FIRST
  // event, i.e. once the daemon took the prompt: a refusal before the ack gives
  // the words back to the field and must leave no row behind.
  const userTexts = (state: State): readonly string[] =>
    state.rows.flatMap((r) => (r.kind === "user" ? [(r as { text: string }).text] : []));

  test("an own turn that streams shows the prompt as a user row, before the answer", async () => {
    const h = harness();
    await h.feed.ownTurn(
      "t1",
      gen([
        { type: "text", delta: "hi back" },
        { type: "turn_end", reason: "end_turn" },
      ] as SessionEvent[]),
      { text: "hello from the phone" },
    );
    expect(userTexts(h.states())).toEqual(["hello from the phone"]);
    expect(h.states().rows[0]?.kind).toBe("user");
  });

  test("a refusal before any event leaves NO user row (the words go back to the field)", async () => {
    const h = harness();
    const refusal = new Error("turn in progress");
    const broken: AsyncIterable<SessionEvent> = {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(refusal) }),
    };
    await expect(h.feed.ownTurn("t1", broken, { text: "hello" })).rejects.toBe(refusal);
    expect(userTexts(h.states())).toEqual([]);
  });

  test("a stream that re-delivers the prompt itself is not doubled", async () => {
    const h = harness();
    await h.feed.ownTurn(
      "t1",
      gen([
        { type: "user_message", text: "same" },
        { type: "turn_end", reason: "end_turn" },
      ] as SessionEvent[]),
      { text: "same" },
    );
    expect(userTexts(h.states())).toEqual(["same"]);
  });

  test("an image-only prompt still shows its row (the refs say what was asked)", async () => {
    const h = harness();
    await h.feed.ownTurn("t1", gen([{ type: "turn_end", reason: "end_turn" }] as SessionEvent[]), {
      text: "",
      attachments: [{ id: "b", mimeType: "image/png", size: 3 }],
    });
    expect(h.states().rows.filter((r) => r.kind === "user")).toHaveLength(1);
  });

  /**
   * Item 2 (fix/mobile-media-live): the bubble for a photo the phone JUST sent
   * shows that photo. The daemon has no read-back method
   * (`thumbnails.ts:19-25`), so an image's bytes cannot be fetched; the ONE
   * copy the phone has is the local one it uploaded. It rides the send path as
   * `OwnPrompt.photos` (ref id → local file URI) and lands on the row.
   *
   * Mutation: drop the mapping → the row keeps only the id and the bubble shows
   * the placeholder for a photo the person is looking at.
   */
  test("the sent photo's row carries its LOCAL copy (item 2: the bubble shows what was sent)", async () => {
    const h = harness();
    await h.feed.ownTurn("t1", gen([{ type: "turn_end", reason: "end_turn" }] as SessionEvent[]), {
      text: "Cosa vedi?",
      attachments: [{ id: "blob-1", mimeType: "image/jpeg", size: 3, name: "IMG_4876.jpg" }],
      photos: [{ id: "blob-1", uri: "file:///photos/1-1-IMG_4876.jpg", width: 2048, height: 1536 }],
    });
    const user = h.states().rows.find((r) => r.kind === "user");
    if (user?.kind !== "user") {
      throw new Error("no user row");
    }
    // The ref's own fields are unchanged (the wire's `ImageRef`)…
    expect(user.images[0]).toMatchObject({ id: "blob-1", mimeType: "image/jpeg" });
    // …and the local copy rides along, so the bubble can draw the photo.
    expect(user.images[0]?.localUri).toBe("file:///photos/1-1-IMG_4876.jpg");
    expect(user.images[0]?.aspectRatio).toBeCloseTo(4 / 3);
  });

  test("a ref with no local copy (a replay, another device's message) keeps today's placeholder", async () => {
    const h = harness();
    await h.feed.ownTurn("t1", gen([{ type: "turn_end", reason: "end_turn" }] as SessionEvent[]), {
      text: "from the TUI",
      attachments: [{ id: "blob-2", mimeType: "image/png", size: 3 }],
    });
    const user = h.states().rows.find((r) => r.kind === "user");
    if (user?.kind !== "user") {
      throw new Error("no user row");
    }
    expect(user.images[0]?.localUri).toBeUndefined();
  });
});

describe("the own prompt is drawn at the daemon's ACK (docs/fix/mobile-chat-glitches.md, bug 2)", () => {
  const userTexts = (state: State): readonly string[] =>
    state.rows.flatMap((r) => (r.kind === "user" ? [(r as { text: string }).text] : []));

  /** A stream that yields nothing until `release`, then `events`. */
  function held(events: readonly SessionEvent[]) {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    async function* stream(): AsyncIterable<SessionEvent> {
      await gate;
      yield* events;
    }
    return { stream: stream(), release };
  }

  test("accepted while the stream has yielded nothing → the user row is already there", async () => {
    const h = harness();
    const s = held([{ type: "turn_end", reason: "end_turn" }] as SessionEvent[]);
    const done = h.feed.ownTurn("t1", s.stream, { text: "Scrivi qualcosa" }, Promise.resolve());
    await settle();
    expect(userTexts(h.states())).toEqual(["Scrivi qualcosa"]);
    s.release();
    await done;
    expect(userTexts(h.states())).toEqual(["Scrivi qualcosa"]);
  });

  test("no acceptance, then a refusal → no user row", async () => {
    const h = harness();
    const refusal = new Error("turn in progress");
    const broken: AsyncIterable<SessionEvent> = {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(refusal) }),
    };
    const never = new Promise<void>(() => {});
    await expect(h.feed.ownTurn("t1", broken, { text: "hello" }, never)).rejects.toBe(refusal);
    await settle();
    expect(userTexts(h.states())).toEqual([]);
  });

  test("a reset replay AFTER acceptance → exactly one user row", async () => {
    const h = harness();
    const s = held([
      { type: "history_reset", messages: HISTORY },
      { type: "user_message", text: "same" },
      { type: "turn_end", reason: "end_turn" },
    ] as SessionEvent[]);
    const done = h.feed.ownTurn("t1", s.stream, { text: "same" }, Promise.resolve());
    await settle();
    expect(userTexts(h.states())).toEqual(["same"]);
    s.release();
    await done;
    // The reset replaced the rows with HISTORY ("Alpha"), then the replay once.
    expect(userTexts(h.states())).toEqual(["Alpha", "same"]);
  });

  test("an acceptance that lands after the stream already ended draws nothing late", async () => {
    const h = harness();
    let accept: () => void = () => {};
    const accepted = new Promise<void>((r) => {
      accept = r;
    });
    await h.feed.ownTurn("t1", gen([] as SessionEvent[]), { text: "late" }, accepted);
    accept();
    await settle();
    expect(userTexts(h.states())).toEqual([]);
  });
});

// docs/fix/job-end-parity.md: a live end draws ONE line, and a reload the same one.
describe("job_end: the phone's line", () => {
  const exit = { jobId: "bg-3", command: "bun test", status: "exited", exitCode: 1 };
  const notices = (state: State) => state.rows.flatMap((r) => (r.kind === "notice" ? [r] : []));
  const shown = (row: ReturnType<typeof notices>[number] | undefined) => ({
    text: row?.text,
    level: row?.level,
    detail: row?.detail,
  });
  const note: ChatMessage = {
    role: "user",
    content:
      '[background] job bg-3 (`bun test`) exited with exit code 1. Read its output with shell_output({ job_id: "bg-3" }) if relevant.',
    note: { kind: "background_exit", id: "bg-3" },
  };

  test("adds one row; the same frame again adds none", async () => {
    const h = harness();
    await h.activity({ kind: "job_end", exit });
    await h.activity({ kind: "job_end", exit });
    expect(notices(h.states()).map(shown)).toEqual([
      { text: "job #3 failed", level: "warn", detail: "exit code 1 · bun test" },
    ]);
  });

  test("the history rebuilds the live row; a reused id after it still shows", async () => {
    const h = harness();
    await h.activity({ kind: "job_end", exit });
    const live = notices(h.states())[0];
    await h.activity({ kind: "history", reason: null, messages: [note] });
    const rows = notices(h.states());
    expect(rows).toHaveLength(1);
    expect(shown(rows[0])).toEqual(shown(live));
    expect(rows[0]?.body).toBeUndefined();
    await h.activity({ kind: "job_end", exit: { ...exit, exitCode: 0 } });
    expect(notices(h.states()).map((r) => r.text)).toEqual([
      "job #3 failed",
      "job #3 finished · bun test",
    ]);
  });
});
