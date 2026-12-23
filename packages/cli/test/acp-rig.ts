/**
 * The acp-adapter-daemon test rig: a fake ACP editor speaking raw JSON lines
 * (no SDK on the client side) over an in-memory stdio pair ↔ `acpMain` ↔ a
 * REAL in-memory daemon (`createChannelPair` + `Connection` + `SessionHost`,
 * as `agent-message.e2e.test.ts` does) whose session agents come from a
 * scripted model.
 *
 * The `dial` seam hands the runtime the adapter's OWN `PermissionBroker`, so a
 * second broker (AGENTS §7) would silently decouple the two ends.
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Agent } from "@tentacle/agent";
import { RemoteClient } from "@tentacle/client";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type Guard,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  Connection,
  type ImagePolicy,
  type ModelSwitch,
  type ModelsCatalogue,
  SessionHost,
} from "@tentacle/daemon";
import { ToolRegistry, fsWriteTool } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { acpMain } from "../src/acp.ts";
import type { TentacleConfig } from "../src/config.ts";
import {
  type LocalRuntime,
  type PersistingController,
  createLocalRuntime,
} from "../src/local-runtime.ts";
import { SessionSaver } from "../src/session-saver.ts";

/** One model round: its events, optionally held behind a gate. */
export type Step =
  | { readonly events: readonly StreamEvent[]; readonly gate?: Promise<void> }
  | readonly StreamEvent[];

/** The gated form (an object); `Array.isArray` alone does not narrow a readonly array. */
const isGated = (
  step: Step,
): step is { readonly events: readonly StreamEvent[]; readonly gate?: Promise<void> } =>
  !Array.isArray(step);

export const text = (delta: string): StreamEvent => ({ type: "text", delta });
export const done: StreamEvent = { type: "done" };
export const writeCall = (
  id: string,
  path = "hello.txt",
  content = "hello from acp",
): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name: "fs_write", arguments: JSON.stringify({ path, content }) },
});

/** The model asks to replace `oldString` by `newString` in `path` (fs_edit). */
export const editCall = (
  id: string,
  path: string,
  oldString: string,
  newString: string,
): StreamEvent => ({
  type: "tool_call",
  toolCall: {
    id,
    name: "fs_edit",
    arguments: JSON.stringify({ path, old_string: oldString, new_string: newString }),
  },
});

/** A model whose every round is scripted; the last step repeats. */
export class Scripted implements ModelProvider {
  readonly id = "scripted";
  private readonly steps: Step[];
  /** Every request the model saw, in order (a test can assert what reached it). */
  readonly seen: ChatRequest[] = [];
  constructor(steps: readonly Step[]) {
    this.steps = [...steps];
  }
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push(request);
    const step = this.steps.length > 1 ? this.steps.shift() : this.steps[0];
    const events = step === undefined ? [done] : isGated(step) ? step.events : step;
    if (step !== undefined && isGated(step) && step.gate !== undefined) {
      await step.gate;
    }
    for (const event of events) {
      yield event;
    }
  }
}

/**
 * The daemon's `/model` switch over the rig's catalogue (v2e): without it a
 * hosted session's `models()`/`set_model` is `switchingUnavailable`, so the
 * model option's success path could never be exercised (Review round 1).
 */
function catalogueSwitch(catalogue: ModelsCatalogue): ModelSwitch {
  let active: string | null = null;
  return {
    current: () => active,
    select: (pick) => {
      if (pick === null) {
        active = null;
        return { model: catalogue.start.model, contextWindow: catalogue.start.contextWindow };
      }
      if (typeof pick !== "string") {
        throw new Error("the rig's catalogue lists no discovered pick");
      }
      const entry = catalogue.entries.find((candidate) => candidate.name === pick);
      if (entry === undefined) {
        throw new Error(`no models entry ${JSON.stringify(pick)}`);
      }
      active = pick;
      return { model: entry.model, contextWindow: entry.contextWindow };
    },
  };
}

/** The daemon's OWN broker: a single-broker break would let it answer. */
export class SpyBroker extends PermissionBroker {
  readonly asked: string[] = [];
  override request(...args: Parameters<PermissionBroker["request"]>) {
    this.asked.push(args[0].title);
    return super.request(...args);
  }
}

/** A saver whose `drain` waits on `gate`: the open-chain race's deterministic step. */
export class GatedSaver extends SessionSaver {
  constructor(
    target: ConstructorParameters<typeof SessionSaver>[0],
    private readonly gate: Promise<void>,
    private readonly onEnter: () => void = () => {},
  ) {
    super(target, () => {});
  }
  override async drain(options?: Parameters<SessionSaver["drain"]>[0]): Promise<string[]> {
    this.onEnter();
    await this.gate;
    return super.drain(options);
  }
}

/**
 * The workspace the tools act on: writes land for real, under `dir`, so a
 * journey's end state is the file a person would open — not a spy's memory.
 */
const workspaceEnv = (dir: string): ExecutionEnvironment => ({
  id: "fs",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async (path) => readFile(isAbsolute(path) ? path : join(dir, path), "utf8"),
  writeFile: async (path, content) => {
    await writeFile(isAbsolute(path) ? path : join(dir, path), content, "utf8");
  },
});

export interface Frame {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
}

/** Everything a test needs from one adapter ↔ daemon pair. */
export interface AcpRig {
  readonly dir: string;
  /** The real in-memory daemon on the other end (its `list` is the daemon's truth). */
  readonly host: SessionHost;
  readonly frames: Frame[];
  readonly errors: string[];
  readonly spy: SpyBroker;
  /** Every session id this editor's saver was asked to WRITE (production asks for none). */
  readonly writes: string[];
  /** Every `blob/open` this editor sent (acp-images: a pre-flight refusal sends none). */
  readonly blobOpens: string[];
  /** The editor writes one NDJSON frame. */
  send(frame: object): Promise<void>;
  /** Poll the very condition the next assertion reads (AGENTS §9: no sleeps). */
  waitFor<T>(check: () => T | undefined, what: string | (() => string), ms?: number): Promise<T>;
  /** The response frame for one request id. */
  reply(id: number, what?: string, ms?: number): Promise<Frame>;
  /** The first frame with this method (an update or an ask). */
  frameOf(method: string): Promise<Frame>;
  /** Close the editor's stdin; the adapter must detach and exit 0. */
  close(): Promise<number>;
  /** A SECOND `tentacle acp` process on the same daemon (the restart test). */
  restart(): Promise<AcpRig>;
}

/** A second client of the same daemon (the phone / the TUI), with its real `initialize`. */
export async function secondClient(
  host: SessionHost,
  /** Unset: it ASKS a person (a held ask). `new PermissionBroker()`: it answers its own. */
  permissions: PermissionBroker = new PermissionBroker(undefined, { holdUntilSet: true }),
): Promise<{
  readonly client: RemoteClient;
  /** Open one session and run one turn through it; the daemon's uid. */
  runTurn(body: string): Promise<string>;
  close(): Promise<void>;
}> {
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, host);
  // A real TUI/phone ASKS a person: its broker HOLDS an ask (the default
  // `allowAll` would auto-answer, and the editor would never see its own ask).
  const client = new RemoteClient(clientCh, permissions, undefined, {
    clientInfo: { name: "tentacle", version: "1.2.3" },
  });
  await client.initialize();
  return {
    client,
    runTurn: async (body) => {
      const controller = client.newSession();
      for await (const _ of controller.send(body)) {
        // consume
      }
      const uid = controller.sessionId;
      if (uid === null) {
        throw new Error("the daemon opened no session");
      }
      // Keep following it (the session stays live, one client attached).
      return uid;
    },
    close: async () => {
      client.close();
      connection.close();
    },
  };
}

export async function startAcpRig(
  model: ModelProvider | (() => ModelProvider),
  options: {
    readonly tools?: ToolRegistry;
    /** Holds every `drain()` until it resolves (the open-chain race test). */
    readonly saveGate?: Promise<void>;
    /** Called when a `drain()` starts: the moment an open is inside its write. */
    readonly onSaveDrain?: () => void;
    /** What this daemon does with image prompts (acp-images); unset = off. */
    readonly images?: ImagePolicy;
    /** The daemon's `/model` catalogue (v2e): unset = it lists none. */
    readonly models?: ModelsCatalogue;
    /** The daemon's decision guard (decision-guard D3): unset = none. */
    readonly guard?: () => Guard | undefined;
    /**
     * Holds the FIRST `blob/open` call until its `hold` resolves (acp-images:
     * the deterministic "cancel during the upload" step — never a sleep).
     */
    readonly uploadGate?: { readonly hold: Promise<void>; readonly entered: () => void };
    /**
     * v2e L4: the daemon's history never reaches the watcher (the load's replay
     * wait must bound). Wrapped here, on the RUNTIME: the wire carries it as a
     * paged `session/log` read, not one frame, so this is the honest cut.
     */
    readonly dropHistory?: boolean;
  } = {},
): Promise<AcpRig> {
  // A factory gives each SESSION its own script: a shared instance queues every
  // session's rounds into one list, so two concurrent sessions would steal each
  // other's steps.
  const modelOf = typeof model === "function" ? model : (): ModelProvider => model;
  const dir = await mkdtemp(join(tmpdir(), "acp-rig-"));
  const env = workspaceEnv(dir);
  const spy = new SpyBroker();
  const tools = options.tools ?? new ToolRegistry().register(fsWriteTool);
  const host = new SessionHost({
    defaultCwd: dir,
    ...(options.images === undefined ? {} : { images: options.images }),
    // Production `serve` (v2e): the switch is SHARED (an OpenResult carries it,
    // and `session/set_auto_accept` lands) and `/model` is answered.
    sharedAutoAccept: true,
    answersAutoAccept: true,
    ...(options.models === undefined ? {} : { models: () => options.models as ModelsCatalogue }),
    ...(options.guard === undefined ? {} : { guard: options.guard }),
    createAgent: (_cwd, ctx) => ({
      agent: new Agent({
        model: modelOf(),
        tools,
        env,
        requestPermission: (request, opts) => spy.request(request, opts),
        ...(ctx.attachments === undefined ? {} : { attachments: ctx.attachments }),
      }),
      permissions: spy,
      ...(options.models === undefined ? {} : { modelSwitch: catalogueSwitch(options.models) }),
    }),
  });
  return wireEditor({
    dir,
    host,
    spy,
    tools,
    modelOf,
    saveGate: options.saveGate,
    onSaveDrain: options.onSaveDrain,
    images: options.images,
    uploadGate: options.uploadGate,
    models: options.models,
    dropHistory: options.dropHistory,
  });
}

interface WireDeps {
  readonly dir: string;
  readonly host: SessionHost;
  readonly spy: SpyBroker;
  readonly tools: ToolRegistry;
  readonly modelOf: () => ModelProvider;
  readonly saveGate?: Promise<void>;
  readonly onSaveDrain?: () => void;
  readonly images?: ImagePolicy;
  readonly uploadGate?: { readonly hold: Promise<void>; readonly entered: () => void };
  readonly models?: ModelsCatalogue;
  readonly dropHistory?: boolean;
}

/**
 * A channel whose first `blob/open` call waits for `gate.hold`: the upload is
 * in flight (and the editor cancels) at a point the test chooses, not a sleep.
 */
function gateBlobOpen(
  channel: DuplexChannel,
  gate: { readonly hold: Promise<void>; readonly entered: () => void },
): DuplexChannel {
  let held = false;
  return {
    ...channel,
    send(data: string) {
      if (!held && data.includes('"blob/open"')) {
        held = true;
        gate.entered();
        void gate.hold.then(() => channel.send(data));
        return;
      }
      channel.send(data);
    },
  };
}

/** Tally every `blob/open` the editor sends, forwarding it unchanged. */
function countBlobOpen(channel: DuplexChannel, into: string[]): DuplexChannel {
  return {
    ...channel,
    send(data: string) {
      if (data.includes('"blob/open"')) {
        into.push(data);
      }
      channel.send(data);
    },
  };
}

/** One `tentacle acp` PROCESS on an existing daemon: its own channel pair and stdio pair. */ async function wireEditor({
  dir,
  host,
  spy,
  tools,
  modelOf,
  saveGate,
  onSaveDrain,
  images,
  uploadGate,
  models,
  dropHistory,
}: WireDeps): Promise<AcpRig> {
  const [daemonCh, clientCh] = createChannelPair();
  const connection = new Connection(daemonCh, host);
  const blobOpens: string[] = [];
  const channel = countBlobOpen(
    uploadGate === undefined ? clientCh : gateBlobOpen(clientCh, uploadGate),
    blobOpens,
  );
  /** The save calls the runtime made: `persist: false` must keep this empty. */
  const writes: string[] = [];
  const saverTarget = {
    write: async (update: { readonly id: string }) => {
      writes.push(update.id);
    },
    remove: async () => {},
  };
  const saver =
    saveGate === undefined
      ? new SessionSaver(saverTarget, () => {})
      : new GatedSaver(saverTarget, saveGate, onSaveDrain);

  const editor = fakeEditor((stdio) =>
    acpMain({
      ...stdio,
      version: "1.2.3",
      loadConfig: async () => ({ cwd: dir, contextWindow: 1000 }) as unknown as TentacleConfig,
      dial: async (deps) => {
        const runtime = await createLocalRuntime({
          channel,
          disposeTransport: () => connection.close(),
          // ONE broker (AGENTS §7): the dial seam hands the runtime the adapter's own.
          permissions: deps.permissions,
          saver,
          // Production (`daemon-dial.ts`): the daemon owns the session file.
          persist: false,
          cwd: dir,
          model: "m",
          resume: null,
          // Production (`daemon-dial.ts`): a `serve` daemon owns this session's
          // switch and its model, and both are SHARED (v2e).
          daemonKind: "serve",
          sharedAutoAccept: true,
          daemonWakes: true,
        });
        return {
          kind: "built",
          runtime: dropHistory === true ? withoutHistory(runtime) : runtime,
        };
      },
    }),
  );
  return {
    ...editor,
    dir,
    host,
    spy,
    writes,
    blobOpens,
    restart: () =>
      wireEditor({
        dir,
        host,
        spy,
        tools,
        modelOf,
        saveGate,
        onSaveDrain,
        images,
        uploadGate,
        models,
        dropHistory,
      }),
  };
}

/** The editor's side of one `tentacle acp` process: raw NDJSON frames over an in-memory stdio pair. */
export interface FakeEditor {
  readonly frames: Frame[];
  readonly errors: string[];
  send(frame: object): Promise<void>;
  waitFor<T>(check: () => T | undefined, what: string | (() => string), ms?: number): Promise<T>;
  reply(id: number, what?: string, ms?: number): Promise<Frame>;
  frameOf(method: string): Promise<Frame>;
  close(): Promise<number>;
}

/**
 * v2e L4's cut: the daemon's history never reaches the watcher. A runtime whose
 * `createSession` hands out a controller that FILTERS the `history` activity —
 * the adapter's replay wait must then bound itself (the real one arrives on
 * `session/log`, read through the client, so there is no single frame to drop).
 */
function withoutHistory(runtime: LocalRuntime): LocalRuntime {
  const controllerOf = (controller: PersistingController): PersistingController =>
    new Proxy(controller, {
      get(target, prop) {
        if (prop === "watch") {
          return (listener: (activity: { readonly kind: string }) => void): (() => void) =>
            target.watch((activity) => {
              if (activity.kind !== "history") {
                listener(activity);
              }
            });
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === "createSession") {
        return () => controllerOf(target.createSession());
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Run one `acpMain` (given its stdio and `err`) behind a fake editor. */
export function fakeEditor(
  start: (stdio: {
    readonly stdin: ReadableStream<Uint8Array>;
    readonly stdout: WritableStream<Uint8Array>;
    readonly err: (line: string) => void;
  }) => Promise<number>,
): FakeEditor {
  const toAgent = new TransformStream<Uint8Array, Uint8Array>();
  const toEditor = new TransformStream<Uint8Array, Uint8Array>();
  const editorIn = toAgent.writable.getWriter();
  const frames: Frame[] = [];
  const errors: string[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  const read = (async () => {
    const reader = toEditor.readable.getReader();
    for (;;) {
      const { value, done: ended } = await reader.read();
      if (ended) {
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const line = buffer.indexOf("\n");
        if (line < 0) {
          break;
        }
        frames.push(JSON.parse(buffer.slice(0, line)) as Frame);
        buffer = buffer.slice(line + 1);
      }
    }
  })();

  const waitFor = <T>(
    check: () => T | undefined,
    what: string | (() => string),
    ms = 5000,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`)),
        ms,
      );
      const tick = (): void => {
        const value = check();
        if (value !== undefined) {
          clearTimeout(timer);
          resolve(value);
        } else {
          setTimeout(tick, 2);
        }
      };
      tick();
    });

  const running = start({
    stdin: toAgent.readable,
    stdout: toEditor.writable,
    err: (line) => errors.push(line),
  });

  const dump = (): string => `frames: ${JSON.stringify(frames)}; errors: ${errors.join(" | ")}`;
  return {
    frames,
    errors,
    async send(frame) {
      await editorIn.write(new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
    },
    waitFor,
    reply: (id, what = `the response to ${id}`, ms = 5000) =>
      waitFor(
        () => frames.find((f) => f.id === id),
        () => `${what} (${dump()})`,
        ms,
      ),
    frameOf: (method) =>
      waitFor(
        () => frames.find((f) => f.method === method),
        () => `${method} (${dump()})`,
      ),
    async close() {
      await editorIn.close();
      const code = await running;
      // `read` stays pending: the adapter never closes the editor's own stream,
      // so every frame a test needs was already awaited by then.
      void read;
      return code;
    },
  };
}

/** The ACP `initialize` handshake a real editor sends (`clientCapabilities` real). */
export const initialize = (id = 1, clientCapabilities: Record<string, unknown> = {}): object => ({
  jsonrpc: "2.0",
  id,
  method: "initialize",
  params: { protocolVersion: 1, clientCapabilities },
});

export const newSession = (id: number, cwd: string): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/new",
  params: { cwd, mcpServers: [] },
});

export const prompt = (id: number, sessionId: string, body: string): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/prompt",
  params: { sessionId, prompt: [{ type: "text", text: body }] },
});

/** A `session/prompt` whose blocks are given as they are (acp-images: text + image). */
export const promptWith = (id: number, sessionId: string, blocks: readonly object[]): object => ({
  jsonrpc: "2.0",
  id,
  method: "session/prompt",
  params: { sessionId, prompt: blocks },
});

export const allowOnce = (askId: number | undefined): object => ({
  jsonrpc: "2.0",
  id: askId,
  result: { outcome: { outcome: "selected", optionId: "allow_once" } },
});
