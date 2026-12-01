/**
 * `ps-sections.ts`, pure: plain `ps` — TUIS · DAEMONS · WORKLOADS, the footnotes
 * and the three layouts (docs/feat/ps-how-to-reach.md T1, T4–T6). Every test
 * names the mutation that must turn it red.
 */
import { describe, expect, test } from "bun:test";
import { pickLayout, psSections, renderDaemonsOnly, renderPsOverview } from "../src/ps-sections.ts";
import { type DaemonFact, type PsFacts, type RunFact, psRows } from "../src/ps-view.ts";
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

const DAY = 24 * 60 * MIN;

const keptRow = (name: string, over: object): never =>
  ({
    entry: {
      name,
      engine: "docker",
      mount: `/Users/me/${name}`,
      created: new Date(NOW - 2 * DAY).toISOString(),
      endpoint: "unix:///x.sock",
    },
    ...over,
  }) as never;

const ssaRun: RunFact = {
  name: "ssa",
  engine: "docker",
  state: "idle",
  attached: [],
  live: true,
  sessionId: "dcc0ce11-4444-4a45-9051-8a957fa31811",
};
const ssaRow = keptRow("ssa", {
  status: { kind: "state", state: "running", labels: {} },
  relay: { text: "idle", pid: 7 },
});

const overview = (f: PsFacts, rows: never[] = [], columns?: number): string[] =>
  renderPsOverview(psSections(psRows(f, NOW, HOME), NOW, HOME, { rows }), columns);

/** `ps --daemons` of these daemons, wide (piped). */
const daemonLines = (...daemons: DaemonFact[]): string[] =>
  renderDaemonsOnly(psRows(facts({ daemons }), NOW, HOME), HOME, undefined);

describe("the plain view: TUIS · DAEMONS · WORKLOADS (T1)", () => {
  test("only live things, no SESSIONS section; a served session is its daemon's sub-line", () => {
    // Mutation: bring back a `SESSIONS` section → the titles differ.
    const lines = overview(
      facts({
        daemons: [listed(three, assistant)],
        presence: [presence({ pid: 7, sessionId: "10c00000-1" })],
        runs: [ssaRun],
      }),
      [ssaRow],
    );
    expect(lines.filter((l) => /^[A-Z]+$/.test(l))).toEqual(["TUIS", "DAEMONS", "WORKLOADS"]);
    // The three served sessions sit under the daemon row, indented, ONCE each.
    expect(lines.filter((l) => /(111111|222222|333333)/.test(l))).toHaveLength(3);
    expect(lines.filter((l) => /^ {2}(111111|222222|333333) /.test(l))).toHaveLength(3);
    // The archived 4th is not live: shown nowhere.
    expect(lines.join("\n")).not.toContain("444444");
    // The live run's session is a sub-line of its workload, and only there.
    expect(lines.filter((l) => l.includes("dcc0ce"))).toEqual([lines.at(-1) ?? ""]);
    expect(lines.at(-1)).toMatch(/^ {2}dcc0ce .*tentacle attach ssa$/);
  });

  test("a run with no live relay and no terminal has no sub-line", () => {
    const lines = overview(facts({ runs: [{ ...ssaRun, live: false }] }), [
      keptRow("ssa", { status: { kind: "state", state: "exited", labels: {} } }),
    ]);
    expect(lines[0]).toBe("WORKLOADS");
    expect(lines).toHaveLength(3);
    expect(lines.join("\n")).not.toContain("dcc0ce");
  });

  test("a daemon-place and a pod-place presence each get a TUIS row", () => {
    // Mutation: `psRows` keeps only `place.kind === "local"` TUIs → both vanish.
    const lines = overview(
      facts({
        daemons: [listed([entry({ sessionId: "dd000000-1" })], assistant)],
        presence: [
          presence({ pid: 1, sessionId: "dd000000-1", place: { kind: "daemon" } }),
          presence({
            pid: 2,
            sessionId: "cc000000-1",
            place: { kind: "pod", name: "tnt-9", engine: "podman" },
          }),
        ],
        computers: [{ name: "blog", addresses: ["wss://relay.example/d/abc/e2e"] }],
        ttys: new Map([[1, "ttys001"]]),
      }),
    );
    expect(lines.slice(0, lines.indexOf("")).map(cells)).toEqual([
      ["TUIS"],
      ["ID", "WHAT", "FOLDER", "TERMINAL", "STATE", "HOW TO OPEN IT"],
      [
        "dd0000",
        "on daemon blog",
        "~/tentacle",
        "ttys001 · pid 1",
        "idle 3m",
        "tentacle connect blog --resume dd0000",
      ],
      ["cc0000", "in podman tnt-9", "—", "pid 2", "idle 3m", "tentacle attach tnt-9"],
    ]);
    // The paired NAME is on the daemon row too.
    expect(cells(lines[lines.indexOf("DAEMONS") + 2] ?? "")[1]).toBe("blog");
  });

  test("nothing live ⇒ the empty state points at how to start one", () => {
    expect(overview(facts())).toEqual([
      "No TUIs, daemons or workloads.",
      "start one: tentacle  ·  keep one running for your phone: tentacle daemon --pair",
    ]);
  });

  test("a podman engine that did not answer gets its fix in HOW (D4)", () => {
    const down = keptRow("box", { status: { kind: "unreachable", reason: "x" } });
    const podman = {
      ...(down as object),
      entry: { ...(down as { entry: object }).entry, engine: "podman" },
      status: { kind: "unreachable", reason: "Docker engine socket not found at /x.sock" },
    } as never;
    expect(overview(facts(), [podman]).at(-1)).toEndWith("unreachable   podman machine start");
    expect(overview(facts(), [down]).at(-1)).toEndWith("unreachable   —");
  });
});

describe("DAEMONS: columns, footnotes and PORT (T4, T5)", () => {
  test("the wide row: NAME, PID, PORT, PHONES, SESSIONS, HOW", () => {
    const lines = daemonLines(listed([], assistant));
    expect(lines.map(cells)).toEqual([
      ["FOLDER", "NAME", "PID", "PORT", "PHONES", "SESSIONS", "HOW TO OPEN IT"],
      ["~/assistant", "—", "41210", "4001", "yes", "0", "cd ~/assistant && tentacle --resume"],
    ]);
    expect(daemonLines()).toEqual([
      "FOLDER   NAME   PID   PORT   PHONES   SESSIONS   HOW TO OPEN IT",
    ]);
  });

  test("tls → hidden, needs_token → hidden, numbered by appearance; other faults → words", () => {
    // Mutation: number by reason (needs_token = ¹ always) → the lines swap.
    const lines = daemonLines(
      failed({ kind: "tls" }, { cwd: "/Users/me/a" }),
      failed({ kind: "needs_token" }, { cwd: "/Users/me/b" }),
      failed({ kind: "not_responding" }, { cwd: "/Users/me/c" }),
    );
    expect(lines.slice(1, 4).map((l) => cells(l)[5])).toEqual([
      "hidden ¹",
      "hidden ²",
      "not responding",
    ]);
    expect(lines.slice(4)).toEqual([
      "¹ ~/a serves TLS: ps does not dial it — open it to see its sessions",
      "² ~/b listens on the network: ps has no token for it — open it to see its sessions",
    ]);
  });

  test("two token daemons share one footnote", () => {
    const lines = daemonLines(
      failed({ kind: "needs_token" }, { cwd: "/Users/me/a" }),
      failed({ kind: "needs_token" }, { cwd: "/Users/me/b" }),
    );
    expect(lines.slice(3)).toEqual([
      "¹ 2 daemons listen on the network: ps has no token for them — open them to see their sessions",
    ]);
  });

  test("PORT is the record's own port", () => {
    // A pin (green by design): the record-side one is serve-devices.test.ts.
    expect(cells(daemonLines(listed([], { port: 54321 }))[1] ?? "")[3]).toBe("54321");
  });
});

describe("layout (T6)", () => {
  /** The repro's cases (the task doc's Context). */
  const repro = facts({
    daemons: [
      listed([entry({ sessionId: "a41f9c00-1", title: "draft post", asks: 1 })], {
        pid: 40112,
        port: 4001,
        cwd: "/Users/me/blog",
        serveId: "BLOG",
        addresses: ["wss://relay.example/d/BLOG/e2e"],
      }),
      listed([entry({ sessionId: "9b07e100-2", title: "release notes" })], {
        pid: 51230,
        port: 4002,
        cwd: "/Users/me/work",
      }),
      failed({ kind: "needs_token" }, assistant),
    ],
    presence: [presence({ pid: 95199, sessionId: "6d821d00-3", cwd: "/Users/me/trash" })],
    runs: [ssaRun],
    ttys: new Map([[95199, "ttys000"]]),
    computers: [
      { name: "blog", addresses: ["wss://relay.example/d/BLOG/e2e"] },
      { name: "assistant", addresses: ["ws://host:4001/s/abc/e2e"] },
    ],
  });
  const at = (columns?: number): string[] => overview(repro, [ssaRow], columns);
  const widest = (lines: string[]): number => Math.max(...lines.map((l) => [...l].length));

  test("piped (undefined) is wide: every column", () => {
    expect(at()).toContain(
      "ID       WHAT                    FOLDER    TERMINAL              STATE     HOW TO OPEN IT",
    );
    expect(widest(at())).toBeGreaterThan(80);
  });

  test("80 columns is compact; every line fits", () => {
    // Mutation: keep the long window words in compact → falls to blocks.
    const lines = at(80);
    expect(cells(lines[1] ?? "")).toEqual(["ID", "WHAT", "STATE", "HOW TO OPEN IT"]);
    expect(cells(lines[2] ?? "")).toEqual([
      "6d821d",
      "in terminal ttys000",
      "idle 3m",
      "from that window, or /remote-control",
    ]);
    expect(widest(lines)).toBeLessThanOrEqual(80);
  });

  test("56 columns is one block per item, each with its `→` command; every line fits", () => {
    const lines = at(56);
    expect(lines).toContain("  → tentacle connect assistant");
    expect(lines).toContain("    → tentacle connect blog --resume a41f9c");
    expect(widest(lines)).toBeLessThanOrEqual(56);
  });

  test("pickLayout falls wide → compact → blocks", () => {
    const c = { wide: ["x".repeat(100)], compact: ["x".repeat(70)], blocks: ["x".repeat(30)] };
    expect(pickLayout(undefined, c)).toBe("wide");
    expect(pickLayout(120, c)).toBe("wide");
    expect(pickLayout(80, c)).toBe("compact");
    expect(pickLayout(56, c)).toBe("blocks");
  });
});
