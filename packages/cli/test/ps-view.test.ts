/**
 * `ps-view.ts`, pure: the rows of the LIVE things and the scripting views
 * (docs/feat/tentacle-ps.md, ps-how-to-reach.md D7/D8). Plain `ps`'s sections
 * is in `ps-table-cells.test.ts`. Every test names the mutation that must turn it
 * red.
 */
import { describe, expect, test } from "bun:test";
import type { DaemonRecord } from "@tentacle/daemon";
import {
  type DaemonFact,
  type DaemonFault,
  type PsView,
  type RunFact,
  liveSessions,
  psRows,
  renderDaemonQuiet,
  renderDaemonVerbose,
  renderPsQuiet,
  renderPsTable,
  renderPsVerbose,
  shortIds,
} from "../src/ps-view.ts";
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
  record,
  three,
} from "./support/ps-facts.ts";

const view = (over: Parameters<typeof facts>[0] = {}): PsView => psRows(facts(over), NOW, HOME);

const HEADER_LINE = "ID   WHAT   STATE   HOW TO OPEN IT";

const run = (over: Partial<RunFact> = {}): RunFact => ({
  name: "tnt-a1b2",
  engine: "podman",
  state: "running",
  attached: [],
  live: true,
  ...over,
});

describe("`--sessions`: the flat table of every live session, built from facts", () => {
  test("four sessions: daemon running, daemon idle, local term, pod run", () => {
    // Mutation: any what/state/how word changed, or a row dropped → red.
    const v = view({
      daemons: [
        listed([
          entry({ sessionId: "a3f9c2aa-1111-4a45-9051-8a957fa31811", running: true }),
          entry({
            sessionId: "7be104bb-2222-4a45-9051-8a957fa31811",
            updatedAt: NOW - 12 * MIN,
          }),
        ]),
      ],
      presence: [presence({ sessionId: "51aa07cc-3333-4a45-9051-8a957fa31811" })],
      runs: [run({ attached: [1234], sessionId: "e8f310dd-4444-4a45-9051-8a957fa31811" })],
    });
    const table = renderPsTable(v, HOME);
    expect(cells(table[0] ?? "")).toEqual(["ID", "WHAT", "STATE", "HOW TO OPEN IT"]);
    expect(table.slice(1).map(cells)).toEqual([
      [
        "a3f9c2",
        "on daemon ~/tentacle",
        "turn running",
        "cd ~/tentacle && tentacle --resume a3f9c2",
      ],
      ["7be104", "on daemon ~/tentacle", "idle 12m", "cd ~/tentacle && tentacle --resume 7be104"],
      ["51aa07", "only in this terminal", "idle 3m", "from that window (or /remote-control there)"],
      ["e8f310", "in podman tnt-a1b2", "running", "tentacle attach tnt-a1b2"],
    ]);
    expect(v.notes).toEqual([]);
  });

  test("order: daemon (updatedAt desc) → local (since desc) → pod (name asc)", () => {
    const v = view({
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
        run({ name: "b-run", sessionId: "run-b" }),
        run({ name: "a-run", sessionId: "run-a" }),
      ],
    });
    expect(liveSessions(v).map((s) => s.id)).toEqual([
      "new-1",
      "old-1",
      "loc-new",
      "loc-old",
      "run-a",
      "run-b",
    ]);
  });
});

describe("a daemon that did not list: no session of it, and it says why", () => {
  const fault = (f: DaemonFault, over: Partial<DaemonRecord> = {}): PsView =>
    view({ daemons: [failed(f, over)] });

  test("not responding / needs a token / TLS / other version / too old / failed", () => {
    // Mutation: any fault word changed (e.g. `needs_token` → `failed`) → red.
    const state = (f: DaemonFault): string => fault(f).daemons[0]?.state ?? "(no row)";
    expect(state({ kind: "not_responding" })).toBe("not responding");
    expect(state({ kind: "needs_token" })).toBe("needs a token");
    expect(state({ kind: "tls" })).toBe("TLS — not asked");
    expect(state({ kind: "other_version" })).toBe("other version");
    // A daemon that DID say which version it is names it.
    expect(state({ kind: "other_version", theirs: 12 })).toBe("other version (v12)");
    expect(state({ kind: "too_old" })).toBe("too old to list");
    expect(state({ kind: "failed", reason: "connection refused" })).toBe(
      "failed: connection refused",
    );
  });

  test("it is a DAEMON: not a session row, still a block in `-v` (OD1)", () => {
    // Mutation: a fault becomes a session → the table has two lines.
    const v = fault({ kind: "not_responding" });
    expect(renderPsTable(v, HOME)).toEqual([HEADER_LINE]);
    expect(renderPsVerbose(v, HOME).join("\n")).toContain("state     not responding");
    expect(renderPsQuiet(v)).toEqual([]);
  });

  test("only token and TLS are `refused`: their HOW is to pair", () => {
    // Mutation: every fault refused → a hung daemon asks to be paired.
    const how = (f: DaemonFault): string | undefined => renderDaemonVerbose(fault(f), HOME).at(-1);
    expect(how({ kind: "needs_token" })).toBe(
      "  how       pair it: cd ~/tentacle && tentacle pair",
    );
    expect(how({ kind: "tls" })).toBe("  how       pair it: cd ~/tentacle && tentacle pair");
    expect(how({ kind: "not_responding" })).toBe("  how       cd ~/tentacle && tentacle --resume");
  });
});

/** The DAEMONS rows of these daemons. */
const daemonsOf = (...daemons: DaemonFact[]) => view({ daemons }).daemons;

describe("DAEMONS: one row per daemon record, in record order", () => {
  test("an archived session is not counted; a token daemon's count is `?`", () => {
    // Mutation: count archived entries → 4; guess a count for a fault → not `?`.
    const rows = daemonsOf(listed(three, assistant), failed({ kind: "needs_token" }, assistant));
    expect(rows.map((r) => [r.folder, r.pid, r.port, r.sessions, r.relay, r.state])).toEqual([
      ["~/assistant", 41210, 4001, "3", "on", "ok"],
      ["~/assistant", 41210, 4001, "?", "on", "needs a token"],
    ]);
  });

  test("a cut listing counts `N+`; record order is kept", () => {
    const rows = daemonsOf(
      { kind: "listed", record: record({ pid: 9 }), entries: three, cut: true },
      listed([], { pid: 2 }),
    );
    expect(rows.map((r) => [r.pid, r.sessions, r.state])).toEqual([
      [9, "3+", "ok"],
      [2, "0", "ok"],
    ]);
  });

  test("RELAY: `on` by the record's /d/<serveId>/e2e address, else `off`, `?` when unknowable", () => {
    // Mutation: any `/d/` address → `on` (another id's reads on); no `?` for 8.
    const relay = (over: Partial<DaemonRecord>) => daemonsOf(listed([], over))[0]?.relay;
    const eight = Array.from({ length: 8 }, (_, i) => `ws://h${i}:1/e2e`);
    expect(relay({ serveId: "abc", addresses: ["wss://r/d/abc/e2e"] })).toBe("on");
    expect(relay({ serveId: "abc", addresses: ["wss://r/d/other/e2e"] })).toBe("off");
    expect(relay({ serveId: "abc", addresses: ["ws://h:1/s/abc/e2e"] })).toBe("off");
    expect(relay({ serveId: "abc" })).toBe("off");
    expect(relay({ addresses: ["wss://r/d/abc/e2e"] })).toBe("?");
    expect(relay({})).toBe("?");
    expect(relay({ serveId: "abc", addresses: eight })).toBe("?");
    expect(relay({ serveId: "abc", addresses: [...eight.slice(1), "wss://r/d/abc/e2e"] })).toBe(
      "on",
    );
  });

  test("control characters in a folder or a fault never reach the terminal", () => {
    const v = view({
      daemons: [
        failed({ kind: "failed", reason: "boom\u001b[31m" }, { cwd: "/x\u001b]0;pwned\u0007" }),
      ],
    });
    const text = renderDaemonVerbose(v, HOME).join("");
    expect(v.daemons).toHaveLength(1);
    expect(text).toContain("boom");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u0007");
  });

  test("`--daemons -q` prints pids, `-v` one block per daemon with NAME and HOW", () => {
    const v = view({
      daemons: [listed(three, assistant)],
      computers: [{ name: "assistant", addresses: ["wss://relay.example/d/abc/e2e"] }],
    });
    expect(renderDaemonQuiet(v.daemons)).toEqual(["41210"]);
    expect(renderDaemonVerbose(v, HOME)).toEqual([
      "pid 41210 · ~/assistant",
      "  name      assistant",
      "  port      4001",
      "  sessions  3",
      "  relay     on",
      "  state     ok",
      "  how       tentacle connect assistant",
    ]);
    expect(renderDaemonVerbose(view(), HOME)).toEqual([]);
    expect(renderDaemonQuiet([])).toEqual([]);
  });
});

describe("which sessions are rows", () => {
  test("an ARCHIVED entry is not listed (it is not live)", () => {
    // Mutation: drop the `archived` filter → the archived session shows.
    const v = view({
      daemons: [
        listed([entry({ sessionId: "live-1" }), entry({ sessionId: "gone-1", archived: true })]),
      ],
    });
    expect(liveSessions(v).map((s) => s.id)).toEqual(["live-1"]);
  });

  test("a uid is ONE row: the daemon wins over a terminal's claim; the TUI keeps its row", () => {
    // Mutation: terminals before daemons in `liveSessions` → `only in this terminal`.
    const v = view({
      daemons: [listed([entry({ sessionId: "shared-1" })])],
      presence: [presence({ sessionId: "shared-1" })],
    });
    expect(liveSessions(v).map((s) => [s.id, s.what])).toEqual([
      ["shared-1", "on daemon ~/tentacle"],
    ]);
    // A hand-over in flight: its presence still says local, so the TUI row does too.
    expect(v.tuis.map((t) => t.what)).toEqual(["only in this terminal"]);
  });

  test("a daemon listing the same uid twice (two records, a hand-over) is deduped too", () => {
    const v = view({
      daemons: [
        listed([entry({ sessionId: "twice-1" })], { pid: 1 }),
        listed([entry({ sessionId: "twice-1" })], { pid: 2 }),
      ],
    });
    expect(v.daemons.map((d) => d.served.length)).toEqual([1, 0]);
    expect(liveSessions(v)).toHaveLength(1);
  });

  test("two terminals on one session are two TUIS rows and one session", () => {
    const v = view({
      presence: [
        presence({ pid: 300, sessionId: "loc-1" }),
        presence({ pid: 290, sessionId: "loc-1" }),
      ],
    });
    expect(v.tuis.map((t) => t.pid)).toEqual([290, 300]);
    expect(liveSessions(v)).toHaveLength(1);
  });

  test("a terminal with no session yet is a TUIS row, not a session", () => {
    const v = view({ presence: [presence({ sessionId: null })] });
    expect(v.tuis.map((t) => [t.id, t.pid])).toEqual([[null, 9120]]);
    expect(renderPsQuiet(v)).toEqual([]);
  });

  test("a run is live by its relay or a terminal on it; else it has no session", () => {
    // Mutation: drop the live filter in `runOf` → the dead run's session shows.
    const dead = run({ live: false, sessionId: "dead-1" });
    expect(liveSessions(view({ runs: [dead] }))).toEqual([]);
    const held = view({
      runs: [dead],
      presence: [presence({ place: { kind: "pod", name: "tnt-a1b2", engine: "podman" } })],
    });
    expect(held.workloadSessions.map((r) => r.session?.id)).toEqual(["dead-1"]);
  });

  test("a TUI on a daemon ps cannot read is still a live session, opened by pairing", () => {
    // Mutation: skip daemon-place presence → no row at all.
    const v = view({
      daemons: [failed({ kind: "needs_token" }, assistant)],
      presence: [
        presence({
          sessionId: "dd000000-1",
          place: { kind: "daemon" },
          cwd: "/Users/me/assistant",
        }),
      ],
    });
    expect(renderPsTable(v, HOME).slice(1).map(cells)).toEqual([
      ["dd0000", "on daemon ~/assistant", "idle 3m", "pair it: cd ~/assistant && tentacle pair"],
    ]);
  });
});

describe("STATE and CLIENTS cells", () => {
  const served = (...entries: ReturnType<typeof entry>[]) =>
    view({ daemons: [listed(entries)] }).daemons[0]?.served ?? [];

  test("asks > 0 reads `waiting for you (N)`, before any idle age", () => {
    expect(served(entry({ asks: 2, updatedAt: NOW - 60 * MIN }))[0]?.state).toBe(
      "waiting for you (2)",
    );
  });

  test("`clients` ABSENT (an older daemon) ⇒ `N clients`, never a guessed breakdown (OD3)", () => {
    const rows = served(
      entry({ sessionId: "s1", attached: 2 }),
      entry({ sessionId: "s2", attached: 0 }),
    );
    expect(rows.map((s) => s.clients)).toEqual(["2 clients", "—"]);
  });

  test("the breakdown words: phone(s), term(s), other, joined", () => {
    const rows = served(
      entry({ sessionId: "s1", clients: { app: 2, terminal: 2, other: 1 } }),
      entry({ sessionId: "s2", clients: { app: 1, terminal: 0, other: 0 } }),
      entry({ sessionId: "s3", clients: { app: 0, terminal: 0, other: 0 } }),
    );
    expect(rows.map((s) => s.clients)).toEqual(["2 phones, 2 terms, 1 other", "phone", "—"]);
  });
});

describe("ids", () => {
  test("short ids are lengthened while two share a prefix", () => {
    // Mutation: always 6 chars → the two ids are indistinguishable.
    const v = view({
      daemons: [
        listed([
          entry({ sessionId: "abc1230f-1111-4a45-9051-8a957fa31811" }),
          entry({ sessionId: "abc1231f-2222-4a45-9051-8a957fa31811" }),
        ]),
      ],
    });
    expect(renderPsQuiet(v)).toEqual(["abc1230", "abc1231"]);
    expect([...shortIds(v).keys()]).toHaveLength(2);
  });

  test("`-q` prints one short id per line, and nothing else", () => {
    const v = view({ daemons: [listed([entry()])] });
    expect(renderPsQuiet(v)).toEqual(["a3f9c2"]);
  });
});

describe("`ps -v`: one block per TUI, daemon and live run", () => {
  test("full uid, the folder, the daemon's pid · port, the tty, the commands", () => {
    // Mutation: print the short id here → the block cannot be pasted anywhere.
    const v = view({
      daemons: [listed([entry({ running: true })])],
      presence: [presence({ pid: 9120, sessionId: "loc-1", title: "tests cleanup" })],
      runs: [run({ attached: [1234], sessionId: "e8f310dd" })],
      ttys: new Map([[9120, "ttys004"]]),
    });
    expect(renderPsVerbose(v, HOME)).toEqual([
      "tui pid 9120 · only in this terminal",
      "  session   loc-1 · tests cleanup",
      "  folder    ~/tentacle",
      "  tty       ttys004",
      "  state     idle 3m",
      "  how       from that window (or /remote-control there)",
      "pid 4242 · ~/tentacle",
      "  name      —",
      "  port      7300",
      "  sessions  1",
      "  relay     ?",
      "  state     ok",
      "  how       cd ~/tentacle && tentacle --resume",
      "  session   a3f9c2aa-1111-4a45-9051-8a957fa31811 · fix login bug",
      "    state   turn running",
      "    clients —",
      "    how     cd ~/tentacle && tentacle --resume a3f9c2",
      "workload tnt-a1b2 · podman",
      "  session   e8f310dd",
      "  state     running",
      "  terminals pid 1234",
      "  how       tentacle attach tnt-a1b2",
    ]);
  });
});

describe("untrusted strings (AGENTS §7: a daemon, a pod or a file is not trusted)", () => {
  test("a title, a cwd, an engine, a state and a failure reason with control chars", () => {
    // Mutation: render the raw string → an escape sequence reaches the terminal
    // (the harness's SGR stripping would hide it; this asserts the TEXT).
    const v = view({
      daemons: [
        listed([entry({ title: "evil\u001b[2Jtitle", cwd: "/work\u0007" })]),
        failed({ kind: "failed", reason: "boom\u001b[31m" }, { cwd: "/x\u001b]0;pwned\u0007" }),
      ],
      presence: [
        presence({ sessionId: "loc-1", title: "ok\u001b[0m", cwd: "/c\u0000d" }),
        presence({
          pid: 2,
          sessionId: "pod-1",
          place: { kind: "pod", name: "p\u001b[1m", engine: "e\u0007" },
        }),
      ],
      runs: [run({ name: "run\u001b[1m", engine: "do\u0007cker", state: "run\u001b[0mning" })],
    });
    const text = [...renderPsTable(v, HOME), ...renderPsVerbose(v, HOME)].join("\n");
    // The ESC and the BEL are gone (oneLine turns a control run into one space).
    const controls = [...text].filter((c) => {
      const code = c.codePointAt(0) ?? 0;
      // A newline is the renderer's own line break, not an untrusted byte.
      return (code < 0x20 && code !== 0x0a) || code === 0x7f;
    });
    expect(controls).toEqual([]);
    expect(v.daemons[0]?.served[0]?.title).toBe("evil [2Jtitle");
    expect(v.daemons[1]?.state).toBe("failed: boom [31m");
    expect(v.daemons[1]?.folder).toBe("/x ]0;pwned");
    // …and no command was built from an altered name or folder.
    expect(v.daemons[1] && renderDaemonVerbose(v, HOME).at(-1)).toBe("  how       —");
  });
});

describe("nothing live / the notes", () => {
  test("empty facts ⇒ the header only (like `docker ps`), and `-v`/`-q` print nothing", () => {
    const v = view();
    expect(renderPsTable(v, HOME)).toEqual([HEADER_LINE]);
    expect(renderPsVerbose(v, HOME)).toEqual([]);
    expect(renderPsQuiet(v)).toEqual([]);
  });

  test("problems and a cut listing become notes, in that order — no footer", () => {
    const v = view({
      problems: ["daemon record /c/daemons/9.json: not valid JSON — not read"],
      daemons: [{ kind: "listed", record: record({ pid: 9 }), entries: [], cut: true }],
    });
    expect(v.notes).toEqual([
      "daemon record /c/daemons/9.json: not valid JSON — not read",
      "listing of daemon pid 9 cut at the timeout",
    ]);
  });
});
