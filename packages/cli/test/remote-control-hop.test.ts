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
  type StreamEvent,
} from "@tentacle/core";
import {
  Connection,
  LogSessionStore,
  SessionHost,
  SessionPersister,
  parseStateFile,
} from "@tentacle/daemon";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import type { HopSpec, SessionController } from "@tentacle/tui";
import { stripped } from "../../daemon/test/support/model-prompt.ts";
import type { TentacleConfig } from "../src/config.ts";
import { createHopRuntime } from "../src/hop-runtime.ts";
import { createHopTargets } from "../src/hop-targets.ts";
import { createLocalRuntime } from "../src/local-runtime.ts";
import { DAEMON_TOKEN_REFUSAL } from "../src/serve-pick.ts";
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
function serve(model: ModelProvider, persist: boolean) {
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
    createAgent: () => ({
      agent: new Agent({ model, tools: new ToolRegistry(), env, systemPrompt: "sys" }),
      permissions: new PermissionBroker(),
    }),
  } as ConstructorParameters<typeof SessionHost>[0]);
  const connections: Connection[] = [];
  const dial = async (): Promise<DuplexChannel> => {
    const [daemonCh, clientCh] = createChannelPair();
    connections.push(new Connection(daemonCh, host));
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
    readonly dial?: () => Promise<DuplexChannel>;
  } = {},
) {
  const store = new LogSessionStore(sessionsDir(), { laptop: true });
  const saver = new SessionSaver(store, () => {});
  const permissions = new PermissionBroker();
  const oldDaemon = serve(new Reply("reply-A"), false);
  const targetModel = new Reply("reply-B");
  const target = serve(targetModel, true);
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

  const initial = await createLocalRuntime({
    channel: await oldDaemon.dial(),
    disposeTransport: () => oldDaemon.close(),
    permissions,
    saver,
    cwd: dir,
    model: "m",
    resume: null,
  });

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
    dialDaemon: () => (opts.dial ?? target.dial) as never,
  });

  const facade = createHopRuntime({
    initial,
    startup: { place: { kind: "local" }, daemonInPod: false },
    shared: { permissions, saver },
    load: (uid) => store.load(uid),
    owner: {
      handToDaemon: (uid) => store.handToDaemon(uid),
      takeBack: (uid, head) => store.takeBack(uid, head),
      ownerOf: (uid) => store.ownerOf(uid),
    },
    build: async (spec, shared, id, buildOpts) => {
      if (spec.target === "daemon" || spec.target === "attach" || spec.target === "container") {
        return realTargets(spec, id, buildOpts);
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
  return { store, saver, facade, target, targetModel, permissions };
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
      dial: async () => {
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
