import { describe, expect, test } from "bun:test";
/**
 * The phone keeps a finished turn «running» (docs/fix/mobile-stale-running.md):
 * a turn end (and the title generated with it) the phone never saw live — the app
 * was away, or the daemon restarted — leaves `transcript.turn` open for ever and
 * the header on the route's copy, because both only ever move on a LIVE signal.
 * These drive the SCREEN against the daemon's own `session/list` row: the two
 * facts the orchestrator used to see the truth (`running`, `title`).
 *
 * The fake handle stands for `RemoteSession` and the fake port for the app's ONE
 * client stack (AGENTS §9: seams, no real I/O).
 */
import type { SessionActivity, SessionEvent } from "@tentacle/client";
import { PermissionBroker } from "@tentacle/core";
import type { SessionListResult } from "@tentacle/protocol";
import type { QueueTrace, QueueTraceEvent } from "../src/queue-trace.ts";
import { createSessionController } from "../src/session-controller.ts";
import type { InfoPort, InfoSession } from "../src/session-info-controller.ts";
import {
  type SendableHandle,
  type SessionScreenController,
  type SessionScreenState,
  createSessionScreen,
} from "../src/session-screen-controller.ts";

/** Poll the very condition the next assertion reads; a timeout THROWS (AGENTS §9). */
async function until(condition: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("condition not reached in time");
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** A stream the abandon must be able to stop: it never yields and never ends. */
async function* stale(): AsyncIterable<SessionEvent> {
  await new Promise(() => {});
}

async function* gen(events: readonly SessionEvent[]): AsyncIterable<SessionEvent> {
  for (const event of events) {
    yield event;
  }
}

const DAEMON_TITLE = "Classifica serie A";

function page(title: string, running = false): SessionListResult {
  return {
    sessions: [
      {
        sessionId: "s1",
        title,
        cwd: "/srv/assistant",
        createdAt: 0,
        updatedAt: 0,
        running,
        attached: 1,
        archived: false,
      },
    ],
  } as SessionListResult;
}

interface Harness {
  readonly screen: SessionScreenController;
  readonly calls: { list: number; opens: number; cancels: number };
  /** The current attach's activity listener (a takeover replaces it). */
  fire(activity: SessionActivity): void;
  /** A live title notice from the attached session. */
  title(text: string): void;
  states(): readonly SessionScreenState[];
}

function harness(
  options: {
    readonly list?: () => Promise<SessionListResult>;
    /** What the handle's `send` streams (default: an immediate `turn_end`). */
    readonly send?: () => AsyncIterable<SessionEvent>;
    /** What the daemon's rename answers with (default: the text it was given). */
    readonly rename?: (title: string) => Promise<string>;
    /** The route's `cwd` (a list/drawer tap): the folder is known at the mount. */
    readonly cwd?: string;
    /** The screen's own trace (`deps.trace`): what a failed read leaves behind. */
    readonly trace?: QueueTrace;
  } = {},
): Harness {
  const calls = { list: 0, opens: 0, cancels: 0 };
  const states: SessionScreenState[] = [];
  let watcher: ((activity: SessionActivity) => void) | null = null;
  let titles: ((notice: { readonly title: string }) => void) | null = null;
  const handle = (): SendableHandle => ({
    open: () => Promise.resolve(),
    detach: () => Promise.resolve(),
    watch: (fn) => {
      watcher = fn;
      return () => {
        if (watcher === fn) {
          watcher = null;
        }
      };
    },
    onTitle: (fn) => {
      titles = fn;
      return () => {
        titles = null;
      };
    },
    async *send(): AsyncIterable<SessionEvent> {
      if (options.send !== undefined) {
        yield* options.send();
        return;
      }
      yield { type: "turn_end", reason: "end_turn" } as never;
    },
    rename: (title) => options.rename?.(title) ?? Promise.resolve(title),
  });
  const session: InfoSession = {
    skills: () => Promise.resolve({ slash: [], skills: [], problems: [], moreProblems: 0 }),
    context: () => Promise.resolve({ used: 0, exact: true }),
  };
  const port: InfoPort = {
    daemon: () => ({ version: "1.4.0", model: "claude-sonnet-4-5", contextWindow: 200_000 }),
    now: () => 1,
    computerName: () => "e2e-mac",
    title: () => DAEMON_TITLE,
    phase: () => "open",
    sessionId: "s1",
    mcpStatus: () => Promise.resolve([]),
    sessionList: () => {
      calls.list += 1;
      return options.list?.() ?? Promise.resolve(page(DAEMON_TITLE));
    },
    session: () => session,
  };
  const screen = createSessionScreen({
    sessionId: "s1",
    archived: false,
    // A session created on the phone: the route's title is «(new)», and only a
    // live notice ever replaced it (the owner's screenshot).
    title: "(new)",
    project: "e2e-mac",
    controller: createSessionController<SendableHandle>({
      newSession: () => {
        calls.opens += 1;
        return handle();
      },
    }),
    broker: new PermissionBroker(undefined, { holdUntilSet: true }),
    now: () => 1,
    info: () => port,
    onChange: (next) => states.push(next),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.trace === undefined ? {} : { trace: options.trace }),
  });
  return {
    screen,
    calls,
    states: () => states,
    fire: (activity) => watcher?.(activity),
    title: (text) => titles?.({ title: text }),
  };
}

function turn(
  turnId: string,
  events: AsyncIterable<SessionEvent>,
  cancel: () => void = () => {},
): SessionActivity {
  return {
    kind: "turn",
    turnId,
    events,
    cancel,
  };
}

describe("a stale bracket meets the daemon's own truth (docs/fix/mobile-stale-running.md)", () => {
  test("T1: at link-up it closes, takes the daemon's title, and re-attaches", async () => {
    const h = harness();
    await h.screen.open();
    // The attach's own read already recovered the title this screen never heard
    // live (D1: the read is the same one the orchestrator used to see the truth).
    expect(h.screen.state().view.title).toBe(DAEMON_TITLE);
    // A watched turn whose stream never settles: the bracket the fold can never
    // close by itself.
    h.fire(turn("t1", stale(), () => {}));
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");

    h.screen.link(true);
    await until(() => h.screen.state().transcript.turn === null);
    expect(h.calls.list).toBeGreaterThan(0);
    // The read's title wins over the route's copy: the missed notice recovered.
    expect(h.screen.state().view.title).toBe(DAEMON_TITLE); // D2: a TAKEOVER through the one session path (a fresh watcher), never a
    // second attach path — and it is what restores a reply's tail.
    await until(() => h.calls.opens === 2);
    // The abandoned stream released its fold: a NEW turn folds on this screen.
    h.fire(turn("t2", gen([{ type: "text", delta: "the answer" } as never])));
    await until(() => h.screen.state().transcript.rows.some((row) => row.kind === "assistant"));
  });

  test("T2: ■ on a stale bracket cancels, then asks the daemon and clears it (D3)", async () => {
    const h = harness();
    await h.screen.open();
    h.fire(
      turn("t1", stale(), () => {
        h.calls.cancels += 1;
      }),
    );
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    const before = h.calls.list;
    h.screen.stopTurn();
    // The cancel is issued as today — and `session/cancel` answers nothing, so
    // the read is what can actually free the screen.
    expect(h.calls.cancels).toBe(1);
    await until(() => h.screen.state().transcript.turn === null);
    expect(h.calls.list).toBeGreaterThan(before);
  });

  test("T6: a live title notice issued after the read wins over the read", async () => {
    let answer: ((value: SessionListResult) => void) | null = null;
    const h = harness({
      list: () =>
        new Promise<SessionListResult>((resolve) => {
          answer = resolve;
        }),
    });
    await h.screen.open();
    h.screen.link(true);
    // The notice lands while the read is in flight: newer news than the read.
    h.title("Classifica serie A — 2026");
    const settle = answer as ((value: SessionListResult) => void) | null;
    if (settle !== null) {
      settle(page(DAEMON_TITLE));
    }
    await until(() => h.calls.list > 0);
    await until(() => h.screen.state().view.title === "Classifica serie A — 2026");
    expect(h.screen.state().view.title).toBe("Classifica serie A — 2026");
  });

  test("T7: a failed read changes nothing and throws nothing", async () => {
    const h = harness({ list: () => Promise.reject(new Error("offline")) });
    await h.screen.open();
    h.fire(turn("t1", stale()));
    h.screen.link(true);
    await until(() => h.calls.list > 0);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    // No answer is not an answer: the bracket stands, the title stands.
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    expect(h.screen.state().view.title).toBe("(new)");
    expect(h.calls.opens).toBe(1);
  });
});

/** Let every already-queued continuation run (a read's `.then`, an `emit`). */
async function flush(n = 20): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await Promise.resolve();
  }
}

/** A `session/list` whose answers land only when a test hands one over, in order. */
function deferredList(): {
  readonly list: () => Promise<SessionListResult>;
  readonly answer: (result: SessionListResult) => void;
} {
  const waiting: ((value: SessionListResult) => void)[] = [];
  return {
    list: () =>
      new Promise<SessionListResult>((resolve) => {
        waiting.push(resolve);
      }),
    answer: (result) => {
      waiting.shift()?.(result);
    },
  };
}

/** A foreign turn's stream a test feeds one event at a time (nothing ends it). */
function controlled(): {
  readonly stream: AsyncIterable<SessionEvent>;
  readonly push: (event: SessionEvent) => void;
} {
  const queue: SessionEvent[] = [];
  let wake: (() => void) | null = null;
  const stream = (async function* run(): AsyncIterable<SessionEvent> {
    while (true) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = null;
      }
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
      }
    }
  })();
  return {
    stream,
    push: (event) => {
      queue.push(event);
      wake?.();
    },
  };
}

describe("the reconcile's guards keep a LIVE turn (Review round 1, finding 4)", () => {
  test("T10a: a turn the daemon still runs is kept (mutation: drop the `running` guard)", async () => {
    const h = harness({ list: () => Promise.resolve(page(DAEMON_TITLE, true)) });
    await h.screen.open();
    h.fire(turn("t1", stale()));
    await flush();
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    const before = h.calls.list;
    h.screen.link(true);
    await until(() => h.calls.list > before);
    await flush();
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    expect(h.calls.opens).toBe(1);
  });

  test("T10b: a bracket opened AFTER the read was issued is kept (mutation: drop `openedAtSeq`)", async () => {
    const deferred = deferredList();
    const h = harness({ list: deferred.list });
    await h.screen.open();
    deferred.answer(page(DAEMON_TITLE));
    await flush();
    const before = h.calls.list;
    h.screen.link(true); // the read is issued NOW; its answer is still pending
    await until(() => h.calls.list > before);
    // The turn starts while the read is in flight: the read cannot speak for it.
    h.fire(turn("t1", stale()));
    await flush();
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    deferred.answer(page(DAEMON_TITLE));
    await flush();
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    expect(h.calls.opens).toBe(1);
  });

  test("T10c: a bracket that folds an event after the read is kept (mutation: drop `lastFoldSeq`)", async () => {
    const deferred = deferredList();
    const stream = controlled();
    const h = harness({ list: deferred.list });
    await h.screen.open();
    deferred.answer(page(DAEMON_TITLE));
    await flush();
    h.fire(turn("t1", stream.stream));
    await flush();
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    const before = h.calls.list;
    h.screen.link(true);
    await until(() => h.calls.list > before);
    // An event of that turn reaches the fold WHILE the read is in flight: alive.
    stream.push({ type: "text", delta: "still here" } as never);
    await flush();
    deferred.answer(page(DAEMON_TITLE));
    await flush();
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    expect(h.calls.opens).toBe(1);
  });

  test("T10d: this phone's own turn whose prompt is not acked is kept (mutation: drop `acked`)", async () => {
    const deferred = deferredList();
    const h = harness({ list: deferred.list, send: () => stale() });
    await h.screen.open();
    deferred.answer(page(DAEMON_TITLE));
    await flush();
    h.screen.setDraft("go");
    h.screen.press(); // the phone's OWN turn: its stream answers nothing at all
    await flush();
    expect(h.screen.state().transcript.turn?.own).toBe(true);
    const before = h.calls.list;
    h.screen.link(true);
    await until(() => h.calls.list > before);
    deferred.answer(page(DAEMON_TITLE));
    await flush();
    // The daemon may simply not have this prompt yet: never close it.
    expect(h.screen.state().transcript.turn?.own).toBe(true);
    expect(h.calls.opens).toBe(1);
  });
});

describe("every attach asks the daemon (Review round 2, finding 1)", () => {
  test("T11: a KNOWN folder (a route cwd) still asks — one read, and the daemon's title wins", async () => {
    const h = harness({ cwd: "/srv/route" });
    await h.screen.open();
    await flush();
    // The folder came with the route: the read is for the bracket and the title,
    // never skipped because nothing had to be looked up.
    expect(h.calls.list).toBe(1);
    expect(h.screen.state().view.title).toBe(DAEMON_TITLE);
  });

  test("T12: a refresh (a re-attach) asks AGAIN, and closes a turn the phone still shows", async () => {
    const h = harness();
    await h.screen.open();
    await flush();
    h.fire(turn("t1", stale()));
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");
    const before = h.calls.list;
    // Pull-to-refresh / a return from background: leave, then attach again — the
    // person never left the screen, and the link never went down.
    await h.screen.resync();
    await until(() => h.screen.state().transcript.turn === null);
    expect(h.calls.list).toBe(before + 1);
    expect(h.screen.state().view.title).toBe(DAEMON_TITLE);
  });

  test("T13: a failed attach read is TRACED, and changes nothing (Review round 2, finding 3)", async () => {
    const traces: QueueTraceEvent[] = [];
    const h = harness({
      list: () => Promise.reject(new Error("offline")),
      trace: (t) => traces.push(t),
    });
    await h.screen.open();
    await flush();
    expect(h.screen.state().view.title).toBe("(new)");
    const failed = traces.filter(
      (event): event is Extract<QueueTraceEvent, { kind: "reconcile" }> =>
        event.kind === "reconcile" && event.state === "fail",
    );
    // Traced, with the reason it failed: a silent swallow is what hid this one.
    expect(failed.length).toBe(1);
    expect(failed[0]?.reason).toBe("attach");
  });
});

describe("the read never undoes newer title news (Review round 1, findings 2 and 3)", () => {
  test("T8: a read issued before the person's rename never undoes it", async () => {
    const deferred = deferredList();
    const h = harness({ list: deferred.list });
    await h.screen.open();
    deferred.answer(page("OLD"));
    await flush();
    expect(h.screen.state().view.title).toBe("OLD");
    const before = h.calls.list;
    h.screen.link(true); // this read is issued while OLD is in flight
    await until(() => h.calls.list > before);
    h.screen.beginRename();
    h.screen.setRenameText("MINE");
    await h.screen.submitRename();
    expect(h.screen.state().view.title).toBe("MINE");
    deferred.answer(page("OLD"));
    await flush();
    // The person's own rename is newer news than the read that crossed it.
    expect(h.screen.state().view.title).toBe("MINE");
  });

  test("T9: a session the daemon has no name for yet keeps «(new)»", async () => {
    const h = harness({ list: () => Promise.resolve(page("(empty)")) });
    await h.screen.open();
    await flush();
    expect(h.calls.list).toBe(1);
    // The daemon's «(empty)» is not a title: a phone-created session says «(new)»
    // until its first prompt names it.
    expect(h.screen.state().view.title).toBe("(new)");
    h.screen.link(true);
    await flush();
    expect(h.screen.state().view.title).toBe("(new)");
  });
});
