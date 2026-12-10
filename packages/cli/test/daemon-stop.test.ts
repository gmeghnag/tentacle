/**
 * `tentacle daemon stop` (docs/feat/tentacle-ps.md Design 6 / OD7, T6).
 *
 * The safety property, one block per case: an unproven pid is NEVER signalled
 * (a stale record, or a store lock held by another pid), a running turn is
 * confirmed first, and the daemon gets exactly ONE SIGTERM — a second exits at
 * once and skips its session writes (`main.ts`'s shutdown). Mutation: drop the
 * `lockHolder` check, or signal again after the wait → the matching test fails.
 */
import { describe, expect, test } from "bun:test";
import type { DaemonRecord } from "@tentacle/daemon";
import type { SessionListEntry } from "@tentacle/protocol";
import {
  DAEMON_STOP_WAIT_MS,
  type DaemonStopDeps,
  type StopCandidate,
  daemonStopCommand,
  stopPlan,
} from "../src/daemon-stop.ts";

const CWD = "/Users/me/tentacle";
const STARTED = 1_700_000_000_000;

const record = (over: Partial<DaemonRecord> = {}): DaemonRecord => ({
  pid: 4242,
  host: "127.0.0.1",
  port: 7300,
  tls: false,
  cwd: CWD,
  startedAt: STARTED,
  ...over,
});

const entry = (over: Partial<SessionListEntry> = {}): SessionListEntry => ({
  sessionId: "s1",
  title: "fix login bug",
  cwd: CWD,
  createdAt: STARTED,
  updatedAt: STARTED,
  running: false,
  attached: 0,
  archived: false,
  ...over,
});

describe("stopPlan (pure: which daemon may be signalled)", () => {
  const alive = () => true;

  test("nothing live for this folder ⇒ `none`, and the folder is named", () => {
    expect(stopPlan({ candidates: [], cwd: CWD, lockHolder: undefined, alive })).toEqual({
      kind: "none",
      where: CWD,
    });
    // A live record of ANOTHER folder is not ours to stop.
    const other = { record: record({ cwd: "/Users/me/elsewhere" }), fresh: true };
    expect(
      stopPlan({ candidates: [other], cwd: CWD, lockHolder: other.record.pid, alive }),
    ).toEqual({ kind: "none", where: CWD });
    // A dead pid is not a candidate at all (the record outlived its daemon).
    expect(
      stopPlan({
        candidates: [{ record: record(), fresh: true }],
        cwd: CWD,
        lockHolder: undefined,
        alive: () => false,
      }),
    ).toEqual({ kind: "none", where: CWD });
  });

  test("a STALE record is refused: no heartbeat ⇒ not proven", () => {
    // Mutation: skip the freshness check → a pid a stranger inherited is killed.
    const plan = stopPlan({
      candidates: [{ record: record(), fresh: false }],
      cwd: CWD,
      lockHolder: 4242,
      alive,
    });
    expect(plan.kind).toBe("refused");
    expect(plan.kind === "refused" ? plan.text : "").toContain("stale");
  });

  test("a record pid that is NOT the store lock's holder is refused", () => {
    // Mutation: accept any fresh record → the wrong process (a reused pid) dies.
    const plan = stopPlan({
      candidates: [{ record: record(), fresh: true }],
      cwd: CWD,
      lockHolder: 9999,
      alive,
    });
    expect(plan.kind === "refused" ? plan.text : "").toContain("pid 9999");
    // Nobody holding the lock is also "not proven".
    const none = stopPlan({
      candidates: [{ record: record(), fresh: true }],
      cwd: CWD,
      lockHolder: undefined,
      alive,
    });
    expect(none.kind === "refused" ? none.text : "").toContain("nobody holds its store lock");
  });

  test("the NEWEST fresh record of the folder is picked (a leftover twin loses)", () => {
    // Mutation: pick the first candidate → an older twin's pid is signalled.
    const older: StopCandidate = {
      record: record({ pid: 1111, startedAt: STARTED - 60_000 }),
      fresh: true,
    };
    const newer: StopCandidate = { record: record({ pid: 2222, startedAt: STARTED }), fresh: true };
    const plan = stopPlan({
      candidates: [older, newer],
      cwd: CWD,
      lockHolder: 2222,
      alive,
    });
    expect(plan.kind === "stop" ? plan.record.pid : 0).toBe(2222);
  });
});

/** The IO harness: a fake clock, a fake process table, one recorded signal. */
function rig(over: Partial<DaemonStopDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const killed: string[] = [];
  let time = STARTED;
  const state = { alive: true };
  const deps: DaemonStopDeps = {
    configDir: "/nonexistent-config",
    cwd: CWD,
    // These rows are the POSIX shape; win32's refusal has its own test below.
    platform: "linux",
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    dim: (text) => text,
    now: () => time,
    alive: () => state.alive,
    kill: (pid, signal) => {
      killed.push(`${pid} ${signal}`);
      // The daemon answers SIGTERM by going away (unless a test says otherwise).
      if (over.kill === undefined) state.alive = false;
    },
    sleep: async (ms) => {
      time += ms;
    },
    lockHolder: () => 4242,
    candidates: () => [{ record: record(), fresh: true }],
    list: async () => ({ kind: "listed", record: record(), entries: [] }),
    ...over,
  };
  return { deps, out, err, killed, state };
}

describe("daemonStopCommand (the IO around the plan)", () => {
  test("one SIGTERM, the pid goes, exit 0 with the sentence", async () => {
    const r = rig();
    const ask: string[] = [];
    const code = await daemonStopCommand(
      {},
      {
        ...r.deps,
        ask: async (p) => {
          ask.push(p);
          return "y";
        },
      },
    );
    expect(code).toBe(0);
    expect(r.killed).toEqual(["4242 SIGTERM"]);
    expect(r.out.join("")).toBe(
      "stopped daemon pid 4242 — its sessions are kept and reload at the next start\n",
    );
    // No turn was running: nothing was asked.
    expect(ask).toEqual([]);
  });

  test("still alive at the timeout ⇒ exit 1 and NEVER a second signal", async () => {
    // Mutation: signal again inside the wait (or kill -9 after the deadline) →
    // the daemon's session writes are skipped.
    const r = rig({ alive: () => true });
    const code = await daemonStopCommand({}, r.deps);
    expect(code).toBe(1);
    expect(r.killed).toEqual(["4242 SIGTERM"]);
    expect(r.err.join("")).toContain("still stopping (pid 4242)");
    // The wait really ran the whole 15 s.
    expect(DAEMON_STOP_WAIT_MS).toBe(15_000);
  });

  test("nothing to stop ⇒ exit 0, one line on stderr, no signal", async () => {
    const r = rig({ candidates: () => [] });
    expect(await daemonStopCommand({}, r.deps)).toBe(0);
    expect(r.killed).toEqual([]);
    expect(r.err.join("")).toContain(`No tentacle daemon runs for ${CWD}`);
  });

  test("an unproven pid ⇒ exit 1, no signal at all", async () => {
    const r = rig({ lockHolder: () => 9999 });
    expect(await daemonStopCommand({}, r.deps)).toBe(1);
    expect(r.killed).toEqual([]);
    expect(r.err.join("")).toContain("won't signal pid 4242");
  });

  test("a RUNNING turn with no terminal and no --yes ⇒ refused, no signal", async () => {
    // Mutation: signal anyway → a turn is cut with nobody having confirmed it.
    const r = rig({
      list: async () => ({
        kind: "listed",
        record: record(),
        entries: [entry({ running: true })],
      }),
    });
    expect(await daemonStopCommand({}, r.deps)).toBe(2);
    expect(r.killed).toEqual([]);
    expect(r.err.join("")).toContain("a turn is running on session s1");
  });

  test("a running turn + `--yes` ⇒ signalled (the operator confirmed)", async () => {
    const r = rig({
      list: async () => ({
        kind: "listed",
        record: record(),
        entries: [entry({ running: true })],
      }),
    });
    expect(await daemonStopCommand({ yes: true }, r.deps)).toBe(0);
    expect(r.killed).toEqual(["4242 SIGTERM"]);
  });

  test("a running turn on a TTY: the question decides, and `n` signals nothing", async () => {
    const asked: string[] = [];
    const listed = async () => ({
      kind: "listed" as const,
      record: record(),
      entries: [entry({ running: true })],
    });
    const no = rig({ list: listed });
    expect(
      await daemonStopCommand(
        {},
        {
          ...no.deps,
          ask: async (p) => {
            asked.push(p);
            return "n";
          },
        },
      ),
    ).toBe(130);
    expect(no.killed).toEqual([]);
    expect(asked[0]).toContain("stop it anyway?");
    expect(no.err.join("")).toContain("you declined: nothing was signalled");

    const yes = rig({ list: listed });
    expect(await daemonStopCommand({}, { ...yes.deps, ask: async () => "y" })).toBe(0);
    expect(yes.killed).toEqual(["4242 SIGTERM"]);
  });

  test("an ARCHIVED running entry does not count (a closed session is no reason to ask)", async () => {
    const r = rig({
      list: async () => ({
        kind: "listed",
        record: record(),
        entries: [entry({ running: true, archived: true })],
      }),
    });
    expect(await daemonStopCommand({}, r.deps)).toBe(0);
    expect(r.killed).toEqual(["4242 SIGTERM"]);
  });

  test("a daemon that does not answer the ask: the turn state is UNKNOWN, so it is refused unasked", async () => {
    // A fault (`not_responding`, `needs_token` on a loopback `--token` daemon,
    // `too_old`) is exactly when the turn state cannot be read. Mutation: treat
    // it as "no turn running" → a live turn is cut with nobody asked.
    const r = rig({
      list: async () => ({ kind: "fault", record: record(), fault: { kind: "not_responding" } }),
    });
    expect(await daemonStopCommand({}, r.deps)).toBe(2);
    expect(r.killed).toEqual([]);
    expect(r.err.join("")).toContain(
      "cannot tell whether a turn is running (not responding) — a cut turn is closed at the next start\ntentacle daemon stop --yes",
    );
  });

  test("an unknown turn state + `--yes` ⇒ signalled (the operator confirmed anyway)", async () => {
    const r = rig({
      list: async () => ({ kind: "fault", record: record(), fault: { kind: "needs_token" } }),
    });
    expect(await daemonStopCommand({ yes: true }, r.deps)).toBe(0);
    expect(r.killed).toEqual(["4242 SIGTERM"]);
  });

  test("an unknown turn state on a TTY: the same question decides", async () => {
    const asked: string[] = [];
    const fault = async () => ({
      kind: "fault" as const,
      record: record(),
      fault: { kind: "not_responding" as const },
    });
    const no = rig({ list: fault });
    expect(
      await daemonStopCommand(
        {},
        {
          ...no.deps,
          ask: async (p) => {
            asked.push(p);
            return "n";
          },
        },
      ),
    ).toBe(130);
    expect(no.killed).toEqual([]);
    expect(asked[0]).toContain("stop it anyway?");
    const yes = rig({ list: fault });
    expect(await daemonStopCommand({}, { ...yes.deps, ask: async () => "y" })).toBe(0);
    expect(yes.killed).toEqual(["4242 SIGTERM"]);
  });

  test("ESRCH between the read and the signal IS a stop (it went on its own)", async () => {
    const raced = rig({
      kill: () => {
        throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
      },
    });
    raced.state.alive = false;
    expect(await daemonStopCommand({}, raced.deps)).toBe(0);
  });

  test("another signal error ⇒ exit 1 with the reason", async () => {
    const r = rig({
      kill: () => {
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      },
    });
    expect(await daemonStopCommand({}, r.deps)).toBe(1);
    expect(r.err.join("")).toContain("could not signal pid 4242");
  });

  test("win32 ⇒ refused before anything (no signal handler there)", async () => {
    // Mutation: let it through → a Windows daemon loses its session writes.
    const r = rig({ platform: "win32" });
    expect(await daemonStopCommand({ yes: true }, r.deps)).toBe(1);
    expect(r.killed).toEqual([]);
    expect(r.err.join("")).toContain("not available on Windows yet");
  });
});
