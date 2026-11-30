import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import { ChannelError } from "@tentacle/client";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequester,
  type StreamEvent,
} from "@tentacle/core";
import {
  Connection,
  LogSessionStore,
  SessionHost,
  SessionPersister,
  parseStateFile,
} from "@tentacle/daemon";
import { ToolRegistry, shellTool } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import type { HopSpec, SessionController } from "@tentacle/tui";
import { stripped } from "../../daemon/test/support/model-prompt.ts";
import type { TentacleConfig } from "../src/config.ts";
import { createHopRuntime } from "../src/hop-runtime.ts";
import { createHopTargets } from "../src/hop-targets.ts";
import { type LocalRuntime, createLocalRuntime } from "../src/local-runtime.ts";
import { DAEMON_TOKEN_REFUSAL } from "../src/serve-pick.ts";
import type { HopBuilt, HopOwner } from "../src/session-hop.ts";
import { SessionSaver } from "../src/session-saver.ts";

// docs/feat/remote-access-ra3.md T3/T4(a)/T6/T8: the daemon HOP end to end —
// the REAL facade, the REAL `daemonTarget`, a REAL `serve` `SessionHost` with a
// persister on the SAME directory as the laptop's view (the
// `daemon/test/release-adopt.test.ts` rig).
//
// The property: the SAME file changes owner, `messages` never cross the wire,
// while exposed the laptop saves nothing, and a hop that fails before the adopt
// leaves the laptop's copy byte-identical.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "remote-control-hop-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

/** Answers every request with `reply`, and records what it was shown. */
class Reply implements ModelProvider {
  readonly id = "reply";
  readonly seen: string[][] = [];
  constructor(private readonly reply: string) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push(request.messages.map((m) => `${m.role}:${stripped(String(m.content))}`));
    yield { type: "text", delta: this.reply };
    yield { type: "done" };
  }
}

const drain = async (gen: AsyncIterable<unknown>): Promise<void> => {
  for await (const _ of gen) {
    // consume
  }
};

const sessionsDir = (): string => join(dir, "sessions");

function config(): TentacleConfig {
  return {
    cwd: dir,
    configDir: join(dir, "config"),
    model: "qwen3",
    models: {},
    subagentModels: {},
    selectableModels: [],
    contextWindow: 128000,
    contextAwareness: { enabled: true, stepPercent: 1 },
    contextReset: { enabled: true, maxPerMessage: -1 },
    contextPrune: {
      enabled: false,
      pruneAtPercent: 60,
      minGainPercent: 15,
      keepRecentRounds: 6,
      pruneOutputChars: 2000,
    },
    toolExecution: { mode: "read-only", maxParallel: 8 },
    engine: "docker",
  } as unknown as TentacleConfig;
}

/**
 * A `serve` daemon: one `SessionHost`, a NEW channel pair per dial (a redial is
 * a second connection to the same host). `persist: false` is the bare worker
 * stand-in — it keeps nothing, so the laptop's saver is the only writer.
 */
function serve(model: ModelProvider, persist: boolean, tools?: ToolRegistry, maxSessions?: number) {
  const persister = persist
    ? new SessionPersister({
        store: new LogSessionStore(sessionsDir()),
        cwd: dir,
        model: "m",
        onError: () => {},
      })
    : undefined;
  const host = new SessionHost({
    defaultCwd: dir,
    ...(persister === undefined ? {} : { persister }),
    ...(maxSessions === undefined ? {} : { maxSessions }),
    createAgent: () => ({
      agent: new Agent({ model, tools: tools ?? new ToolRegistry(), env, systemPrompt: "sys" }),
      permissions: new PermissionBroker(),
    }),
  } as ConstructorParameters<typeof SessionHost>[0]);
  const connections: Connection[] = [];
  const dial = async (): Promise<DuplexChannel> => {
    const [daemonCh, clientCh] = createChannelPair();
    const connection = new Connection(daemonCh, host);
    // The pair's close IS this rig's socket close, and production's socket close
    // calls `connection.close()` (daemon/src/ws-server.ts:444) — its DETACH. The
    // `Connection` itself only sees a channel close through the peer, which
    // rejects the pending requests but learns nothing about detaching.
    daemonCh.setOnClose(() => connection.close());
    connections.push(connection);
    return clientCh;
  };
  return {
    host,
    dial,
    close: () => {
      for (const c of connections) c.close();
    },
  };
}

const filesIn = async (): Promise<string[]> =>
  (await readdir(sessionsDir(), { recursive: true }).catch(() => []))
    .map(String)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => f.split("/").at(-1) ?? f);

/** The TUI's controller type has no `flushed`; a persisting one does. */
const flushed = async (ctl: SessionController): Promise<void> => {
  await (ctl as { flushed?: () => Promise<void> }).flushed?.();
};

/** Wait for an async condition; THROWS on a timeout (AGENTS §9: never a fixed sleep). */
async function untilAsync(pred: () => Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`untilAsync: timed out after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * A dial's client end with ONE request's answer LOST: the frame the daemon
 * sent back is dropped and the link goes down (a lost answer, never a lost
 * request). Everything else crosses, and a redial is a fresh pair.
 */
function lossy(inner: DuplexChannel, method: string): DuplexChannel {
  let handler: ((data: string) => void) | null = null;
  let closeHandler: (() => void) | null = null;
  let watching: string | null = null;
  inner.setOnClose(() => closeHandler?.());
  inner.setOnMessage((data) => {
    let dropped = false;
    try {
      const frame = JSON.parse(data) as { id?: string | number; method?: string; result?: unknown };
      if (watching !== null && String(frame.id) === watching && frame.method === undefined) {
        watching = null;
        dropped = true;
      }
    } catch {
      // not JSON: pass it on, the peer says what it is
    }
    if (dropped) {
      inner.close(); // the answer is gone; the link that would carry it too
      return;
    }
    handler?.(data);
  });
  return {
    send: (data) => {
      try {
        const frame = JSON.parse(data) as { id?: string | number; method?: string };
        if (frame.method === method) {
          watching = String(frame.id);
        }
      } catch {
        // not JSON: nothing to watch
      }
      inner.send(data);
    },
    close: () => inner.close(),
    setOnMessage: (next) => {
      handler = next;
    },
    setOnClose: (next) => {
      closeHandler = next;
    },
  };
}

/** The daemon target with its FIRST `adopt` failing (the claim's answer lost). */
function firstAdoptFails(built: HopBuilt): HopBuilt {
  let first = true;
  return {
    ...built,
    runtime: {
      ...built.runtime,
      adopt: async (id: string) => {
        if (first) {
          first = false;
          throw new Error("no answer");
        }
        return built.runtime.adopt(id);
      },
    },
  };
}

const DAEMON: HopSpec = { target: "daemon", keep: true };
const LOCAL: HopSpec = { target: "local", keep: true };

/** The project's daemon record, as `readDaemonRecords` would leave one here. */
const record = () => ({
  pid: process.pid,
  host: "127.0.0.1",
  port: 4571,
  tls: false,
  cwd: dir,
  startedAt: Date.now(),
});

async function setup(
  opts: {
    readonly records?: () => Promise<unknown[]>;
    /**
     * Wraps the real daemon dial (a fault between us and the daemon): given the
     * real one, answer the dial this hop's target runtime uses.
     */
    readonly dial?: (real: () => Promise<DuplexChannel>) => () => Promise<DuplexChannel>;
    /** The laptop store's flips, overridden (a factory, so the store is reachable). */
    readonly owner?: (store: LogSessionStore) => Partial<HopOwner>;
    /** Wrap the built daemon target (a fault in its `adopt`). */
    readonly wrapDaemon?: (built: HopBuilt) => HopBuilt;
    /** Wrap the initial (worker) runtime (a forced `freeze`/`ownUse` answer). */
    readonly wrapInitial?: (runtime: LocalRuntime) => LocalRuntime;
    /** The target daemon's tools (T7's ask), and the broker's requester. */
    readonly targetTools?: ToolRegistry;
    readonly ask?: PermissionRequester;
    /** The target daemon's `maxSessions` (T4(c): its cap refuses the adopt). */
    readonly targetMax?: number;
  } = {},
) {
  const store = new LogSessionStore(sessionsDir(), { laptop: true });
  const notices: string[] = [];
  const saver = new SessionSaver(store, (text) => notices.push(text));
  const permissions = new PermissionBroker();
  if (opts.ask) {
    permissions.setRequester(opts.ask);
  }
  const oldDaemon = serve(new Reply("reply-A"), false);
  const targetModel = new Reply("reply-B");
  const target = serve(targetModel, true, opts.targetTools, opts.targetMax);
  const localDaemon = serve(new Reply("reply-C"), false);

  const runtimeOn = async (
    dial: () => Promise<DuplexChannel>,
  ): Promise<Awaited<ReturnType<typeof createLocalRuntime>>> =>
    createLocalRuntime({
      channel: await dial(),
      channelFactory: dial,
      disposeTransport: () => {},
      permissions,
      saver,
      cwd: dir,
      model: "m",
      resume: null,
    });

  const initialChannel = await oldDaemon.dial();
  const initialReal = await createLocalRuntime({
    channel: initialChannel,
    disposeTransport: () => oldDaemon.close(),
    permissions,
    saver,
    cwd: dir,
    model: "m",
    resume: null,
  });
  const initial = opts.wrapInitial ? opts.wrapInitial(initialReal) : initialReal;

  // The daemon target is the REAL factory; the LOCAL target is a stand-in that
  // needs no worker process (the facade's contract is the same build/rollback).
  const realDial = async (): Promise<DuplexChannel> => target.dial();
  const dialToDaemon = opts.dial ? opts.dial(realDial) : realDial;

  // The daemon target is the REAL factory; the LOCAL target is a stand-in that
  // needs no worker process (the facade's contract is the same build/rollback).
  const realTargets = createHopTargets({
    config: config(),
    shared: { permissions, saver },
    status: () => {},
    notify: () => {},
    host: () => {
      throw new Error("no engine in this rig");
    },
    daemonRecords: (opts.records ?? (async () => [record()])) as never,
    dialDaemon: (() => dialToDaemon) as never,
  });

  const overrides = opts.owner?.(store) ?? {};
  const facade = createHopRuntime({
    initial,
    startup: { place: { kind: "local" }, daemonInPod: false },
    shared: { permissions, saver },
    load: (uid) => store.load(uid),
    owner: {
      handToDaemon: overrides.handToDaemon ?? ((uid) => store.handToDaemon(uid)),
      takeBack: overrides.takeBack ?? ((uid, head) => store.takeBack(uid, head)),
      ownerOf: overrides.ownerOf ?? ((uid) => store.ownerOf(uid)),
    },
    build: async (spec, shared, id, buildOpts) => {
      if (spec.target === "daemon" || spec.target === "attach" || spec.target === "container") {
        const built = await realTargets(spec, id, buildOpts);
        if (opts.wrapDaemon === undefined || built.kind !== "built") {
          return built;
        }
        return { kind: "built", built: opts.wrapDaemon(built.built) };
      }
      const runtime = await runtimeOn(() => localDaemon.dial());
      return {
        kind: "built",
        built: {
          runtime,
          place: { kind: "local" },
          folder: "local",
          daemonInPod: false,
          preexisting: false,
          rollback: async () => {
            await runtime.dispose();
          },
        },
      };
    },
    status: () => {},
  });
  return {
    store,
    saver,
    notices,
    facade,
    target,
    targetModel,
    permissions,
    initial: initialReal,
    /** The worker link down: a request on it is never answered. */
    closeInitial: () => initialChannel.close(),
  };
}

/** A live laptop session with one landed turn, and its uid. */
async function landed(
  rig: Awaited<ReturnType<typeof setup>>,
): Promise<{ tui: SessionController; uid: string }> {
  const tui = rig.facade.createSession();
  const uid = tui.sessionId;
  if (!uid) throw new Error("no uid");
  await drain(tui.send("KEYWORD=ANANAS-42"));
  await flushed(tui);
  await rig.saver.drain();
  await rig.store.drain();
  return { tui, uid };
}

const sidecarOf = async (uid: string) =>
  parseStateFile(
    await readFile(join(sessionsDir(), `${uid}.state.json`), "utf8").catch(() => ""),
    uid,
  );

describe("T3 local → daemon: the SAME file changes owner", () => {
  test("the flip + the adopt move the session; a prompt on the daemon continues ONE file", async () => {
    // Mutation: `daemonTarget` keeping RA1's refusal → the hop never moves.
    const rig = await setup();
    const { uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    if (outcome.kind !== "moved") throw new Error(`not moved: ${outcome.notice}`);

    // The sidecar is a UNIT: the daemon claimed it before it answered (D3).
    const state = await sidecarOf(uid);
    expect(state.ok && state.value.kind).toBe("unit");
    // The daemon lists it, and the laptop's later reads say it is not ours.
    expect(rig.target.host.list({}).sessions.map((s) => s.sessionId)).toContain(uid);
    expect(await rig.store.ownerOf(uid)).toBe("daemon");

    // A prompt on the ADOPTED controller continues the same file, and the model
    // sees the pre-hop history (no `messages` crossed the wire: the daemon read them).
    await drain(outcome.controller.send("what is the keyword?"));
    await flushed(outcome.controller);
    const last = rig.targetModel.seen.at(-1) ?? [];
    expect(last.slice(0, 3)).toEqual(["system:sys", "user:KEYWORD=ANANAS-42", "assistant:reply-A"]);
    expect(last.at(-1)).toBe("user:what is the keyword?");
    expect(await filesIn()).toEqual([`${uid}.jsonl`]);
    expect((await readdir(sessionsDir())).filter((f) => f.includes(".aside"))).toEqual([]);
    await rig.facade.dispose();
  });
});

describe("T4(a) local → daemon refusals: nothing is touched", () => {
  test("no daemon → one refusal naming `tentacle daemon`; the copy is byte-identical", async () => {
    const rig = await setup({ records: async () => [] });
    const { uid } = await landed(rig);
    const before = await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8");
    const outcome = await rig.facade.hop(DAEMON, uid);
    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" ? outcome.notice : "").toBe(
      "not moved: no tentacle daemon runs for this folder — start one: tentacle daemon",
    );
    expect(await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8")).toBe(before);
    expect(await sidecarOf(uid)).toMatchObject({ ok: false });
    expect(rig.facade.target().place).toEqual({ kind: "local" });
    await rig.facade.dispose();
  });

  test("a 401 at the dial → the ONE token refusal (D7)", async () => {
    // The record is `found` (a loopback daemon started WITH --token looks the
    // same); the dial is what says otherwise.
    const rig = await setup({
      records: async () => [
        { pid: process.pid, host: "::1", port: 1, startedAt: Date.now(), tls: false, cwd: dir },
      ],
      dial: () => async () => {
        throw new ChannelError("unauthorized", "401");
      },
    });
    const { uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    expect(outcome.kind === "failed" ? outcome.notice : "").toBe(
      `not moved: ${DAEMON_TOKEN_REFUSAL}`,
    );
    expect(await sidecarOf(uid)).toMatchObject({ ok: false });
    await rig.facade.dispose();
  });
});

describe("T4(b) local → daemon: a BUSY worker refuses before any flip (D8)", () => {
  const busy =
    (own: { running?: boolean; jobs?: number; schedules?: number } | null) => async () => {
      if (own === null) return null;
      return {
        own: {
          running: own.running ?? false,
          jobs: own.jobs ?? 0,
          attached: 1,
          schedules: own.schedules ?? 0,
        },
        others: 0,
      };
    };

  const rows: {
    name: string;
    own: { running?: boolean; jobs?: number; schedules?: number } | null;
    notice: string;
  }[] = [
    {
      name: "a turn is running",
      own: { running: true },
      notice: "not moved: a turn is still running in the local agent",
    },
    {
      name: "a background job or sub-agent",
      own: { jobs: 2 },
      notice: "not moved: a background job or sub-agent is still running",
    },
    {
      name: "an armed scheduled wake",
      own: { schedules: 1 },
      notice: "not moved: a scheduled wake is armed — the daemon would not get it",
    },
    {
      name: "an unreadable list",
      own: null,
      notice: "not moved: can't tell what the local agent is still doing",
    },
  ];

  for (const row of rows) {
    test(`${row.name} → refused, no marker, nothing on the daemon`, async () => {
      // Mutation: drop each `busy.*` clause (or the `use === null` refusal) →
      // the hop proceeds to `handToDaemon` and this row's notice/sidecar go red.
      const rig = await setup({ wrapInitial: (rt) => ({ ...rt, ownUse: busy(row.own) }) });
      const { uid } = await landed(rig);
      const before = await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8");
      const outcome = await rig.facade.hop(DAEMON, uid);
      expect(outcome.kind === "failed" ? outcome.notice : "").toBe(row.notice);
      expect(await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8")).toBe(before);
      expect(await sidecarOf(uid)).toMatchObject({ ok: false });
      expect(rig.target.host.list({}).sessions.map((s) => s.sessionId)).not.toContain(uid);
      expect(rig.facade.target().place).toEqual({ kind: "local" });
      await rig.facade.dispose();
    });
  }
});

describe("T4(c) local → daemon: an adopt the daemon refuses is taken back", () => {
  test("the daemon is at capacity → `takeBack`, a laptop marker, and the worker saves again", async () => {
    // Mutation: skip `takeBack` (assume the daemon has it) → the worker's next
    // save is refused by the store and this row's file/marker go red.
    const rig = await setup({ targetMax: 1 });
    const { tui, uid } = await landed(rig);
    // Somebody else's live session already fills the daemon.
    rig.target.host.open({ sessionId: "another", create: true }, { send: () => {} });
    const outcome = await rig.facade.hop(DAEMON, uid);
    const notice = outcome.kind === "failed" ? outcome.notice : "";
    expect(notice.startsWith("not moved: the daemon did not take the session (")).toBe(true);
    expect(notice.endsWith(") — it stays here")).toBe(true);
    // The CAS decided: the marker is the laptop's again, so the worker's save lands.
    expect(await rig.store.ownerOf(uid)).toBe("laptop");
    expect(rig.facade.target().place).toEqual({ kind: "local" });
    await drain(tui.send("after the failed hop"));
    await flushed(tui);
    await rig.saver.drain();
    await rig.store.drain();
    const stored = await rig.store.load(uid);
    const texts =
      stored.status === "ok" ? stored.record.messages.map((m) => String(m.content)) : [];
    expect(texts).toContain("after the failed hop");
    expect(rig.notices).toEqual([]);
    expect(await filesIn()).toContain(`${uid}.jsonl`);
    await rig.facade.dispose();
  });
});

describe("T4(d) local → daemon: a claimed adopt whose answer is LOST still moves it", () => {
  test("the answer is dropped, the client re-opens by adopt, one owner, one file", async () => {
    // Mutation: treat the lost answer as a refusal and roll back without a
    // retried adopt → the outcome says "stays here" while the daemon holds it.
    const lossyDial = (real: () => Promise<DuplexChannel>) => {
      let dials = 0;
      return async () => {
        const channel = await real();
        return dials++ === 0 ? lossy(channel, "session/open") : channel;
      };
    };
    const rig = await setup({ dial: lossyDial });
    const { uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    if (outcome.kind !== "moved") throw new Error(`not moved: ${outcome.notice}`);
    const state = await sidecarOf(uid);
    expect(state.ok && state.value.kind).toBe("unit");
    expect(await rig.store.ownerOf(uid)).toBe("daemon");
    // ONE owner: the daemon lists it once, and the history continues in ONE file.
    expect(rig.target.host.list({}).sessions.filter((s) => s.sessionId === uid)).toHaveLength(1);
    await drain(outcome.controller.send("after the lost answer"));
    await flushed(outcome.controller);
    expect(await filesIn()).toEqual([`${uid}.jsonl`]);
    await rig.facade.dispose();
  });
});

describe("T9 rollback never closes (Q1: a daemon target is rolled back by DETACHING)", () => {
  test("the retried adopt fails too: the session stays LIVE on the daemon, never archived", async () => {
    // Mutation: `daemonTarget`'s rollback = `dispose()` → the `serve` daemon
    // keeps the claimed session ARCHIVED and this row goes red.
    const rig = await setup({
      // The daemon keeps the session it claimed; the disambiguation's own
      // retried adopt then fails too. NOT via `maxSessions`: the session is
      // already LIVE, so the retry is an attach and `admitLive` counts only a
      // new session (or a reopen) — the cap can never refuse it. The link is
      // what is down instead.
      dial: (real) => {
        let n = 0;
        return async () => {
          if (n++ > 0) {
            throw new ChannelError("gone", "the daemon stopped answering");
          }
          return lossy(await real(), "session/open");
        };
      },
    });
    const { uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    expect(outcome.kind === "failed" ? outcome.notice : "").toStartWith(
      "not moved: the daemon holds this session but it could not be opened here — reopen it with tentacle connect (",
    );
    // The daemon kept it: live, nobody attached, and NOT archived.
    const row = rig.target.host.list({}).sessions.find((s) => s.sessionId === uid);
    expect(row).toBeDefined();
    expect(row?.archived).toBe(false);
    expect(row?.attached).toBe(0);
    expect(await filesIn()).toEqual([`${uid}.jsonl`]);
  });
});

describe("T6 daemon → local: the release decides", () => {
  test("another client attached → `ReleaseRefused{attached}`, the worker rolled back, the file still the daemon's", async () => {
    // Mutation: treat any release rejection as landed (no code check) → this
    // test's sidecar flips to the laptop and a worker opens a daemon unit.
    const rig = await setup();
    const { uid } = await landed(rig);
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);

    // A second person on the session: our TUI is one, this is another.
    const other = await createLocalRuntime({
      channel: await rig.target.dial(),
      channelFactory: () => rig.target.dial(),
      disposeTransport: () => {},
      permissions: rig.permissions,
      saver: rig.saver,
      cwd: dir,
      model: "m",
      resume: null,
    });
    const attached = await other.attachTo(uid, null);
    expect(attached).toBe(true);

    const before = await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8");
    const outcome = await rig.facade.hop(LOCAL, uid);
    expect(outcome.kind === "failed" ? outcome.notice : "").toBe(
      "not moved: another client is attached",
    );
    const sidecar = await sidecarOf(uid);
    if (!sidecar.ok) throw new Error(`no sidecar: ${sidecar.reason}`);
    expect(sidecar.value.kind).toBe("unit");
    expect(await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8")).toBe(before);
    expect(rig.facade.target().place).toEqual({ kind: "daemon" });
    await other.dispose();
    await rig.facade.dispose();
  });
});

describe("T8 teardown: quitting on the daemon DETACHES", () => {
  test("the session stays live and attached: 0, and is NOT archived", async () => {
    // Mutation: `dispose()` unconditionally (design 8's `release` dropped) → the
    // `serve` daemon keeps it ARCHIVED, and the row says so.
    const rig = await setup();
    const { uid } = await landed(rig);
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    await rig.facade.dispose();
    const row = rig.target.host.list({}).sessions.find((s) => s.sessionId === uid);
    expect(row).toBeDefined();
    expect(row?.archived).toBe(false);
    expect(row?.attached).toBe(0);
  });
});
