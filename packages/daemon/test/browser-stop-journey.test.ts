/**
 * Journey J3 of docs/feat/browser-asks-simplify.md (R2-1, R3-1, R3-5, R3-6):
 * the extension's «Ferma» is the turn stop of Esc / ■ — one more place to
 * press it, nothing remembered after it.
 *
 * A person shops with auto-accept OFF; the model is typing into a field when
 * the person presses «Ferma». The extension's `{event:"stop"}` reaches the
 * daemon's browser toolset (`stop()`, what the CLI's hub-event glue calls),
 * which cancels the current turn of each session whose running agent turn used
 * the browser, through the SAME `HostedSession.cancel(turnId)` as Esc's
 * `session/cancel` (`cancelCurrent`, the active turn's own id).
 *
 * - The turn ends `cancelled` with the very update stream Esc gives.
 * - A prompt queued in that turn is not run by itself (as after Esc).
 * - The next prompt runs normally: its act on the already-allowed site asks
 *   nobody (no ask is added after a stop).
 * - A reserved send-now still starts (Esc stops only the turn it names).
 * - A due schedule still fires after it (Q-G (b)).
 * - Nothing is cancelled when the session's current turn made no browser
 *   call, or when that turn already ended (the count the hub reports: 0).
 *
 * Real `HostedSession` (through `SessionHost`), real browser toolset, fake hub.
 * Mutation (§9): `cancelCurrent` calling `cancel()` with no id → the send-now
 * case differs from Esc → red.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { HubOp } from "@tentacle/browser";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import type { KnownSessionUpdateParams, SessionUpdate } from "@tentacle/protocol";
import { ToolRegistry, createBrowserToolset } from "@tentacle/tools";
import { until } from "../../client/test/support/fakes.ts";
import type { Attachment, HostedSession } from "../src/hosted-session.ts";
import { type BrowserHostPort, SessionHost } from "../src/session-host.ts";

const CWD = "/tmp/browser-stop-journey";
const env = {} as ExecutionEnvironment;
const go = [{ type: "text" as const, text: "go" }];
const done: StreamEvent = { type: "done" };
const OK: StreamEvent = { type: "text", delta: "ok" };
const call = (id: string, name: string, args: unknown): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 23, 9, 0);

const SHOP = "https://shop.example/";
const FACTS: Record<string, Record<string, unknown>> = {
  field: { tag: "input", type: "text", name: "Note", page: SHOP },
  result: { tag: "a", name: "Red shoes", href: "https://shop.example/p/1", page: SHOP },
};

/** A deferred the test opens by hand: never a fixed sleep. */
function gate() {
  let open = (): void => {};
  let waiting = 0;
  let promise = new Promise<void>((r) => {
    open = r;
  });
  return {
    get waiting() {
      return waiting;
    },
    wait: async (): Promise<void> => {
      waiting += 1;
      await promise;
    },
    release: (): void => {
      open();
      promise = new Promise<void>((r) => {
        open = r;
      });
    },
  };
}

/** A hub whose `type` into `field` holds until the test releases it (the extension's act). */
function hub(typing: ReturnType<typeof gate>) {
  const acted: string[] = [];
  const reply = async (op: HubOp): Promise<unknown> => {
    if (op.op === "claim") return {};
    if (op.op === "open") {
      acted.push(`open:${op.url}`);
      return { tab: 5, url: op.url, title: "T", loading: false };
    }
    if (op.op === "click" || op.op === "type") {
      const facts = FACTS[op.ref ?? ""] ?? {};
      if (op.probe === true) return { facts };
      if (op.op === "type" && op.ref === "field") await typing.wait();
      acted.push(`${op.op}:${op.ref}`);
      return { facts, typed: "x", outcomes: [{ kind: "none" }] };
    }
    return {};
  };
  return { acted, reply };
}

/** A script whose entries may wait on a gate before they stream (a model still thinking). */
type Step = readonly StreamEvent[] | (() => Promise<readonly StreamEvent[]>);
class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  calls = 0;
  constructor(private readonly script: readonly Step[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    this.calls += 1;
    const step = this.script[this.turn++] ?? [OK, done];
    for (const event of typeof step === "function" ? await step() : step) yield event;
  }
}

const PORT: BrowserHostPort = {
  status: async () => ({ available: true, tabs: [] }),
  retitle: () => {},
};

class FakeTimers {
  readonly set = (_fn: () => void, _ms: number): unknown => ({});
  readonly clear = (_handle: unknown): void => {};
}

function rig(script: readonly Step[]) {
  const typing = gate();
  const h = hub(typing);
  const clock = { now: T0 };
  const timers = new FakeTimers();
  const ref: { host?: SessionHost } = {};
  const set = createBrowserToolset({
    backend: { call: h.reply },
    // As `serve.ts` / `worker.ts` wire it: Esc's own call, with the current turn's id.
    stopTurn: (uid) => ref.host?.get(uid)?.cancelCurrent() === true,
  });
  const model = new Scripted(script);
  const host = new SessionHost({
    defaultCwd: CWD,
    now: () => clock.now,
    schedules: { onAudit: () => {}, setTimeout: timers.set, clearTimeout: timers.clear },
    browser: { ...PORT, sessionCleared: (uid) => set.sessionCleared(uid) },
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      for (const tool of set.tools({
        maxEdge: 1568,
        maxImageBytes: 1_000_000,
        ask: (req, opts) => permissions.request(req, opts),
      })) {
        registry.register(tool);
      }
      const agent = new Agent({
        model,
        tools: registry,
        env,
        requestPermission: (req, options) => permissions.request(req, options),
        // As `buildAgent` wires it (`wiring.ts`): the browser hears each agent turn's end.
        onTurnFinished: (sessionId, turnId) => set.turnFinished(sessionId, turnId),
      });
      return { agent, permissions };
    },
  });
  ref.host = host;
  return { host, set, typing, model, clock, acted: h.acted };
}

function client() {
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u) };
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    frames
      .map((u) => u.update)
      .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  const pending = () => {
    const resolved = new Set(of("permission_resolved").map((u) => u.requestId));
    return of("permission_request").filter((u) => !resolved.has(u.requestId));
  };
  const ended = (turnId: string) => of("turn_end").find((u) => u.turnId === turnId);
  /** The stream as a comparable shape: kinds, and what a turn's end and an ask said. */
  const shape = () =>
    frames.map(({ update: u }) =>
      u.type === "turn_end"
        ? `turn_end:${u.turnId}:${u.stopReason}`
        : u.type === "turn_start"
          ? `turn_start:${u.turnId}`
          : u.type === "permission_request"
            ? `ask:${u.autoAnswer ?? "person"}`
            : u.type,
    );
  return { attachment, of, pending, ended, shape };
}

/** Answer every person's ask with `allow_site` (the first act on the shop). */
async function allowAll(
  hosted: HostedSession,
  c: ReturnType<typeof client>,
  until_: () => boolean,
) {
  const answered = new Set<string>();
  while (!until_()) {
    const open = c.pending().find((u) => u.autoAnswer === undefined && !answered.has(u.requestId));
    if (open !== undefined) {
      answered.add(open.requestId);
      hosted.resolvePermission(open.requestId, "allow_site");
    }
    await new Promise((r) => setTimeout(r, 1));
  }
}

type Stop = (r: ReturnType<typeof rig>, hosted: HostedSession, turnId: string) => number;
/** The extension's «Ferma»: what the CLI glue does on the hub's `{event:"stop"}`. */
const FERMA: Stop = (r) => r.set.stop();
/** Esc / ■: the client's `session/cancel{turnId}`, as `Connection` hands it over. */
const ESC: Stop = (_r, hosted, turnId) => {
  hosted.cancel(turnId);
  return 1;
};

/** Owner turn T1: open the shop (allowed for the session), then type into a field — held. */
const TYPING: readonly Step[] = [
  [call("open", "browser_open", { url: SHOP }), done],
  [call("type", "browser_type", { tab: 5, ref: "field", text: "hello" }), done],
];

async function stoppedWhileTyping(stop: Stop) {
  const r = rig([
    ...TYPING,
    // T2: the next prompt clicks a result on the allowed site.
    [call("result", "browser_click", { tab: 5, ref: "result" }), done],
    [OK, done],
  ]);
  const c = client();
  const { hosted } = r.host.open({ create: true }, c.attachment);
  hosted.prompt("T1", go);
  await allowAll(hosted, c, () => r.typing.waiting === 1);
  hosted.enqueue("q1", "T1", "and then pay");
  const cancelled = stop(r, hosted, "T1");
  r.typing.release();
  await until(() => c.ended("T1") !== undefined);
  return { r, c, hosted, cancelled };
}

describe("journey J3: «Ferma» is the turn stop of Esc / ■", () => {
  test("«Ferma» while typing ends the turn exactly as Esc does; the queued prompt is not run", async () => {
    const ferma = await stoppedWhileTyping(FERMA);
    const esc = await stoppedWhileTyping(ESC);
    expect(ferma.cancelled).toBe(1);
    expect(ferma.c.ended("T1")?.stopReason).toBe("cancelled");
    expect(ferma.c.shape()).toEqual(esc.c.shape());
    // The prompt queued in the stopped turn is not run by itself: it waits for
    // its writer, exactly as after Esc (the owner's «nothing until I press Enter»).
    expect(ferma.hosted.snapshotPage().queued ?? null).toEqual(
      esc.hosted.snapshotPage().queued ?? null,
    );
    expect(ferma.hosted.snapshotPage().queued?.entries.map((e) => e.id)).toEqual(["q1"]);
    expect(ferma.c.of("turn_start").map((u) => u.turnId)).toEqual(["T1"]);
    expect(ferma.hosted.running).toBe(false);
  });

  test("the next prompt runs normally: its act on the allowed site asks nobody", async () => {
    const { r, c, hosted } = await stoppedWhileTyping(FERMA);
    const asksBefore = c.of("permission_request").length;
    hosted.prompt("T2", go);
    await until(() => c.ended("T2") !== undefined);
    const asks = c.of("permission_request").slice(asksBefore);
    expect(asks.map((u) => u.autoAnswer)).toEqual(["scope"]);
    expect(c.ended("T2")?.stopReason).not.toBe("cancelled");
    expect(r.acted).toContain("click:result");
  });

  test("a send-now reserved behind the typing turn still starts, as after Esc", async () => {
    const run = async (stop: Stop) => {
      const r = rig([...TYPING, [OK, done]]);
      const c = client();
      const { hosted } = r.host.open({ create: true }, c.attachment);
      hosted.prompt("T1", go);
      await allowAll(hosted, c, () => r.typing.waiting === 1);
      expect(
        hosted.sendNow("S", { kind: "turn", turnId: "T1" }, [{ id: "n", text: "now" }]),
      ).toEqual({
        turnId: "S",
      });
      stop(r, hosted, "T1");
      r.typing.release();
      await until(() => c.ended("S") !== undefined);
      return { c, model: r.model };
    };
    const ferma = await run(FERMA);
    const esc = await run(ESC);
    expect(esc.c.ended("S")?.stopReason).not.toBe("cancelled");
    expect(ferma.c.ended("S")?.stopReason ?? null).toBe(esc.c.ended("S")?.stopReason ?? null);
    expect(ferma.model.calls).toBe(esc.model.calls);
  });

  test("a schedule due after «Ferma» still fires (Q-G (b))", async () => {
    const r = rig([...TYPING, [OK, done]]);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    const made = hosted.scheduleLink()?.create({ prompt: "check CI", every: "10m" });
    expect(made?.ok).toBe(true);
    hosted.prompt("T1", go);
    await allowAll(hosted, c, () => r.typing.waiting === 1);
    expect(r.set.stop()).toBe(1);
    r.typing.release();
    await until(() => c.ended("T1") !== undefined);
    const turns = c.of("turn_start").length;
    r.clock.now += 10 * MIN;
    hosted.checkSchedules();
    await until(() => c.of("turn_start").length === turns + 1);
    expect(c.of("turn_start").at(-1)?.schedule).toBeDefined();
  });

  test("the current turn made no browser call: nothing is cancelled", async () => {
    const thinking = gate();
    const r = rig([
      [call("open", "browser_open", { url: SHOP }), done],
      [OK, done],
      async () => {
        await thinking.wait();
        return [OK, done];
      },
    ]);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);
    await allowAll(hosted, c, () => c.ended("T1") !== undefined);
    hosted.prompt("T2", go);
    await until(() => thinking.waiting === 1);
    expect(r.set.stop()).toBe(0);
    thinking.release();
    await until(() => c.ended("T2") !== undefined);
    expect(c.ended("T2")?.stopReason).not.toBe("cancelled");
  });

  test("the browsing turn already ended: nothing is cancelled", async () => {
    const r = rig([
      [call("open", "browser_open", { url: SHOP }), done],
      [OK, done],
    ]);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);
    await allowAll(hosted, c, () => c.ended("T1") !== undefined);
    expect(r.set.stop()).toBe(0);
    expect(c.of("turn_end").map((u) => u.stopReason)).not.toContain("cancelled");
  });
});
