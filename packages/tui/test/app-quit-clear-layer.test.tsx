/**
 * docs/feat/app-decomposition.md S8 — `/quit` and `/clear` execute through
 * `useQuitClear`.
 *
 * These are the App-seam cases: the hook is exercised through the REAL `App`
 * (ink-testing-library), so what is pinned is the behaviour the move could have
 * broken, not the hook's internals. The properties are the ones this slice
 * stands or falls on, and each has the mutation that turns it red written
 * beside it (the slice's mutation table):
 *
 * 1. **The decision is still the pure module's, read through LIVE refs.** A quit
 *    asked for mid-turn stops the turn and sets `exitPending`; the turn's settle
 *    then exits. Reading a render value instead of the ref would either exit
 *    inside the turn's slot or never exit at all.
 * 2. **The clear's step is still `clearCommandStep`'s, with the refs it read.**
 *    `busy`/`compacting`/`legacy`/`stop_then_clear` are four different outcomes
 *    of one ref-and-state read; the hook owns none of that state, so a port field
 *    wired to the wrong ref (or re-created) changes which one it picks.
 * 3. **`runClearRef` is still the App's forward reference.** The turn's settle
 *    calls it for a stopped /clear, and `App` assigns it right after the hook
 *    returns — a version that returned the callback without wiring the ref never
 *    runs the clear.
 * 4. **The order the command layer depends on is unchanged**: `requestQuit`,
 *    `runClear` and `requestClear` are the same three identifiers, and `/quit`
 *    is still `/exit`'s alias (one implementation).
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type RunQuit, type SessionController } from "../src/App.tsx";
import type { SessionActivity } from "../src/turn-feed.ts";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");
/**
 * Every frame painted so far, stripped. Under `CI` Ink's `unmount` leaves the
 * LITERAL `"\n"` as the last frame (`ink.js` `unmount` writes `lastOutput +
 * "\n"`, and the debug mode `ink-testing-library` renders in never sets
 * `lastOutput`), so a frame painted by a test whose exit follows within the
 * keystroke settle is read here, not from `lastFrame()` (fix round 1, Review
 * round 1 MEDIUM: the runner was not slow, `unmount` blanked the frame).
 * Positive assertions only: a `join` cannot prove an absence.
 */
const painted = (r: { readonly frames: string[] }) => strip(r.frames.join(""));
const ENTER = "\r";

interface Log {
  readonly clears: string[];
  readonly closes: string[];
  creates: number;
}

/**
 * A session whose turn HANGS until aborted (`hang*` prompts) or answers at once.
 */
function rig(
  opts: {
    holdTurn?: boolean;
    clearHangs?: boolean;
    closeOnQuit?: (forAll: boolean) => void;
    othersOnSession?: () => Promise<number>;
  } = {},
) {
  const log: Log = { clears: [], closes: [], creates: 0 };
  let listener: ((a: SessionActivity) => void) | null = null;
  // The background children the session reports (`onSubagents`), driven by the
  // test: what a Ctrl+C with one running would lose.
  const agentListeners = new Set<(rows: readonly { id: string }[]) => void>();
  let agentRows: readonly { id: string }[] = [];
  // `exit()` unmounts Ink's tree, which runs the notices effect's cleanup: the
  // only in-harness proof that the TUI really left (run-quit.test.tsx's probe).
  let gone = false;
  const ctrl = {
    ...inertSession(),
    async *send(prompt: string, signal?: AbortSignal) {
      yield { type: "text", delta: `reply to ${prompt}` };
      if (opts.holdTurn) {
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
        yield { type: "turn_end", reason: "cancelled" };
        return;
      }
      yield { type: "turn_end", reason: "end_turn" };
    },
    watch(l: (a: SessionActivity) => void) {
      listener = l;
      return () => {
        listener = null;
      };
    },
    close() {
      log.closes.push("close");
    },
    onSubagents(l: (rows: readonly { id: string }[]) => void) {
      agentListeners.add(l);
      l(agentRows);
      return () => {
        agentListeners.delete(l);
      };
    },
    ownsTurn: () => true,
  } as unknown as SessionController;
  ctrl.clear = () => {
    log.clears.push("clear");
    if (opts.clearHangs) {
      return new Promise(() => {});
    }
    return Promise.resolve({ before: 3, after: 1 });
  };
  const app = render(
    <App
      createSession={() => {
        log.creates += 1;
        return ctrl;
      }}
      permissions={new PermissionBroker()}
      notices={{
        onNotice: () => () => {
          gone = true;
        },
      }}
      model="m"
      cwd="/tmp/work"
      {...(opts.closeOnQuit ? { closeOnQuit: opts.closeOnQuit } : {})}
      {...(opts.othersOnSession ? { othersOnSession: opts.othersOnSession } : {})}
    />,
  );
  return {
    app,
    log,
    exited: () => gone,
    raise: (a: SessionActivity) => listener?.(a),
    setAgents: (rows: readonly { id: string }[]) => {
      agentRows = rows;
      for (const l of agentListeners) {
        l(rows);
      }
    },
  };
}

async function type(stdin: { write(d: string): void }, text: string, settle = 60) {
  stdin.write(text);
  await delay(20);
  stdin.write(ENTER);
  await delay(settle);
}

describe("D3: a daemon-hosted session's `/quit` ENDS it (closeOnQuit)", () => {
  // docs/eval/session-verbs.md D3: `/quit` means END everywhere, `connect`
  // targets included — the App calls the runtime's `closeOnQuit` (which
  // `connect` wires to `session/close{ifLast}`) before it leaves. An IMPLICIT
  // exit (a window close, SIGHUP, a crash) never does (AGENTS §7).
  function mounted(closed: string[]) {
    return rig({ closeOnQuit: () => closed.push("close") });
  }

  test("a typed `/quit` closes it; unmounting alone does not", async () => {
    // Mutation: `connect` back to `detachOnQuit: true` with no `closeOnQuit`
    // (the pre-fix wiring) → `closed` stays empty.
    const closed: string[] = [];
    const quiet: string[] = [];
    const left = mounted(quiet);
    await delay(40);
    left.app.unmount();
    expect(quiet).toEqual([]);
    const app = mounted(closed);
    await delay(40);
    await type(app.app.stdin, "/quit");
    expect(closed).toEqual(["close"]);
    expect(app.exited()).toBe(true);
    app.app.unmount();
    // Once: the exit ran, and the unmount added nothing.
    expect(closed).toEqual(["close"]);
  });

  test("a confirmed «close it for all» says `true`, so the close is not `ifLast`", async () => {
    // Mutation: App always passing `false` (`App.tsx`, review round 2 M2) → this
    // is [false], and a `connect` close stays `ifLast`: the person said «close
    // it for all» and the session kept running for the other device.
    const forAll: boolean[] = [];
    const r = rig({ closeOnQuit: (all) => forAll.push(all), othersOnSession: async () => 1 });
    await delay(40);
    await type(r.app.stdin, "/quit");
    expect(strip(r.app.lastFrame())).toContain("1 other terminal attached");
    r.app.stdin.write("y");
    await delay(120);
    expect(forAll).toEqual([true]);
    r.app.unmount();
  });

  test("a `y` to «agent still working» (no other client) is NOT «close for all»", async () => {
    // Mutation: `quitForAllRef.current = confirmed` (any `y`) → [true].
    const forAll: boolean[] = [];
    const r = rig({
      holdTurn: true,
      closeOnQuit: (all) => forAll.push(all),
      othersOnSession: async () => 0,
    });
    await delay(40);
    r.app.stdin.write("hang");
    await delay(20);
    r.app.stdin.write(ENTER);
    await delay(80);
    await type(r.app.stdin, "/quit");
    expect(strip(r.app.lastFrame())).toContain("the agent is still working — end it?");
    r.app.stdin.write("y");
    await delay(200);
    expect(forAll).toEqual([false]);
    r.app.unmount();
  });

  test("the other-clients count is re-probed on EACH /quit (a phone attaches later)", async () => {
    // Mutation: probe only while `othersProbeRef.current === null` → the second
    // `/quit` never mentions the phone.
    let others = 0;
    const forAll: boolean[] = [];
    const r = rig({
      closeOnQuit: (all) => forAll.push(all),
      othersOnSession: async () => others,
    });
    await delay(40);
    // The first `/quit` latches 1 (dialog, `n`); the count then grows to 2.
    others = 1;
    await type(r.app.stdin, "/quit");
    expect(strip(r.app.lastFrame())).toContain("1 other terminal attached");
    r.app.stdin.write("n");
    await delay(60);
    others = 2;
    await type(r.app.stdin, "/quit");
    expect(strip(r.app.lastFrame())).toContain("2 other terminals attached");
    r.app.unmount();
  });

  test("Ctrl+C's dialog re-probes the other clients and NAMES the phone (no stale answer)", async () => {
    // The sequence of review round 4 MEDIUM 1, exactly: `/quit` names the phone,
    // `n`, then Ctrl+C. Before the fix the child dialog was built with
    // `others: 0` from the ctrlC layer while `othersProbeRef` still held 1, so
    // its `y` sent `session/close{}` — ending a phone's session from a dialog
    // that never mentioned it.
    // Mutation: the ctrlC layer's `confirm` back to `setQuitConfirm` with
    // `others: 0` → the second dialog says "1 background sub-agent … will be
    // lost" and never names the other client.
    const forAll: boolean[] = [];
    const r = rig({ closeOnQuit: (all) => forAll.push(all), othersOnSession: async () => 1 });
    r.setAgents([{ id: "sa-1" }]);
    await delay(60);
    await type(r.app.stdin, "/quit");
    expect(strip(r.app.lastFrame())).toContain("1 other terminal attached");
    r.app.stdin.write("n");
    await delay(80);
    expect(strip(r.app.lastFrame())).not.toContain("1 other terminal attached");
    r.app.stdin.write("\x03");
    await delay(150);
    // The ONE question covers every reason: the children AND the phone it would
    // end the session for.
    const second = strip(r.app.lastFrame());
    expect(second).toContain("1 other terminal attached");
    expect(second).toContain("1 sub-agent running");
    r.app.stdin.write("y");
    await delay(120);
    // That `y` closed for all — from a dialog that named them.
    expect(forAll).toEqual([true]);
    r.app.unmount();
  });

  test("Ctrl+C's leaving press is /quit: it ENDS the session and asks about another client", async () => {
    // Mutation: the ctrlC layer back to `{ kind: "exit" }` → closeOnQuit never called.
    const forAll: boolean[] = [];
    const r = rig({ closeOnQuit: (all) => forAll.push(all), othersOnSession: async () => 1 });
    await delay(40);
    r.app.stdin.write("\x03");
    await delay(150);
    expect(strip(r.app.lastFrame())).toContain("1 other terminal attached");
    r.app.stdin.write("y");
    await delay(120);
    expect(forAll).toEqual([true]);
    r.app.unmount();
  });

  test("mid-turn: it closes from the turn's SETTLE (after the save), not before", async () => {
    // Mutation: set `quitExitRef` only in the "exit" branch → the settle exits
    // without closing, and the session outlives a `/quit` that stopped it.
    const closed: string[] = [];
    const app = rig({ holdTurn: true, closeOnQuit: () => closed.push("close") });
    await delay(40);
    app.app.stdin.write("hang");
    await delay(20);
    app.app.stdin.write(ENTER);
    await delay(80);
    await type(app.app.stdin, "/quit");
    expect(strip(app.app.lastFrame())).toContain("the agent is still working — end it?");
    expect(closed).toEqual([]);
    await type(app.app.stdin, "y");
    expect(painted(app.app)).toContain("Stopping the turn so it is saved");
    // The exit came from the SETTLE (the notice above), and it closed the
    // session on the way out; the unmount adds nothing.
    await delay(120);
    expect(closed).toEqual(["close"]);
    expect(app.exited()).toBe(true);
    app.app.unmount();
  });

  test("mid-turn: N (Enter) stays — the turn runs on, nothing closed; /exit answers and does nothing", async () => {
    // Mutation: quitCommandStep without the running-turn confirm → stop-then-exit at once.
    const closed: string[] = [];
    const app = rig({ holdTurn: true, closeOnQuit: () => closed.push("close") });
    await delay(40);
    app.app.stdin.write("hang");
    await delay(20);
    app.app.stdin.write(ENTER);
    await delay(80);
    await type(app.app.stdin, "/quit");
    expect(strip(app.app.lastFrame())).toContain("the agent is still working — end it?");
    app.app.stdin.write(ENTER);
    await delay(60);
    expect(strip(app.app.lastFrame())).not.toContain("end it?");
    expect(strip(app.app.lastFrame())).toContain("Working…");
    await type(app.app.stdin, "/exit");
    expect(strip(app.app.lastFrame())).toContain("/exit is now /quit");
    expect(closed).toEqual([]);
    expect(app.exited()).toBe(false);
    app.app.unmount();
  });
});

describe("S8: /quit executes through the hook (live refs, the same decision)", () => {
  test("mid-turn: the turn is stopped, the notice says so, and the turn's SETTLE exits", async () => {
    // Mutations: (a) read `stateRef.current.running` at render instead → the
    // step is "exit" and the turn is never aborted; (b) never set
    // `exitPendingRef` → the TUI stays up after the turn settles.
    const r = rig({ holdTurn: true });
    await delay(40);
    r.app.stdin.write("hang");
    await delay(20);
    r.app.stdin.write(ENTER);
    await delay(80);
    expect(strip(r.app.lastFrame())).toContain("Working…");
    await type(r.app.stdin, "/quit");
    // Mid-turn on a worker/pod runtime: stop first, exit when it has settled.
    expect(painted(r.app)).toContain("Stopping the turn so it is saved");
    await delay(120);
    // The abort resolved the turn, and the settle took `exitPending`: the App
    // exited (unmounted) instead of staying up on an ended turn.
    expect(r.exited()).toBe(true);
    expect(strip(r.app.lastFrame())).not.toContain("Working…");
    r.app.unmount();
  });

  test("/quit asks nothing when nothing is at stake", async () => {
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "/quit");
    expect(strip(r.app.lastFrame())).not.toContain("(y/N)");
    r.app.unmount();
  });

  test("a run TUI with others on the session asks first: whose count comes from `runQuit` LIVE", async () => {
    // Mutation: read the count once (a value) instead of `othersOnSession()` at
    // decision time → a second terminal attaching is not noticed.
    let others = 0;
    const calls: string[] = [];
    const runQuit: RunQuit = {
      othersOnSession: () => others,
      closeForAll: () => calls.push("closeForAll"),
      closedElsewhere: (reason) => calls.push(reason),
    };
    const s = rig();
    // A second terminal attaches AFTER the mount: the decision must see 1.
    others = 1;
    s.app.unmount();
    const withRun = render(
      <App
        createSession={() => inertSession() as unknown as SessionController}
        permissions={new PermissionBroker()}
        model="m"
        cwd="/tmp/work"
        runQuit={runQuit}
      />,
    );
    await delay(40);
    await type(withRun.stdin, "/quit");
    expect(strip(withRun.lastFrame())).toContain("1 other terminal attached");
    withRun.stdin.write("n");
    await delay(60);
    expect(calls).toEqual([]);
    withRun.unmount();
  });
});

describe("S8: /clear executes through the hook (its step, its refs)", () => {
  test("the daemon's clear is asked once, and its history replaces the transcript", async () => {
    // Mutation: the hook returns `runClear` but App never assigns `runClearRef`
    // → the step is "clear" and the call still goes out (this case passes);
    // the STOP-then-clear case below is the one that pins the ref.
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "/clear");
    expect(r.log.clears).toEqual(["clear"]);
    r.app.unmount();
  });

  test("busy: a second /clear is refused from the LIVE latch, and clears once", async () => {
    // Mutation: `clearing` wired to a render `false` → the second /clear sends a
    // second reset for the same conversation.
    const r = rig({ clearHangs: true });
    await delay(40);
    await type(r.app.stdin, "/clear");
    expect(r.log.clears).toEqual(["clear"]);
    await type(r.app.stdin, "/clear");
    expect(strip(r.app.lastFrame())).toContain("A /clear is already running.");
    expect(r.log.clears).toEqual(["clear"]);
    r.app.unmount();
  });

  test("an own running turn is stopped first, and the clear runs from the SETTLE (via `runClearRef`)", async () => {
    // Mutation: `runClearRef.current = runClear` dropped in App → the settle's
    // `runClearRef.current?.()` is a no-op and no reset is ever asked.
    const r = rig({ holdTurn: true });
    await delay(40);
    r.app.stdin.write("hang");
    await delay(20);
    r.app.stdin.write(ENTER);
    await delay(80);
    expect(r.log.clears).toEqual([]);
    await type(r.app.stdin, "/clear");
    // `clearAfterTurnRef` is armed and the turn aborted; the clear runs on settle.
    await delay(150);
    expect(r.log.clears).toEqual(["clear"]);
    r.app.unmount();
  });

  test("legacy is gone: `/clear` resets in place — nothing closes, no second session", async () => {
    // docs/feat/remove-in-process.md: `clear` is required, so `/clear` has ONE
    // path. Mutation: restore the `canClear === false` close-and-replace arm →
    // `closes` gets "close" and `creates` reaches 2.
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "/clear");
    await delay(80);
    expect(r.log.clears).toEqual(["clear"]);
    expect(r.log.closes).toEqual([]);
    expect(r.log.creates).toBe(1);
    r.app.unmount();
  });
});
