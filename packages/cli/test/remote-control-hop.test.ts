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
  type PermissionRequest,
  type PermissionRequester,
  type PermissionResponse,
  type StreamEvent,
  noticePlainText,
} from "@tentacle/core";
import {
  Connection,
  type HostedSession,
  LogSessionStore,
  SessionHost,
  SessionPersister,
  parseStateFile,
} from "@tentacle/daemon";
import {
  DomainErrorCode,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type SessionUpdate,
} from "@tentacle/protocol";
import { ToolRegistry, shellTool } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import type { HopSpec, SessionController } from "@tentacle/tui";
import { stripped } from "../../daemon/test/support/model-prompt.ts";
import type { TentacleConfig } from "../src/config.ts";
import { createHopRuntime } from "../src/hop-runtime.ts";
import { createHopTargets } from "../src/hop-targets.ts";
import {
  type LocalRuntime,
  type PersistingController,
  WORKER_TRUST,
  createLocalRuntime,
} from "../src/local-runtime.ts";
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

const MIN = 60_000;

/**
 * The schedules seam of every host in a rig (docs/feat/hop-carry-schedules.md):
 * ONE injected clock (so both sides agree on the slot a hop carries) and timers
 * a test never lets run — it moves the clock and calls `checkSchedules()` on the
 * session it expects to fire, so a fire is never a real sleep (AGENTS §9).
 */
class SchedSeam {
  now = Date.UTC(2026, 11, 15, 9, 0);
  readonly armed: { fn: () => void; ms: number }[] = [];
  private readonly live = new Set<{ fn: () => void; ms: number }>();
  readonly setTimeout = (fn: () => void, ms: number): unknown => {
    const handle = { fn, ms };
    this.armed.push(handle);
    this.live.add(handle);
    return handle;
  };
  readonly clearTimeout = (handle: unknown): void => {
    this.live.delete(handle as { fn: () => void; ms: number });
  };
  advance(ms: number): void {
    this.now += ms;
  }
  /** The timers armed RIGHT NOW: a HELD (or empty) session arms none. */
  liveTimers(): number {
    return this.live.size;
  }
  /** Run the armed timer(s), as the event loop would — the TIMER, not a hand call. */
  fire(): void {
    const due = [...this.live];
    this.live.clear();
    for (const handle of due) handle.fn();
  }
}

/** The fired wake prompts a model was handed (`Reply.seen`, the session's own scheduled turn). */
const firedIn = (seen: readonly string[][]): string[] =>
  seen
    .map((messages) => messages.filter((line) => line.startsWith("user:")).at(-1) ?? "")
    .filter((line) => line.includes("[scheduled "));

function config(): TentacleConfig {
  return {
    cwd: dir,
    configDir: join(dir, "config"),
    model: "qwen3",
    models: {},
    subagentModels: {},
    selectableModels: [],
    contextWindow: 128000,
    context: { autoCompact: true },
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
 * a second connection to the same host). Without a persister it is the bare
 * worker stand-in — it keeps nothing, so the laptop's saver is the only writer.
 * Its OWN broker is where a tool ask starts, and it forwards to the attached
 * client (T7: the client's broker is the TUI's).
 */
function serve(
  model: ModelProvider,
  persist: boolean,
  tools?: ToolRegistry,
  maxSessions?: number,
  opts: { readonly sched?: SchedSeam; readonly shares?: boolean; readonly worker?: boolean } = {},
) {
  const sched = opts.sched;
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
    // The host's own clock and ONE timer, injected: the rig decides when a slot is due.
    ...(sched === undefined
      ? {}
      : {
          now: () => sched.now,
          schedules: { setTimeout: sched.setTimeout, clearTimeout: sched.clearTimeout },
        }),
    // A `serve` host shares the session's auto-accept (session-host.ts:891).
    ...(opts.shares === true ? { sharedAutoAccept: true } : {}),
    // A WORKER stand-in takes a hopped-in table (`session/open{schedules}`), as
    // the real worker does; the real daemon target does not (D5's trust bit).
    ...(opts.worker === true ? { acceptsSchedulesSeed: true as const } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      return {
        agent: new Agent({
          model,
          tools: tools ?? new ToolRegistry(),
          env,
          systemPrompt: "sys",
          requestPermission: (req, opts) => permissions.request(req, opts),
        }),
        permissions,
      };
    },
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

/** Every file a save SET ASIDE (a `.aside`, a log file too): a hop never makes one. */
const asideFiles = async (): Promise<string[]> =>
  (await readdir(sessionsDir(), { recursive: true }).catch(() => []))
    .map(String)
    .filter((f) => f.endsWith(".aside"));

/** The TUI's controller type has no `flushed`; a persisting one does. */
const flushed = async (ctl: SessionController): Promise<void> => {
  await (ctl as { flushed?: () => Promise<void> }).flushed?.();
};

/**
 * The rig's controllers ARE `PersistingController`s (a `LocalRuntime`'s
 * `createSession`), but the facade types them as the TUI's `SessionController`:
 * this is the one cast that reaches the auto-accept feed these tests drive.
 */
const feed = (ctl: SessionController): PersistingController => ctl as PersistingController;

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
    sendBytes: (d) => inner.sendBytes(d),
    setOnBytes: (h) => inner.setOnBytes(h),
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

/** A refusal BY CODE: the daemon ANSWERED, so it never claimed the file. */
const refusedByCode = (): Error =>
  Object.assign(new Error("too many sessions on this daemon (max 1)"), {
    code: DomainErrorCode.TooManySessions,
  });

/** The daemon target with EVERY `adopt` refused by code (a capacity refusal, never a claim). */
function adoptRefused(built: HopBuilt): HopBuilt {
  return {
    ...built,
    runtime: {
      ...built.runtime,
      adopt: async () => {
        throw refusedByCode();
      },
    },
  };
}

/**
 * The daemon's model in J1: it answers, records what it was handed, and — while
 * the turn is IN FLIGHT — reads the session's desktop-lend verdict for that very
 * turn (`HostedSession.desktopAuto`; D2 of docs/feat/desktop-auto-accept.md).
 * The turn's id is the PHONE's to report (a `turn_start`), so it waits for one
 * more than it already ran (`untilAsync`, never a sleep) — which is itself the
 * proof that the phone was told before the turn ended.
 */
class Witness implements ModelProvider {
  readonly id = "witness";
  readonly seen: string[][] = [];
  /** One verdict per turn run: was that turn lent the desktop as the owner's? */
  readonly desktop: boolean[] = [];
  private turns = 0;
  constructor(
    private readonly hosted: () => HostedSession | undefined,
    private readonly phoneTurns: () => string[],
  ) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push(request.messages.map((m) => `${m.role}:${stripped(String(m.content))}`));
    const index = this.turns++;
    await untilAsync(async () => this.phoneTurns().length > index);
    const turnId = this.phoneTurns()[index];
    if (turnId === undefined) throw new Error("the phone saw no turn_start for this turn");
    this.desktop.push(this.hosted()?.desktopAuto(turnId) === true);
    yield { type: "text", delta: "reply-B" };
    yield { type: "done" };
  }
}

/** A tool-using model: ONE `shell` call (the ask), then a reply. */
class Tooling implements ModelProvider {
  readonly id = "tooling";
  private turn = 0;
  async *stream(): AsyncIterable<StreamEvent> {
    if (this.turn++ === 0) {
      yield {
        type: "tool_call",
        toolCall: { id: "c1", name: "shell", arguments: '{"command":"ls"}' },
      };
      yield { type: "done" };
      return;
    }
    yield { type: "text", delta: "listed" };
    yield { type: "done" };
  }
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
    /** RA4: the auto-start seam (production `serve-start.ts`'s `ensureDaemon`). */
    readonly ensure?: unknown;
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
    /** The target daemon's model (T7 drives a tool call through it). */
    readonly targetModel?: ModelProvider;
    /** The rig's own scripted target model (`seen` records what the daemon sent it). */
    /** The target daemon's `maxSessions` (T4(c): its cap refuses the adopt). */
    readonly targetMax?: number;
    /**
     * The schedules seam every host in this rig gets (docs/feat/hop-carry-
     * schedules.md): a shared clock + timers the test fires by hand.
     */
    readonly sched?: SchedSeam;
    /** Every host SHARES the session's auto-accept (`SessionHostOptions.sharedAutoAccept`). */
    readonly shares?: boolean;
    /** The worker runtime is trusted as the real one is (`WORKER_TRUST`: auto-accept shared). */
    readonly initialTrust?: boolean;
    /** The LOCAL hop target is a trusted worker runtime too (auto-accept shared). */
    readonly localTrust?: boolean;
  } = {},
) {
  const store = new LogSessionStore(sessionsDir(), { laptop: true });
  const notices: string[] = [];
  const saver = new SessionSaver(store, (text) => notices.push(noticePlainText(text)));
  const permissions = new PermissionBroker();
  if (opts.ask) {
    permissions.setRequester(opts.ask);
  }
  const initialModel = new Reply("reply-A");
  const hosts = { sched: opts.sched, shares: opts.shares === true };
  const oldDaemon = serve(initialModel, false, undefined, undefined, { ...hosts, worker: true });
  const targetModel = opts.targetModel ?? new Reply("reply-B");
  // The scripted one, when no `targetModel` replaced it: T3 reads what it saw.
  const scripted = targetModel instanceof Reply ? targetModel : null;
  const target = serve(targetModel, true, opts.targetTools, opts.targetMax, hosts);
  const localModel = new Reply("reply-C");
  const localDaemon = serve(localModel, false, undefined, undefined, { ...hosts, worker: true });

  const runtimeOn = async (
    dial: () => Promise<DuplexChannel>,
    trusted = false,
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
      ...(trusted ? WORKER_TRUST : {}),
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
    ...(opts.initialTrust === true ? WORKER_TRUST : {}),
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
    // RA4: only a rig that asks for it can start a daemon; the refusal above
    // stays the default (no seam) for every other row here.
    ...(opts.ensure !== undefined ? { ensureDaemon: opts.ensure as never } : {}),
    dialDaemon: (() => dialToDaemon) as never,
  });

  const overrides = opts.owner?.(store) ?? {};
  const facade = createHopRuntime({
    initial,
    startup: { place: { kind: "local" }, daemonInPod: false },
    shared: { permissions, saver },
    load: (uid) => store.load(uid),
    owner: {
      handToDaemon: overrides.handToDaemon ?? ((uid, carry) => store.handToDaemon(uid, carry)),
      takeBack: overrides.takeBack ?? ((uid, head) => store.takeBack(uid, head)),
      ownerOf: overrides.ownerOf ?? ((uid) => store.hopOwner(uid)),
    },
    build: async (spec, shared, id, buildOpts) => {
      if (spec.target === "daemon" || spec.target === "attach" || spec.target === "container") {
        const built = await realTargets(spec, id, buildOpts);
        if (opts.wrapDaemon === undefined || built.kind !== "built") {
          return built;
        }
        return { kind: "built", built: opts.wrapDaemon(built.built) };
      }
      const runtime = await runtimeOn(() => localDaemon.dial(), opts.localTrust === true);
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
    targetSeen: () => scripted?.seen ?? [],
    localModel,
    permissions,
    initial: initialReal,
    /** The worker stand-in's host: where a laptop session is really hosted here. */
    initialHost: oldDaemon.host,
    /** The worker stand-in's model: what the LAPTOP's fired turns would reach. */
    initialModel,
    /** The local target stand-in's host (the `local` place in this rig). */
    localHost: localDaemon.host,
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
    const last = rig.targetSeen().at(-1) ?? [];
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

  test("RA4: no daemon → one is STARTED and the hop moves onto it", async () => {
    // Mutation: the `none` arm keeping RA1's refusal (`not moved: no tentacle
    // daemon runs…`) → the hop never moves, and the record's sidecar is never
    // claimed by the target.
    const rig = await setup({
      records: async () => [],
      ensure: async () => ({
        kind: "started",
        pick: { kind: "found", record: record(), url: `ws://127.0.0.1:${record().port}` },
        pid: record().pid,
        logPath: join(dir, "config", "daemon", "project", "daemon.log"),
      }),
    });
    const { uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    if (outcome.kind !== "moved") throw new Error(`not moved: ${outcome.notice}`);
    // The daemon the seam answered is the one the session now lives on.
    expect(rig.target.host.list({}).sessions.map((s) => s.sessionId)).toContain(uid);
    expect(await rig.store.ownerOf(uid)).toBe("daemon");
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

describe("D4/D5 the wakes and the auto-accept travel WITH the session", () => {
  test("an armed recurring wake moves at the SAME nextAt, fires on the daemon, then fires here", async () => {
    // Mutation: `hold(true)` answering `{}` (nothing carried) → the daemon arms
    // no table, so the slot below never fires there (red).
    const sched = new SchedSeam();
    const rig = await setup({ sched });
    const { uid } = await landed(rig);
    const worker = rig.initialHost.get(uid);
    if (!worker) throw new Error("no worker session");
    const made = worker.scheduleLink()?.create({ prompt: "check CI", every: "10m" });
    if (made?.ok !== true) throw new Error(`not armed: ${made?.reason}`);
    const slot = sched.now + 10 * MIN;
    expect(
      worker
        .scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot, 0]]);

    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    expect(moved.notice.startsWith("moved to daemon")).toBe(true);
    expect(moved.note ?? "").toBe("");
    // The SAME slot on the daemon: a hop never re-bases the table.
    const daemon = rig.target.host.get(uid);
    expect(
      daemon
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot, 0]]);

    // The slot comes: only the daemon fires it (the worker was held, then gone).
    sched.advance(10 * MIN);
    daemon?.checkSchedules();
    await untilAsync(async () => firedIn(rig.targetSeen()).length === 1);
    expect(firedIn(rig.targetSeen())).toEqual([
      "user:[scheduled sc-1 · every 10m · fire 1] check CI",
    ]);
    expect(firedIn(rig.initialModel.seen)).toEqual([]);
    // Advanced ONCE, to the grid's next slot: the slot we came from is never replayed.
    expect(
      daemon
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 10 * MIN, 1]]);

    // …and back home: the table comes with the file and the worker fires the next slot.
    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    expect(back.notice.startsWith("moved to local")).toBe(true);
    expect(back.note ?? "").toBe("");
    const home = rig.localHost.get(uid);
    expect(
      home
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 10 * MIN, 1]]);
    sched.advance(10 * MIN);
    home?.checkSchedules();
    await untilAsync(async () => firedIn(rig.localModel.seen).length === 1);
    expect(
      home
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 20 * MIN, 2]]);
    // Exactly ONE owner of the wake at every moment: the daemon fired only its own slot.
    expect(firedIn(rig.targetSeen())).toHaveLength(1);
    expect(firedIn(rig.initialModel.seen)).toEqual([]);
    await rig.facade.dispose();
  });

  test("a lost adopt answer + a taken-back file → the WORKER keeps the wakes, exactly once", async () => {
    // Mutation: `staysHere` without its `hold off` → the worker stays HELD and
    // the slot the test advances past never fires (red).
    const sched = new SchedSeam();
    const rig = await setup({ sched, wrapDaemon: firstAdoptFails });
    const { uid } = await landed(rig);
    const worker = rig.initialHost.get(uid);
    if (!worker) throw new Error("no worker session");
    worker.scheduleLink()?.create({ prompt: "check CI", every: "10m" });
    const slot = sched.now + 10 * MIN;

    const outcome = await rig.facade.hop(DAEMON, uid);
    expect(outcome.kind === "failed" ? outcome.notice : "").toBe(
      "not moved: the daemon did not take the session (no answer) — it stays here",
    );
    expect(await rig.store.ownerOf(uid)).toBe("laptop");
    expect(rig.target.host.list({}).sessions.map((s) => s.sessionId)).not.toContain(uid);
    // Armed again at the same slot: the hold was a PAUSE, never a cancel.
    expect(
      worker
        .scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot, 0]]);

    sched.advance(10 * MIN);
    // The timer itself is armed again, not merely `held` off: the take-back
    // must leave the wakes LIVE (mutation: drop `armSchedules()` in
    // `hold(false)` → no live timer, red).
    expect(sched.liveTimers()).toBe(1);
    sched.fire();
    await untilAsync(async () => firedIn(rig.initialModel.seen).length === 1);
    expect(
      worker
        .scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 10 * MIN, 1]]);
    expect(firedIn(rig.targetSeen())).toEqual([]);
    await rig.facade.dispose();
  });

  test("a lost adopt answer the daemon CLAIMED → the daemon keeps the wakes, exactly once", async () => {
    // Mutation: `persister.adopt` claiming the record WITHOUT the marker's carry
    // (`carrying(loaded.record, undefined)`) → the daemon arms no table (red).
    const sched = new SchedSeam();
    let dials = 0;
    const rig = await setup({
      sched,
      dial: (real) => async () => {
        const channel = await real();
        return dials++ === 0 ? lossy(channel, "session/open") : channel;
      },
    });
    const { uid } = await landed(rig);
    const worker = rig.initialHost.get(uid);
    if (!worker) throw new Error("no worker session");
    const made = worker.scheduleLink()?.create({ prompt: "check CI", every: "10m" });
    if (made?.ok !== true) throw new Error(`not armed: ${made?.reason}`);
    const slot = sched.now + 10 * MIN;

    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    expect(await rig.store.ownerOf(uid)).toBe("daemon");
    expect(
      rig.target.host
        .get(uid)
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot, 0]]);

    sched.advance(10 * MIN);
    rig.target.host.get(uid)?.checkSchedules();
    await untilAsync(async () => firedIn(rig.targetSeen()).length === 1);
    expect(
      rig.target.host
        .get(uid)
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 10 * MIN, 1]]);
    // The worker was disposed with its HELD table: never a second fire.
    expect(firedIn(rig.initialModel.seen)).toEqual([]);
    expect(await filesIn()).toEqual([`${uid}.jsonl`]);
    await rig.facade.dispose();
  });

  test("a lost release answer → the carry is read off the marker, the worker arms the SAME slot", async () => {
    // Mutation: `release` writing a marker WITHOUT the carry → the session comes
    // back with no table (red) although the file did.
    const sched = new SchedSeam();
    const rig = await setup({
      sched,
      wrapDaemon: (built) => ({
        ...built,
        runtime: {
          ...built.runtime,
          releaseOwn: async (id: string) => {
            await built.runtime.releaseOwn(id); // it LANDS under the daemon's lock …
            throw new ChannelError("gone", "the answer was lost"); // … its answer does not
          },
        },
      }),
    });
    const { uid } = await landed(rig);
    const worker = rig.initialHost.get(uid);
    if (!worker) throw new Error("no worker session");
    worker.scheduleLink()?.create({ prompt: "check CI", every: "10m" });
    const slot = sched.now + 10 * MIN;
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);

    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    expect(await rig.store.ownerOf(uid)).toBe("laptop");
    expect(
      rig.localHost
        .get(uid)
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot, 0]]);

    sched.advance(10 * MIN);
    rig.localHost.get(uid)?.checkSchedules();
    await untilAsync(async () => firedIn(rig.localModel.seen).length === 1);
    expect(firedIn(rig.targetSeen())).toEqual([]);
    await rig.facade.dispose();
  });

  test("a slot that passed during the hop catches up ONCE on the target, then the grid resumes", async () => {
    // Mutations: `restore`/`seedSchedules` re-basing `nextAt` off `now` → nothing
    // is due at the target's first check (the reminder is late by an interval) → red.
    const sched = new SchedSeam();
    const rig = await setup({ sched });
    const { uid } = await landed(rig);
    const worker = rig.initialHost.get(uid);
    if (!worker) throw new Error("no worker session");
    worker.scheduleLink()?.create({ prompt: "check CI", every: "10m" });
    const slot = sched.now + 10 * MIN;
    // The slot passes while the session is still here: nobody checked, nothing fired.
    sched.advance(25 * MIN);

    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    // Carried OVERDUE, not re-based: the slot is still the one that passed.
    expect(
      rig.target.host
        .get(uid)
        ?.scheduleLink()
        ?.list()
        .map((job) => job.nextAt),
    ).toEqual([slot]);

    rig.target.host.get(uid)?.checkSchedules();
    await untilAsync(async () => firedIn(rig.targetSeen()).length === 1);
    // ONCE, then the grid from NOW: the missed slots are skipped, never replayed.
    expect(
      rig.target.host
        .get(uid)
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 20 * MIN, 1]]);
    expect(firedIn(rig.initialModel.seen)).toEqual([]);

    // The same rule the other way (D5: `seedSchedules`), with another slot
    // passing during that hop.
    sched.advance(10 * MIN); // T0+35m; the T0+30m slot goes by unheeded
    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    const home = rig.localHost.get(uid);
    expect(
      home
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 20 * MIN, 1]]);
    home?.checkSchedules();
    await untilAsync(async () => firedIn(rig.localModel.seen).length === 1);
    expect(
      home
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot + 30 * MIN, 2]]);
    expect(firedIn(rig.targetSeen())).toHaveLength(1);
    await rig.facade.dispose();
  });

  test("auto-accept on before the hop is on after it, both ways", async () => {
    // Mutation: dropping the carry's `autoAccept` on either side → off after the
    // hop, and the moved line gains `auto-accept could not move — it is off`.
    const rig = await setup({ shares: true, initialTrust: true, localTrust: true });
    const { tui, uid } = await landed(rig);
    await feed(tui).autoAccept.set("on");
    expect(feed(tui).autoAccept.current()).toBe("on");

    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    expect(moved.note ?? "").toBe("");
    expect(feed(moved.controller).autoAccept.current()).toBe("on");

    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    expect(back.note ?? "").toBe("");
    expect(feed(back.controller).autoAccept.current()).toBe("on");
    await rig.facade.dispose();
  });

  test("a target that cannot share auto-accept → it stays OFF and the moved line says so", async () => {
    // Mutation: D6's note dropped → a silent loss (OD5's rule) and this row goes red.
    const rig = await setup({ shares: true, initialTrust: true, localTrust: false });
    const { tui, uid } = await landed(rig);
    await feed(tui).autoAccept.set("on");

    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    expect(feed(moved.controller).autoAccept.current()).toBe("on");

    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    expect(feed(back.controller).autoAccept.shared()).toBe(false);
    expect(feed(back.controller).autoAccept.current()).toBe("off");
    expect(back.note ?? "").toBe("auto-accept could not move — it is off");
    await rig.facade.dispose();
  });

  test("a guarded switch never moves as `on`: a target that cannot guard lands OFF, and the moved line says why", async () => {
    // docs/feat/decision-guard.md R4.1 P3. Mutation: the seed at
    // `local-runtime.ts` passing `guarded` through as `on`, or `carryNotes`
    // treating `guarded` as `on` → `on` after a hop / no line (red).
    const rig = await setup({ shares: true, initialTrust: true, localTrust: true });
    const { tui, uid } = await landed(rig);
    // The worker holds `guarded` (as if this laptop held a guard: S3 wires that).
    rig.initialHost.get(uid)?.setAutoAccept("guarded", undefined, true);
    await untilAsync(async () => feed(tui).autoAccept.current() === "guarded");

    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    expect(feed(moved.controller).autoAccept.current()).toBe("off");
    expect(moved.note ?? "").toBe("guardrail unavailable here: auto-accept off");
    expect(rig.target.host.get(uid)?.autoAccept).toBe("off");

    // Back: the daemon's session is `guarded`; this laptop cannot guard (v1) → OFF.
    rig.target.host.get(uid)?.setAutoAccept("guarded", undefined, true);
    await untilAsync(async () => feed(moved.controller).autoAccept.current() === "guarded");
    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    expect(feed(back.controller).autoAccept.current()).toBe("off");
    expect(back.note ?? "").toBe("guardrail unavailable here: auto-accept off");
    await rig.facade.dispose();
  });
});

describe("J1 core journey: the owner's armed wake follows `/remote-control`, and the PHONE sees it fire", () => {
  test("the wake fires on the daemon in front of the phone; the laptop's model never sees it", async () => {
    // The feature in one row (AGENTS §8 core journey: the owner arms a wake on
    // the laptop → `/remote-control` → the phone, attached to the daemon, watches
    // the wake turn start and end → the laptop's model sees none of it).
    // Mutation: `hold(true)` answering `{}` → the daemon arms no table, so the
    // slot never fires there and the phone sees no turn at all (red).
    const sched = new SchedSeam();
    let hosted: () => HostedSession | undefined = () => undefined;
    const phoneTurns: string[] = [];
    const witness = new Witness(
      () => hosted(),
      () => phoneTurns,
    );
    const rig = await setup({ sched, shares: true, initialTrust: true, targetModel: witness });
    const { tui, uid } = await landed(rig);
    hosted = () => rig.target.host.get(uid);
    await feed(tui).autoAccept.set("on");
    expect(feed(tui).autoAccept.current()).toBe("on");

    // The owner arms a recurring wake in the TUI.
    const worker = rig.initialHost.get(uid);
    if (!worker) throw new Error("no worker session");
    const armed = worker.scheduleLink()?.create({ prompt: "check CI", every: "10m" });
    if (armed?.ok !== true) throw new Error(`not armed: ${armed?.reason}`);
    const slot = sched.now + 10 * MIN;

    // `/remote-control`: the session, its table and its switch are the daemon's now.
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    const daemon = rig.target.host.get(uid);
    expect(daemon?.autoAccept).toBe("on");
    expect(
      daemon
        ?.scheduleLink()
        ?.list()
        .map((job) => [job.nextAt, job.fires]),
    ).toEqual([[slot, 0]]);

    // The PHONE: a second client on the same daemon session, over a real
    // `Connection` + `RpcPeer` (the daemon's own wire, no fake in between).
    const [d, c] = createChannelPair();
    const connection = new Connection(d, rig.target.host);
    const updates: KnownSessionUpdateParams[] = [];
    const phone = new RpcPeer(c, {
      onNotification: (method, params) => {
        if (method !== "session/update") return;
        const update = params as KnownSessionUpdateParams;
        updates.push(update);
        if (update.update.type === "turn_start") phoneTurns.push(update.update.turnId);
      },
      onRequest: async (method) => {
        throw new Error(`unexpected request ${method}`);
      },
    });
    await phone.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    await phone.request("session/open", { sessionId: uid });
    const of = <T extends SessionUpdate["type"]>(type: T) =>
      updates
        .map((u) => u.update)
        .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);

    // The slot comes: only the daemon fires it, and the phone watches it happen.
    sched.advance(10 * MIN);
    daemon?.checkSchedules();
    await untilAsync(async () => of("turn_end").length === 1);
    const start = of("turn_start").at(-1);
    if (start === undefined) throw new Error("the phone saw no turn_start");
    expect(start.prompt).toBe("[scheduled sc-1 · every 10m · fire 1] check CI");
    expect(start.schedule).toEqual({ id: "sc-1", spec: "every 10m", fire: 1, at: slot });
    expect(of("turn_end").map((u) => u.turnId)).toEqual([start.turnId]);

    // It really ran on the DAEMON's model; the LAPTOP's saw nothing.
    expect(firedIn(witness.seen)).toEqual(["user:[scheduled sc-1 · every 10m · fire 1] check CI"]);
    expect(firedIn(rig.initialModel.seen)).toEqual([]);
    // Cross-cutter (§7, docs/fix/autoaccept-wake-turns.md): auto-accept is ON in
    // this session and bought the WAKE nothing — a fired turn is never the
    // owner's, so the desktop is never lent to it.
    expect(witness.desktop).toEqual([false]);

    // The other half of that verdict, so it is not vacuous: the phone's OWN
    // prompt IS a person's turn, and the same switch lends it.
    await phone.request("session/prompt", {
      sessionId: uid,
      turnId: "phone-1",
      content: [{ type: "text", text: "what is the keyword?" }],
    });
    await untilAsync(async () => witness.desktop.length === 2);
    expect(witness.desktop).toEqual([false, true]);

    // One file, continued on the daemon: nothing was forked, nothing set aside.
    expect(await filesIn()).toEqual([`${uid}.jsonl`]);
    expect(await asideFiles()).toEqual([]);
    await rig.facade.dispose();
    connection.close();
  });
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

describe("T4(e) local → daemon: a take-back whose ANSWER was lost is read off the file", () => {
  test("the marker is the laptop's again → it stays HERE, and the worker saves on", async () => {
    // Review round 2, MEDIUM: `tookBack` reports a CAS refusal and an I/O fault
    // the same way. Mutation: drop the `ownerOf` consult (a failed take-back is
    // "the daemon has it") → the retried adopt runs over a LAPTOP marker, is
    // refused, the worker is sealed and the row says the daemon holds it.
    let attempts = 0;
    const rig = await setup({
      owner: (store) => ({
        takeBack: async (uid: string, head: Parameters<HopOwner["takeBack"]>[1]) => {
          attempts += 1;
          await store.takeBack(uid, head); // it LANDS, under the lock …
          throw new Error("the answer was lost"); // … and its answer with it
        },
      }),
      wrapDaemon: firstAdoptFails,
    });
    const { tui, uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    const notice = outcome.kind === "failed" ? outcome.notice : "";
    expect(notice).toBe(
      "not moved: the daemon did not take the session (no answer) — it stays here",
    );
    expect(attempts).toBe(1);
    expect(await rig.store.ownerOf(uid)).toBe("laptop");
    expect(rig.facade.target().place).toEqual({ kind: "local" });
    // The worker was NEVER sealed: its next turn lands in the SAME file.
    await drain(tui.send("still the worker's"));
    await flushed(tui);
    await rig.saver.drain();
    await rig.store.drain();
    const stored = await rig.store.load(uid);
    const texts =
      stored.status === "ok" ? stored.record.messages.map((m) => String(m.content)) : [];
    expect(texts).toContain("still the worker's");
    expect(rig.notices).toEqual([]);
    await rig.facade.dispose();
  });
});

describe("T4(f) local → daemon: an I/O-failed take-back + a REFUSED retry is taken back", () => {
  test("the daemon answered by code (it never claimed) → the second take-back wins", async () => {
    // Review round 2, MEDIUM's exact case: the take-back's I/O fault plus a
    // retry the daemon REFUSES by code means nobody holds the file, so the CAS
    // still holds. Mutation: map every non-take-back to "the daemon has it"
    // (drop `answeredWithCode` + the second take-back) → the worker is sealed in
    // front of a file nobody holds and the notice claims the daemon has it.
    let attempts = 0;
    const rig = await setup({
      owner: (store) => ({
        takeBack: async (uid: string, head: Parameters<HopOwner["takeBack"]>[1]) => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error("EIO"); // the lock could not be taken: nothing landed
          }
          await store.takeBack(uid, head);
        },
      }),
      wrapDaemon: adoptRefused,
    });
    const { tui, uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    const notice = outcome.kind === "failed" ? outcome.notice : "";
    expect(notice).toBe(
      "not moved: the daemon did not take the session (too many sessions on this daemon (max 1)) — it stays here",
    );
    expect(attempts).toBe(2);
    expect(await rig.store.ownerOf(uid)).toBe("laptop");
    await drain(tui.send("the worker still has it"));
    await flushed(tui);
    await rig.saver.drain();
    await rig.store.drain();
    const stored = await rig.store.load(uid);
    const texts =
      stored.status === "ok" ? stored.record.messages.map((m) => String(m.content)) : [];
    expect(texts).toContain("the worker still has it");
    expect(rig.notices).toEqual([]);
    await rig.facade.dispose();
  });
});

describe("T4(g) local → daemon: nobody can say who owns it", () => {
  test("an unreadable marker + a refused retry says SO, never `the daemon holds it`", async () => {
    // Review round 2, MEDIUM: the old text asserted the daemon had the session
    // in a state where neither copy says so — a dead end worded as a fact.
    // Mutation: word every sealed outcome as "the daemon holds this session" →
    // this row goes red.
    const rig = await setup({
      owner: () => ({
        takeBack: async () => {
          throw new Error("EIO");
        },
        ownerOf: async () => ({ owner: "unknown" as const }),
      }),
      wrapDaemon: adoptRefused,
    });
    const { uid } = await landed(rig);
    const outcome = await rig.facade.hop(DAEMON, uid);
    const notice = outcome.kind === "failed" ? outcome.notice : "";
    expect(notice).toBe(
      "not moved: the hand-over was never confirmed and neither copy says who owns this session — reopen it with tentacle attach (too many sessions on this daemon (max 1))",
    );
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

describe("feat/tui-detach T1: quitting after a daemon hop DETACHES, never closes", () => {
  test("`/detach`'s spec lands, the facade's dispose releases: the session stays LIVE, not archived", async () => {
    // The load-bearing assumption of docs/feat/tui-detach.md: the exit after a
    // detach is the facade's ordinary `dispose`. Mutation: `hop-runtime.ts`'s
    // dispose calling `current.dispose()` at the daemon place → the `serve`
    // daemon ARCHIVES the session the person left working.
    const rig = await setup();
    const { uid } = await landed(rig);
    const outcome = await rig.facade.hop({ target: "daemon", keep: true, detach: true }, uid);
    if (outcome.kind !== "moved") throw new Error(`not moved: ${outcome.notice}`);
    await rig.facade.dispose();
    const row = rig.target.host.list({}).sessions.find((s) => s.sessionId === uid);
    expect(row).toBeDefined();
    expect(row?.archived).toBe(false);
    expect(row?.attached).toBe(0);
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
      "not moved: the daemon holds this session but it could not be opened here — reopen it with tentacle attach (",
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

  test("the release LANDS and its answer is lost → `ownerOf` says laptop, the hop goes on", async () => {
    // D6's first lost-answer row. Mutation: treat any release rejection as "the
    // session stays there" (no `ownerOf` read) → the hop never moves the file
    // back and this row goes red.
    const rig = await setup({
      wrapDaemon: (built) => ({
        ...built,
        runtime: {
          ...built.runtime,
          releaseOwn: async (id: string) => {
            await built.runtime.releaseOwn(id); // it LANDS, under the daemon's lock …
            throw new ChannelError("gone", "the answer was lost"); // … and its answer with it
          },
        },
      }),
    });
    const { uid } = await landed(rig);
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    expect(await rig.store.ownerOf(uid)).toBe("laptop");
    await drain(back.controller.send("back on the laptop"));
    await flushed(back.controller);
    await rig.saver.drain();
    await rig.store.drain();
    const loaded = await rig.store.load(uid);
    const texts =
      loaded.status === "ok" ? loaded.record.messages.map((m) => String(m.content)) : [];
    expect(texts.join(" | ")).toContain("back on the laptop");
    expect(await filesIn()).toEqual([`${uid}.jsonl`]);
    await rig.facade.dispose();
  });

  test("the link is down and it never landed → `ownerOf` says daemon → it stays there, retry", async () => {
    // D6's other row: a lost answer on a release that did NOT land. Mutation:
    // treat any release rejection as landed → a worker opens a daemon unit (two
    // owners on one file) and this row goes red.
    const rig = await setup({
      wrapDaemon: (built) => ({
        ...built,
        runtime: {
          ...built.runtime,
          releaseOwn: async () => {
            throw new ChannelError("gone", "the daemon stopped answering");
          },
        },
      }),
    });
    const { uid } = await landed(rig);
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    const before = await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8");
    const outcome = await rig.facade.hop(LOCAL, uid);
    expect(outcome.kind === "failed" ? outcome.notice : "").toBe(
      "not moved: the daemon did not answer — the session stays there; retry",
    );
    expect(await rig.store.ownerOf(uid)).toBe("daemon");
    expect(rig.facade.target().place).toEqual({ kind: "daemon" });
    expect(await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8")).toBe(before);
    await rig.facade.dispose();
  });

  test("the link is down and neither copy can say who owns it → said so", async () => {
    // A sidecar nobody can read: never a guess in either direction.
    // Mutation: `who === "laptop"` for an `unknown` read → a worker opens a file
    // that may be the daemon's.
    const rig = await setup({
      owner: () => ({ ownerOf: async () => ({ owner: "unknown" as const }) }),
      wrapDaemon: (built) => ({
        ...built,
        runtime: {
          ...built.runtime,
          releaseOwn: async () => {
            throw new ChannelError("gone", "the daemon stopped answering");
          },
        },
      }),
    });
    const { uid } = await landed(rig);
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    const outcome = await rig.facade.hop(LOCAL, uid);
    expect(outcome.kind === "failed" ? outcome.notice : "").toBe(
      "not moved: the daemon did not answer, and neither copy can say who owns it",
    );
    expect(rig.facade.target().place).toEqual({ kind: "daemon" });
    await rig.facade.dispose();
  });
});

describe("T5 daemon → local: the file comes back WITH the daemon's turn", () => {
  test("the release lands, the worker opens the SAME file, its next turn appends, no aside", async () => {
    // The happy path of D6/D7. Mutation: a release treated as a refusal (or a
    // seed instead of the released file) → the worker opens an EMPTY session or
    // a second file, and the `on the daemon` row goes red.
    const rig = await setup();
    const { uid } = await landed(rig);
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    await drain(moved.controller.send("on the daemon"));
    await flushed(moved.controller);
    // The daemon's OWN persister wrote that turn into the same file.
    await untilAsync(async () =>
      (await readFile(join(sessionsDir(), `${uid}.jsonl`), "utf8").catch(() => "")).includes(
        "on the daemon",
      ),
    );

    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    // The daemon wrote `host: "laptop"` as its LAST write: the file is ours.
    expect(await rig.store.ownerOf(uid)).toBe("laptop");
    // The worker's history is the original + the daemon's turn (nothing seeded
    // over it, nothing lost).
    const loaded = await rig.store.load(uid);
    const texts =
      loaded.status === "ok" ? loaded.record.messages.map((m) => String(m.content)) : [];
    expect(texts.join(" | ")).toContain("KEYWORD=ANANAS-42");
    expect(texts.join(" | ")).toContain("on the daemon");

    // A worker turn lands in the SAME file — one uid, no `.aside`.
    await drain(back.controller.send("back on the laptop"));
    await flushed(back.controller);
    // The worker's MODEL saw the daemon's turn and the pre-hop chat: the seed
    // is the released record, not an empty session over the same uid.
    // Mutation: `openSeeded(null)` (a seed-less open) → this row goes red.
    const seen = (rig.localModel.seen.at(-1) ?? []).join(" | ");
    expect(seen).toContain("KEYWORD=ANANAS-42");
    expect(seen).toContain("on the daemon");
    await rig.saver.drain();
    await rig.store.drain();
    const after = await rig.store.load(uid);
    const later = after.status === "ok" ? after.record.messages.map((m) => String(m.content)) : [];
    expect(later.join(" | ")).toContain("back on the laptop");
    expect(await filesIn()).toEqual([`${uid}.jsonl`]);
    expect(await asideFiles()).toEqual([]);
    // The daemon kept it and archived nothing.
    const row = rig.target.host.list({}).sessions.find((s) => s.sessionId === uid);
    expect(row?.archived ?? false).toBe(false);
    expect(rig.notices).toEqual([]);
    await rig.facade.dispose();
  });
});

describe("T7 single broker: the daemon's ask after the hop reaches the SAME broker", () => {
  test("a `shell` call on the daemon is asked at the TUI's broker, never a daemon-side default", async () => {
    // AGENTS §7: TWO instances decouple SILENTLY — the fresh one's `allowAll`
    // answers, so the prompt is never reached. Mutation: `daemonTarget` builds
    // its own `PermissionBroker` → `asked` stays empty and the row goes red.
    const asked: string[] = [];
    const rig = await setup({
      targetTools: new ToolRegistry().register(shellTool),
      targetModel: new Tooling(),
      ask: async (req: PermissionRequest) => {
        asked.push(req.tool);
        return { allowed: false, scope: "once" } as PermissionResponse;
      },
    });
    const { uid } = await landed(rig);
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    await drain(moved.controller.send("list the files"));
    await flushed(moved.controller);
    expect(asked).toEqual(["shell"]);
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

describe("RA5 the daemon place's badge: `⇄ daemon`, and no badge back on local", () => {
  test("the announced view carries `{ daemon: true }`; a workload keeps its own badge", async () => {
    // Mutation: `badgeOf` returning `null` for `place.kind === "daemon"` (RA1's
    // inert badge) → the TUI's status bar never shows the daemon it is on.
    const rig = await setup();
    const { uid } = await landed(rig);
    const seen: unknown[] = [];
    const off = rig.facade.onTarget((view) => seen.push(view.badge));
    const moved = await rig.facade.hop(DAEMON, uid);
    if (moved.kind !== "moved") throw new Error(`not moved: ${moved.notice}`);
    expect(rig.facade.target()).toMatchObject({
      place: { kind: "daemon" },
      badge: { daemon: true },
    });
    expect(seen.at(-1)).toEqual({ daemon: true });
    const back = await rig.facade.hop(LOCAL, uid);
    if (back.kind !== "moved") throw new Error(`not moved: ${back.notice}`);
    // `local` has no badge at all (D3), not an empty one.
    expect(rig.facade.target().badge).toBeUndefined();
    expect(seen.at(-1)).toBeUndefined();
    off();
    await rig.facade.dispose();
  });
});

describe("P4 a FRESH worker session (no message) hopped to the daemon", () => {
  test("it does NOT move: `handToDaemon` refuses a log with no entry", async () => {
    // The load-bearing check Step 0 of docs/feat/remote-access-pair.md asks for,
    // pinned so S2.2's fallback (`--remote-control` starts ON the daemon) stays
    // justified: a brand-new session has no log file, and the flip refuses it.
    // Mutation: `handToDaemon` accepting an empty log → this goes `moved`.
    const rig = await setup();
    const tui = rig.facade.createSession();
    const uid = tui.sessionId;
    if (!uid) throw new Error("no uid");
    expect(await filesIn()).toEqual([]); // nothing persisted yet
    const outcome = await rig.facade.hop(DAEMON, uid);
    expect(outcome.kind).toBe("failed");
    // Nothing was handed over: no marker, no daemon copy, no laptop file.
    expect(await rig.store.ownerOf(uid)).not.toBe("daemon");
    expect(rig.target.host.list({}).sessions.map((s) => s.sessionId)).not.toContain(uid);
    expect(await filesIn()).toEqual([]);
    await rig.facade.dispose();
  });
});
