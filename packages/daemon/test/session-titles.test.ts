import { describe, expect, test } from "bun:test";
import { Agent, type LoadResult, Session, sessionTitle } from "@tentacle/agent";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  ModelYieldError,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { Connection } from "../src/connection.ts";
import { type Attachment, HostedSession } from "../src/hosted-session.ts";
import { SessionHost } from "../src/session-host.ts";
import type { LogWrite } from "../src/session-log-store.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore, decodeFiles, filesOf } from "./support/daemon-store-spy.ts";

// Session titles (docs/feat/session-titles.md): the daemon generates a title
// after the first exchange, in the background, never in the user's way; a
// rename wins forever; the title travels as an update AND in the snapshot /
// list; it is persisted. Each test names the mutation that turns it red.

const CWD = "/tmp/titles-work";
const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
/**
 * Wait for `cond`, in 1 ms steps, for up to `ms`. The default is a dead-man
 * switch, not the assertion: a turn ending and its title request settling take
 * however long a loaded machine takes.
 */
async function until(cond: () => boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
    await tick();
  }
}
const env = {} as ExecutionEnvironment;
const go = (text: string) => [{ type: "text" as const, text }];

/** The turn model: one text reply per call; logs into `order`. */
class TurnModel implements ModelProvider {
  readonly id = "turn";
  calls = 0;
  constructor(private readonly order: string[] = []) {}
  async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
    this.calls++;
    this.order.push("turn");
    await tick();
    yield { type: "text", delta: `reply ${this.calls}` };
    yield { type: "done" };
  }
}

type Step =
  | { readonly text: string }
  | { readonly throws: string }
  /** The local line gave this low-priority request way (model-providers S3-B). */
  | { readonly yields: true }
  /** Waits `lineMs` in a local line (then `onSlot`), runs `runMs`, answers `text`; an abort while in line gives way. */
  | { readonly lineMs: number; readonly runMs: number; readonly text: string }
  /** Waits in line until its clock aborts it, then gives way (the wait outlasted the clock). */
  | { readonly lineOut: true }
  /** Waits until aborted (then throws), or until `release`d with `text` — ignoring the abort if `ignoreAbort`. */
  | { readonly hang: true; readonly ignoreAbort?: boolean };

/** The title model: one scripted step per call; records every request and signal. */
class TitleModel implements ModelProvider {
  readonly id = "title";
  readonly requests: ChatRequest[] = [];
  private releases: Array<(text: string) => void> = [];
  constructor(
    private readonly steps: readonly Step[],
    private readonly order: string[] = [],
  ) {}
  get calls(): number {
    return this.requests.length;
  }
  signal(i: number): AbortSignal | undefined {
    return this.requests[i]?.signal;
  }
  release(text: string): void {
    for (const r of this.releases.splice(0)) r(text);
  }
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const step = this.steps[this.requests.length] ?? { text: "Spare title" };
    this.requests.push(request);
    this.order.push("title");
    request.signal?.addEventListener("abort", () => this.order.push("title-aborted"));
    await tick();
    if ("throws" in step) throw new Error(step.throws);
    if ("yields" in step) throw new ModelYieldError();
    if ("lineOut" in step) {
      await new Promise<void>((resolve) => {
        if (request.signal?.aborted) resolve();
        request.signal?.addEventListener("abort", () => resolve());
      });
      throw new ModelYieldError();
    }
    if ("lineMs" in step) {
      await new Promise((r) => setTimeout(r, step.lineMs));
      if (request.signal?.aborted) throw new ModelYieldError();
      request.onSlot?.();
      await new Promise((r) => setTimeout(r, step.runMs));
      if (request.signal?.aborted) throw new Error("aborted");
      yield { type: "text", delta: step.text };
      yield { type: "done" };
      return;
    }
    if ("hang" in step) {
      const text = await new Promise<string>((resolve, reject) => {
        this.releases.push(resolve);
        if (!step.ignoreAbort) {
          const abort = () => reject(new Error("aborted"));
          if (request.signal?.aborted) abort();
          request.signal?.addEventListener("abort", abort);
        }
      });
      yield { type: "text", delta: text };
      yield { type: "done" };
      return;
    }
    // Reasoning is never part of the title.
    yield { type: "reasoning", delta: "thinking…" };
    yield { type: "text", delta: step.text };
    yield { type: "done" };
  }
}

/** The two-file in-memory store (`support/daemon-store-spy.ts`, the persistence suite's). */
class MemStore extends SpyDaemonStore {}

/** Plays one scripted round per model call (the persistence suite's model): one call per `title` step. */
class Scripted implements ModelProvider {
  readonly id = "scripted";
  private call = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.call++] ?? [{ type: "done" as const }]) yield event;
  }
}

/** One tool call as a stream event (the persistence suite's `call`). */
const call = (id: string, name: string, args: Record<string, unknown> = {}): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});

interface Rig {
  host: SessionHost;
  errors: Error[];
  /** Title failures have their OWN channel (OD5): never the turn one, never a client. */
  titleErrors: Error[];
  turnModel: TurnModel;
  /** Every agent the host built, in order (a `swapAgent` needs one). */
  agents: Agent[];
  store: MemStore | undefined;
}

/** A record store whose saves can be held, then landed or failed one by one (review round 1, finding 1). */
class GatedStore extends MemStore {
  gate = false;
  private gated: Array<(fail: boolean) => void> = [];
  override async write(unit: LogWrite): Promise<void> {
    if (this.gate) {
      const fail = await new Promise<boolean>((r) => this.gated.push(r));
      if (fail) throw new Error("disk full");
    }
    return super.write(unit);
  }
  get waiting(): number {
    return this.gated.length;
  }
  /** Settle the oldest held save. */
  settle(fail: boolean): void {
    this.gated.shift()?.(fail);
  }
}

/** The turn model, its `gated`-th call held until `open()` (review round 1, finding 2). */
class GatedTurnModel extends TurnModel {
  private gate: (() => void) | null = null;
  private readonly opened: Promise<void>;
  /** True once the gated call has REACHED the hold (a real sync point, not a sleep). */
  held = false;
  /** The gate is used ONCE: later calls (a held turn keeps `calls` still) must not re-hit it. */
  private gatedDone = false;
  constructor(
    private readonly gated: number,
    order: string[],
  ) {
    super(order);
    this.opened = new Promise((r) => {
      this.gate = r;
    });
  }
  open(): void {
    this.gate?.();
  }
  override async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    if (!this.gatedDone && this.calls + 1 === this.gated) {
      this.gatedDone = true;
      this.held = true;
      await this.opened;
    }
    yield* super.stream(request);
  }
}

function rig(
  titleModel: ModelProvider | undefined,
  opts: {
    store?: MemStore;
    titleTimeoutMs?: number;
    order?: string[];
    turnModel?: TurnModel;
    register?: (registry: ToolRegistry) => void;
  } = {},
): Rig {
  const errors: Error[] = [];
  const titleErrors: Error[] = [];
  const agents: Agent[] = [];
  const turnModel = opts.turnModel ?? new TurnModel(opts.order);
  const persister = opts.store
    ? new SessionPersister({
        store: opts.store,
        cwd: CWD,
        model: "m",
        onError: (e) => errors.push(e),
      })
    : undefined;
  const host = new SessionHost({
    defaultCwd: CWD,
    ...(persister ? { persister } : {}),
    onTurnError: (e) => errors.push(e),
    onTitleError: (e) => titleErrors.push(e),
    ...(opts.titleTimeoutMs !== undefined ? { titleTimeoutMs: opts.titleTimeoutMs } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      opts.register?.(registry);
      const agent = new Agent({ model: turnModel, tools: registry, env });
      agents.push(agent);
      return { agent, permissions, ...(titleModel ? { titleModel } : {}) };
    } /* `titleModel`: absent on a tree without titles (ignored there) */,
  } as ConstructorParameters<typeof SessionHost>[0]);
  return { host, errors, titleErrors, turnModel, agents, store: opts.store };
}

function sink() {
  const updates: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => updates.push(u) };
  const titles = () =>
    updates.flatMap((u) =>
      (u.update.type as string) === "session_title"
        ? [u.update as unknown as { title: string; source: string }]
        : [],
    );
  return { attachment, updates, titles };
}

/** Open a fresh session on `r` with `a` attached, run one prompt, wait for its end. */
async function firstExchange(
  r: Rig,
  a: ReturnType<typeof sink>,
  id = "s1",
): Promise<HostedSession> {
  const { hosted } = r.host.open({ sessionId: id, create: true }, a.attachment);
  hosted.prompt("t1", go("please fix the login bug"));
  await until(() => !hosted.running);
  return hosted;
}

const titleOf = (hosted: HostedSession) =>
  (hosted.snapshotPage() as unknown as { title?: { text: string; source: string } }).title;
const renameOf = (target: { rename?: unknown }) =>
  target.rename as ((...args: unknown[]) => { text: string; source: string }) | undefined;

describe("generation (docs/feat/session-titles.md)", () => {
  test("D1 after the first exchange every attached client gets session_title; summary + snapshot agree", async () => {
    const title = new TitleModel([{ text: '"Fix the login bug."' }]);
    const r = rig(title);
    const a = sink();
    const b = sink();
    const hosted = await firstExchange(r, a);
    r.host.open({ sessionId: "s1" }, b.attachment);
    await until(() => a.titles().length > 0, 500).catch(() => {});
    expect(a.titles()).toEqual([
      { type: "session_title", title: "Fix the login bug", source: "model" } as never,
    ]);
    expect(b.titles()).toEqual(a.titles());
    expect(hosted.summary(CWD).title).toBe("Fix the login bug");
    expect(titleOf(hosted)).toEqual({ text: "Fix the login bug", source: "model" });
    // The request: the exchange's texts, bounded, no tools, a signal.
    const request = title.requests[0];
    expect(request?.messages.at(-1)?.content).toContain("please fix the login bug");
    expect(request?.messages.at(-1)?.content).toContain("reply 1");
    expect(request?.maxTokens).toBe(64);
    expect(request?.reasoning).toBe("off");
    expect(request?.tools).toEqual([]);
    expect(request?.signal).toBeInstanceOf(AbortSignal);
    // One call per session: the next turn end does not ask again.
    hosted.prompt("t2", go("again"));
    await until(() => !hosted.running);
    await tick(5);
    expect(title.calls).toBe(1);
    // Before the first exchange: the derived title, `auto`.
    const fresh = r.host.open({ sessionId: "s2", create: true }, sink().attachment).hosted;
    expect(titleOf(fresh)).toEqual({ text: "(empty)", source: "auto" });
  });

  test("D2 generation never runs in the steering window: 0 calls when finishTurn returns, 1 after a macrotask (M2)", async () => {
    const title = new TitleModel([{ text: "T" }]);
    const r = rig(title);
    let atEnd = -1;
    const a: Attachment = {
      send: (u) => {
        if (u.update.type === "turn_end") {
          // After the synchronous stretch that ends the turn (microtask), before any macrotask.
          queueMicrotask(() => {
            atEnd = title.calls;
          });
        }
      },
    };
    const { hosted } = r.host.open({ sessionId: "s1", create: true }, a);
    hosted.prompt("t1", go("hello"));
    await until(() => !hosted.running);
    expect(atEnd).toBe(0);
    await until(() => title.calls === 1, 500).catch(() => {});
    expect(title.calls).toBe(1);
  });

  test("D3 a prompt aborts a pending title request BEFORE its own model call; the next turn end retries (M3)", async () => {
    const order: string[] = [];
    const title = new TitleModel([{ hang: true }, { text: "Retried title" }], order);
    const r = rig(title, { order });
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => title.calls === 1);
    hosted.prompt("t2", go("next"));
    // Synchronously, inside `prompt`: the title request is already aborted.
    expect(title.signal(0)?.aborted).toBe(true);
    await until(() => !hosted.running);
    expect(order.slice(0, 4)).toEqual(["turn", "title", "title-aborted", "turn"]);
    await until(() => a.titles().length > 0, 500).catch(() => {});
    // An abort by the user is not a failure: no error, and the retry ran.
    expect(title.calls).toBe(2);
    expect(r.errors).toEqual([]);
    expect(hosted.summary(CWD).title).toBe("Retried title");
  });

  test("D3 a compaction and a send-now take the slot the same way: the title request is aborted first", async () => {
    const title = new TitleModel([{ hang: true }, { hang: true }, { hang: true }]);
    const r = rig(title);
    const hosted = await firstExchange(r, sink());
    await until(() => title.calls === 1);
    void hosted.compact().catch(() => {});
    expect(title.signal(0)?.aborted).toBe(true);
    await until(() => !hosted.running);
    // Only a turn end retries (a compaction's end does not).
    await tick(5);
    expect(title.calls).toBe(1);
    hosted.prompt("t2", go("after the compaction"));
    await until(() => !hosted.running);
    await until(() => title.calls === 2);
    // An idle send-now starts its turn at once: the same abort first.
    hosted.sendNow("t3", { kind: "turn", turnId: "t2" }, [{ id: "m1", text: "now" }]);
    expect(title.signal(1)?.aborted).toBe(true);
    await until(() => !hosted.running);
  });

  // Review round 1, finding 2 (mutation F: drop `this.running` in the kick's
  // macrotask): the re-check is what keeps a title request out of a turn that
  // took the slot between the turn end and the 0-ms kick.
  test("F2 a send-now successor started by finishTurn holds the slot when the kick fires: no title call until it ends", async () => {
    const order: string[] = [];
    const turnModel = new GatedTurnModel(3, order);
    const title = new TitleModel([{ throws: "boom" }, { text: "After the successor" }], order);
    const r = rig(title, { order, turnModel });
    const hosted = await firstExchange(r, sink());
    // The first attempt fails: the session may still get a title (1 < 2).
    await until(() => r.titleErrors.length === 1);
    hosted.prompt("t2", go("more"));
    await until(() => turnModel.calls === 2);
    // A send-now during t2: t2 is cancelled, and ITS finishTurn starts t3
    // (`settleSuccessor` runs before `kickTitle`). t3 is held in its model call.
    hosted.sendNow("t3", { kind: "turn", turnId: "t2" }, [{ id: "m1", text: "now" }]);
    await tick(20);
    expect(hosted.running).toBe(true);
    expect(title.calls).toBe(1);
    turnModel.open();
    await until(() => !hosted.running);
    await until(() => title.calls === 2);
    expect(order).toEqual(["turn", "title", "turn", "turn", "title"]);
    await until(() => hosted.summary(CWD).title === "After the successor");
  });

  test("F2 a prompt in the same tick as turn_end (before the 0-ms kick): the title waits for that turn", async () => {
    const order: string[] = [];
    const turnModel = new GatedTurnModel(2, order);
    const title = new TitleModel([{ text: "Waited title" }], order);
    const r = rig(title, { order, turnModel });
    let first = true;
    const attachment: Attachment = {
      send: (u) => {
        if (u.update.type === "turn_end" && first) {
          first = false;
          // A microtask: after finishTurn's synchronous stretch, before its timer.
          queueMicrotask(() => hosted.prompt("t2", go("more")));
        }
      },
    };
    const hosted = r.host.open({ sessionId: "s1", create: true }, attachment).hosted;
    hosted.prompt("t1", go("please fix the login bug"));
    await tick(20);
    expect(hosted.running).toBe(true);
    expect(title.calls).toBe(0);
    turnModel.open();
    await until(() => !hosted.running);
    await until(() => title.calls === 1);
    expect(order).toEqual(["turn", "turn", "title"]);
  });

  test("D5 failures: an error, an unusable reply, a timeout → no title, logged, at most 2 attempts", async () => {
    const title = new TitleModel([{ throws: "boom" }, { text: "  \n " }, { text: "never asked" }]);
    const r = rig(title);
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => r.titleErrors.length === 1);
    expect(r.titleErrors[0]?.message).toBe("title generation failed: boom");
    expect(r.errors).toEqual([]);
    // Each turn end's attempt is awaited by its own OUTCOME, never by a fixed
    // sleep: under load the sleep ended while the attempt was still in flight,
    // the next prompt aborted it (an abort is not a failure, D3) and a third
    // attempt was allowed — the count was 3 (main gate, 17/11).
    hosted.prompt("t2", go("more"));
    await until(() => !hosted.running);
    // The unusable reply is the second failure: the cap is now reached.
    await until(() => r.titleErrors.length === 2);
    // A turn end past the cap still kicks, and must not call again: a bounded
    // wait for the violation (the file's negative-wait idiom), not a fence.
    hosted.prompt("t3", go("more"));
    await until(() => !hosted.running);
    await until(() => title.calls !== 2, 500).catch(() => {});
    expect(title.calls).toBe(2);
    expect(r.titleErrors.map((e) => e.message)).toEqual([
      "title generation failed: boom",
      "title generation failed: the model returned no usable title",
    ]);
    expect(a.titles()).toEqual([]);
    expect(hosted.summary(CWD).title).toBe(sessionTitle(hosted.snapshotPage().messages as never));
    expect(titleOf(hosted)).toEqual({ text: "please fix the login bug", source: "auto" });

    const slow = new TitleModel([{ hang: true }]);
    const timed = rig(slow, { titleTimeoutMs: 20 });
    const b = sink();
    const late = await firstExchange(timed, b);
    await until(() => timed.titleErrors.length === 1);
    expect(timed.titleErrors[0]?.message).toStartWith("title generation failed:");
    expect(slow.signal(0)?.aborted).toBe(true);
    expect(b.titles()).toEqual([]);
    expect(late.summary(CWD).title).toBe("please fix the login bug");
  });

  test("S3-B a title that gives way is no failure: not counted, not reported, asked again, low priority", async () => {
    // Mutation: count a ModelYieldError as a failure -> titleErrors/failures move.
    const title = new TitleModel([
      { yields: true },
      { yields: true },
      { yields: true },
      { text: "Fixed login" },
    ]);
    const r = rig(title);
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => a.titles().length === 1);
    expect(title.calls).toBe(4);
    expect(r.titleErrors).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(title.requests.every((q) => q.priority === "low")).toBe(true);
    expect(titleOf(hosted)).toEqual({ text: "Fixed login", source: "model" });
  });

  test("S3-B the clock starts at the slot: a title that waited in line still gets its full time", async () => {
    // Mutation: drop `onSlot: restartClock` -> 150 ms line + 100 ms run > 200 ms clock -> a counted failure.
    const title = new TitleModel([{ lineMs: 150, runMs: 100, text: "Waited then ran" }]);
    const r = rig(title, { titleTimeoutMs: 200 });
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => a.titles().length === 1);
    expect(r.titleErrors).toEqual([]);
    expect(titleOf(hosted)).toEqual({ text: "Waited then ran", source: "model" });
  });

  test("S3-B a wait that outlasts the clock gives way: not counted, asked again by itself", async () => {
    // Mutation: drop `|| timedOut` in generateTitle -> no wake after the timed-out give-way -> no second call.
    const title = new TitleModel([{ lineOut: true }, { text: "Second try" }]);
    const r = rig(title, { titleTimeoutMs: 30 });
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => a.titles().length === 1);
    expect(title.calls).toBe(2);
    expect(r.titleErrors).toEqual([]);
    expect(titleOf(hosted)).toEqual({ text: "Second try", source: "model" });
  });

  test("a factory without a title model never generates (tests, any embedder that omits it)", async () => {
    const r = rig(undefined);
    const hosted = await firstExchange(r, sink());
    await tick(5);
    expect(titleOf(hosted)).toEqual({ text: "please fix the login bug", source: "auto" });
  });
});

describe("rename (session/rename)", () => {
  test("D4 a rename during a pending generation wins: the generated text appears nowhere (M1/M3)", async () => {
    const store = new MemStore();
    const title = new TitleModel([{ hang: true, ignoreAbort: true }]);
    const r = rig(title, { store });
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => title.calls === 1);
    const rename = renameOf(r.host);
    expect(typeof rename).toBe("function");
    const result = rename?.call(r.host, "s1", "  My   title ");
    expect(result).toEqual({ text: "My title", source: "user" });
    expect(title.signal(0)?.aborted).toBe(true);
    // The model answers anyway, late: it must change nothing.
    title.release("Generated title");
    await tick(10);
    expect(a.titles()).toEqual([
      { type: "session_title", title: "My title", source: "user" } as never,
    ]);
    expect(hosted.summary(CWD).title).toBe("My title");
    expect(titleOf(hosted)).toEqual({ text: "My title", source: "user" });
    await until(() => store.durable.get("s1")?.title !== undefined);
    expect(store.durable.get("s1")?.title).toEqual({ text: "My title", source: "user" });
    expect(JSON.stringify([...store.durable.values()])).not.toContain("Generated title");
    // And it is never regenerated afterwards.
    hosted.prompt("t2", go("more"));
    await until(() => !hosted.running);
    await tick(5);
    expect(title.calls).toBe(1);
  });

  test("a rename mid-turn is allowed and moves no conversation stamp", async () => {
    const r = rig(undefined);
    const { hosted } = r.host.open({ sessionId: "s1", create: true }, sink().attachment);
    hosted.prompt("t1", go("hello"));
    const before = hosted.summary(CWD);
    expect(hosted.running).toBe(true);
    expect(renameOf(r.host)?.call(r.host, "s1", "During")).toEqual({
      text: "During",
      source: "user",
    });
    expect(hosted.summary(CWD).lastChangeAt).toBe(before.lastChangeAt);
    await until(() => !hosted.running);
  });

  test("D8 session/rename over the wire: sanitised, InvalidParams, UnknownSession, SessionDeleted", async () => {
    const r = rig(undefined);
    const [a, b] = createChannelPair();
    new Connection(b, r.host);
    const peer = new RpcPeer(a, { onNotification: () => {} });
    await peer.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
    });
    const code = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e: unknown) => (e instanceof RpcError ? e.code : String(e)),
      );
    expect(await code(peer.request("session/rename", { sessionId: "nope", title: "x" }))).toBe(
      DomainErrorCode.UnknownSession,
    );
    // Needs no prior open on this connection.
    r.host.open({ sessionId: "s1", create: true }, sink().attachment);
    expect(
      await peer.request("session/rename", { sessionId: "s1", title: "  Fix\t\tlogin \u0007 " }),
    ).toEqual({
      title: { text: "Fix login", source: "user" },
    });
    expect(
      await code(peer.request("session/rename", { sessionId: "s1", title: "\u001b\u0007" })),
    ).toBe(JsonRpcErrorCode.InvalidParams);
    r.host.delete("s1");
    expect(await code(peer.request("session/rename", { sessionId: "s1", title: "x" }))).toBe(
      DomainErrorCode.SessionDeleted,
    );
    peer.close();
  });
});

describe("seed, persistence, archive", () => {
  test("D7 open{title} seeds only a session it creates; a live id ignores it", async () => {
    const title = new TitleModel([{ text: "Generated" }]);
    const r = rig(title);
    const a = sink();
    const { hosted } = r.host.open(
      { sessionId: "s1", create: true, title: { text: "Seeded", source: "user" } } as never,
      a.attachment,
    );
    expect(titleOf(hosted)).toEqual({ text: "Seeded", source: "user" });
    hosted.prompt("t1", go("hello"));
    await until(() => !hosted.running);
    await tick(5);
    expect(title.calls).toBe(0);
    r.host.open(
      { sessionId: "s1", title: { text: "Other", source: "model" } } as never,
      sink().attachment,
    );
    expect(hosted.summary(CWD).title).toBe("Seeded");
  });

  test("D6 a chosen title survives a restart (decoded from the files by the real decoders)", async () => {
    // (The record's v1–v8 ladder is gone with the record: the state file's
    // title validation is pinned in serve-log-store.test.ts.)
    const store = new MemStore();
    const r = rig(new TitleModel([{ text: "Fix login" }]), { store });
    const hosted = await firstExchange(r, sink());
    await until(() => hosted.summary(CWD).title === "Fix login");
    await until(() => typeof store.durable.get("s1")?.title === "object");
    const record = store.durable.get("s1");
    expect(record?.title).toEqual({ text: "Fix login", source: "model" });
    if (!record) return;
    const next = rig(new TitleModel([{ text: "never" }]), { store: new MemStore() });
    const back = next.host.restore(record);
    expect(titleOf(back)).toEqual({ text: "Fix login", source: "model" });
  });

  test("an ARCHIVED session is renamed in place: listed, record rewritten (still archived), reopen keeps it", async () => {
    const store = new MemStore();
    const r = rig(undefined, { store });
    await firstExchange(r, sink());
    r.host.close("s1");
    await until(() => store.durable.get("s1")?.archivedAt !== undefined);
    await tick(5); // the archive write confirmed: the record is no longer resident
    const loadsBefore = store.loads.length;
    const stateLoadsBefore = store.stateLoads.length;
    const unitsBefore = store.units.length;
    expect(renameOf(r.host)?.call(r.host, "s1", "Archived name")).toEqual({
      text: "Archived name",
      source: "user",
    });
    expect(r.host.list({}).sessions[0]).toMatchObject({
      sessionId: "s1",
      title: "Archived name",
      archived: true,
    });
    await until(() => typeof store.durable.get("s1")?.title === "object");
    const durable = store.durable.get("s1");
    expect(durable?.title).toEqual({ text: "Archived name", source: "user" });
    expect(durable?.archivedAt).toBeNumber();
    // Not reopened: still archived, not live.
    expect(r.host.get("s1")).toBeUndefined();
    // Only the state file was read back and rewritten: the history (log) neither
    // read nor written (docs/feat/session-log-serve-store.md Q8).
    expect(store.loads.length).toBe(loadsBefore);
    expect(store.stateLoads.length).toBe(stateLoadsBefore + 1);
    expect(store.units.length).toBe(unitsBefore);
    expect(store.stateWrites.map((w) => w.id)).toEqual(["s1"]);
    const prepared = await r.host.prepareOpen({ sessionId: "s1", reopen: true });
    const { hosted } = r.host.open({ sessionId: "s1", reopen: true }, sink().attachment, prepared);
    expect(titleOf(hosted)).toEqual({ text: "Archived name", source: "user" });
  });

  // Review round 1, finding 1 (mutation A: drop the `settleWrite` identity
  // guard): an older write settling after the rename rewrote the record must
  // not drop the newer resident record — else its failed write is never retried.
  test("F1 the archive write lands, THEN the rename's rewrite fails → the sweep retries the renamed record", async () => {
    const store = new GatedStore();
    const r = rig(undefined, { store });
    await firstExchange(r, sink());
    await tick(5);
    store.gate = true;
    r.host.close("s1"); // R1: the archived record, held
    await Promise.resolve(); // (a unit reaches the store on the next microtask)
    expect(store.waiting).toBe(1);
    renameOf(r.host)?.call(r.host, "s1", "Kept name"); // R2: R1 (resident) + the title, held
    await Promise.resolve();
    expect(store.waiting).toBe(2);
    store.settle(false); // R1 lands
    await tick();
    store.settle(true); // R2 fails
    await tick(5);
    // On disk: the archived record WITHOUT the rename.
    expect(store.durable.get("s1")?.archivedAt).toBeNumber();
    expect(typeof store.durable.get("s1")?.title).toBe("string");
    expect(r.errors.map((e) => e.message)).toContain("disk full");
    store.gate = false;
    r.host.reapExpired({ idleTtlMs: 24 * 3_600_000 });
    await until(() => typeof store.durable.get("s1")?.title === "object", 500);
    expect(store.durable.get("s1")?.title).toEqual({ text: "Kept name", source: "user" });
    expect(store.durable.get("s1")?.archivedAt).toBeNumber();
  });

  test("a reopen racing an archived rename keeps the new title; the final record is the live one", async () => {
    const store = new MemStore();
    const r = rig(undefined, { store });
    await firstExchange(r, sink());
    r.host.close("s1");
    await until(() => store.durable.get("s1")?.archivedAt !== undefined);
    await tick(5);
    store.holdLoads = true;
    renameOf(r.host)?.call(r.host, "s1", "Raced");
    const preparing = r.host.prepareOpen({ sessionId: "s1", reopen: true });
    store.releaseLoads();
    await tick();
    store.releaseLoads();
    const prepared = await preparing;
    const { hosted } = r.host.open({ sessionId: "s1", reopen: true }, sink().attachment, prepared);
    expect(titleOf(hosted)).toEqual({ text: "Raced", source: "user" });
    await tick(10);
    const durable = store.durable.get("s1");
    expect(durable?.title).toEqual({ text: "Raced", source: "user" });
    expect(durable?.archivedAt).toBeUndefined();
  });

  test("a deleted (tombstoned) id cannot be renamed", () => {
    const r = rig(undefined, { store: new MemStore() });
    r.host.open({ sessionId: "s1", create: true }, sink().attachment);
    r.host.delete("s1");
    let code: unknown;
    try {
      renameOf(r.host)?.call(r.host, "s1", "x");
    } catch (error) {
      code = error instanceof RpcError ? error.code : error;
    }
    expect(code).toBe(DomainErrorCode.SessionDeleted);
  });

  test("HostedSession: the archived state carries the title (the archive index reads it)", async () => {
    const store = new MemStore();
    const r = rig(new TitleModel([{ text: "Named" }]), { store });
    const hosted = await firstExchange(r, sink());
    await until(() => hosted.summary(CWD).title === "Named");
    r.host.close("s1");
    expect(r.host.list({}).sessions[0]).toMatchObject({
      sessionId: "s1",
      title: "Named",
      archived: true,
    });
    await until(() => store.durable.get("s1")?.archivedAt !== undefined);
    expect(store.durable.get("s1")?.title).toEqual({ text: "Named", source: "model" });
  });
});

// One `SessionHost` serves every session of a process (a local server often has
// ONE slot), so the title rule is daemon-wide, not per session: a turn ANYWHERE
// aborts every title call, nothing starts while anything runs, and one call at a
// time (docs/feat/auto-title-default.md OD1/OD3/OD4). The gate's own unit tests
// are title-gate.test.ts; these prove the wiring.
describe("one daemon, many sessions (docs/feat/auto-title-default.md)", () => {
  test("T1 a prompt in ANOTHER session aborts A's title call first; the order is title, title-aborted, turn", async () => {
    const order: string[] = [];
    const title = new TitleModel([{ hang: true }, { text: "A title" }], order);
    const r = rig(title, { order });
    await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    b.prompt("t1", go("b's first message"));
    // Synchronously, inside B's `prompt`: A's request is already aborted (OD1).
    expect(title.signal(0)?.aborted).toBe(true);
    expect(order.at(-1)).toBe("title-aborted");
    await until(() => !b.running);
    // A's turn, A's title, then B's: the abort lands before B's own model call.
    expect(order.slice(0, 4)).toEqual(["turn", "title", "title-aborted", "turn"]);
  });

  test("T2 a turn in another session holds the queue: nothing starts until it ends", async () => {
    const order: string[] = [];
    const turnModel = new GatedTurnModel(1, order);
    const title = new TitleModel([{ text: "A title" }], order);
    const r = rig(title, { order, turnModel });
    const a = r.host.open({ sessionId: "a1", create: true }, sink().attachment).hosted;
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    // B's only turn is held in its model call: the daemon is busy.
    b.prompt("t1", go("b's long turn"));
    await until(() => turnModel.held);
    a.prompt("t1", go("a's message"));
    await until(() => !a.running);
    // A's turn ended while B runs: A wants a title and must WAIT (OD3).
    await tick(10);
    expect(title.calls).toBe(0);
    turnModel.open();
    await until(() => !b.running);
    await until(() => title.calls === 1);
    expect(title.requests[0]?.messages.at(-1)?.content).toContain("a's message");
  });

  test("T3 a turn end retries another session's aborted title even when THIS one is already titled", async () => {
    const order: string[] = [];
    const title = new TitleModel([{ hang: true }, { text: "A title" }], order);
    const r = rig(title, { order });
    const a = await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    // B is named by the user: its own turn end has no title to ask for, and must
    // STILL wake the gate (OD1: A's call was aborted by B's prompt).
    b.rename("B chosen");
    b.prompt("t1", go("b's first message"));
    expect(title.signal(0)?.aborted).toBe(true);
    await until(() => !b.running);
    await until(() => titleOf(a)?.text === "A title");
    expect(title.calls).toBe(2);
    // The abort was the slot's, not a failure: neither channel hears of it.
    expect(r.errors).toEqual([]);
    expect(r.titleErrors).toEqual([]);
  });

  test("T5 reloaded sessions get no title until one of them has a turn (OD4)", async () => {
    const store = new MemStore();
    const off = rig(undefined, { store });
    const ids = ["r1", "r2", "r3"];
    for (const id of ids) {
      await firstExchange(off, sink(), id);
    }
    const recs: Array<Parameters<SessionHost["restore"]>[0]> = [];
    for (const id of ids) {
      await until(() => store.durable.get(id) !== undefined);
      const rec = store.durable.get(id);
      if (rec === undefined) throw new Error(`no record for ${id}`);
      recs.push(rec);
    }
    const title = new TitleModel([{ text: "R2 title" }]);
    const back = rig(title, { store: new MemStore() });
    const hosts = recs.map((rec) => back.host.restore(rec));
    await tick(20);
    // Start-up writes no title call for a session that had no turn here.
    expect(title.calls).toBe(0);
    hosts[1]?.prompt("t2", go("more"));
    await until(() => hosts[1]?.running === false);
    await until(() => title.calls === 1);
    await tick(20);
    expect(title.calls).toBe(1);
  });

  test("T6 a session closing mid-turn lets the waiting session's title run", async () => {
    const order: string[] = [];
    const turnModel = new GatedTurnModel(2, order);
    const title = new TitleModel([{ hang: true }, { text: "B title" }], order);
    const r = rig(title, { order, turnModel });
    const a = await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    // A's second turn is held: the daemon is busy (its prompt aborted the title).
    a.prompt("t2", go("a's second turn"));
    await until(() => turnModel.held);
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    b.prompt("t1", go("b's first message"));
    await until(() => !b.running);
    await tick(10);
    // B wants a title and waits for the quiet moment A holds.
    expect(title.calls).toBe(1);
    a.close();
    // A leaves the gate: B's call goes (OD3, the close's own wake) — waited on
    // the TITLE, not on the call's start (the stream settles a tick later).
    await until(() => titleOf(b)?.text === "B title");
  });

  test("T7 a title failure reaches onTitleError only: no turn error, no failure frame", async () => {
    const title = new TitleModel([{ throws: "boom" }]);
    const r = rig(title);
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => r.titleErrors.length === 1);
    expect(r.titleErrors[0]?.message).toBe("title generation failed: boom");
    // OD5: the turn-error channel is not a title channel (it is the user's).
    expect(r.errors).toEqual([]);
    expect(a.titles()).toEqual([]);
    const failed = a.updates.filter((u) => u.update.type === "turn_end" && "error" in u.update);
    expect(failed).toEqual([]);
    expect(hosted.summary(CWD).title).toBe("please fix the login bug");
  });
});

// Fix round 1: the Review's stall cases. A session that cannot or may not
// generate must never strand the ones waiting behind it, and every way into
// the slot — not only a prompt — cancels another session's call (OD1).
describe("a decline never strands the queue (docs/feat/auto-title-default.md, fix round 1)", () => {
  test("F1 a session past the failure cap declines; the next waiting one goes (S3)", async () => {
    const order: string[] = [];
    const turnModel = new GatedTurnModel(3, order);
    const title = new TitleModel(
      [{ throws: "boom" }, { throws: "boom" }, { text: "B title" }],
      order,
    );
    const r = rig(title, { order, turnModel });
    const a = r.host.open({ sessionId: "a1", create: true }, sink().attachment).hosted;
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    a.prompt("t1", go("a's first message"));
    await until(() => r.titleErrors.length === 1);
    a.prompt("t2", go("a's second message"));
    // Two failed attempts: A may never generate again in this incarnation.
    await until(() => r.titleErrors.length === 2);
    a.prompt("t3", go("a's third message"));
    await until(() => turnModel.held);
    b.prompt("t1", go("b's first message"));
    await until(() => !b.running);
    await tick(10);
    // A holds the slot: B wants its title and waits (A's two failures were its own).
    expect(title.calls).toBe(2);
    expect(b.titleWanted).toBe(true);
    turnModel.open();
    await until(() => !a.running);
    // A is first in join order and DECLINES (the cap): B must go anyway.
    await until(() => titleOf(b)?.text === "B title", 5000);
    expect(title.calls).toBe(3);
  });

  test("F2 a session whose title model was taken away drops its wish: the others go (S2)", async () => {
    const title = new TitleModel([{ hang: true }, { text: "B title" }]);
    const r = rig(title);
    const a = r.host.open({ sessionId: "a1", create: true }, sink().attachment).hosted;
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    a.prompt("t1", go("a's first message"));
    await until(() => title.calls === 1);
    b.prompt("t1", go("b's first message"));
    expect(title.signal(0)?.aborted).toBe(true);
    // The abort was the slot's: A's wish survives and waits for the quiet moment.
    expect(a.titleWanted).toBe(true);
    // A settings sync turns titles off: A has no model to run its wish with.
    const fresh = r.agents[0];
    if (!fresh) throw new Error("no agent");
    a.swapAgent(fresh, { settingsReport: {} as never, id: "a1" });
    await until(() => !b.running);
    await until(() => titleOf(b)?.text === "B title", 5000);
    // An impossible wish is not left standing first in the queue.
    expect(a.titleWanted).toBe(false);
  });

  test("F4 a settled title call lets the next waiting session go (a success)", async () => {
    const order: string[] = [];
    const turnModel = new GatedTurnModel(1, order);
    const title = new TitleModel([{ text: "A title" }, { text: "B title" }], order);
    const r = rig(title, { order, turnModel });
    const a = r.host.open({ sessionId: "a1", create: true }, sink().attachment).hosted;
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    a.prompt("t1", go("a's first message"));
    await until(() => turnModel.held);
    b.prompt("t1", go("b's first message"));
    await until(() => !b.running);
    await tick(10);
    // A's turn holds the slot: B waits.
    expect(title.calls).toBe(0);
    turnModel.open();
    await until(() => !a.running);
    // A, first in join order, is picked and SUCCEEDS; B must still go.
    await until(() => titleOf(a)?.text === "A title", 5000);
    await until(() => titleOf(b)?.text === "B title", 5000);
    expect(title.calls).toBe(2);
  });

  test("F4 a settled title call lets the next waiting session go (a failure)", async () => {
    const order: string[] = [];
    const turnModel = new GatedTurnModel(1, order);
    const title = new TitleModel([{ throws: "boom" }, { text: "B title" }], order);
    const r = rig(title, { order, turnModel });
    const a = r.host.open({ sessionId: "a1", create: true }, sink().attachment).hosted;
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    a.prompt("t1", go("a's first message"));
    await until(() => turnModel.held);
    b.prompt("t1", go("b's first message"));
    await until(() => !b.running);
    await tick(10);
    turnModel.open();
    await until(() => !a.running);
    // A's attempt FAILS (its own channel, OD5) and B's turn comes anyway.
    await until(() => r.titleErrors.length === 1, 5000);
    await until(() => titleOf(b)?.text === "B title", 5000);
    expect(title.calls).toBe(2);
    expect(r.errors).toEqual([]);
  });

  test("F4 a rename aborts its own call and lets the next waiting session go", async () => {
    const title = new TitleModel([{ hang: true }, { hang: true }, { text: "B title" }]);
    const r = rig(title);
    const a = await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    b.prompt("t1", go("b's first message"));
    // B's prompt aborted A's call; at B's turn end A, first in join order, is
    // picked again — and its retry hangs, so B is still waiting.
    await until(() => title.calls === 2);
    expect(b.titleWanted).toBe(true);
    a.rename("A chosen");
    // A's wish is gone with the name and its call is aborted: B goes.
    await until(() => titleOf(b)?.text === "B title", 5000);
    expect(title.calls).toBe(3);
  });

  test("F4 a session closing while its TITLE call runs lets the waiting one go (S4)", async () => {
    const title = new TitleModel([{ hang: true }, { hang: true }, { text: "B title" }]);
    const r = rig(title);
    const a = await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    b.prompt("t1", go("b's first message"));
    await until(() => title.calls === 2);
    a.close();
    await until(() => titleOf(b)?.text === "B title", 5000);
    expect(title.calls).toBe(3);
  });

  test("F3 a send-now in another session aborts A's title call first (OD1)", async () => {
    const title = new TitleModel([{ hang: true }, { hang: true }]);
    const r = rig(title);
    await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    b.sendNow("t1", { kind: "turn", turnId: "t0" }, [{ id: "m1", text: "now" }]);
    // Synchronously, inside `sendNow`: A's request is already aborted.
    expect(title.signal(0)?.aborted).toBe(true);
  });

  test("F3 a compaction in another session aborts A's title call first (OD1)", async () => {
    const title = new TitleModel([{ hang: true }, { hang: true }, { hang: true }]);
    const r = rig(title);
    const a = await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    const b = r.host.open({ sessionId: "b1", create: true }, sink().attachment).hosted;
    b.prompt("t1", go("b's first message"));
    await until(() => title.calls === 2);
    void b.compact().catch(() => {});
    // Synchronously, before its own model call: A's request is aborted.
    expect(title.signal(1)?.aborted).toBe(true);
    // ... and A is still wanted: the compaction's end does not retry it (D3).
    await until(() => !b.running);
    expect(a.titleWanted).toBe(true);
  });

  test("F3 a resumed turn in another session aborts A's title call first (OD1)", async () => {
    // The record, on a first host: a turn suspended on its own call's permission.
    const store = new MemStore();
    const runTool: Tool = {
      name: "run",
      description: "run",
      inputSchema: z.object({}).passthrough(),
      permission: "ask",
      async execute() {
        return { content: "ok" };
      },
    };
    const first = new SessionHost({
      defaultCwd: CWD,
      persister: new SessionPersister({ store, cwd: CWD, model: "m", onError: () => {} }),
      createAgent: () => {
        const permissions = new PermissionBroker();
        const registry = new ToolRegistry();
        registry.register(runTool);
        const agent = new Agent({
          model: new Scripted([[call("c1", "run"), { type: "done" }]]),
          tools: registry,
          env,
          requestPermission: (req, options) => permissions.request(req, options),
        });
        return { agent, permissions };
      },
    } as ConstructorParameters<typeof SessionHost>[0]);
    const c = sink();
    const { hosted } = first.open({ sessionId: "s1", create: true }, c.attachment);
    hosted.prompt("t1", go("please run it"));
    await until(() => c.updates.some((u) => u.update.type === "permission_request"));
    await hosted.persisted();
    const fixture = store.durable.get("s1");
    if (!fixture) throw new Error("no durable record");
    const record = decodeFiles(fixture.id, filesOf(fixture));
    // The restarted daemon (a persisting host: only it takes `restored` state).
    const title = new TitleModel([{ hang: true }]);
    const r = rig(title, { store: new MemStore() });
    await firstExchange(r, sink(), "a1");
    await until(() => title.calls === 1);
    // The resumed turn holds the slot from its first synchronous stretch on.
    const back = r.host.restore(record);
    // The suspension resumed: a turn is running from this first stretch.
    expect(back.running).toBe(true);
    expect(title.signal(0)?.aborted).toBe(true);
    back.cancel();
    await until(() => !back.running);
  });
});

/** One more prompt, awaited to its end. */
async function turnOn(hosted: HostedSession, id: string, text: string): Promise<void> {
  hosted.prompt(id, go(text));
  await until(() => !hosted.running);
}

describe("refresh at the third message (docs/feat/session-title-refresh.md)", () => {
  test("R1 journey: greeting, then a topic → at the 3rd message every client gets the refreshed model title; a 4th turn asks nothing", async () => {
    const store = new MemStore();
    const title = new TitleModel([{ text: "Saluto" }, { text: "Fix login bug" }]);
    const r = rig(title, { store });
    const a = sink();
    const b = sink();
    const { hosted } = r.host.open({ sessionId: "s1", create: true }, a.attachment);
    r.host.open({ sessionId: "s1" }, b.attachment);
    await turnOn(hosted, "t1", "ciao");
    await until(() => a.titles().length === 1);
    await turnOn(hosted, "t2", "il login non funziona");
    await tick(10);
    expect(title.calls).toBe(1);
    await turnOn(hosted, "t3", "guarda auth.ts");
    await until(() => a.titles().length === 2);
    expect(title.calls).toBe(2);
    const content = title.requests[1]?.messages.at(-1)?.content ?? "";
    for (const t of ["ciao", "il login non funziona", "guarda auth.ts"]) {
      expect(content).toContain(t);
    }
    const last = { type: "session_title", title: "Fix login bug", source: "model" };
    expect(a.titles().at(-1)).toEqual(last as never);
    await until(() => b.titles().length === 2);
    expect(b.titles()).toEqual(a.titles());
    expect(hosted.summary(CWD).title).toBe("Fix login bug");
    expect(titleOf(hosted)).toEqual({ text: "Fix login bug", source: "model" });
    await turnOn(hosted, "t4", "grazie");
    await tick(10);
    expect(title.calls).toBe(2);
    // R2: persisted, and a reloaded session (past the point) never refreshes again.
    await until(() => JSON.stringify(store.durable.get("s1")?.title).includes("Fix login bug"));
    const record = store.durable.get("s1");
    if (!record) throw new Error("no record");
    const never = new TitleModel([{ text: "never" }]);
    const next = rig(never, { store: new MemStore() });
    const back = next.host.restore(record);
    expect(titleOf(back)).toEqual({ text: "Fix login bug", source: "model" });
    await turnOn(back, "t5", "ancora");
    await tick(20);
    expect(never.calls).toBe(0);
  });

  test("R3 a rename while the refresh call hangs: the user title stays, the refreshed text appears nowhere", async () => {
    const store = new MemStore();
    const title = new TitleModel([{ text: "Saluto" }, { hang: true, ignoreAbort: true }]);
    const r = rig(title, { store });
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => a.titles().length === 1);
    await turnOn(hosted, "t2", "due");
    await turnOn(hosted, "t3", "tre");
    await until(() => title.calls === 2);
    renameOf(r.host)?.call(r.host, "s1", "Mine");
    title.release("Refreshed");
    await tick(10);
    expect(a.titles().at(-1)).toEqual({
      type: "session_title",
      title: "Mine",
      source: "user",
    } as never);
    expect(titleOf(hosted)).toEqual({ text: "Mine", source: "user" });
    expect(JSON.stringify(a.updates)).not.toContain("Refreshed");
    await until(() => JSON.stringify(store.durable.get("s1")?.title).includes("Mine"));
    expect(JSON.stringify([...store.durable.values()])).not.toContain("Refreshed");
  });

  test("R4 a refresh failure keeps the first model title, is reported, retried once at the next turn end", async () => {
    const title = new TitleModel([{ text: "Saluto" }, { throws: "boom" }, { text: "Topic title" }]);
    const r = rig(title);
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => a.titles().length === 1);
    await turnOn(hosted, "t2", "due");
    await turnOn(hosted, "t3", "tre");
    await until(() => r.titleErrors.length === 1);
    expect(r.titleErrors[0]?.message).toBe("title generation failed: boom");
    expect(titleOf(hosted)).toEqual({ text: "Saluto", source: "model" });
    await turnOn(hosted, "t4", "quattro");
    await until(() => a.titles().length === 2);
    expect(titleOf(hosted)).toEqual({ text: "Topic title", source: "model" });
    expect(title.calls).toBe(3);
  });

  test("R5 a late first title (aborted until the 3rd message) is the refresh: one call, then none", async () => {
    const title = new TitleModel([{ hang: true }, { hang: true }, { text: "Topic title" }]);
    const r = rig(title);
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => title.calls === 1);
    hosted.prompt("t2", go("due"));
    await until(() => !hosted.running);
    await until(() => title.calls === 2);
    hosted.prompt("t3", go("tre"));
    await until(() => !hosted.running);
    await until(() => a.titles().length === 1);
    const content = title.requests[2]?.messages.at(-1)?.content ?? "";
    expect(content).toContain("<user_messages>");
    expect(content).toContain("tre");
    await turnOn(hosted, "t4", "quattro");
    await tick(10);
    expect(title.calls).toBe(3);
  });

  test("R6 /clear after a refresh: the new chat gets its first title, then its own refresh", async () => {
    const title = new TitleModel([{ text: "A1" }, { text: "A2" }, { text: "B1" }, { text: "B2" }]);
    const r = rig(title);
    const a = sink();
    const hosted = await firstExchange(r, a);
    await until(() => a.titles().length === 1);
    await turnOn(hosted, "t2", "due");
    await turnOn(hosted, "t3", "tre");
    await until(() => a.titles().length === 2);
    hosted.clear();
    await turnOn(hosted, "n1", "nuova");
    await until(() => a.titles().length === 3);
    expect(titleOf(hosted)).toEqual({ text: "B1", source: "model" });
    await turnOn(hosted, "n2", "due");
    await turnOn(hosted, "n3", "tre");
    await until(() => a.titles().length === 4);
    expect(titleOf(hosted)).toEqual({ text: "B2", source: "model" });
    expect(title.calls).toBe(4);
  });
});

// Kept for the M-run notes: the session class itself is constructed by the host.
void Session;
void HostedSession;
