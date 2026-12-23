import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, utimesSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { type SessionRecord, projectKey } from "@tentacle/agent";
import { encodeOwnerMarker, parseStateFile } from "@tentacle/daemon";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  PROTOCOL_VERSION,
  SessionListResultSchema,
} from "@tentacle/protocol";
import { exitingArgv } from "../../../scripts/test/support/child-argv.ts";
import { decodeFiles, filesOf } from "../../daemon/test/support/daemon-store-spy.ts";
import { recordText } from "../../daemon/test/support/record-text.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { daemonStoreDir, startDaemon } from "../src/serve.ts";
import { laptopSessionStore, sessionStoreDir } from "../src/session-dirs.ts";
import { toolOutputStore } from "../src/wiring.ts";
import { saveFixture } from "./session-fixture.ts";

// `serve` persists its sessions on its own host and reloads them on start
// (docs/feat/daemon-side-persistence.md; the files: docs/feat/session-log-serve-store.md),
// over a REAL disk under a temp configDir. Each test names the mutation that
// must turn it red (AGENTS §9).

describe("serve persistence (end to end, real disk)", () => {
  let dir: string;
  let config: TentacleConfig;
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "serve-persist-"));
    for (const key of ["TENTACLE_CONFIG_DIR"]) saved[key] = process.env[key];
    process.env.TENTACLE_CONFIG_DIR = join(dir, "config"); // never the user's config
    config = await loadConfig({ cwd: dir, model: "default" });
  });

  afterEach(async () => {
    await rm(join(dir, "config", "daemon"), { recursive: true, force: true });
    await rm(join(dir, "config", "sessions"), { recursive: true, force: true });
  });

  afterAll(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });

  async function until(cond: () => boolean, ms = 3000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** A raw JSON-RPC client over the daemon's WebSocket. */
  async function client(url: string) {
    const ws = new WebSocket(url);
    const replies = new Map<number, { result?: unknown; error?: { code: number } }>();
    /** Every `session/update` notification's `update`, in arrival order. */
    const updates: Array<{ type: string } & Record<string, unknown>> = [];
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === "number") replies.set(msg.id, msg);
      else if (msg.method === "session/update") updates.push(msg.params.update);
    };
    await new Promise<void>((resolve) => {
      ws.onopen = () => resolve();
    });
    let id = 0;
    const request = async (method: string, params: unknown) => {
      const n = ++id;
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }));
      await until(() => replies.has(n));
      return replies.get(n);
    };
    await request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    return { ws, request, updates };
  }

  const seed = [
    { role: "user", content: "remember me" },
    { role: "assistant", content: "I will" },
  ];
  const serve = (cfg: TentacleConfig = config, notices: string[] = []) =>
    startDaemon(cfg, { host: "127.0.0.1", port: 0, onNotice: (l) => notices.push(l) });

  // A session on disk: its log `<id>.jsonl` and its state file `<id>.state.json`
  // (docs/feat/session-log-serve-store.md), in the directory the laptop shares
  // (docs/feat/remote-access-u0b.md D1). `daemonStoreDir` keeps only the
  // daemon-only state: `.lock`, `relay.json`, `deleted-sessions`.
  const storeDir = (cfg: TentacleConfig = config) => sessionStoreDir(cfg.configDir, cfg.cwd);
  /**
   * A session as the LAPTOP writes one (docs/feat/remote-access-u0b.md): its log
   * in the shared directory and NO sidecar — that absence is what makes it the
   * laptop's, and what the daemon must leave alone.
   */
  async function laptopWrites(id: string): Promise<void> {
    const record: SessionRecord = {
      id,
      cwd: config.cwd,
      model: config.model,
      createdAt: 1,
      updatedAt: 1000,
      title: { text: `title ${id}`, source: "user" },
      messages: [{ role: "user", content: `laptop ${id}` }],
    };
    const store = laptopSessionStore(storeDir());
    await saveFixture(store, record);
    await store.drain();
  }
  const logPath = (id: string) => join(storeDir(), `${id}.jsonl`);
  const statePath = (id: string) => join(storeDir(), `${id}.state.json`);
  const stateOf = async (id: string) =>
    JSON.parse(await readFile(statePath(id), "utf8")) as Record<string, unknown>;
  /** The session as a restart loads it (the real decoders over the two files). */
  const loadedOf = async (id: string) =>
    decodeFiles(id, {
      log: await readFile(logPath(id), "utf8"),
      state: await readFile(statePath(id), "utf8"),
    });

  test("A13 a session survives a serve restart; the daemon's copy is served on re-open", async () => {
    // Mutation: drop `sessionHost.restore` in startDaemon → UnknownSession after the restart.
    const first = await serve();
    const a = await client(first.url);
    const opened = await a.request("session/open", { sessionId: "s-e2e", messages: seed });
    expect(opened?.result).toMatchObject({ sessionId: "s-e2e", created: true });
    a.ws.close();
    await first.stop();
    expect(await readdir(storeDir())).toEqual(
      expect.arrayContaining(["s-e2e.jsonl", "s-e2e.state.json"]),
    );

    const notices: string[] = [];
    const second = await serve(config, notices);
    try {
      expect(notices.some((l) => l.startsWith("restored 1 session from"))).toBe(true);
      // OD4 reversed: reloading a store is a logged start phase, so a hop waits.
      expect(notices).toContain("starting: reloading 1 sessions");
      // Idle on reload: the operator is not told to answer a request that does not exist.
      expect(notices.some((l) => l.includes("resumed"))).toBe(false);
      const b = await client(second.url);
      const reopened = await b.request("session/open", { sessionId: "s-e2e" });
      expect(reopened?.result).toMatchObject({ created: false, resync: true });
      const snap = (await b.request("session/snapshot", { sessionId: "s-e2e" }))?.result as {
        messages: unknown[];
      };
      expect(snap.messages).toEqual(seed);
      // close ARCHIVES the daemon's record; only delete removes it.
      await b.request("session/close", { sessionId: "s-e2e" });
      b.ws.close();
    } finally {
      await second.stop();
    }
    const kept = await stateOf("s-e2e");
    expect(kept.archivedAt).toEqual(expect.any(Number));
    const third = await serve();
    try {
      const c = await client(third.url);
      expect((await c.request("session/delete", { sessionId: "s-e2e" }))?.result).toEqual({});
      c.ws.close();
    } finally {
      await third.stop();
    }
    const left = await readdir(storeDir());
    expect(left).not.toContain("s-e2e.jsonl");
    expect(left).not.toContain("s-e2e.state.json");
  });

  test("S1 a restart brings archived records back ARCHIVED (indexed, not live), live ones live; one list", async () => {
    // Mutation M8: the state-file loader drops archivedAt (an archived record restored live) → red.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "s-live", messages: seed });
    await a.request("session/open", { sessionId: "s-arch", messages: seed });
    await a.request("session/close", { sessionId: "s-arch" });
    a.ws.close();
    await first.stop();
    const archivedFile = await stateOf("s-arch");
    expect(archivedFile.format).toBe("tentacle-daemon-state");
    expect(archivedFile.schemaVersion).toBe(1); // DAEMON_STATE_VERSION
    expect(archivedFile.archivedAt).toEqual(expect.any(Number));

    const notices: string[] = [];
    const second = await serve(config, notices);
    try {
      expect(notices.some((l) => l.startsWith("restored 1 session, 1 archived, from"))).toBe(true);
      const b = await client(second.url);
      const result = (await b.request("session/list", {}))?.result;
      expect(SessionListResultSchema.safeParse(result).success).toBe(true);
      const byId = Object.fromEntries(
        (
          result as { sessions: { sessionId: string; archived: boolean; cwd: string }[] }
        ).sessions.map((s) => [s.sessionId, [s.archived, s.cwd]]),
      );
      expect(byId).toEqual({ "s-live": [false, config.cwd], "s-arch": [true, config.cwd] });
      // Not live: a plain open is refused as archived; the explicit reopen reads it from disk.
      const plain = await b.request("session/open", { sessionId: "s-arch" });
      expect(plain?.error?.code).toBe(DomainErrorCode.SessionArchived);
      const reopened = await b.request("session/open", { sessionId: "s-arch", reopen: true });
      expect(reopened?.result).toMatchObject({ created: false, resync: true });
      const snap = (await b.request("session/snapshot", { sessionId: "s-arch" }))?.result as {
        messages: unknown[];
      };
      expect(snap.messages).toEqual(seed);
      b.ws.close();
    } finally {
      await second.stop();
    }
    // Reopened = live again: its record lost the stamp.
    const after = await stateOf("s-arch");
    expect(after.archivedAt).toBeUndefined();
  });

  test("OD9 `reopen: id` (daemon --continue) brings THAT archived session back live; another stays archived", async () => {
    // docs/feat/remote-access-pair.md OD9. Mutation: ignore `options.reopen` →
    // `s-arch` is listed archived and its sidecar keeps the stamp.
    const first = await serve();
    const a = await client(first.url);
    for (const id of ["s-arch", "s-other"]) {
      await a.request("session/open", { sessionId: id, messages: seed });
      await a.request("session/close", { sessionId: id });
    }
    a.ws.close();
    await first.stop();
    expect((await stateOf("s-arch")).archivedAt).toEqual(expect.any(Number));

    const second = await startDaemon(config, {
      host: "127.0.0.1",
      port: 0,
      onNotice: () => {},
      reopen: "s-arch",
    });
    try {
      const b = await client(second.url);
      const listed = SessionListResultSchema.parse(
        (await b.request("session/list", {}))?.result,
      ).sessions;
      const byId = Object.fromEntries(listed.map((s) => [s.sessionId, s.archived]));
      expect(byId).toEqual({ "s-arch": false, "s-other": true });
      // Live: a plain open attaches (no `reopen` needed), with its history.
      const opened = await b.request("session/open", { sessionId: "s-arch" });
      expect(opened?.error).toBeUndefined();
      const snap = (await b.request("session/snapshot", { sessionId: "s-arch" }))?.result as {
        messages: unknown[];
      };
      expect(snap.messages).toEqual(seed);
      b.ws.close();
    } finally {
      await second.stop();
    }
    expect((await stateOf("s-arch")).archivedAt).toBeUndefined();
    expect((await stateOf("s-other")).archivedAt).toEqual(expect.any(Number));
  });

  test("OD9 `reopen` of a LAPTOP session (no sidecar) leaves its bytes untouched and never lists it", async () => {
    // §7: the daemon never loads a laptop session. Mutation: let `reopen` bypass
    // `reloadDecision` → a sidecar appears / it is listed.
    await laptopWrites("laptop-r");
    const before = await readFile(logPath("laptop-r"), "utf8");
    const daemon = await startDaemon(config, {
      host: "127.0.0.1",
      port: 0,
      onNotice: () => {},
      reopen: "laptop-r",
    });
    try {
      const c = await client(daemon.url);
      const listed = SessionListResultSchema.parse(
        (await c.request("session/list", {}))?.result,
      ).sessions;
      expect(listed).toEqual([]);
      c.ws.close();
    } finally {
      await daemon.stop();
    }
    expect(await readFile(logPath("laptop-r"), "utf8")).toBe(before);
    expect(await readdir(storeDir())).not.toContain("laptop-r.state.json");
  });

  test("S2 (FM 23) a legacy `<uid>.json` record is ignored silently and left byte-identical", async () => {
    // Owner: no conversion, no back-compat. Mutation: scan `*.json` → a notice / a restore.
    const record = {
      id: "s-v8",
      cwd: config.cwd,
      model: config.model,
      createdAt: 1,
      updatedAt: 2,
      title: "t",
      kind: "tentacle.daemon-session",
      schemaVersion: 8,
      lastActiveAt: 2,
      enqueueIds: [],
      turns: [],
      returned: [],
      messages: seed,
    };
    await mkdir(storeDir(), { recursive: true });
    const file = join(storeDir(), "s-v8.json");
    const text = JSON.stringify(record);
    await writeFile(file, text);
    const notices: string[] = [];
    const daemon = await serve(config, notices);
    try {
      expect(notices).toEqual([]);
      const c = await client(daemon.url);
      expect((await c.request("session/open", { sessionId: "s-v8" }))?.error?.code).toBe(
        DomainErrorCode.UnknownSession,
      );
      c.ws.close();
    } finally {
      await daemon.stop();
    }
    expect(await readFile(file, "utf8")).toBe(text);
  });

  test("T2 a daemon start beside a laptop session leaves it byte-identical (no aside, no state file, not listed)", async () => {
    // RED before the reload filter: the laptop's log was set aside (no state file =
    // "a session cut before its first save landed", the U0b repro). Mutation:
    // restore the `setAside` branch → red.
    const laptop = laptopSessionStore(storeDir());
    await laptopWrites("laptop-1");
    const before = await readFile(logPath("laptop-1"), "utf8");
    // An upload that landed before its first log write (D6): kept, never swept.
    const blobs = join(storeDir(), "laptop-blobs.attachments");
    await mkdir(blobs, { recursive: true });
    await writeFile(join(blobs, "a".repeat(64)), "png");

    const notices: string[] = [];
    const daemon = await serve(config, notices);
    try {
      const c = await client(daemon.url);
      const listed = SessionListResultSchema.parse(
        (await c.request("session/list", {}))?.result,
      ).sessions;
      expect(listed).toEqual([]);
      c.ws.close();
    } finally {
      await daemon.stop();
    }
    const names = await readdir(storeDir());
    expect(await readFile(logPath("laptop-1"), "utf8")).toBe(before);
    expect(names.some((n) => n.startsWith("laptop-1.stale-"))).toBe(false);
    expect(names).not.toContain("laptop-1.state.json");
    expect(await readdir(blobs)).toEqual(["a".repeat(64)]);
    expect(notices.filter((l) => l.includes("laptop-1"))).toEqual([]);
  });

  test("FM 25: a state file with no log (a remove cut between the two files) is removed", async () => {
    // Mutation: skip the orphan sweep → the state file stays.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "orphan", messages: seed });
    a.ws.close();
    await first.stop();
    await rm(logPath("orphan"));
    const second = await serve();
    await second.stop();
    expect(await readdir(storeDir())).not.toContain("orphan.state.json");
  });

  test("attachments-durable D3/T5 + U0b D6: a start sweeps a TOMBSTONED id's blob dir, keeps one with a log, keeps a laptop's upload", async () => {
    // Mutations: skip the blob sweep → `gone.attachments` stays; sweep dirs that
    // HAVE a log → `kept.attachments` is removed; sweep every blob orphan → `ghost`
    // (a laptop session's upload, or one that never wrote its log) is deleted.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "kept", messages: seed });
    await a.request("session/open", { sessionId: "gone", messages: seed });
    await a.request("session/delete", { sessionId: "gone" });
    a.ws.close();
    await first.stop();
    const blobId = "a".repeat(64);
    for (const id of ["kept", "ghost", "gone"]) {
      await mkdir(join(storeDir(), `${id}.attachments`), { recursive: true });
      await writeFile(join(storeDir(), `${id}.attachments`, blobId), "png");
    }
    const second = await serve();
    try {
      const names = await readdir(storeDir());
      expect(names).toContain("kept.jsonl");
      expect(names).toContain("kept.attachments");
      // No log, nobody's tombstone: kept, so no byte of a laptop upload is lost.
      expect(names).toContain("ghost.attachments");
      expect(names).not.toContain("gone.attachments");
      expect(await readdir(join(storeDir(), "kept.attachments"))).toEqual([blobId]);
    } finally {
      await second.stop();
    }
  });

  test("T2b a log of ANY header (newer, corrupt, current) with no state file is nobody's: ignored, untouched, no notice", async () => {
    // U0b supersedes FM 5's set-aside: without a sidecar the file is a LAPTOP
    // session, and the daemon does not read, block, sweep or move it. Mutation:
    // restore the `setAside` (or `block`) branch for a sidecar-less log → red.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "cut", messages: seed });
    a.ws.close();
    await first.stop();
    const goodLog = await readFile(logPath("cut"), "utf8");
    const nl = goodLog.indexOf("\n");
    const header = JSON.parse(goodLog.slice(0, nl)) as Record<string, unknown>;
    const body = goodLog.slice(nl + 1);
    await rm(logPath("cut"));
    await rm(statePath("cut"));
    const logs: Record<string, string> = {
      "newer-nostate": `${JSON.stringify({ ...header, id: "newer-nostate", schemaVersion: 99 })}\n${body}`,
      "corrupt-nostate": `{"format":"tentacle-session-log", broken\n${body}`,
      "current-nostate": `${JSON.stringify({ ...header, id: "current-nostate" })}\n${body}`,
    };
    for (const [id, text] of Object.entries(logs)) await writeFile(logPath(id), text);
    const notices: string[] = [];
    const second = await serve(config, notices);
    await second.stop();
    const names = await readdir(storeDir());
    for (const [id, text] of Object.entries(logs)) {
      expect(await readFile(logPath(id), "utf8")).toBe(text);
      expect(names.some((n) => n.startsWith(`${id}.stale-`))).toBe(false);
      expect(names).not.toContain(`${id}.state.json`);
      expect(
        notices.filter((l) => l.startsWith("skipped") && l.includes(`${sep}${id}.jsonl`)),
      ).toEqual([]);
    }
  });

  test("B7 a turn suspended at a restart is asked again over the wire; cancel converges on disk", async () => {
    // Mutation: drop `resume` from SessionHost.restore → no notice, no request, the turn is closed.
    // The record a serve leaves when it stops while `shell` waits for approval.
    const record = {
      id: "s-resume",
      cwd: config.cwd,
      model: config.model,
      createdAt: 1,
      updatedAt: 2,
      title: "t",
      lastActiveAt: 2,
      enqueueIds: [],
      returned: [],
      turns: [{ turnId: "T1" }],
      messages: [
        { role: "user", content: "say hi" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "shell", arguments: '{"command":"echo hi"}' }],
        },
      ],
      turn: {
        turnId: "T1",
        steering: [],
        steeringIds: [],
        pending: [{ toolCallId: "c1", tool: "shell", resumable: true, requestedAt: 2 }],
      },
    };
    await mkdir(storeDir(), { recursive: true });
    const files = filesOf(record as unknown as Parameters<typeof filesOf>[0]);
    await writeFile(logPath("s-resume"), files.log ?? "");
    await writeFile(statePath("s-resume"), files.state ?? "");
    const notices: string[] = [];
    const daemon = await serve(config, notices);
    try {
      expect(notices.some((l) => /restored 1 session .*1 resumed a turn waiting/.test(l))).toBe(
        true,
      );
      const c = await client(daemon.url);
      const opened = await c.request("session/open", { sessionId: "s-resume" });
      expect(opened?.result).toMatchObject({ created: false, resync: true });
      await until(() => c.updates.some((u) => u.type === "permission_request"));
      const ask = c.updates.find((u) => u.type === "permission_request");
      expect(ask).toMatchObject({ toolCallId: "c1", tool: "shell" });
      expect(c.updates.some((u) => u.type === "turn_start")).toBe(false);
      const snap = (await c.request("session/snapshot", { sessionId: "s-resume" }))?.result as {
        turn?: unknown;
      };
      expect(snap.turn).toEqual({ turnId: "T1" });
      // Cancel (no model call, nothing runs): the turn ends and the disk forgets it.
      // `session/cancel` is a notification.
      c.ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/cancel",
          params: { sessionId: "s-resume" },
        }),
      );
      await until(() => c.updates.some((u) => u.type === "turn_end"));
      expect(c.updates.find((u) => u.type === "turn_end")).toMatchObject({
        turnId: "T1",
        stopReason: "cancelled",
      });
      c.ws.close();
    } finally {
      await daemon.stop();
    }
    const after = await loadedOf("s-resume");
    expect(after.paired).toBe(true);
    expect(after.turn).toBeUndefined();
    expect(after.messages.at(-1)).toMatchObject({ role: "tool", toolCallId: "c1" });
    expect(after.turns).toEqual([{ turnId: "T1", end: { stopReason: "cancelled" } }]);
  });

  test("A11 unusable records are reported, left byte-identical, and never overwritten", async () => {
    // Mutation: skip either `persister.block` in startDaemon → opening that uid overwrites (then deletes) the file.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "good", messages: seed });
    a.ws.close();
    await first.stop();
    // (FM 22) Each bad session as its two files: the good one's, re-identified, then broken.
    const goodLog = await readFile(logPath("good"), "utf8");
    const goodState = await stateOf("good");
    const header = JSON.parse(goodLog.slice(0, goodLog.indexOf("\n"))) as Record<string, unknown>;
    const body = goodLog.slice(goodLog.indexOf("\n") + 1);
    const logFor = (id: string, over: Record<string, unknown> = {}) =>
      `${JSON.stringify({ ...header, id, ...over })}\n${body}`;
    const stateFor = (id: string, over: Record<string, unknown> = {}) =>
      JSON.stringify({ ...goodState, id, ...over });
    const bad: Record<string, { log: string; state: string }> = {
      truncated: { log: logFor("truncated"), state: stateFor("truncated").slice(0, 40) },
      "client-shaped": {
        log: logFor("client-shaped"),
        state: stateFor("client-shaped", { format: "tentacle.daemon-session" }),
      },
      // 10: past this build's DAEMON_STATE_VERSIONS {1…9} — 2 is the image-refs
      // version, 3 the scheduled-wakes one (docs/feat/cron-tool.md D6),
      // 4 workflow schedules, 5 session apps, 6 the ownership marker, 9 its
      // hand-over carry (docs/feat/hop-carry-schedules.md D2).
      newer: { log: logFor("newer"), state: stateFor("newer", { schemaVersion: 11 }) },
      "newer-log": { log: logFor("newer-log", { schemaVersion: 2 }), state: stateFor("newer-log") },
      foreign: { log: logFor("foreign", { cwd: "/another/project" }), state: stateFor("foreign") },
      "corrupt-log": {
        log: `${logFor("corrupt-log")}{"type":"message","not json\n`,
        state: stateFor("corrupt-log"),
      },
    };
    for (const [id, f] of Object.entries(bad)) {
      await writeFile(logPath(id), f.log);
      await writeFile(statePath(id), f.state);
    }

    const notices: string[] = [];
    const second = await serve(config, notices);
    try {
      const skipped = notices.filter((l) => l.startsWith("skipped "));
      // 6, not 7: a `host: "laptop"` marker is the laptop's session, ignored with no
      // notice since U0b (T6 below) — it is no longer an unusable record.
      expect(skipped).toHaveLength(6);
      const about = (id: string) => skipped.find((l) => l.includes(`${sep}${id}.jsonl`));
      expect(about("newer")).toMatch(
        /state file schemaVersion 11 is not 1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9 or 10/,
      );
      expect(about("newer-log")).toMatch(/session log schemaVersion 2 is not 1/);
      expect(about("foreign")).toMatch(/another project/);
      expect(about("client-shaped")).toMatch(/not a tentacle daemon state file/);
      expect(about("truncated")).toMatch(/the state file is not JSON/);
      expect(about("corrupt-log")).toMatch(/is not JSON/);
      expect(skipped.every((l) => l.endsWith("(left as is)"))).toBe(true);
      expect(notices.some((l) => l.startsWith("restored 1 session"))).toBe(true);
      // A client opening a skipped uid gets a session — in memory only.
      const b = await client(second.url);
      for (const sessionId of ["truncated", "newer", "corrupt-log"]) {
        const opened = await b.request("session/open", { sessionId, messages: seed });
        expect(opened?.result).toMatchObject({ created: true });
        await b.request("session/close", { sessionId });
      }
      b.ws.close();
    } finally {
      await second.stop();
    }
    for (const [id, f] of Object.entries(bad)) {
      expect(await readFile(logPath(id), "utf8")).toBe(f.log);
      expect(await readFile(statePath(id), "utf8")).toBe(f.state);
    }
  });

  test("R10 a record with a non-integer updatedAt is skipped loudly; session/list stays valid for the rest", async () => {
    // Review finding 2. Mutation: drop the integer check in `parseSidecar` → the
    // record loads, its entry carries 1.5 and the list fails the client's schema.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "good", messages: seed });
    a.ws.close();
    await first.stop();
    const goodLog = await readFile(logPath("good"), "utf8");
    const nl = goodLog.indexOf("\n");
    const header = JSON.parse(goodLog.slice(0, nl)) as Record<string, unknown>;
    await writeFile(
      logPath("bad-stamp"),
      `${JSON.stringify({ ...header, id: "bad-stamp" })}\n${goodLog.slice(nl + 1)}`,
    );
    const badText = JSON.stringify({ ...(await stateOf("good")), id: "bad-stamp", updatedAt: 1.5 });
    await writeFile(statePath("bad-stamp"), badText);

    const notices: string[] = [];
    const second = await serve(config, notices);
    try {
      const b = await client(second.url);
      const result = (await b.request("session/list", {}))?.result;
      // What a RemoteClient's peer checks: one bad entry would reject the whole page.
      expect(SessionListResultSchema.safeParse(result).success).toBe(true);
      expect(
        (result as { sessions: { sessionId: string }[] }).sessions.map((s) => s.sessionId),
      ).toEqual(["good"]);
      b.ws.close();
      // Hidden, never silently: the existing startup report names the file and why.
      expect(notices.find((l) => l.includes("bad-stamp.jsonl"))).toMatch(
        /^skipped .*"updatedAt" is not a non-negative integer \(left as is\)$/,
      );
      expect(notices.some((l) => l.startsWith("restored 1 session"))).toBe(true);
    } finally {
      await second.stop();
    }
    expect(await readFile(statePath("bad-stamp"), "utf8")).toBe(badText);
  });

  test("R6 the same project reached through a symlink restores its sessions", async () => {
    // Mutation: compare the record's cwd as a raw string → skipped as "another project".
    const { symlink } = await import("node:fs/promises");
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "via-link", messages: seed });
    a.ws.close();
    await first.stop();
    const link = join(dir, "..", `${basename(dir)}-link`);
    await symlink(dir, link);
    try {
      const notices: string[] = [];
      const second = await serve({ ...config, cwd: link }, notices);
      await second.stop();
      expect(notices.filter((l) => l.startsWith("skipped"))).toEqual([]);
      expect(notices.some((l) => l.startsWith("restored 1 session"))).toBe(true);
    } finally {
      await rm(link, { force: true });
    }
  });

  test("A12 one serve per project store: a second refuses; a dead holder is taken over; another project is free", async () => {
    // Mutation: skip `acquireStoreLock` → the second serve starts on the same store.
    const first = await serve();
    try {
      await expect(serve()).rejects.toThrow(
        new RegExp(`another tentacle daemon \\(pid ${process.pid}\\) owns`),
      );
      const otherCwd = join(dir, "other-project");
      await mkdir(otherCwd, { recursive: true });
      const other = await serve({ ...config, cwd: otherCwd });
      expect(daemonStoreDir({ ...config, cwd: otherCwd })).not.toBe(daemonStoreDir(config));
      await other.stop();
    } finally {
      await first.stop();
    }
    // Released on stop: a new serve starts.
    const again = await serve();
    await again.stop();
    // A startup failure AFTER the lock was taken (the port is busy) releases it.
    const holder = await serve();
    const otherCwd2 = join(dir, "busy-port-project");
    await mkdir(otherCwd2, { recursive: true });
    const busy = { ...config, cwd: otherCwd2 };
    const port = Number(new URL(holder.url).port);
    await expect(startDaemon(busy, { host: "127.0.0.1", port })).rejects.toThrow();
    await holder.stop();
    const afterFailure = await serve(busy); // Mutation: no `lock.release()` in the catch → refused.
    await afterFailure.stop();
    // A lock left by a dead process is stale.
    const child = Bun.spawn(exitingArgv());
    await child.exited;
    const dead = child.pid;
    await writeFile(join(daemonStoreDir(config), ".lock"), String(dead));
    const takeover = await serve();
    await takeover.stop();
  });

  test("a session/delete removes that session's spilled tool output (live and archived), not another's; close keeps it", async () => {
    // Mutation: drop `onSessionDeleted` from the daemon's SessionHost → the files stay.
    const first = await serve();
    const sink = toolOutputStore().forProject(config.cwd);
    const live = await sink.write("s-spill-live", "t", "1", "x");
    const arch = await sink.write("s-spill-arch", "t", "1", "x");
    const other = await sink.write("s-spill-other", "t", "1", "x");
    const a = await client(first.url);
    for (const id of ["s-spill-live", "s-spill-arch", "s-spill-other"]) {
      await a.request("session/open", { sessionId: id, messages: seed });
    }
    await a.request("session/close", { sessionId: "s-spill-arch" });
    expect(existsSync(arch ?? "")).toBe(true); // archived keeps its files (a reopen needs them)
    await a.request("session/delete", { sessionId: "s-spill-live" });
    await a.request("session/delete", { sessionId: "s-spill-arch" });
    await until(() => !existsSync(live ?? "") && !existsSync(arch ?? ""));
    expect(existsSync(other ?? "")).toBe(true);
    a.ws.close();
    await first.stop();
  });

  test("a daemon start sweeps spilled files past tools.outputRetentionDays, and keeps them for 0", async () => {
    // Mutation: drop `sweepToolOutput` from `reloadedHost` → the aged file stays.
    const sink = toolOutputStore().forProject(config.cwd);
    const aged = await sink.write("s-aged", "t", "1", "x");
    const old = new Date(Date.now() - 40 * 86_400_000);
    utimesSync(aged ?? "", old, old);
    const keep = await serve({ ...config, toolOutputRetentionDays: 0 });
    await keep.stop();
    expect(existsSync(aged ?? "")).toBe(true);
    const sweeper = await serve();
    await sweeper.stop();
    await until(() => !existsSync(aged ?? ""));
  });

  test("F1 a deleted session is never revived: its tombstone survives a restart (the Review's repro)", async () => {
    // Mutation: `delete` keeps no tombstone (or `serve` does not reload it) → the
    // reconnect is UnknownSession and the client's recreate builds it again.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "s-del", messages: seed });
    await a.request("session/open", { sessionId: "s-del-arch", messages: seed });
    await a.request("session/close", { sessionId: "s-del-arch" });
    expect((await a.request("session/delete", { sessionId: "s-del" }))?.result).toEqual({});
    expect((await a.request("session/delete", { sessionId: "s-del-arch" }))?.result).toEqual({});
    a.ws.close();
    await first.stop();
    const files = await readdir(storeDir());
    for (const id of ["s-del", "s-del-arch"]) {
      expect(files).not.toContain(`${id}.jsonl`);
      expect(files).not.toContain(`${id}.state.json`);
    }

    const second = await serve();
    try {
      const b = await client(second.url);
      for (const id of ["s-del", "s-del-arch"]) {
        // The offline client's reconnect, then its recreate from its own copy.
        for (const params of [
          { sessionId: id, since: { epoch: "e", seq: 3 } },
          { sessionId: id, messages: seed },
          { sessionId: id, create: true },
          { sessionId: id, reopen: true },
        ]) {
          expect((await b.request("session/open", params))?.error?.code).toBe(
            DomainErrorCode.SessionDeleted,
          );
        }
      }
      const listed = SessionListResultSchema.parse(
        (await b.request("session/list", {}))?.result,
      ).sessions;
      expect(listed).toEqual([]);
      // Idempotent, and a fresh id is unaffected.
      expect((await b.request("session/delete", { sessionId: "s-del" }))?.result).toEqual({});
      const fresh = await b.request("session/open", { sessionId: "s-other", create: true });
      expect(fresh?.result).toMatchObject({ created: true });
      b.ws.close();
    } finally {
      await second.stop();
    }
    expect(await readdir(storeDir())).not.toContain("s-del.jsonl");
  });

  test("R2-3 a garbled tombstone line is skipped WITH a start notice; the valid ones still hold", async () => {
    // Mutation: the load drops invalid lines without reporting them → no notice.
    const store = daemonStoreDir(config);
    await mkdir(store, { recursive: true });
    await writeFile(join(store, "deleted-sessions"), "s-gone\n../evil\n");
    const notices: string[] = [];
    const handle = await serve(config, notices);
    try {
      expect(notices.some((l) => l.includes("deleted-sessions") && l.includes("../evil"))).toBe(
        true,
      );
      const c = await client(handle.url);
      expect(
        (await c.request("session/open", { sessionId: "s-gone", create: true }))?.error?.code,
      ).toBe(DomainErrorCode.SessionDeleted);
      c.ws.close();
    } finally {
      await handle.stop();
    }
  });

  test("R2-4 an unreadable tombstone file → serve refuses to start (naming file and cause); a missing one is fine", async () => {
    // Mutation: the start only warns (the old behaviour) → startDaemon resolves.
    const store = daemonStoreDir(config);
    await mkdir(join(store, "deleted-sessions"), { recursive: true }); // exists, cannot be read (EISDIR)
    const error = await serve().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(join(store, "deleted-sessions"));
    expect((error as Error).message).toContain("EISDIR");
    // The lock was released: with the file gone, the next start works.
    await rm(join(store, "deleted-sessions"), { recursive: true });
    const handle = await serve();
    await handle.stop();
  });

  test("F1 a record left by a delete cut short (tombstone written, file not yet removed) is not restored", async () => {
    // Mutation: the start loop ignores the tombstones → the record is restored live.
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "s-half", messages: seed });
    a.ws.close();
    await first.stop();
    const logBytes = await readFile(logPath("s-half"), "utf8");
    const stateBytes = await readFile(statePath("s-half"), "utf8");
    const second = await serve();
    const b = await client(second.url);
    await b.request("session/delete", { sessionId: "s-half" });
    b.ws.close();
    await second.stop();
    // The crash window: the files are back as they were, the tombstone is on disk.
    await writeFile(logPath("s-half"), logBytes);
    await writeFile(statePath("s-half"), stateBytes);
    const notices: string[] = [];
    const third = await serve(config, notices);
    try {
      expect(notices.some((l) => l.startsWith("restored"))).toBe(false);
      const c = await client(third.url);
      expect((await c.request("session/open", { sessionId: "s-half" }))?.error?.code).toBe(
        DomainErrorCode.SessionDeleted,
      );
      c.ws.close();
    } finally {
      await third.stop();
    }
    // The interrupted removal is finished: both files.
    const left = await readdir(storeDir());
    expect(left).not.toContain("s-half.jsonl");
    expect(left).not.toContain("s-half.state.json");
  });

  test("T1 a session's files land in the shared directory; the daemon-only state stays in its own", async () => {
    // RED on main: the log and its state file were in `daemon/<key>/`. Mutation:
    // build the store on `daemonStoreDir` again → red.
    const relay = `{ "v": 1, "secret": "${"A".repeat(43)}" }\n`;
    await mkdir(daemonStoreDir(config), { recursive: true });
    await writeFile(join(daemonStoreDir(config), "relay.json"), relay);
    const first = await serve();
    const a = await client(first.url);
    await a.request("session/open", { sessionId: "s-dirs", messages: seed });
    await a.request("session/open", { sessionId: "s-gone", messages: seed });
    await a.request("session/delete", { sessionId: "s-gone" });
    a.ws.close();
    // The one-daemon-per-project lock and the tombstone are daemon-only state.
    expect(await readdir(daemonStoreDir(config))).toContain(".lock");
    expect(await readdir(storeDir())).not.toContain(".lock");
    await first.stop();
    expect(await readdir(storeDir())).toEqual(
      expect.arrayContaining(["s-dirs.jsonl", "s-dirs.state.json"]),
    );
    const own = await readdir(daemonStoreDir(config));
    expect(own).toContain("deleted-sessions");
    expect(own).toContain("relay.json");
    expect(own).not.toContain("s-dirs.jsonl");
    expect(own).not.toContain("s-dirs.state.json");
    // The phone's address survives a restart where it always lived (same id).
    expect(recordText(join(daemonStoreDir(config), "relay.json"))).toBe(relay);
    const again = await serve();
    await again.stop();
    expect(recordText(join(daemonStoreDir(config), "relay.json"))).toBe(relay);
    expect(await readdir(storeDir())).not.toContain("relay.json");
  });

  test("T5 a daemon open of a LAPTOP uid is refused; an absent uid still creates, the laptop's bytes are kept", async () => {
    // Mutation: drop the create check in `prepareOpen` (or make `laptopOwned`
    // always false) → the daemon writes its own log over the laptop's session.
    await laptopWrites("laptop-2");
    const before = await readFile(logPath("laptop-2"), "utf8");
    const daemon = await serve();
    try {
      const c = await client(daemon.url);
      for (const params of [
        { sessionId: "laptop-2", create: true },
        { sessionId: "laptop-2", messages: seed },
      ]) {
        expect((await c.request("session/open", params))?.error?.code).toBe(
          JsonRpcErrorCode.InvalidParams,
        );
      }
      expect(
        (await c.request("session/open", { sessionId: "free-1", create: true }))?.result,
      ).toMatchObject({ created: true });
      c.ws.close();
    } finally {
      await daemon.stop();
    }
    expect(await readFile(logPath("laptop-2"), "utf8")).toBe(before);
    expect(await readdir(storeDir())).not.toContain("laptop-2.state.json");
  });

  test("T6 the reload's three classes: a laptop marker ignored, a daemon marker ADOPTED (U0c), a unit restored", async () => {
    // Mutation: make `reloadDecision` load everything → the laptop's marker session
    // is loaded as the daemon's (and its log rewritten). U0c replaces the U0b D7
    // refusal: a `host: "daemon"` marker is a hand-over, so the reload CLAIMS it.
    const first = await serve();
    const a = await client(first.url);
    for (const id of ["class-laptop", "class-daemon", "class-unit"]) {
      await a.request("session/open", { sessionId: id, messages: seed });
    }
    a.ws.close();
    await first.stop();
    const head = (await stateOf("class-laptop")).logHead as { id: string; seq: number };
    const laptopMarker = encodeOwnerMarker({ id: "class-laptop", host: "laptop", logHead: head });
    // A hand-over is made at the log's tip (design 3): its OWN last entry.
    const daemonHead = (await stateOf("class-daemon")).logHead as { id: string; seq: number };
    const daemonMarker = encodeOwnerMarker({
      id: "class-daemon",
      host: "daemon",
      logHead: daemonHead,
    });
    await writeFile(statePath("class-laptop"), laptopMarker);
    await writeFile(statePath("class-daemon"), daemonMarker);
    const bytes = {
      "class-laptop": [await readFile(logPath("class-laptop"), "utf8"), laptopMarker] as const,
      "class-daemon": [await readFile(logPath("class-daemon"), "utf8"), daemonMarker] as const,
    };
    const notices: string[] = [];
    const second = await serve(config, notices);
    try {
      // The unit AND the adopted hand-over are live: one count, no skip notice.
      expect(notices.some((l) => l.startsWith("restored 2 sessions from"))).toBe(true);
      // A `host: "laptop"` marker: nobody's notice, nothing touched, not listed.
      expect(notices.filter((l) => l.includes("class-laptop"))).toEqual([]);
      expect(notices.filter((l) => l.startsWith("skipped ") && l.includes("class-daemon"))).toEqual(
        [],
      );
      const c = await client(second.url);
      const listed = SessionListResultSchema.parse(
        (await c.request("session/list", {}))?.result,
      ).sessions.map((s) => s.sessionId);
      expect([...listed].sort()).toEqual(["class-daemon", "class-unit"]);
      // The claim landed: the hand-over is the daemon's own UNIT now (D3), and
      // the log CONTINUES the laptop's lineage (a restore's `reload` base whose
      // `prev` is the marker's head), never a fresh, unlinked one.
      const claimed = parseStateFile(
        await readFile(statePath("class-daemon"), "utf8"),
        "class-daemon",
      );
      expect(claimed.ok && claimed.value.kind).toBe("unit");
      const bases = (await readFile(logPath("class-daemon"), "utf8"))
        .split("\n")
        .filter((line) => line.includes('"type":"base"'))
        .map((line) => JSON.parse(line) as { reason: string; seq: number; prev?: string });
      expect(bases.at(-1)).toMatchObject({
        reason: "reload",
        seq: daemonHead.seq + 1,
        prev: daemonHead.id,
      });
      c.ws.close();
    } finally {
      await second.stop();
    }
    // The laptop's marker session: byte-identical, both files.
    const [laptopLog, laptopState] = bytes["class-laptop"];
    expect(await readFile(logPath("class-laptop"), "utf8")).toBe(laptopLog);
    expect(await readFile(statePath("class-laptop"), "utf8")).toBe(laptopState);
  });
});

describe("the store an old `tentacle serve` wrote (docs/feat/serve-to-daemon.md D3)", () => {
  // Bytes written by the pre-rename daemon (schema 1), one live and one archived
  // session; only the header's cwd is filled in. Mutations: `"daemon"` →
  // `"serve"` in `daemonStoreDir`; `DAEMON_STATE_FORMAT` → `"tentacle-serve-state"`.
  const ts = 1795981160214;
  const capabilities = `{"disabledMcp":[],"disabledSkills":["tentacle","tentacle-a2a","tentacle-workflows"],"disabledTools":["browser_click","browser_close","browser_console","browser_net","browser_open","browser_read","browser_shot","browser_tabs","browser_type"]}`;
  const session = (
    cwd: string,
    id: string,
    inc: string,
    text: string,
    archived: boolean,
  ): Record<string, string> => {
    const at = (seq: number) => `"seq":${seq},"id":"${inc}/${seq}"`;
    const chained = (seq: number) => `${at(seq)},"prev":"${inc}/${seq - 1}","ts":${ts}}`;
    const log = [
      `{"format":"tentacle-session-log","schemaVersion":1,"id":"${id}","cwd":${JSON.stringify(cwd)},"model":"default","createdAt":${ts}}`,
      `{"type":"base","critical":true,"inc":"${inc}","reason":"seed","count":2,${at(1)},"ts":${ts}}`,
      `{"type":"message","critical":true,"message":{"role":"user","content":"${text}"},${chained(2)}`,
      `{"type":"message","critical":true,"message":{"role":"assistant","content":"ok"},${chained(3)}`,
      `{"type":"title","title":{"text":"${text}","source":"auto"},${chained(4)}`,
      `{"type":"capabilities","capabilities":${capabilities},${chained(5)}`,
      "",
    ].join("\n");
    const stamp = archived ? `,"archivedAt":${ts + 10}` : "";
    const state = `{"format":"tentacle-daemon-state","schemaVersion":1,"id":"${id}","logHead":{"seq":5,"id":"${inc}/5"},"k":2,"tail":[],"lastActiveAt":${ts},"updatedAt":${ts},"title":"${text}","turns":[],"enqueueIds":[],"returned":[]${stamp}}\n`;
    return { [`${id}.jsonl`]: log, [`${id}.state.json`]: state };
  };

  /** The runbook's move (docs/feat/remote-access-u0b.md): session files only, `relay.json` stays. */
  async function runbookMove(from: string, to: string): Promise<void> {
    await mkdir(to, { recursive: true });
    for (const name of await readdir(from)) {
      if (/^(relay\.json|deleted-sessions|\.lock)$/.test(name)) continue;
      await rename(join(from, name), join(to, name));
    }
  }

  const listed = async (url: string) => {
    const ws = new WebSocket(url);
    const replies: Array<{ id?: number; result?: unknown }> = [];
    ws.onmessage = (event) => {
      replies.push(JSON.parse(String(event.data)));
    };
    await new Promise<void>((resolve) => {
      ws.onopen = () => resolve();
    });
    let n = 0;
    const request = async (method: string, params: unknown) => {
      const id = ++n;
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      const deadline = Date.now() + 3000;
      while (!replies.some((r) => r.id === id)) {
        if (Date.now() > deadline) throw new Error(`no reply to ${method}`);
        await new Promise((r) => setTimeout(r, 10));
      }
      return replies.find((r) => r.id === id)?.result;
    };
    await request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    const result = SessionListResultSchema.parse(await request("session/list", {}));
    ws.close();
    return result.sessions.map((s) => ({
      id: s.sessionId,
      title: s.title,
      archived: s.archived === true,
    }));
  };

  test("T7 an older daemon's folder is NOT read: counted in one start notice, every byte kept; the runbook's move restores it", async () => {
    // RED on main: the old folder was the live store (both sessions restored in
    // place). Mutation: point the store back at `daemonStoreDir` → red.
    const dir = await mkdtemp(join(tmpdir(), "serve-golden-"));
    const savedDir = process.env.TENTACLE_CONFIG_DIR;
    process.env.TENTACLE_CONFIG_DIR = join(dir, "config");
    try {
      const config = await loadConfig({ cwd: dir, model: "default" });
      // The literal path, not `daemonStoreDir`: where the OLD daemon wrote.
      const store = join(config.configDir, "daemon", projectKey(config.cwd));
      const sessions = sessionStoreDir(config.configDir, config.cwd);
      await mkdir(store, { recursive: true });
      const written = {
        ...session(
          config.cwd,
          "golden-live",
          "543b3ab4-46bf-40c6-93c4-cf970e7d5108",
          "the live one",
          false,
        ),
        ...session(
          config.cwd,
          "golden-archived",
          "965fa2bf-80d9-40ab-b90e-3254cd83a3f3",
          "the archived one",
          true,
        ),
      };
      for (const [name, bytes] of Object.entries(written)) {
        await writeFile(join(store, name), bytes);
      }
      const relay = `{ "v": 1, "secret": "${"A".repeat(43)}" }\n`;
      await writeFile(join(store, "relay.json"), relay);

      // 1. Nothing of it is loaded, opened, moved or written: one notice, counting it.
      const notices: string[] = [];
      const server = await startDaemon(config, {
        host: "127.0.0.1",
        port: 0,
        onNotice: (l) => notices.push(l),
      });
      try {
        expect(await listed(server.url)).toEqual([]);
      } finally {
        await server.stop();
      }
      const counted = notices.find((l) => l.includes("of an older tentacle daemon in"));
      expect(counted).toContain(join(store, ""));
      expect(counted).toMatch(/^2 sessions /);
      expect(counted).toContain(sessions);
      for (const [name, bytes] of Object.entries(written)) {
        expect(await readFile(join(store, name), "utf8")).toBe(bytes);
        expect(await readdir(store)).not.toContain(`${name}.aside`);
      }
      expect(await readdir(store)).toEqual(
        expect.arrayContaining(["relay.json", "golden-live.jsonl"]),
      );
      expect(await readdir(sessions).catch(() => [])).not.toContain("golden-live.jsonl");
      expect(recordText(join(store, "relay.json"))).toBe(relay);

      // 2. The runbook's move, then the same sessions are the daemon's again: same
      // uids, the archived one stays archived, the relay file is still in place.
      await runbookMove(store, sessions);
      expect(recordText(join(store, "relay.json"))).toBe(relay);
      const after: string[] = [];
      const moved = await startDaemon(config, {
        host: "127.0.0.1",
        port: 0,
        onNotice: (l) => after.push(l),
      });
      try {
        expect((await listed(moved.url)).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
          { id: "golden-archived", title: "the archived one", archived: true },
          { id: "golden-live", title: "the live one", archived: false },
        ]);
      } finally {
        await moved.stop();
      }
      expect(after.some((l) => l.includes("of an older tentacle daemon in"))).toBe(false);
      // A load rewrites a LIVE log's segment (a `reload` base; same header, same
      // messages); an archived session's files are not touched at all.
      for (const [name, bytes] of Object.entries(written)) {
        if (name.startsWith("golden-archived")) {
          expect(await readFile(join(sessions, name), "utf8")).toBe(bytes);
        }
      }
      const live = (await readFile(join(sessions, "golden-live.jsonl"), "utf8")).split("\n");
      expect(live[0]).toBe(written["golden-live.jsonl"]?.split("\n")[0] ?? "");
      expect(live.join("\n")).toContain('{"role":"user","content":"the live one"}');
    } finally {
      if (savedDir === undefined) Reflect.deleteProperty(process.env, "TENTACLE_CONFIG_DIR");
      else process.env.TENTACLE_CONFIG_DIR = savedDir;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
