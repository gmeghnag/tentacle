import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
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
import { FakeLog, FakeReader, asst, user } from "../../daemon/test/support/log-fixture.ts";
import { stripped } from "../../daemon/test/support/model-prompt.ts";
import type { TentacleConfig } from "../src/config.ts";
import type { HopRuntimeDeps } from "../src/hop-runtime.ts";
import { createHopRuntime, placeView } from "../src/hop-runtime.ts";
import { createHopTargets } from "../src/hop-targets.ts";
import { type LocalRuntime, createLocalRuntime } from "../src/local-runtime.ts";
import { openHosted, openOnDaemon } from "../src/resume-hosted.ts";
import type { HopBuild } from "../src/session-hop.ts";
import { SessionSaver } from "../src/session-saver.ts";

// RA6′ T5 (docs/feat/remote-access-ra6.md): `tentacle --resume <uid>` of a
// session the daemon holds — the REAL `daemonTarget`, a REAL `serve`
// `SessionHost` with a persister on the SAME directory as the laptop's view.
// The property: the TUI ends up ON the daemon's session (never a copy here),
// an archived one reopens, an unclaimed marker is adopted, and a failure
// DETACHES rather than archives.

const UID = "ab12cd34-0000-4000-8000-000000000001";

let dir: string;
const cleanups: Array<() => void> = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "resume-hosted-"));
});
afterEach(async () => {
  for (const close of cleanups.splice(0)) close();
  await rm(dir, { recursive: true, force: true });
});

const sessionsDir = (): string => join(dir, "sessions");

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

/** Answers every request, and records what the daemon's agent was shown. */
class Reply implements ModelProvider {
  readonly id = "reply";
  readonly seen: string[][] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push(request.messages.map((m) => `${m.role}:${stripped(String(m.content))}`));
    yield { type: "text", delta: "sure" };
    yield { type: "done" };
  }
}

const drain = async (gen: AsyncIterable<unknown>): Promise<void> => {
  for await (const _ of gen) {
    // consume
  }
};

function config(): TentacleConfig {
  return {
    cwd: dir,
    configDir: join(dir, "config"),
    model: "qwen3",
    models: {},
    subagentModels: {},
    selectableModels: [],
    contextWindow: 128000,
    engine: "docker",
  } as unknown as TentacleConfig;
}

/** A `serve` daemon: one `SessionHost` with a persister on the laptop's own folder. */
function serve(model: ModelProvider) {
  const persister = new SessionPersister({
    store: new LogSessionStore(sessionsDir()),
    cwd: dir,
    model: "m",
    onError: () => {},
  });
  const host = new SessionHost({
    defaultCwd: dir,
    persister,
    createAgent: () => {
      const permissions = new PermissionBroker();
      return {
        agent: new Agent({
          model,
          tools: new ToolRegistry(),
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
    daemonCh.setOnClose(() => connection.close());
    connections.push(connection);
    return clientCh;
  };
  const close = (): void => {
    for (const c of connections) c.close();
  };
  cleanups.push(close);
  return { host, dial, close };
}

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
    readonly ensure?: unknown;
    /** Wrap the built daemon target (a fault in the attach itself). */
    readonly wrap?: (built: HopBuild) => HopBuild;
  } = {},
) {
  const store = new LogSessionStore(sessionsDir(), { laptop: true });
  const saver = new SessionSaver(store, () => {});
  const permissions = new PermissionBroker();
  const shared = { permissions, saver };
  const model = new Reply();
  const daemon = serve(model);
  const dial = async (): Promise<DuplexChannel> => daemon.dial();
  const targets = createHopTargets({
    config: config(),
    shared,
    status: () => {},
    notify: () => {},
    host: () => {
      throw new Error("no engine in this rig");
    },
    daemonRecords: (opts.records ?? (async () => [record()])) as never,
    ...(opts.ensure !== undefined ? { ensureDaemon: opts.ensure as never } : {}),
    dialDaemon: (() => dial) as never,
  });
  const build: HopRuntimeDeps["build"] = async (spec, _shared, id, buildOpts) => {
    const built = await targets(spec, id, buildOpts);
    return opts.wrap === undefined ? built : opts.wrap(built);
  };
  /** A client of the daemon, to claim with (a second device, then detached). */
  const client = async () =>
    await createLocalRuntime({
      channel: await daemon.dial(),
      disposeTransport: () => {},
      permissions,
      saver,
      cwd: dir,
      model: "m",
      resume: null,
      // Attached alone: a `dispose` then ENDS the session on the daemon (it is
      // kept ARCHIVED) instead of leaving it live for another device.
      shared: true,
    });
  return { store, saver, shared, model, daemon, build, client };
}

/** The laptop's copy of `UID`, written and then handed to the daemon. */
async function seeded(store: LogSessionStore): Promise<void> {
  const log = new FakeLog("D1");
  const write = new FakeReader(UID).read(log.base([user("remember me"), asst("I will")]), "cold");
  // The daemon and the laptop share ONE per-project folder: the log's cwd is this one.
  await store.write({ ...write, meta: { ...write.meta, cwd: dir } });
  await store.handToDaemon(UID);
  await store.drain();
}

/** `<uid>.state.json` as written, parsed. */
async function sidecar(): Promise<ReturnType<typeof parseStateFile> | null> {
  const text = await readFile(join(sessionsDir(), `${UID}.state.json`), "utf8").catch(() => null);
  return text === null ? null : parseStateFile(text, UID);
}

/** `archivedAt` in `<uid>.state.json`, or undefined (the daemon's own clock). */
async function archivedAt(): Promise<number | undefined> {
  const read = await sidecar();
  return read?.ok === true && read.value.kind === "unit"
    ? read.value.sidecar.archivedAt
    : undefined;
}

/** Wait for a condition; THROWS on a timeout (AGENTS §9: never a fixed sleep). */
async function until(pred: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`until: timed out after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Wait for an async condition; THROWS on a timeout (AGENTS §9: never a fixed sleep). */
async function untilAsync(pred: () => Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`untilAsync: timed out after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const logText = async (): Promise<string> =>
  await readFile(join(sessionsDir(), `${UID}.jsonl`), "utf8");

/** The response of a successful open, or a failed test naming the line. */
function opened(
  result: Awaited<ReturnType<typeof openHosted>>,
): Extract<Awaited<ReturnType<typeof openHosted>>, { kind: "opened" }> {
  if (result.kind !== "opened") {
    throw new Error(`not opened: ${result.line}`);
  }
  return result;
}

describe("openHosted (`--resume` of a daemon session)", () => {
  test("a claimed session: opens on the daemon place, its history the daemon's", async () => {
    // Mutation: `attachTo(uid, null)` without `reopen` → (b) below goes red; this
    // one goes red if the open seeds a copy instead of attaching (a fresh session).
    const rig = await setup();
    await seeded(rig.store);
    const claiming = await rig.client();
    await claiming.adopt(UID);
    await claiming.release();

    const result = opened(
      await openHosted({ build: rig.build, shared: rig.shared, uid: UID, status: () => {} }),
    );
    expect(result.startup.place).toEqual({ kind: "daemon" });
    expect(result.startup.badge).toEqual({ remote: true });
    expect(result.startup.daemonInPod).toBe(false);
    const controller = result.runtime.createSession();
    expect(controller.sessionId).toBe(UID);
    await drain(controller.send("SECOND"));
    // The transcript the model saw is the DAEMON's session, not a new one.
    expect(rig.model.seen.at(-1)?.join("|")).toContain("user:remember me");
    await result.runtime.release();
  });

  test("an ARCHIVED session is reopened (D2)", async () => {
    // Mutation: drop `reopen: true` → the attach answers `SessionArchived` and
    // the open fails.
    const rig = await setup();
    await seeded(rig.store);
    const claiming = await rig.client();
    await claiming.adopt(UID);
    // The daemon ENDS it (the idle TTL is the same path): kept ARCHIVED.
    rig.daemon.host.close(UID);
    await until(() =>
      rig.daemon.host.list({}).sessions.some((s) => s.sessionId === UID && s.archived === true),
    );
    await claiming.release();
    await untilAsync(async () => (await archivedAt()) !== undefined);
    const result = opened(
      await openHosted({ build: rig.build, shared: rig.shared, uid: UID, status: () => {} }),
    );
    expect(result.runtime.createSession().sessionId).toBe(UID);
    await result.runtime.release();
  });

  test("a marker the running daemon never claimed is ADOPTED (D6)", async () => {
    // Mutation: drop the adopt fallback → the attach answers `UnknownSession` and
    // this uid could never be reached again.
    const rig = await setup();
    await seeded(rig.store);
    const before = await sidecar();
    expect(before?.ok && before.value.kind === "marker").toBe(true);
    const result = opened(
      await openHosted({ build: rig.build, shared: rig.shared, uid: UID, status: () => {} }),
    );
    const after = await sidecar();
    // The daemon CLAIMED it: the sidecar is its own state now, not a marker.
    expect(after?.ok && after.value.kind === "unit").toBe(true);
    expect(result.runtime.createSession().sessionId).toBe(UID);
    await result.runtime.release();
  });

  test("no daemon and no way to start one: one line naming it, both files untouched (D4 of the factory)", async () => {
    const rig = await setup({ records: async () => [] });
    await seeded(rig.store);
    const log = await logText();
    const state = await readFile(join(sessionsDir(), `${UID}.state.json`), "utf8");
    const result = await openHosted({
      build: rig.build,
      shared: rig.shared,
      uid: UID,
      status: () => {},
    });
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") throw new Error("expected failed");
    expect(result.line).toContain("tentacle daemon");
    expect(await logText()).toBe(log);
    expect(await readFile(join(sessionsDir(), `${UID}.state.json`), "utf8")).toBe(state);
  });

  test("a failed attach DETACHES (a release), never closes: the session is not archived", async () => {
    // Mutation: `rollback` → `runtime.dispose()` (a close) → the sidecar gains
    // `archivedAt` and the person's session is ended by a failed resume.
    const rig = await setup({
      wrap: (built) => {
        if (built.kind !== "built") return built;
        const real = built.built.runtime;
        return {
          kind: "built",
          built: {
            ...built.built,
            runtime: {
              ...real,
              // The session IS open when the open reports a failure: what the
              // rollback then does to the daemon is what this row is about.
              attachTo: async (id, record, opts) => {
                await real.attachTo(id, record, opts);
                throw new Error("the daemon answered badly");
              },
            },
          },
        };
      },
    });
    await seeded(rig.store);
    const claiming = await rig.client();
    await claiming.adopt(UID);
    await claiming.release();
    const result = await openHosted({
      build: rig.build,
      shared: rig.shared,
      uid: UID,
      status: () => {},
    });
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") throw new Error("expected failed");
    expect(result.line).toContain("the daemon answered badly");
    // DETACHED, not ended: the daemon still holds it LIVE (a close keeps it
    // ARCHIVED, which is the state a failed resume must never cause).
    const held = rig.daemon.host.list({}).sessions.find((s) => s.sessionId === UID);
    expect(held?.archived ?? false).toBe(false);
  });
});

// T7: the facade STARTED at the daemon place (not hopped to it) still detaches
// on dispose — a `--resume` on the daemon must never close the session (RA3′ Q1).
test("a facade started at the daemon place DETACHES on dispose, never closes", async () => {
  const rig = await setup();
  await seeded(rig.store);
  const client = await rig.client();
  await client.attachTo(UID, null, { reopen: true });
  const calls: string[] = [];
  const initial: LocalRuntime = {
    ...client,
    release: async () => {
      calls.push("release");
      await client.release();
    },
    dispose: async () => {
      calls.push("dispose");
      await client.dispose();
    },
  };
  const facade = createHopRuntime({
    initial,
    // What `main` hands a hosted `--resume` (D1): the place IS the daemon.
    startup: placeView({ kind: "daemon" }, false),
    shared: rig.shared,
    load: (uid) => rig.store.load(uid),
    owner: {
      handToDaemon: (uid) => rig.store.handToDaemon(uid),
      takeBack: (uid, head) => rig.store.takeBack(uid, head),
      ownerOf: (uid) => rig.store.ownerOf(uid),
    },
    build: rig.build,
    status: () => {},
  });
  await facade.dispose();
  expect(calls).toEqual(["release"]);
});

// The `main` wiring has no seam (a real `ensureDaemon` would spawn a process,
// and the TUI owns the terminal): pinned by TEXT, as `session-hop-targets`'
// guards are. Each line is a decision above — dropping it is silent otherwise.
test("grep-guard: `main` routes a hosted resume to the daemon place and says the way back", async () => {
  const main = await Bun.file(`${import.meta.dir}/../src/main.ts`).text();
  // D1: the tui branch attaches; `run`/`attach` keep the refusal default (D5).
  expect(main).toContain('openSessions(topFlags, topBools, false, "attach")');
  expect(main).toContain("if (sessions.hosted !== undefined) {");
  expect(main).toContain("build: hopBuilder(hopDeps),");
  // Non-vacuity: the daemon-place runtime is the startup the TUI begins with.
  expect(main).toContain("const place: { current: HopPlace } = { current: startup.place };");
  // D7: the exit hint, with the full uid.
  expect(main).toContain(
    "`[remote] session ${staying} stays on the daemon — resume: tentacle --resume ${staying}\\n`",
  );
  // feat/tui-detach D6: a `/detach` asked for the exit, so it gets the richer
  // line (where it runs, the pid, the relay, the way back) instead of that one.
  expect(main).toContain('mode: "hop",');
  expect(main).toContain("detachedLine({");
  expect(main).toContain("relay: daemonRelays,");
});

// docs/feat/remote-access-pair.md S2.2: a FRESH `tentacle --remote-control`
// starts ON the daemon (Step 0: a session with no log cannot be handed over).
describe("openOnDaemon (a fresh `--remote-control`)", () => {
  test("opens on the daemon place; the TUI's first session is created there, the daemon's own", async () => {
    // Mutation: attach to a uid (as `openHosted` does) → the fresh id is unknown and it fails.
    const rig = await setup();
    const result = await openOnDaemon({ build: rig.build, shared: rig.shared, status: () => {} });
    if (result.kind !== "opened") throw new Error(`not opened: ${result.line}`);
    expect(result.startup.place).toEqual({ kind: "daemon" });
    const controller = result.runtime.createSession();
    const id = controller.sessionId;
    expect(typeof id).toBe("string");
    await drain(controller.send("HELLO"));
    expect(rig.model.seen.at(-1)?.join("|")).toContain("user:HELLO");
    // Written by the DAEMON (its sidecar), never a laptop copy.
    await untilAsync(
      async () =>
        (await readFile(join(sessionsDir(), `${id}.state.json`), "utf8").catch(() => null)) !==
        null,
    );
    expect(await rig.store.ownerOf(String(id))).toBe("daemon");
    await result.runtime.release();
  });

  test("no daemon and no way to start one: one line, nothing opened", async () => {
    const rig = await setup({ records: async () => [] });
    const result = await openOnDaemon({ build: rig.build, shared: rig.shared, status: () => {} });
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") throw new Error("expected failed");
    expect(result.line).toStartWith("remote control is off — the daemon could not be reached: ");
    expect(result.line).toContain("tentacle daemon");
  });
});
