/**
 * docs/feat/remote-access-ra5.md — the App-level half: `/remote-control` riding
 * the hop's machine, the owner's `○` outcome lines, the `⇄ daemon` badge, and the
 * `❯ /cmd` echo. Everything effectful is a fake `HopFeed`/`TargetFeed` (the same
 * shape `session-hop.test.tsx` uses), so no runtime is ever built.
 */
import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import {
  App,
  type HopFeed,
  type HopRun,
  type HopTargetView,
  type PairFeed,
  type SessionController,
} from "../src/App.tsx";
import type { SessionActivity } from "../src/turn-feed.ts";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const strip = (s: string | undefined) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  (s ?? "").replace(/\x1b\[[0-9;]*m/g, "");

/** The frame's rows, without the trailing blank ones Ink pads to the height. */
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

/** A `HopFeed` driven by hand: `start` records, and the test resolves `done`. */
function fakeHop(opts: { pairedPhones?: () => number | null } = {}) {
  const started: string[] = [];
  let cancelled = 0;
  const status: Array<(line: string | null) => void> = [];
  let settle: ((outcome: Awaited<HopRun["done"]>) => void) | null = null;
  const feed: HopFeed = {
    label: (spec) => (spec.target === "local" ? "local" : "daemon"),
    start(spec) {
      started.push(spec.target);
      const done = new Promise<Awaited<HopRun["done"]>>((resolve) => {
        settle = resolve;
      });
      return {
        onStatus(listener) {
          status.push(listener);
          return () => {
            const at = status.indexOf(listener);
            if (at >= 0) {
              status.splice(at, 1);
            }
          };
        },
        done,
      };
    },
    cancel() {
      cancelled += 1;
    },
    ...(opts.pairedPhones === undefined ? {} : { pairedPhones: opts.pairedPhones }),
  };
  return {
    feed,
    started,
    cancelled: () => cancelled,
    phase: (line: string | null) => {
      for (const listener of [...status]) {
        listener(line);
      }
    },
    settle: (outcome: Awaited<HopRun["done"]>) => settle?.(outcome),
  };
}

function feedOf(view: HopTargetView) {
  let current = view;
  const listeners = new Set<(v: HopTargetView) => void>();
  return {
    feed: {
      current: () => current,
      onTarget(listener: (v: HopTargetView) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    announce(next: HopTargetView) {
      current = next;
      for (const listener of [...listeners]) {
        listener(next);
      }
    },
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
    pairedPhones?: () => number | null;
    place?: HopTargetView;
    /** The turn never ends by itself: the test aborts it (`esc`). */
    hold?: boolean;
    /** `/pair`'s feed (remote-access-pair S1): absent where the TUI is not the host. */
    pair?: PairFeed;
    /** `tentacle --remote-control` / `--pair` (remote-access-pair OD5/OD6). */
    initialCommands?: readonly string[];
  } = {},
) {
  const log = { sends: [] as string[], clears: 0 };
  let listener: ((a: SessionActivity) => void) | null = null;
  const controllers: SessionController[] = [];
  const make = (): SessionController => ({
    ...inertSession(),
    sessionId: `s${controllers.length}`,
    async *send(prompt, signal) {
      log.sends.push(prompt);
      yield { type: "text", delta: `reply to ${prompt}` };
      if (opts.hold === true) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => resolve());
        });
        yield { type: "turn_end", reason: "cancelled" };
        return;
      }
      yield { type: "turn_end", reason: "end_turn" };
    },
    watch(l) {
      listener = l;
      return () => {
        listener = null;
      };
    },
    clear() {
      log.clears += 1;
      return Promise.resolve({ before: 4, after: 2 });
    },
  });
  const first = make();
  const second = make();
  controllers.push(first, second);
  const hop = fakeHop(opts);
  const target = feedOf(opts.place ?? LOCAL);
  const app = render(
    <App
      createSession={() => first}
      model="m"
      cwd="/tmp/work"
      hop={hop.feed}
      targetFeed={target.feed}
      {...(opts.pair === undefined ? {} : { pair: opts.pair })}
      {...(opts.initialCommands === undefined ? {} : { initialCommands: opts.initialCommands })}
      columns={80}
    />,
  );
  return {
    app,
    log,
    hop,
    target,
    second,
    raise: (a: SessionActivity) => listener?.(a),
  };
}

/** The status row's badge, as painted (`⇄ daemon · …`). */
const statusRow = (frame: string | undefined): string =>
  rows(frame).find((row) => row.includes("ctx")) ?? "";

describe("RA5b `/pair` next to a hop (remote-access-pair OD4)", () => {
  test("while a hop is in flight `/pair` waits: one line, and no window is opened", async () => {
    // Mutation: `hopBusy: () => false` → the window opens and the offline window
    // would take the lock `ensureDaemon` needs (P5).
    let windows = 0;
    const pair: PairFeed = {
      start() {
        windows += 1;
        return { cancel: () => {}, done: new Promise<number>(() => {}) };
      },
    };
    const r = rig({ pair });
    await delay(40);
    await type(r.app.stdin, "/remote-control", 40); // started, never settled
    await type(r.app.stdin, "/pair", 60);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("/pair waits for the move to finish");
    expect(windows).toBe(0);
    r.app.unmount();
  });
});

describe("startup commands (remote-access-pair OD5/OD6: `--remote-control --pair`)", () => {
  function countingPair() {
    let windows = 0;
    const pair: PairFeed = {
      start() {
        windows += 1;
        return { cancel: () => {}, done: new Promise<number>(() => {}) };
      },
    };
    return { pair, windows: () => windows };
  }

  test("`/remote-control` at mount = a typed one (one hop, its echo); `/pair` only after it settles", async () => {
    // Mutation: dispatch the whole queue at once (ignore `hopBusy`) → the
    // window opens while the hop runs (`windows` is 1 before the settle).
    const p = countingPair();
    const r = rig({
      pairedPhones: () => 0,
      pair: p.pair,
      initialCommands: ["/remote-control", "/pair"],
    });
    await delay(60);
    expect(r.hop.started).toEqual(["daemon"]);
    expect(strip(r.app.lastFrame())).toContain("❯ /remote-control");
    expect(p.windows()).toBe(0);
    r.hop.settle({ moved: r.second, view: DAEMON });
    r.target.announce(DAEMON);
    await delay(90);
    expect(p.windows()).toBe(1);
    expect(r.hop.started).toEqual(["daemon"]);
    r.app.unmount();
  });

  test("a `/remote-control` that starts no hop does not stall `/pair`", async () => {
    // A refused `/remote-control` (a bad word) is a notice: no hop state changes.
    // Mutation: drop the tick → the effect never re-runs and no window opens.
    const p = countingPair();
    const r = rig({ pair: p.pair, initialCommands: ["/remote-control bogus", "/pair"] });
    await delay(90);
    expect(r.hop.started).toEqual([]);
    expect(strip(r.app.lastFrame())).toContain("❯ /remote-control bogus");
    expect(p.windows()).toBe(1);
    r.app.unmount();
  });
});

describe("RA5 the App: `/remote-control` on the hop's machine", () => {
  test("a: idle `/remote-control` moves to the daemon: echo above, ring line, `⇄ daemon`", async () => {
    // Mutation: drop `echoCommand` from `dispatchCommand` → no `❯ /remote-control`
    // (the `echoAt >= 0` guard goes red); drop `badgeOf`'s daemon arm → no badge.
    const r = rig({ pairedPhones: () => 1 });
    await delay(40);
    await type(r.app.stdin, "/remote-control", 40);
    expect(r.hop.started).toEqual(["daemon"]);
    r.hop.settle({ moved: r.second, view: DAEMON });
    r.target.announce(DAEMON);
    await delay(90);

    const lines = rows(r.app.lastFrame());
    const echoAt = lines.findIndex((row) => row.includes("❯ /remote-control"));
    const lineAt = lines.findIndex((row) =>
      row.includes("○ remote control on · live on your phone"),
    );
    expect(echoAt).toBeGreaterThanOrEqual(0);
    expect(lineAt).toBeGreaterThan(echoAt);
    expect(statusRow(r.app.lastFrame())).toContain("⇄ daemon");
    r.app.unmount();
  });

  test("b (OD1): no phone yet says so, and names `/pair` (RA5b)", async () => {
    // The property is the PRESENCE now that the command exists: the hint must
    // point at the word that runs. Mutation: `(no phone yet)` without `/pair`.
    const r = rig({ pairedPhones: () => 0 });
    await delay(40);
    await type(r.app.stdin, "/remote-control", 40);
    r.hop.settle({ moved: r.second, view: DAEMON });
    r.target.announce(DAEMON);
    await delay(90);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("○ remote control on · (no phone yet: /pair)");
    r.app.unmount();
  });

  test("OD7: an unreadable registry claims neither — the bare `on` line", async () => {
    const r = rig({ pairedPhones: () => null });
    await delay(40);
    await type(r.app.stdin, "/remote-control", 40);
    r.hop.settle({ moved: r.second, view: DAEMON });
    r.target.announce(DAEMON);
    await delay(90);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("○ remote control on\n");
    expect(frame).not.toContain("live on your phone");
    expect(frame).not.toContain("no phone yet");
    r.app.unmount();
  });

  test("c: mid-turn it QUEUES; `/remote-control off` takes it back, nothing starts", async () => {
    // Mutation: let the queue branch start the hop → `started` is not empty.
    const r = rig({ hold: true, pairedPhones: () => 1 });
    await delay(40);
    await type(r.app.stdin, "a long job");
    await type(r.app.stdin, "/remote-control", 40);
    expect(r.hop.started).toEqual([]);
    expect(strip(r.app.lastFrame()).replace(/\s+/g, " ")).toContain(
      "○ remote control queued · runs when this turn ends (/remote-control off to cancel)",
    );
    await type(r.app.stdin, "/remote-control off", 40);
    expect(strip(r.app.lastFrame())).toContain("○ remote control cancelled · nothing changed");
    expect(r.hop.started).toEqual([]);
    expect(r.hop.cancelled()).toBe(1);
    r.app.unmount();
  });

  test("c2 (OD6): `cancel` with nothing queued or running says so, in THIS command's words", async () => {
    // Mutation: pass `hopStep`'s `/move` wording through → "no move is running".
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "/remote-control cancel", 40);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("nothing to cancel");
    expect(frame).not.toContain("no move is running");
    r.app.unmount();
  });

  test("d: from the daemon, `/remote-control off` comes back and the badge goes", async () => {
    // Mutation: `remoteSide` ignoring `remoteOff` → `Moved to local — …` and no
    // ring line (the assertion on the exact wording fails).
    const r = rig({ place: DAEMON });
    await delay(40);
    expect(statusRow(r.app.lastFrame())).toContain("⇄ daemon");
    await type(r.app.stdin, "/remote-control off", 40);
    expect(r.hop.started).toEqual(["local"]);
    r.hop.settle({ moved: r.second, view: LOCAL });
    r.target.announce(LOCAL);
    await delay(90);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("○ remote control off · local again");
    expect(frame).not.toContain("Moved to local");
    expect(statusRow(r.app.lastFrame())).not.toContain("⇄ daemon");
    r.app.unmount();
  });

  test("g (regression): a plain `/move local` keeps `Moved to …` and gets its echo", async () => {
    const r = rig({ place: DAEMON });
    await delay(40);
    await type(r.app.stdin, "/move local", 40);
    expect(r.hop.started).toEqual(["local"]);
    r.hop.settle({ moved: r.second, view: LOCAL, note: "the old session did not close" });
    r.target.announce(LOCAL);
    await delay(90);
    const frame = strip(r.app.lastFrame());
    expect(frame).toContain("❯ /move local");
    expect(frame).toContain("Moved to local");
    expect(frame).toContain("the old session did not close");
    expect(frame).not.toContain("remote control");
    r.app.unmount();
  });

  test("moved with a note: the ring line carries it, appended", async () => {
    const r = rig({ place: DAEMON, pairedPhones: () => 1 });
    await delay(40);
    await type(r.app.stdin, "/remote-control off", 40);
    r.hop.settle({ moved: r.second, view: LOCAL, note: "the old session did not close" });
    r.target.announce(LOCAL);
    await delay(90);
    expect(strip(r.app.lastFrame())).toContain(
      "○ remote control off · local again — the old session did not close",
    );
    r.app.unmount();
  });
});

describe("RA5 the App: `❯ /cmd` for EVERY command", () => {
  test("e: a built-in, an unknown word and a refused command each echo before their outcome", async () => {
    // Mutation: echo only built-ins → the unknown row loses its `❯`.
    const r = rig({ hold: true });
    await delay(40);
    // A built-in whose outcome is SHORT: `/help`'s own list is taller than the
    // 24-row frame, so the viewport scrolls its echo off the top (only the tail
    // is on screen) and it cannot be asserted here.
    await type(r.app.stdin, "/artifacts", 40);
    const builtin = rows(r.app.lastFrame());
    const builtinEcho = builtin.findIndex((row) => row.includes("❯ /artifacts"));
    expect(builtinEcho).toBeGreaterThanOrEqual(0);
    // The built-in's own outcome follows the echo, below it.
    expect(
      builtin.findIndex((row) => row.includes("Listing artifacts isn't available")),
    ).toBeGreaterThan(builtinEcho);

    await type(r.app.stdin, "/nope", 40);
    let lines = rows(r.app.lastFrame());
    const unknownEcho = lines.findIndex((row) => row.includes("❯ /nope"));
    expect(unknownEcho).toBeGreaterThanOrEqual(0);
    expect(lines.findIndex((row) => row.includes("Unknown command /nope"))).toBeGreaterThan(
      unknownEcho,
    );

    await type(r.app.stdin, "a long job");
    await type(r.app.stdin, "/retry", 40);
    lines = rows(r.app.lastFrame());
    const retryEcho = lines.findIndex((row) => row.includes("❯ /retry"));
    expect(retryEcho).toBeGreaterThanOrEqual(0);
    expect(
      lines.findIndex((row) => row.includes("Can't run /retry while a turn is running")),
    ).toBeGreaterThan(retryEcho);
    r.app.unmount();
  });

  test("f (OD4): an own `/clear` shows `❯ /clear` ONCE, after the cleared history", async () => {
    // Mutation: drop the re-append in `useSessionLink` → the echo is wiped by the
    // replace and the frame shows none.
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "hello");
    expect(strip(r.app.lastFrame())).toContain("❯ hello");
    await type(r.app.stdin, "/clear", 40);
    expect(r.log.clears).toBe(1);
    r.raise({
      kind: "history",
      messages: [{ role: "user", content: "kept after the clear" }],
      reason: "clear",
    });
    await delay(90);
    const lines = rows(r.app.lastFrame());
    const echoes = lines.filter((row) => row.includes("❯ /clear"));
    expect(echoes).toHaveLength(1);
    expect(lines.findIndex((row) => row.includes("❯ /clear"))).toBeGreaterThan(
      lines.findIndex((row) => row.includes("kept after the clear")),
    );
    expect(strip(r.app.lastFrame())).not.toContain("❯ hello");
    r.app.unmount();
  });

  test("h: the echo is never sent to the session — no controller call carries it", async () => {
    // Rendering-only state stays out of the log (AGENTS §7). Mutation: echo
    // through `send`/`enqueue` → the recorded prompt list contains `/help`.
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "/help", 40);
    await type(r.app.stdin, "real prompt");
    expect(r.log.sends).toEqual(["real prompt"]);
    expect(r.log.sends.some((send) => send.includes("/help"))).toBe(false);
    r.app.unmount();
  });

  test("`/retry` after an echo retries the last REAL prompt, not the echo", async () => {
    // OD2's first reason: the echo must not become `lastUserText`.
    const r = rig();
    await delay(40);
    await type(r.app.stdin, "the real prompt");
    await type(r.app.stdin, "/help", 40);
    await type(r.app.stdin, "/retry", 60);
    expect(r.log.sends).toEqual(["the real prompt", "the real prompt"]);
    r.app.unmount();
  });
});
