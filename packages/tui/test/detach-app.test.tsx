/**
 * docs/feat/tui-detach.md T5 — the App's half of `/detach`: the hop's own
 * machine, asked for with the detach spec, and the EXIT when it settles.
 *
 * Everything effectful is a fake `HopFeed`/`TargetFeed`, the rig
 * `remote-control-app.test.tsx` uses: no runtime, no daemon, no RPC.
 */
import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { until } from "../../client/test/support/fakes.ts";
import {
  App,
  type DetachFeed,
  type HopFeed,
  type HopRun,
  type HopTargetView,
  type SessionController,
} from "../src/App.tsx";
import type { SessionActivity } from "../src/turn-feed.ts";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

function rows(frame: string | undefined): string[] {
  const lines = strip(frame).split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

async function type(stdin: { write(d: string): void }, text: string, wait = 60) {
  stdin.write(text);
  await delay(20);
  stdin.write("\r");
  await delay(wait);
}

/** A `HopFeed` driven by hand: `start` records the spec, the test settles `done`. */
function fakeHop() {
  const started: HopRun[] = [];
  const specs: HopFeed["start"] extends (spec: infer S, ...rest: never[]) => unknown ? S[] : never =
    [];
  let cancelled = 0;
  let settle: ((outcome: Awaited<HopRun["done"]>) => void) | null = null;
  const feed: HopFeed = {
    label: () => "the daemon",
    start(spec) {
      specs.push(spec);
      const done = new Promise<Awaited<HopRun["done"]>>((resolve) => {
        settle = resolve;
      });
      const run: HopRun = { onStatus: () => () => {}, done };
      started.push(run);
      return run;
    },
    cancel() {
      cancelled += 1;
    },
  };
  return {
    feed,
    specs,
    cancelled: () => cancelled,
    settle: (outcome: Awaited<HopRun["done"]>) => settle?.(outcome),
  };
}

const LOCAL: HopTargetView = { place: { kind: "local" }, daemonInPod: false };
const DAEMON: HopTargetView = {
  place: { kind: "daemon" },
  badge: { daemon: true },
  daemonInPod: false,
};

function rig(
  opts: {
    detach?: DetachFeed;
    place?: HopTargetView;
    /** The turn never ends by itself: the test aborts it. */
    hold?: boolean;
  } = {},
) {
  const log = { sends: [] as string[], marked: 0, left: 0 };
  let listener: ((a: SessionActivity) => void) | null = null;
  /** The held turn's own end: the fake model finishes, so its `turn_end` follows. */
  let finishTurn: (() => void) | null = null;
  /** Ink unmounted: the ONE probe for "the TUI exited" (`app-quit-clear-layer`). */
  let gone = false;
  const controllers: SessionController[] = [];
  const make = (): SessionController => ({
    ...inertSession(),
    sessionId: `s${controllers.length}`,
    async *send(prompt, signal) {
      log.sends.push(prompt);
      yield { type: "text", delta: `reply to ${prompt}` };
      if (opts.hold === true) {
        await new Promise<void>((resolve) => {
          finishTurn = resolve;
          signal?.addEventListener("abort", () => resolve());
        });
        finishTurn = null;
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
    clear() {
      return Promise.resolve({ before: 4, after: 2 });
    },
  });
  const first = make();
  const second = make();
  controllers.push(first, second);
  const hop = fakeHop();
  let current = opts.place ?? LOCAL;
  const listeners = new Set<(v: HopTargetView) => void>();
  const target = {
    current: () => current,
    onTarget(l: (v: HopTargetView) => void) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
  const marked = (): void => {
    log.marked += 1;
  };
  const left = (): void => {
    log.left += 1;
  };
  const detach: DetachFeed | undefined =
    opts.detach === undefined || opts.detach.mode === "hop"
      ? { mode: "hop", onDetached: marked }
      : opts.detach.mode === "leave"
        ? { mode: "leave", leave: left, keepsTurn: opts.detach.keepsTurn }
        : opts.detach;
  const app = render(
    <App
      createSession={() => first}
      model="m"
      cwd="/tmp/work"
      hop={hop.feed}
      detach={detach}
      targetFeed={target}
      notices={{
        onNotice: () => () => {
          gone = true;
        },
      }}
      columns={80}
    />,
  );
  return {
    app,
    log,
    hop,
    second,
    detach,
    exited: () => gone,
    announce: (next: HopTargetView) => {
      current = next;
      for (const l of [...listeners]) {
        l(next);
      }
    },
    raise: (a: SessionActivity) => listener?.(a),
    /** End the held turn from the fake model's own side (not by an abort). */
    endTurn: () => finishTurn?.(),
  };
}

const frame = (app: { lastFrame(): string | undefined }) => strip(app.lastFrame());

describe("T5 `/detach` rides the hop's machine and EXITS when it lands", () => {
  test("idle `/detach` starts the detach spec; on `moved` the App exits, no wake", async () => {
    // Mutations: (a) `DETACH_SPEC` without `detach:true` → the spec row is red;
    // (b) `after("moved", …)` instead of the exit → the TUI stays up and a wake
    // prompt (`log.sends`) is sent to the daemon instead.
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "/detach", 40);
    expect(r.hop.specs).toEqual([{ target: "daemon", keep: true, detach: true }]);
    // The echo is the typed line, as every command's is: nothing else said yet.
    expect(frame(r.app)).toContain("❯ /detach");
    r.hop.settle({ moved: r.second, view: DAEMON });
    r.announce(DAEMON);
    await delay(90);
    expect(r.exited()).toBe(true);
    expect(r.log.marked).toBe(1); // the CLI's exit-line marker
    expect(r.log.sends).toEqual([]); // never a wake turn on the daemon
    r.app.unmount();
  });

  test("mid-turn `/detach` is QUEUED with its own words, then exits after the turn settles", async () => {
    // Mutation: `queue` detected but never started from the idle effect → the
    // notice appears and the hop never runs.
    const r = rig({ hold: true });
    await delay(40);
    r.app.stdin.write("hang");
    await delay(20);
    r.app.stdin.write("\r");
    await delay(80);
    expect(frame(r.app)).toContain("Working…");
    await type(r.app.stdin, "/detach", 40);
    expect(frame(r.app)).toContain("Detaching after this turn");
    expect(r.hop.specs).toEqual([]); // nothing started mid-turn
    r.endTurn();
    await delay(120);
    expect(r.hop.specs).toEqual([{ target: "daemon", keep: true, detach: true }]);
    r.hop.settle({ moved: r.second, view: DAEMON });
    await delay(90);
    expect(r.exited()).toBe(true);
    r.app.unmount();
  });

  test("`/detach cancel` drops a queued detach and says so", async () => {
    // Mutation: the cancel arm falling through to `leave` → the TUI exits
    // instead of staying on the session the person just un-asked to leave.
    const r = rig({ hold: true });
    await delay(40);
    r.app.stdin.write("hang");
    await delay(20);
    r.app.stdin.write("\r");
    await delay(80);
    await type(r.app.stdin, "/detach", 40);
    expect(r.hop.specs).toEqual([]);
    await type(r.app.stdin, "/detach cancel", 60);
    expect(frame(r.app)).toContain("Detach cancelled");
    r.endTurn();
    await delay(120);
    expect(r.hop.specs).toEqual([]); // never started
    expect(r.exited()).toBe(false);
    r.app.unmount();
  });

  test("a FAILED hop is one notice and the TUI stays where it was", async () => {
    // Mutation: exiting on `failed` too → a refused daemon start closes the TUI
    // and the session is stuck nowhere.
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "/detach", 40);
    r.hop.settle({ failed: "not moved: the daemon did not start" });
    await delay(90);
    expect(r.exited()).toBe(false);
    expect(r.log.marked).toBe(0);
    expect(frame(r.app)).toContain("the daemon did not start");
    r.app.unmount();
  });
});

describe("T5/D4 the other places' rows", () => {
  test("a `refuse` host (`run --rm`) says the CLI's line and starts nothing", async () => {
    // Mutation: ignoring the mode's text → the `--rm` explanation (which knows
    // the run) is replaced by a generic one.
    const r = rig({ detach: { mode: "refuse", text: "started with --rm: /quit ends it" } });
    await delay(40);
    await type(r.app.stdin, "/detach", 60);
    expect(frame(r.app)).toContain("started with --rm: /quit ends it");
    expect(r.hop.specs).toEqual([]);
    expect(r.exited()).toBe(false);
    r.app.unmount();
  });

  test("a `leave` host (`connect`, a pod without `--rm`) marks and exits at once", async () => {
    // Mutation: leaving through the hop → `connect` hops to the daemon it is
    // already talking to, and the pod's TUI never reports its detach.
    const r = rig({ detach: { mode: "leave", leave: () => {}, keepsTurn: true }, place: DAEMON });
    await delay(40);
    await type(r.app.stdin, "/detach", 80);
    expect(r.log.left).toBe(1);
    expect(r.hop.specs).toEqual([]);
    expect(r.exited()).toBe(true);
    r.app.unmount();
  });

  test("mid-turn on a host that cannot keep the turn (`keepsTurn:false`) `/detach` REFUSES", async () => {
    // A pod's daemon gets the model through this window (`--model-proxy`): its
    // last client leaving cancels the hosted turn (`hosted.cancel()`), so leaving
    // here would CUT the turn — the one thing D1 promises never to do.
    // Mutations: (a) `keepsTurn` ignored → the App exits and the turn with it
    // (`exited`/`left` red); (b) refusing IDLE too → the last assertion (a second
    // `/detach` after the turn lands does leave) goes red.
    const r = rig({ hold: true, detach: { mode: "leave", leave: () => {}, keepsTurn: false } });
    await delay(40);
    r.app.stdin.write("hang");
    await delay(20);
    r.app.stdin.write("\r");
    await delay(80);
    expect(frame(r.app)).toContain("Working…");
    await type(r.app.stdin, "/detach", 60);
    expect(frame(r.app)).toContain("the model runs through this window");
    expect(r.log.left).toBe(0); // no release: the turn is still ours
    expect(r.exited()).toBe(false);
    r.endTurn();
    await delay(120);
    await type(r.app.stdin, "/detach", 80);
    expect(r.log.left).toBe(1);
    expect(r.exited()).toBe(true);
    r.app.unmount();
  });

  test("the daemon place in `hop` mode just leaves: the session is already there", async () => {
    // Mutation: `{kind:"hop"}` for the daemon place → a hop to where it is.
    const r = rig({ place: DAEMON });
    await delay(40);
    await type(r.app.stdin, "/detach", 80);
    expect(r.hop.specs).toEqual([]);
    expect(r.log.marked).toBe(1);
    expect(r.exited()).toBe(true);
    r.app.unmount();
  });

  test("a bad word is the usage line, and nothing moves", async () => {
    // Mutation: accepting `/detach now` → an accepted-and-ignored command.
    const r = rig();
    // A fixed sleep is not a sync point under the gate's CPU contention
    // (AGENTS §9): poll the frame the assertion reads — first the idle
    // composer (mounted), then the usage line.
    await until(() => frame(r.app).includes("Type a task or /command"), 3_000);
    // A keystroke settle (what `type` itself does): writing before Ink's
    // `useInput` has subscribed would drop the line, and the frame cannot say
    // when that effect ran. The poll above replaces the old blind `delay(40)`
    // for the PAINT, which is what the runner's frame assertions race on.
    await delay(20);
    await type(r.app.stdin, "/detach now", 0);
    await until(() => frame(r.app).includes("Usage: /detach · /detach cancel"), 3_000);
    expect(r.hop.specs).toEqual([]);
    expect(r.exited()).toBe(false);
    // (one row per place is `detach-command.test.ts`'s; this is the wiring)
    // Read the rows while the app is MOUNTED: after `unmount()` the last frame
    // is not guaranteed to still hold them (that is what was red on the
    // runner, docs/fix/ci-test-green.md).
    expect(rows(r.app.lastFrame()).length).toBeGreaterThan(0);
    r.app.unmount();
  });
});
