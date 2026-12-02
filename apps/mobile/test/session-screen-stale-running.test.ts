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
import { describe, expect, test } from "bun:test";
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
      yield { type: "turn_end", reason: "end_turn" } as never;
    },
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
  });
  return {
    screen,
    calls,
    states: () => states,
    fire: (activity) => watcher?.(activity),
    title: (text) => titles?.({ title: text }),
  };
}

function turn(turnId: string, events: AsyncIterable<SessionEvent>): SessionActivity {
  return {
    kind: "turn",
    turnId,
    events,
    cancel: () => {},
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
    h.fire({
      ...turn("t1", stale()),
      cancel: () => {},
    });
    expect(h.screen.state().transcript.turn?.turnId).toBe("t1");

    h.screen.link(true);
    await until(() => h.screen.state().transcript.turn === null);
    expect(h.calls.list).toBeGreaterThan(0);
    // The read's title wins over the route's copy: the missed notice recovered.
    expect(h.screen.state().view.title).toBe(DAEMON_TITLE);    // D2: a TAKEOVER through the one session path (a fresh watcher), never a
    // second attach path — and it is what restores a reply's tail.
    await until(() => h.calls.opens === 2);
    // The abandoned stream released its fold: a NEW turn folds on this screen.
    h.fire(turn("t2", gen([{ type: "text", delta: "the answer" } as never])));
    await until(() =>
      h.screen.state().transcript.rows.some((row) => row.kind === "assistant"),
    );
  });

  test("T2: ■ on a stale bracket cancels, then asks the daemon and clears it (D3)", async () => {
    const h = harness();
    await h.screen.open();
    h.fire({
      ...turn("t1", stale()),
      cancel: () => {
        h.calls.cancels += 1;
      },
    });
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
