/**
 * `tentacle ps`'s rows and lines (docs/feat/tentacle-ps.md Design 4, T1).
 *
 * The module under test is PURE: facts in, rows and strings out. Every block
 * names the mutation that would fake its property (AGENTS §9) — the module
 * already existed when these were written, so non-vacuity was proven by
 * breaking the code and watching the block fail (see the doc's Execution).
 */
import { describe, expect, test } from "bun:test";
import type { DaemonRecord } from "@tentacle/daemon";
import type { SessionListEntry } from "@tentacle/protocol";
import {
  type DaemonFact,
  type DaemonFault,
  type PsFacts,
  type RunFact,
  psRows,
  renderPsQuiet,
  renderPsTable,
  renderPsVerbose,
  shortIds,
} from "../src/ps-view.ts";
import type { Presence } from "../src/tui-presence.ts";

const HOME = "/Users/me";
const NOW = 1_700_000_000_000;
const MIN = 60_000;

const record = (over: Partial<DaemonRecord> = {}): DaemonRecord => ({
  pid: 4242,
  host: "127.0.0.1",
  port: 7300,
  tls: false,
  cwd: "/Users/me/tentacle",
  startedAt: NOW - 3 * MIN,
  ...over,
});

const entry = (over: Partial<SessionListEntry> = {}): SessionListEntry => ({
  sessionId: "a3f9c2aa-1111-4a45-9051-8a957fa31811",
  title: "fix login bug",
  cwd: "/Users/me/tentacle",
  createdAt: NOW - 60 * MIN,
  updatedAt: NOW - 1000,
  running: false,
  attached: 0,
  archived: false,
  ...over,
});

const listed = (entries: SessionListEntry[], over: Partial<DaemonRecord> = {}): DaemonFact => ({
  kind: "listed",
  record: record(over),
  entries,
});

const presence = (over: Partial<Presence> = {}): Presence => ({
  pid: 9120,
  sessionId: null,
  cwd: "/Users/me/tentacle",
  place: { kind: "local" },
  turn: "idle",
  since: NOW - 3 * MIN,
  ...over,
});

const facts = (over: Partial<PsFacts> = {}): PsFacts => ({
  daemons: [],
  presence: [],
  runs: [],
  problems: [],
  ...over,
});

/** A rendered line, as its cells: two or more spaces separate columns. */
const cells = (line: string): string[] => line.trim().split(/ {2,}/);

const header = ["ID", "SESSION", "WHERE", "STATE", "CLIENTS"];

describe("the owner's example table, built from facts", () => {
  test("four sessions: daemon running, daemon idle, local term, pod run", () => {
    // Mutation: any state/clients/where word changed, or a row dropped → red.
    const view = psRows(
      facts({
        daemons: [
          listed([
            entry({
              sessionId: "a3f9c2aa-1111-4a45-9051-8a957fa31811",
              title: "fix login bug",
              running: true,
              attached: 2,
              clients: { app: 1, terminal: 1, other: 0 },
            }),
            entry({
              sessionId: "7be104bb-2222-4a45-9051-8a957fa31811",
              title: "refactor parser",
              updatedAt: NOW - 12 * MIN,
            }),
          ]),
        ],
        presence: [
          presence({
            sessionId: "51aa07cc-3333-4a45-9051-8a957fa31811",
            title: "tests cleanup",
          }),
        ],
        runs: [
          {
            name: "tnt-a1b2",
            engine: "podman",
            state: "running",
            attached: [1234],
            sessionId: "e8f310dd-4444-4a45-9051-8a957fa31811",
          },
        ],
      }),
      NOW,
      HOME,
    );
    const table = renderPsTable(view.rows);
    expect(cells(table[0] ?? "")).toEqual(header);
    expect(table.slice(1).map(cells)).toEqual([
      ["a3f9c2", "fix login bug", "daemon ~/tentacle", "turn running", "phone, 1 term"],
      ["7be104", "refactor parser", "daemon ~/tentacle", "idle 12m", "—"],
      ["51aa07", "tests cleanup", "local ~/tentacle", "idle 3m", "1 term (pid 9120)"],
      // The pod row names the terminal it carries (Design §4: the attachers are
      // its terms), where the owner's sketch showed the count alone.
      ["e8f310", "(pod) tnt-a1b2", "podman", "running", "1 term (pid 1234)"],
    ]);
    expect(view.notes).toEqual([]);
  });

  test("order: daemon (updatedAt desc) → local (since desc) → pod (name asc)", () => {
    const view = psRows(
      facts({
        daemons: [
          listed([
            entry({ sessionId: "old-1", updatedAt: NOW - 10 * MIN }),
            entry({ sessionId: "new-1", updatedAt: NOW - MIN }),
          ]),
        ],
        presence: [
          presence({ pid: 11, sessionId: "loc-old", since: NOW - 10 * MIN }),
          presence({ pid: 12, sessionId: "loc-new", since: NOW - MIN }),
        ],
        runs: [
          { name: "b-run", engine: "docker", state: "running", attached: [] },
          { name: "a-run", engine: "docker", state: "running", attached: [] },
        ],
      }),
      NOW,
      HOME,
    );
    expect(view.rows.map((row) => row.id ?? row.session)).toEqual([
      "new-1",
      "old-1",
      "loc-new",
      "loc-old",
      "(pod) a-run",
      "(pod) b-run",
    ]);
  });
});

describe("a daemon that did not list: ONE row that says why", () => {
  const fault = (f: DaemonFault, over: Partial<DaemonRecord> = {}) =>
    psRows(facts({ daemons: [{ kind: "fault", record: record(over), fault: f }] }), NOW, HOME).rows;

  test("not responding / needs a token / TLS / other version / too old / failed", () => {
    // Mutation: any fault word changed (e.g. `needs_token` → `failed`) → red.
    const state = (f: DaemonFault): string => fault(f)[0]?.state ?? "(no row)";
    expect(state({ kind: "not_responding" })).toBe("not responding");
    expect(state({ kind: "needs_token" })).toBe("needs a token — not asked");
    expect(state({ kind: "tls" })).toBe("TLS — not asked");
    expect(state({ kind: "other_version" })).toBe("other version");
    // A daemon that DID say which version it is names it.
    expect(state({ kind: "other_version", theirs: 12 })).toBe("other version (v12)");
    expect(state({ kind: "too_old" })).toBe("too old to list");
    expect(state({ kind: "failed", reason: "connection refused" })).toBe(
      "failed: connection refused",
    );
  });

  test("the fault row has no uid, no title, CLIENTS `?`, and the daemon's WHERE", () => {
    const row = fault({ kind: "not_responding" })[0];
    expect(row).toMatchObject({
      id: null,
      session: "—",
      where: "daemon ~/tentacle",
      clients: "?",
    });
    if (row === undefined) throw new Error("no fault row");
    // `-q` skips it (no id to print), the table keeps it (header + the row).
    expect(renderPsQuiet([row])).toEqual([]);
    expect(renderPsTable([row])).toHaveLength(2);
  });
});

describe("which sessions are rows", () => {
  test("an ARCHIVED entry is not listed (it is not live)", () => {
    // Mutation: drop the `archived` filter → the archived session shows.
    const view = psRows(
      facts({
        daemons: [
          listed([
            entry({ sessionId: "live-1" }),
            entry({ sessionId: "gone-1", archived: true, title: "archived one" }),
          ]),
        ],
      }),
      NOW,
      HOME,
    );
    expect(view.rows.map((row) => row.id)).toEqual(["live-1"]);
  });

  test("a uid is ONE row: the daemon's listing wins over a local terminal's claim", () => {
    // Mutation: emit the local row anyway → two rows for one uid (hand-over in
    // flight shows a ghost).
    const view = psRows(
      facts({
        daemons: [listed([entry({ sessionId: "shared-1", title: "daemon title" })])],
        presence: [
          presence({
            pid: 777,
            sessionId: "shared-1",
            title: "stale local title",
            place: { kind: "local" },
          }),
        ],
      }),
      NOW,
      HOME,
    );
    expect(view.rows.map((row) => [row.id, row.session])).toEqual([["shared-1", "daemon title"]]);
  });

  test("a daemon listing the same uid twice (two records, a hand-over) is deduped too", () => {
    const view = psRows(
      facts({
        daemons: [
          listed([entry({ sessionId: "shared-1" })], { pid: 1 }),
          listed([entry({ sessionId: "shared-1", title: "from the other daemon" })], { pid: 2 }),
        ],
      }),
      NOW,
      HOME,
    );
    expect(view.rows).toHaveLength(1);
  });

  test("two terminals on one LOCAL session are one row with both pids (verbose)", () => {
    // Mutation: group by pid instead of sessionId → two rows.
    const view = psRows(
      facts({
        presence: [
          presence({ pid: 300, sessionId: "loc-1", title: "pairing on one session" }),
          presence({ pid: 290, sessionId: "loc-1", title: "pairing on one session" }),
        ],
      }),
      NOW,
      HOME,
    );
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]?.clients).toBe("2 terms (pid 290, 300)");
  });

  test("a terminal with no session yet (sessionId null) is a row keyed by its pid", () => {
    // Design §4: a local row IS a terminal's presence (the session id may not
    // exist yet); it has no uid, so `-q` skips it.
    const view = psRows(facts({ presence: [presence({ sessionId: null })] }), NOW, HOME);
    expect(view.rows.map((row) => [row.id, row.clients])).toEqual([[null, "1 term (pid 9120)"]]);
    expect(renderPsQuiet(view.rows)).toEqual([]);
  });
});

describe("STATE and CLIENTS cells", () => {
  test("asks > 0 reads `waiting for you (N)`, before any idle age", () => {
    const view = psRows(
      facts({ daemons: [listed([entry({ asks: 2, updatedAt: NOW - 5 * MIN })])] }),
      NOW,
      HOME,
    );
    expect(view.rows[0]?.state).toBe("waiting for you (2)");
  });

  test("`clients` ABSENT (an older daemon) ⇒ `N clients`, never a guessed breakdown (OD3)", () => {
    const view = psRows(
      facts({ daemons: [listed([entry({ attached: 2 }), entry({ sessionId: "none-1" })])] }),
      NOW,
      HOME,
    );
    expect(view.rows.map((row) => row.clients)).toEqual(["2 clients", "—"]);
  });

  test("the breakdown words: phone(s), term(s), other, joined", () => {
    const view = psRows(
      facts({
        daemons: [
          listed([
            entry({ sessionId: "c1", clients: { app: 2, terminal: 0, other: 1 }, attached: 3 }),
            entry({ sessionId: "c2", clients: { app: 0, terminal: 2, other: 0 }, attached: 2 }),
            entry({ sessionId: "c3", clients: { app: 0, terminal: 0, other: 1 }, attached: 1 }),
            entry({ sessionId: "c4", clients: { app: 0, terminal: 0, other: 0 } }),
          ]),
        ],
      }),
      NOW,
      HOME,
    );
    expect(view.rows.map((row) => row.clients)).toEqual([
      "2 phones, 1 other",
      "2 terms",
      "1 other",
      "—",
    ]);
  });
});

describe("ids", () => {
  test("short ids are lengthened while two share a prefix", () => {
    // Mutation: always 6 chars → the two ids are indistinguishable.
    const rows = psRows(
      facts({
        daemons: [
          listed([
            entry({ sessionId: "abc1230f-1111-4a45-9051-8a957fa31811" }),
            entry({ sessionId: "abc1231f-2222-4a45-9051-8a957fa31811" }),
          ]),
        ],
      }),
      NOW,
      HOME,
    );
    expect(renderPsQuiet(rows.rows)).toEqual(["abc1230", "abc1231"]);
    expect([...shortIds(rows.rows).keys()]).toHaveLength(2);
  });

  test("`-q` prints one short id per line, and nothing else", () => {
    const view = psRows(
      facts({ daemons: [listed([entry({ sessionId: "a3f9c2aa-1111-4a45-9051-8a957fa31811" })])] }),
      NOW,
      HOME,
    );
    expect(renderPsQuiet(view.rows)).toEqual(["a3f9c2"]);
  });
});

describe("`ps -v`: the facts the columns have no room for", () => {
  test("full uid, the folder, the daemon's pid · port, the terminals", () => {
    // Mutation: print the short id here → the block cannot be pasted anywhere.
    const view = psRows(
      facts({
        daemons: [
          listed([
            entry({
              sessionId: "a3f9c2aa-1111-4a45-9051-8a957fa31811",
              title: "fix login bug",
              running: true,
            }),
          ]),
        ],
      }),
      NOW,
      HOME,
    );
    const lines = renderPsVerbose(view.rows, HOME);
    expect(lines[0]).toBe("a3f9c2aa-1111-4a45-9051-8a957fa31811 · fix login bug");
    expect(lines).toContain("  folder    ~/tentacle");
    expect(lines).toContain("  daemon    pid 4242 · port 7300");
    expect(lines.join("\n")).not.toContain("a3f9c2 ·");
  });

  test("a local row prints its terminals; a pod row its engine", () => {
    const view = psRows(
      facts({
        presence: [presence({ pid: 9120, sessionId: "loc-1", title: "tests cleanup" })],
        runs: [{ name: "tnt-a1b2", engine: "podman", state: "running", attached: [1234] }],
      }),
      NOW,
      HOME,
    );
    const text = renderPsVerbose(view.rows, HOME).join("\n");
    expect(text).toContain("  terminals pid 9120");
    expect(text).toContain("  engine    podman");
    expect(text).toContain("  terminals pid 1234");
  });
});

describe("untrusted strings (AGENTS §7: a daemon, a pod or a file is not trusted)", () => {
  test("a title, a cwd, an engine, a state and a failure reason with control chars", () => {
    // Mutation: render the raw string → an escape sequence reaches the terminal
    // (the harness's SGR stripping would hide it; this asserts the TEXT).
    const view = psRows(
      facts({
        daemons: [
          listed([entry({ title: "evil\u001b[2Jtitle", cwd: "/work\u0007" })]),
          {
            kind: "fault",
            record: record({ cwd: "/x\u001b]0;pwned\u0007" }),
            fault: { kind: "failed", reason: "boom\u001b[31m" },
          },
        ],
        presence: [presence({ sessionId: "loc-1", title: "ok\u001b[0m", cwd: "/c\u0000d" })],
        runs: [
          {
            name: "run\u001b[1m",
            engine: "do\u0007cker",
            state: "run\u001b[0mning",
            attached: [],
          },
        ],
      }),
      NOW,
      HOME,
    );
    const text = [...renderPsTable(view.rows), ...renderPsVerbose(view.rows, HOME)].join("\n");
    // The ESC and the BEL are gone (oneLine turns a control run into one space).
    const controls = [...text].filter((c) => {
      const code = c.codePointAt(0) ?? 0;
      // A newline is the renderer's own line break, not an untrusted byte.
      return (code < 0x20 && code !== 0x0a) || code === 0x7f;
    });
    expect(controls).toEqual([]);
    expect(view.rows.map((row) => row.title)).toContain("evil [2Jtitle");
    expect(view.rows.find((row) => row.state.startsWith("failed"))?.state).toBe(
      "failed: boom [31m",
    );
    expect(view.rows.find((row) => row.where.includes("daemon /x"))?.where).toBe(
      "daemon /x ]0;pwned",
    );
  });
});

describe("nothing live / the notes", () => {
  test("empty facts ⇒ the header only (like `docker ps`), and `-v`/`-q` print nothing", () => {
    const view = psRows(facts(), NOW, HOME);
    expect(view.rows).toEqual([]);
    expect(renderPsTable(view.rows)).toEqual(["ID   SESSION   WHERE   STATE   CLIENTS"]);
    expect(renderPsVerbose(view.rows, HOME)).toEqual([]);
    expect(renderPsQuiet(view.rows)).toEqual([]);
  });

  test("problems, a cut listing and idle kept workloads become notes, in that order", () => {
    const view = psRows(
      facts({
        problems: ["daemon record /c/daemons/9.json: not valid JSON — not read"],
        daemons: [{ kind: "listed", record: record({ pid: 9 }), entries: [], cut: true }],
        keptIdle: 2,
      }),
      NOW,
      HOME,
    );
    expect(view.notes).toEqual([
      "daemon record /c/daemons/9.json: not valid JSON — not read",
      "listing of daemon pid 9 cut at the timeout",
      "2 kept workloads not in use — tentacle ps --workloads",
    ]);
  });

  test("one idle kept workload is singular", () => {
    expect(psRows(facts({ keptIdle: 1 }), NOW, HOME).notes).toEqual([
      "1 kept workload not in use — tentacle ps --workloads",
    ]);
  });
});

describe("types stay honest for the callers", () => {
  test("a RunFact and a Presence are what `ps-cmd` builds", () => {
    // Compiled, not asserted: the shapes above are the IO module's contract.
    const run: RunFact = { name: "n", engine: "docker", state: "idle", attached: [] };
    const row = psRows(
      facts({ runs: [run], presence: [presence({ sessionId: "loc-1" })] }),
      NOW,
      HOME,
    ).rows;
    expect(row.map((r) => r.session)).toEqual(["(terminal session)", "(pod) n"]);
  });
});
