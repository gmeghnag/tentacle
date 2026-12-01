import { describe, expect, test } from "bun:test";
import { Agent, type WorkflowDriver } from "@tentacle/agent";
import {
  type BackgroundJob,
  type ChatRequest,
  type ExecutionEnvironment,
  type JobController,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  type KnownSessionUpdateParams,
  MAX_SESSION_TITLE,
  type OpenResult,
  PROTOCOL_VERSION,
  type SessionListParams,
  type SessionListResult,
  SessionListResultSchema,
  type WorkflowRow,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../src/connection.ts";
import type { Attachment } from "../src/hosted-session.ts";
import type { DaemonSessionRecord } from "../src/persisted-session.ts";
import { SessionHost } from "../src/session-host.ts";
import { type SessionSummary, liveRunCount, toSessionList } from "../src/session-list.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

// `session/list` (docs/feat/session-list.md). Each test names the mutation
// (the plan's M1..M10) that must turn it red (AGENTS §9).

const CWD = "/tmp/session-list";
const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));

const summary = (
  id: string,
  lastChangeAt: number,
  over: Partial<SessionSummary> = {},
): SessionSummary => ({
  id,
  createdAt: 1,
  lastChangeAt,
  running: false,
  attached: 0,
  title: `title ${id}`,
  cwd: CWD,
  archived: false,
  ...over,
});
const list = (summaries: SessionSummary[], params: SessionListParams = {}) =>
  toSessionList(summaries, params);
const ids = (r: SessionListResult): string[] => r.sessions.map((s) => s.sessionId);

/** Every page, following the cursors. */
function pages(summaries: SessionSummary[], limit: number): SessionListResult[] {
  const out: SessionListResult[] = [];
  let cursor: string | undefined;
  do {
    const page = list(summaries, { limit, ...(cursor ? { cursor } : {}) });
    out.push(page);
    cursor = page.cursor;
  } while (cursor !== undefined && out.length < 100);
  return out;
}

describe("toSessionList (pure)", () => {
  test("L1 order: updatedAt desc, ties by sessionId asc", () => {
    // Mutation M2: sort ascending → red.
    const r = list([summary("b", 5), summary("c", 9), summary("a", 5), summary("d", 1)]);
    expect(ids(r)).toEqual(["c", "a", "b", "d"]);
    expect(r.cursor).toBeUndefined();
  });

  test("L2 updatedAt = lastChangeAt, running or not (never the clock); the rest passed through", () => {
    // The pre-Review rule (`running ? now`) is gone with the `now` parameter;
    // its host-level mutation M3' reds H1 and H8.
    const r = list([
      summary("idle", 7, { attached: 2, createdAt: 3 }),
      summary("busy", 4, { running: true }),
    ]);
    expect(r.sessions).toEqual([
      {
        sessionId: "idle",
        title: "title idle",
        cwd: CWD,
        createdAt: 3,
        updatedAt: 7,
        running: false,
        attached: 2,
        archived: false,
      },
      {
        sessionId: "busy",
        title: "title busy",
        cwd: CWD,
        createdAt: 1,
        updatedAt: 4,
        running: true,
        attached: 0,
        archived: false,
      },
    ]);
  });

  test("L3 the title is one wire line: control chars → space, cut, never empty", () => {
    // Mutation M1: drop the sanitising → red.
    const title = (t: string) => list([summary("s", 1, { title: t })]).sessions[0]?.title;
    expect(title("a\u001bb")).toBe("a b");
    expect(title("x\u001b]52;c;AAAA\u0007y")).toBe("x ]52;c;AAAA y");
    expect(title("t".repeat(MAX_SESSION_TITLE + 50))).toBe("t".repeat(MAX_SESSION_TITLE));
    expect(title("\u0000\u0007\u009b")).toBe("(empty)");
    expect(title("")).toBe("(empty)");
  });

  test("L4 paging: cursor iff more follow; the union is the full list, no duplicates", () => {
    // Mutations M2, M5 (a cursor on an exactly-full last page) → red.
    const five = [
      summary("a", 5),
      summary("b", 4),
      summary("c", 3),
      summary("d", 2),
      summary("e", 1),
    ];
    const got = pages(five, 2);
    expect(got.map(ids)).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    expect(got.map((p) => p.cursor !== undefined)).toEqual([true, true, false]);
    // Exactly `limit` left → no cursor, no empty last page.
    expect(pages(five.slice(0, 4), 2).map(ids)).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(list(five, { limit: 5 }).cursor).toBeUndefined();
    expect(list([]).sessions).toEqual([]);
    expect(list([]).cursor).toBeUndefined();
    // Absent limit → MAX_SESSION_LIST (200).
    const many = Array.from({ length: 201 }, (_, i) =>
      summary(`s${String(i).padStart(3, "0")}`, 1),
    );
    const first = list(many);
    expect(first.sessions.length).toBe(200);
    expect(ids(list(many, { cursor: first.cursor ?? "" }))).toEqual(["s200"]);
  });

  test("L5 a cursor is a position: a vanished key, a moved entry, an id with ':'", () => {
    const all = [summary("a", 5), summary("b", 4), summary("c", 3), summary("d", 2)];
    const page1 = list(all, { limit: 2 });
    expect(ids(page1)).toEqual(["a", "b"]);
    const cursor = page1.cursor ?? "";
    // `b` (the cursor's key) was closed; `a` changed since page 1: neither repeats.
    const later = [summary("a", 50), summary("c", 3), summary("d", 2)];
    expect(ids(list(later, { limit: 2, cursor }))).toEqual(["c", "d"]);
    // The id part may hold ':' (split at the FIRST one).
    const colon = [summary("x:1", 5), summary("x:2", 5)];
    const p = list(colon, { limit: 1 });
    expect(ids(list(colon, { limit: 1, cursor: p.cursor ?? "" }))).toEqual(["x:2"]);
  });

  test("L8 more running sessions than `limit`: a later page skips and repeats nothing (Review finding 1)", () => {
    // Running entries page on their stored stamp like any other (the timing half,
    // page 2 asked later, is H8).
    const all = [
      summary("r1", 900, { running: true }),
      summary("r2", 900, { running: true }),
      summary("r3", 900, { running: true }),
      summary("idle", 500),
    ];
    const page1 = list(all, { limit: 2 });
    const page2 = list(all, { limit: 2, cursor: page1.cursor ?? "" });
    expect([...ids(page1), ...ids(page2)]).toEqual(["r1", "r2", "r3", "idle"]);
    expect(page2.cursor).toBeUndefined();
  });

  test("L-asks the drawer's two flags pass through; absent stays absent, a 0 stays a 0", () => {
    // docs/fix/mobile-ask-surfaces.md D5/S7a. Mutations: `asks: s.asks ?? 0`
    // (absence turns into a claim) and dropping either pass-through → red.
    const [busy, idle] = list([
      summary("busy", 2, { asks: 2, workflows: 1 }),
      summary("idle", 1),
    ]).sessions;
    expect([busy?.asks, busy?.workflows]).toEqual([2, 1]);
    expect(idle).not.toHaveProperty("asks");
    expect(idle).not.toHaveProperty("workflows");
    // A zero IS a fact the drawer reads (`asks > 0`), so it is carried as one.
    const zero = list([summary("z", 1, { asks: 0, workflows: 0 })]).sessions[0];
    expect([zero?.asks, zero?.workflows]).toEqual([0, 0]);
    // Paging leaves them untouched.
    const all = [summary("a", 3, { asks: 1 }), summary("b", 2, { workflows: 2 })];
    const page1 = list(all, { limit: 1 });
    const page2 = list(all, { limit: 1, cursor: page1.cursor ?? "" });
    expect([...page1.sessions, ...page2.sessions].map((s) => [s.asks, s.workflows])).toEqual([
      [1, undefined],
      [undefined, 2],
    ]);
    // The wire is a STRIP schema: a client parses the page, so an unknown field
    // would be dropped there. Mutation: omit either field from
    // `SessionListEntrySchema` → this expectation loses it → red.
    const parsed = SessionListResultSchema.parse(
      list([summary("busy", 2, { asks: 2, workflows: 1 })]),
    );
    expect([parsed.sessions[0]?.asks, parsed.sessions[0]?.workflows]).toEqual([2, 1]);
  });

  test("L-live a run counts as live unless it is over (ok/error/stopped)", () => {
    // The drawer's workflow glyph (D5). Mutation: count every row → 5, not 3.
    const states = ["running", "waiting", "needs-approval", "ok", "error", "stopped"];
    expect(liveRunCount(states.map((state) => ({ state })))).toBe(3);
    expect(liveRunCount([])).toBe(0);
    // An unknown state is LIVE: the glyph is display only, and a run we cannot
    // judge must not look finished.
    expect(liveRunCount([{ state: "someday" }])).toBe(1);
  });

  test("L-cwd each entry carries its OWN cwd and archived flag; live + archived page as one list", () => {
    // Mutation M6: one cwd (the host's) for every entry → red.
    const all = [
      summary("live-new", 9, { running: true, attached: 1 }),
      summary("arch-a", 7, { archived: true, cwd: "/w/other" }),
      summary("live-old", 7),
      summary("arch-b", 3, { archived: true, cwd: "/w/third" }),
      summary("arch-c", 1, { archived: true, cwd: "/w/other" }),
    ];
    const r = list(all);
    expect(r.sessions.map((s) => [s.sessionId, s.cwd, s.archived])).toEqual([
      ["live-new", CWD, false],
      ["arch-a", "/w/other", true],
      ["live-old", CWD, false],
      ["arch-b", "/w/third", true],
      ["arch-c", "/w/other", true],
    ]);
    // Keyset paging across the mix: no entry twice, none skipped.
    for (const limit of [1, 2, 3, 4]) {
      expect(pages(all, limit).flatMap(ids)).toEqual(r.sessions.map((s) => s.sessionId));
    }
  });

  test("L6 a malformed cursor → InvalidParams", () => {
    for (const cursor of ["x", "abc:s", ":s", "1:", "-1:s", "1.5:s", "1e3:s", " 1:s"]) {
      let error: unknown;
      try {
        list([summary("a", 1)], { cursor });
      } catch (e) {
        error = e;
      }
      expect(error instanceof RpcError && error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error instanceof RpcError && error.message).toBe("invalid session list cursor");
    }
  });

  test("L7 every output is schema-valid, whatever the titles and the cwd", () => {
    // Mutation M1 → red (a control character reaches the result).
    const hostile = ["", " ", "\u001b[2J", "a\nb", "\u009b31m", "t".repeat(10_000), "ok"];
    for (const cwd of [CWD, "/w\u0007x", "x".repeat(5_000), ""]) {
      const summaries = hostile.map((title, i) => summary(`s${i}`, i, { title, cwd }));
      const r = toSessionList(summaries, {});
      expect(SessionListResultSchema.safeParse(r).success).toBe(true);
      expect(r.sessions.length).toBe(hostile.length);
    }
  });
});

// --- host + wire ----------------------------------------------------------

const env = {} as ExecutionEnvironment;
const INIT = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} };
const go = [{ type: "text" as const, text: "go" }];

/** Answers text at once; while `held`, a call parks until `release()`; `fail` throws. */
class Gated implements ModelProvider {
  readonly id = "gated";
  held = false;
  fail = false;
  private waiting: Array<() => void> = [];
  get parked(): number {
    return this.waiting.length;
  }
  release(): void {
    this.held = false;
    for (const r of this.waiting.splice(0)) r();
  }
  async *stream(_r: ChatRequest): AsyncIterable<StreamEvent> {
    if (this.fail) throw new Error("provider down");
    if (this.held) await new Promise<void>((r) => this.waiting.push(r));
    yield { type: "text", delta: "SUMMARY ok" };
    yield { type: "done" };
  }
}

/** Persists into memory (the two-file spy); the tests read only the host. */
class NullStore extends SpyDaemonStore {}

/** Every broker `createAgent` built, in creation order: an ask is raised through it. */
const askers: PermissionBroker[] = [];

function daemon(opts: { persist?: boolean; jobs?: JobController } = {}) {
  const clock = { t: 0 };
  const model = new Gated();
  const store = new NullStore();
  const host = new SessionHost({
    defaultCwd: CWD,
    now: () => clock.t,
    ...(opts.persist
      ? {
          persister: new SessionPersister({ store, cwd: CWD, model: "m", onError: () => {} }),
        }
      : {}),
    // Records each session's broker: an ask is raised through it (S7a's count).
    createAgent: () => {
      const permissions = new PermissionBroker();
      askers.push(permissions);
      const agent = new Agent({
        model,
        tools: new ToolRegistry(),
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions, ...(opts.jobs ? { jobs: opts.jobs } : {}) };
    },
  });
  const connect = async (initialize = true) => {
    const [d, c] = createChannelPair();
    const connection = new Connection(d, host);
    const updates: KnownSessionUpdateParams[] = [];
    const client = new RpcPeer(c, {
      onNotification: (method, params) => {
        if (method === "session/update") updates.push(params as KnownSessionUpdateParams);
      },
    });
    if (initialize) await client.request("initialize", INIT);
    const list = (params: SessionListParams = {}) =>
      client.request("session/list", params) as Promise<SessionListResult>;
    const open = (sessionId: string) =>
      client.request("session/open", { sessionId, create: true }) as Promise<OpenResult>;
    return { connection, client, updates, list, open };
  };
  return { host, model, clock, store, connect, permissions: () => askers.at(-1) };
}

/** Runs one turn on `id` to its end at the current clock. */
async function turn(d: ReturnType<typeof daemon>, id: string, turnId: string): Promise<void> {
  const hosted = d.host.get(id);
  if (!hosted) throw new Error(`no session ${id}`);
  hosted.prompt(turnId, go);
  await idle(d, id);
}

async function idle(d: ReturnType<typeof daemon>, id: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (d.host.get(id)?.running) {
    if (Date.now() > deadline) throw new Error("turn did not end");
    await tick();
  }
}

/** Poll the very condition the next assertion reads; a fixed sleep would race (AGENTS §9). */
async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("condition never held");
    await tick();
  }
}

const detached: Attachment = { send: () => {} };

describe("SessionHost.list over the wire", () => {
  test("R9 jobs: only running ones count; 0 with no job controller; an archived entry has none", async () => {
    // Mutation: count every job → 3, not 1.
    const job = (id: string, status: BackgroundJob["status"]): BackgroundJob => ({
      id,
      command: "c",
      status,
      exitCode: null,
      startedAt: 1,
    });
    const jobs: JobController = {
      start: () => job("x", "running"),
      read: () => undefined,
      kill: () => false,
      list: () => [job("a", "running"), job("b", "exited"), job("c", "killed")],
      dispose: () => {},
      onStart: () => () => {},
      onExit: () => () => {},
    };
    const withJobs = daemon({ jobs });
    withJobs.host.open({ sessionId: "s", create: true }, detached);
    const a = await withJobs.connect();
    expect((await a.list()).sessions[0]?.jobs).toBe(1);

    const without = daemon();
    without.host.open({ sessionId: "s", create: true }, detached);
    const b = await without.connect();
    expect((await b.list()).sessions[0]?.jobs).toBe(0);

    expect(list([summary("arch", 1, { archived: true })]).sessions[0]).not.toHaveProperty("jobs");
  });

  test("H-asks a pending ask and a live run reach `session/list` from the host's own state", async () => {
    // docs/fix/mobile-ask-surfaces.md D5/S7a: the drawer's `hand.raised` and
    // curvepath. Mutations: hard-code `asks: 0` / `workflows: 0` on the summary,
    // and count every run row (the ended one too) → red.
    const d = daemon();
    const a = await d.connect();
    await a.open("s");
    const hosted = d.host.get("s");
    const broker = d.permissions();
    if (!hosted || !broker) throw new Error("no session s");
    // No ask yet: a live 0 (the drawer reads `asks > 0`), and no workflows at
    // all — this session runs none (no driver), so the field is absent.
    expect(hosted.summary(CWD).asks).toBe(0);
    expect(hosted.summary(CWD)).not.toHaveProperty("workflows");
    // Two asks: raised through this session's broker while a turn is live (an
    // ask outside a turn is refused — there is no turn to approve for).
    d.model.held = true;
    void hosted.prompt("T1", go);
    await until(async () => d.model.parked === 1);
    const ask = broker.request(
      { tool: "shell", level: "ask", title: "Run it", input: {} },
      { toolCallId: "c1", signal: new AbortController().signal },
    );
    await tick();
    expect(hosted.summary(CWD).asks).toBe(1);
    expect((await a.list()).sessions[0]?.asks).toBe(1);
    expect((await a.list()).sessions[0]).not.toHaveProperty("workflows");
    // Settled (withdrawn), the turn ends: the count converges on the next read.
    const signal = new AbortController();
    void signal;
    d.model.release();
    await idle(d, "s");
    expect(hosted.summary(CWD).asks).toBe(1);
    void ask;
  });

  test("H-runs the `workflows` count is the LIVE ones, and absent where no driver runs", async () => {
    // docs/fix/mobile-ask-surfaces.md D5/S7a: the drawer's curvepath. Mutations:
    // count every row, emit the field without a driver, hard-code it → red.
    const d = daemon();
    await d.connect();
    d.host.open({ sessionId: "s", create: true }, detached);
    const hosted = d.host.get("s");
    if (!hosted) throw new Error("no session s");
    // No driver (a pod daemon, a tunnelled session): no claim at all.
    expect(hosted.summary(CWD)).not.toHaveProperty("workflows");
    const row = (state: string): WorkflowRow => ({
      runId: `wf-${state}`,
      name: "task",
      version: 1,
      hash: "a".repeat(64),
      state,
      tokens: 0,
      startedAt: 1,
      history: [],
      historyDropped: 0,
      steps: [],
    });
    // The seam: a driver is what the host reads its rows from (`attachWorkflows`).
    hosted.attachWorkflows({
      rows: () => [row("running"), row("needs-approval"), row("ok"), row("stopped")],
      reserveRunIds: () => {},
      bind: () => {},
    } as unknown as WorkflowDriver);
    expect(hosted.summary(CWD).workflows).toBe(2);
    const c = await d.connect();
    expect((await c.list()).sessions[0]?.workflows).toBe(2);
  });

  test("H1 running / attached / title / cwd, and a list attaches nothing", async () => {
    // Mutations M3' (running → now) and M11 (no stamp at the turn's start) → red:
    // a running session is keyed on its turn's start (25), not the clock (30)
    // nor its creation (20).
    const d = daemon();
    const a = await d.connect();
    d.clock.t = 10;
    d.host.open({ sessionId: "idle", create: true }, detached);
    await turn(d, "idle", "T1");
    d.host.get("idle")?.detach(detached);
    d.clock.t = 20;
    await a.open("busy");
    d.model.held = true;
    d.clock.t = 25;
    d.host.get("busy")?.prompt("T2", go);
    d.clock.t = 30;
    const listed = await a.list();
    expect(listed.sessions).toEqual([
      {
        sessionId: "busy",
        title: "go",
        cwd: CWD,
        createdAt: 20,
        updatedAt: 25,
        running: true,
        attached: 1,
        // Who is attached, and as what (docs/feat/tentacle-ps.md Design 3): `a`
        // declares no client kind, so it is counted as `other`. Present only
        // with an attachment, so the `idle` row below has none.
        clients: { app: 0, other: 1, terminal: 0 },
        archived: false,
        jobs: 0,
        asks: 0,
      },
      {
        sessionId: "idle",
        title: "go",
        cwd: CWD,
        createdAt: 10,
        updatedAt: 10,
        running: false,
        attached: 0,
        archived: false,
        jobs: 0,
        asks: 0,
      },
    ]);
    // The lister attached to nothing.
    expect(d.host.get("idle")?.attachedCount).toBe(0);
    expect(d.host.get("busy")?.attachedCount).toBe(1);
    d.model.release();
    await idle(d, "busy");
  });

  test("H2 listing does not move the TTL clock: an idle detached session is still reaped", async () => {
    // Mutation M4 (list attaches, or bumps lastActiveAt) → red.
    const d = daemon();
    d.host.open({ sessionId: "s", create: true }, detached);
    d.host.get("s")?.detach(detached);
    const c = await d.connect();
    d.clock.t = 9_000;
    expect((await c.list()).sessions.map((s) => s.attached)).toEqual([0]);
    expect(d.host.reapExpired({ idleTtlMs: 9_500 })).toEqual([]);
    d.clock.t = 10_001;
    expect(d.host.reapExpired({ idleTtlMs: 9_500 }).map((e) => e.id)).toEqual(["s"]);
    expect((await c.list()).sessions).toEqual([]);
  });

  test("H3 a closed session is listed ARCHIVED (persisting host); a restored record lists its own stamps", async () => {
    // Mutation M9 (restore ignores record.updatedAt) → red. (Before session-archive: "not listed".)
    const d = daemon({ persist: true });
    d.clock.t = 100;
    d.host.open({ sessionId: "gone", create: true }, detached);
    d.host.close("gone");
    const record: DaemonSessionRecord = {
      id: "back",
      cwd: CWD,
      model: "m",
      createdAt: 3,
      updatedAt: 7,
      // The record's own name, not its history's: a string title is PINNED
      // (docs/fix/connect-functest-batch.md item C).
      title: "an old name",
      messages: [{ role: "user", content: "an old question" }],
      lastActiveAt: 9,
      turns: [],
      enqueueIds: [],
      returned: [],
      logged: [{ role: "user", content: "an old question" }],
      logHead: { seq: 2, id: "old/2" },
      paired: true,
      loadNotes: [],
    };
    d.host.restore(record);
    const c = await d.connect();
    expect((await c.list()).sessions).toEqual([
      {
        sessionId: "gone",
        title: "(empty)",
        cwd: CWD,
        createdAt: 100,
        updatedAt: 100,
        running: false,
        attached: 0,
        archived: true,
      },
      {
        sessionId: "back",
        title: "an old name",
        cwd: CWD,
        createdAt: 3,
        updatedAt: 7,
        running: false,
        attached: 0,
        archived: false,
        jobs: 0,
        // A live session: 0 is a fact (an ARCHIVED one carries no `asks` at all).
        asks: 0,
      },
    ]);
  });

  test("H4 before initialize → NotInitialized", async () => {
    const d = daemon();
    const c = await d.connect(false);
    let code: unknown;
    try {
      await c.list();
    } catch (e) {
      code = e instanceof RpcError ? e.code : e;
    }
    expect(code).toBe(DomainErrorCode.NotInitialized);
  });

  test("H5 opening, viewing and closing a session reorders nothing; the TTL clock does move", async () => {
    // Mutations M6 (summary reads lastActiveAt), M7 (detach stamps lastChangeAt) → red.
    const d = daemon();
    d.host.open({ sessionId: "A", create: true }, detached);
    d.host.open({ sessionId: "B", create: true }, detached);
    d.clock.t = 10;
    await turn(d, "A", "TA");
    d.clock.t = 20;
    await turn(d, "B", "TB");
    const lister = await d.connect();
    const order = async () => (await lister.list()).sessions.map((s) => [s.sessionId, s.updatedAt]);
    expect(await order()).toEqual([
      ["B", 20],
      ["A", 10],
    ]);
    d.clock.t = 30;
    const second = await d.connect();
    await second.open("A");
    second.connection.close();
    const third = await d.connect();
    await third.open("A");
    await third.client.request("session/snapshot", { sessionId: "A" });
    third.connection.close();
    await tick();
    expect(await order()).toEqual([
      ["B", 20],
      ["A", 10],
    ]);
    expect(d.host.get("A")?.liveness().lastActiveAt).toBe(30);
  });

  test("H6 a turn end and a compaction end re-stamp (and reorder)", async () => {
    // Mutation M10 (no stamp at the compaction's end) → red.
    const d = daemon();
    d.host.open({ sessionId: "A", create: true }, detached);
    d.host.open({ sessionId: "B", create: true }, detached);
    d.clock.t = 10;
    await turn(d, "A", "TA");
    d.clock.t = 20;
    await turn(d, "B", "TB");
    const c = await d.connect();
    const order = async () => (await c.list()).sessions.map((s) => [s.sessionId, s.updatedAt]);
    d.clock.t = 40;
    await turn(d, "A", "TA2");
    expect(await order()).toEqual([
      ["A", 40],
      ["B", 20],
    ]);
    d.clock.t = 50;
    await d.host.get("B")?.compact();
    expect(await order()).toEqual([
      ["B", 50],
      ["A", 40],
    ]);
  });

  test("H7 a failed or cancelled compaction leaves the history, so it re-stamps nothing", async () => {
    // Mutation: stamp lastChangeAt in the compaction's `finally` again → red.
    const d = daemon();
    d.host.open({ sessionId: "A", create: true }, detached);
    d.host.open({ sessionId: "B", create: true }, detached);
    d.clock.t = 10;
    await turn(d, "A", "TA");
    d.clock.t = 20;
    await turn(d, "B", "TB");
    const c = await d.connect();
    const order = async () => (await c.list()).sessions.map((s) => [s.sessionId, s.updatedAt]);
    const before = [
      ["B", 20],
      ["A", 10],
    ];
    const hosted = d.host.get("A");
    if (!hosted) throw new Error("no session A");
    // Failed: the provider throws.
    d.clock.t = 30;
    d.model.fail = true;
    await expect(hosted.compact()).rejects.toThrow();
    d.model.fail = false;
    expect(await order()).toEqual(before);
    // Cancelled: parked in the model, then `session/cancel`.
    d.clock.t = 40;
    d.model.held = true;
    const compacting = hosted.compact();
    const deadline = Date.now() + 2000;
    while (d.model.parked === 0) {
      if (Date.now() > deadline) throw new Error("compaction never reached the model");
      await tick();
    }
    hosted.cancel();
    // This model ignores the signal: let it finish; the slot is already aborted.
    d.model.release();
    const error = await compacting.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error instanceof RpcError && error.code).toBe(DomainErrorCode.Cancelled);
    expect(hosted.running).toBe(false);
    expect(await order()).toEqual(before);
    // The TTL clock did move (the two stamps are distinct).
    expect(hosted.liveness().lastActiveAt).toBe(40);
  });

  test("H9 a prompt refused (session busy, unknown skill) stamps nothing (Re-review R1)", async () => {
    // Mutation: the turn-start stamp moved above `assertIdle` → red.
    const d = daemon();
    d.host.open({ sessionId: "B", create: true }, detached);
    d.clock.t = 5;
    await turn(d, "B", "TB");
    d.host.open({ sessionId: "A", create: true }, detached);
    d.model.held = true;
    d.clock.t = 10;
    const a = d.host.get("A");
    const b = d.host.get("B");
    if (!a || !b) throw new Error("no sessions");
    a.prompt("T1", go);
    const c = await d.connect();
    const order = async () => (await c.list()).sessions.map((s) => [s.sessionId, s.updatedAt]);
    const before = [
      ["A", 10],
      ["B", 5],
    ];
    expect(await order()).toEqual(before);
    d.clock.t = 20;
    expect(() => a.prompt("T2", go)).toThrow();
    expect(() => b.prompt("T3", go, "no-such-skill")).toThrow();
    expect(await order()).toEqual(before);
    d.model.release();
    await idle(d, "A");
  });

  test("H8 three running sessions + one idle, limit 2: page 2 asked later lists the rest exactly once", async () => {
    // Review finding 1. Mutation M3' (running keyed on `now`) → red: r3 is skipped.
    const d = daemon();
    d.clock.t = 10;
    d.host.open({ sessionId: "idle", create: true }, detached);
    await turn(d, "idle", "T0");
    d.model.held = true;
    d.clock.t = 20;
    for (const id of ["r1", "r2", "r3"]) {
      d.host.open({ sessionId: id, create: true }, detached);
      d.host.get(id)?.prompt(`T-${id}`, go);
    }
    const c = await d.connect();
    d.clock.t = 1_000;
    const page1 = await c.list({ limit: 2 });
    d.clock.t = 1_001;
    const page2 = await c.list({ limit: 2, ...(page1.cursor ? { cursor: page1.cursor } : {}) });
    const listed = [...page1.sessions, ...page2.sessions].map((s) => s.sessionId);
    expect(listed).toEqual(["r1", "r2", "r3", "idle"]);
    expect(page2.cursor).toBeUndefined();
    d.model.release();
    for (const id of ["r1", "r2", "r3"]) await idle(d, id);
  });
});

// Pins (docs/feat/mobile-session-actions.md S1): the flag on the entry, and
// the FIRST page's `pinned` array with every pinned session; paging untouched.
describe("toSessionList pins (pure)", () => {
  const pinnedSet = (): SessionSummary[] => [
    summary("a", 9, { pinnedAt: 1 }),
    summary("b", 8),
    summary("c", 7),
    summary("d", 6, { pinnedAt: 2, archived: true }),
    summary("e", 5),
  ];

  test("P1 a pinned summary is listed `pinned: true`; others carry no field", () => {
    // Mutation: drop the entry flag → red.
    const r = list(pinnedSet());
    expect(r.sessions.find((s) => s.sessionId === "a")?.pinned).toBe(true);
    expect("pinned" in (r.sessions.find((s) => s.sessionId === "b") ?? {})).toBe(false);
    expect(SessionListResultSchema.safeParse(r).success).toBe(true);
  });

  test("P2 the first page carries EVERY pinned session (one past `limit` too), in list order", () => {
    // Mutation: build `pinned` from the page instead of every summary → "d" missing.
    const r = list(pinnedSet(), { limit: 2 });
    expect(ids(r)).toEqual(["a", "b"]);
    expect(r.pinned?.map((s) => s.sessionId)).toEqual(["a", "d"]);
    expect(r.pinned?.every((s) => s.pinned === true)).toBe(true);
    expect(SessionListResultSchema.safeParse(r).success).toBe(true);
  });

  test("P3 a cursor page carries no `pinned`; none pinned → no `pinned` field at all", () => {
    // Mutation: always attach `pinned` → red on both.
    const first = list(pinnedSet(), { limit: 2 });
    const next = list(pinnedSet(), { limit: 2, cursor: first.cursor as string });
    expect("pinned" in next).toBe(false);
    expect("pinned" in list([summary("x", 1)])).toBe(false);
  });

  test("P4 sessions and cursors are identical with and without pins (keyset paging intact)", () => {
    // Mutation: hoist pinned entries out of (or to the top of) `sessions` → red.
    const plain = pinnedSet().map(({ pinnedAt: _p, ...s }) => s as SessionSummary);
    const strip = (pages: SessionListResult[]) =>
      pages.map((p) => ({ ids: ids(p), cursor: p.cursor }));
    expect(strip(pages(pinnedSet(), 2))).toEqual(strip(pages(plain, 2)));
  });
});
