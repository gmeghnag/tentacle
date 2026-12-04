/**
 * `ps-table.ts`, pure: the cells and the `open:` line of the one table from plain
 * fact objects (docs/feat/ps-how-to-reach.md, owner amendment 2). Every test
 * names the mutation that must turn it red.
 */
import { describe, expect, test } from "bun:test";
import { renderDaemonsOnly, renderPsOverview } from "../src/ps-table.ts";
import { type PsFacts, type RunFact, psRows } from "../src/ps-view.ts";
import {
  HOME,
  MIN,
  NOW,
  assistant,
  cells,
  entry,
  facts,
  failed,
  listed,
  presence,
  three,
} from "./support/ps-facts.ts";

const kept = (
  name: string,
  status: object,
  over: { engine?: string; mount?: string; relay?: object } = {},
): never =>
  ({
    entry: {
      name,
      engine: over.engine ?? "docker",
      created: new Date(NOW - 60 * MIN).toISOString(),
      endpoint: "unix:///x.sock",
      ...(over.mount !== undefined ? { mount: over.mount } : {}),
    },
    status,
    ...(over.relay !== undefined ? { relay: over.relay } : {}),
  }) as never;

const up = { kind: "state", state: "running", labels: {} };

const overview = (f: PsFacts, rows: never[] = []): string[] =>
  renderPsOverview(psRows(f, NOW, HOME), NOW, HOME, { rows });

const sessionsOf = (...f: Parameters<typeof listed>): string | undefined =>
  cells(
    renderDaemonsOnly(psRows(facts({ daemons: [listed(...f)] }), NOW, HOME), NOW, HOME, false)[1] ??
      "",
  )[4];

describe("only live things", () => {
  test("a served session is counted on its daemon, never a row; an archived one is nowhere", () => {
    // Mutation: sub-lines again → more than two lines + the open line.
    // ONE verb (docs/feat/session-verbs.md D1): a daemon row opens as
    // `tentacle attach <folder>`, never `cd … && tentacle --resume`.
    const lines = overview(facts({ daemons: [listed(three, assistant)] }));
    expect(lines.map(cells)).toEqual([
      ["NAME", "ENGINE", "WHERE", "STATE", "SESSIONS"],
      ["assistant", "daemon", "~/assistant", "relay on", "3"],
      ["open: tentacle attach ~/assistant"],
    ]);
  });

  test("nothing live ⇒ the empty state points at how to start one", () => {
    expect(overview(facts())).toEqual([
      "No TUIs, daemons or workloads.",
      "start one: tentacle  ·  keep one running for your phone: tentacle daemon --pair",
    ]);
  });

  test("a local TUI alone has no `open:` line: its window is the way in", () => {
    // Mutation: give the window opener a command → a third line.
    expect(overview(facts({ presence: [presence()] }))).toHaveLength(2);
  });
});

describe("a daemon's SESSIONS: the count, then who is attached", () => {
  test("a terminal that is not one of this Mac's TUIs on it is `connect`", () => {
    // Mutation: drop `terminal > here.length` → `connect` vanishes.
    const one = entry({ clients: { app: 2, terminal: 1, other: 1 } });
    expect(sessionsOf([one])).toBe("1 · connect, phone, other");
    expect(sessionsOf([entry({ attached: 2 })])).toBe("1 · attached");
    expect(sessionsOf([entry()])).toBe("1");
  });

  test("this Mac's TUI on the daemon is its tty, not also `connect`", () => {
    // Mutation: always add `connect` for terminals → `1 · ttys001, connect`.
    const lines = overview(
      facts({
        daemons: [
          listed([entry({ sessionId: "dd000000-1", clients: { app: 0, terminal: 1, other: 0 } })]),
        ],
        presence: [presence({ pid: 5, sessionId: "dd000000-1", place: { kind: "daemon" } })],
        ttys: new Map([[5, "ttys001"]]),
      }),
    );
    expect(cells(lines[2] ?? "")[4]).toBe("1 · ttys001");
  });

  test("a cut listing is `N+`; a daemon ps cannot dial is hidden; a fault says its words", () => {
    // Mutation: a count for a fault → `0`.
    const lines = overview(
      facts({
        daemons: [
          { ...listed(three, { pid: 1 }), cut: true } as never,
          failed({ kind: "tls" }, { cwd: "/Users/me/a" }),
          failed({ kind: "needs_token" }, { cwd: "/Users/me/b" }),
          failed({ kind: "not_responding" }, { cwd: "/Users/me/c" }),
        ],
      }),
    );
    expect(lines.slice(1, 5).map((line) => cells(line)[4])).toEqual([
      "3+",
      "hidden (TLS)",
      "hidden (token)",
      "not responding",
    ]);
  });
});

const ssaRun: RunFact = {
  name: "ssa",
  engine: "docker",
  state: "idle",
  attached: [],
  live: true,
  sessionId: "dcc0ce11-4444-4a45-9051-8a957fa31811",
};

describe("workload rows", () => {
  test("a live run serves one; a dead one serves none", () => {
    // Mutation: count a run that is not live → `1` for the dead one.
    const row = kept("ssa", up, { mount: "/Users/me/api" });
    expect(cells(overview(facts({ runs: [ssaRun] }), [row])[1] ?? "")).toEqual([
      "ssa",
      "docker",
      "~/api",
      "running",
      "1",
    ]);
    const dead = overview(facts({ runs: [{ ...ssaRun, live: false }] }), [row]);
    expect(cells(dead[1] ?? "")[4]).toBe("—");
  });

  test("a kept workload with a TUI and no detached run counts its session and tty", () => {
    // Mutation: read the runs only → `—`.
    const f = facts({
      kept: [{ name: "ssa", engine: "docker" }],
      presence: [
        presence({
          pid: 5,
          sessionId: "cc000000-1",
          place: { kind: "pod", name: "ssa", engine: "docker" },
        }),
      ],
      ttys: new Map([[5, "ttys002"]]),
    });
    const lines = overview(f, [kept("ssa", up)]);
    expect(cells(lines[2] ?? "")[4]).toBe("1 · ttys002");
    // Indexed: `attach <name>` resolves it, and the line says it once.
    expect(lines.at(-1)).toBe("open: tentacle attach ssa");
  });

  test("one name on two engines: each command names its engine", () => {
    // Mutation: drop `scoped` → two identical, ambiguous `attach box`.
    const rows = [kept("box", up), kept("box", up, { engine: "podman" })];
    expect(overview(facts(), rows).at(-1)).toBe(
      "open: tentacle attach box --engine docker · tentacle attach box --engine podman",
    );
  });

  test("an unindexed pod on an engine `attach` does not know gets no command", () => {
    // Mutation: print any engine word → a command that cannot work.
    const lines = overview(
      facts({ presence: [presence({ place: { kind: "pod", name: "p", engine: "lxc" } })] }),
    );
    expect(lines).toHaveLength(2);
  });

  test("an engine that did not answer is not in `open:` (its notice says the fix)", () => {
    // Mutation: take every `howWorkload` → `open: podman machine start`.
    const down = { kind: "unreachable", reason: "Docker engine socket not found at /x.sock" };
    const lines = overview(facts(), [kept("box", down, { engine: "podman" })]);
    expect(lines.map(cells).at(-1)).toEqual(["box", "podman", "—", "unreachable", "—"]);
  });
});
