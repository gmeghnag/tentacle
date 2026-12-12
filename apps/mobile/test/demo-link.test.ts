/**
 * docs/feat/mobile-demo-mode.md T2 (core journey over the REAL `RemoteClient`
 * via `openDemoComputer`), T3 (no network), T6 (exit mid-ask) and F5 (a client
 * that did not declare `permission_request` never hangs).
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { RemoteClient } from "@tentacle/client";
import type { PermissionRequest, PermissionResponse } from "@tentacle/core";
import type { ArtifactMeta, SessionUpdate } from "@tentacle/protocol";
import { until } from "../../../packages/client/test/support/fakes.ts";
import { type ComputerLink, openDemoComputer } from "../src/connection.ts";
import { type DemoClock, type DemoWorld, createDemoWorld } from "../src/demo/demo-peer.ts";
import { DEMO_SESSION_ID, demoChartBytes } from "../src/demo/demo-script.ts";
import { sha256Hex } from "../src/hash.ts";

/** Timers that fire only when the test says so (no sleeps as sync points). */
function manualClock(): DemoClock & { runDue(): void; armed(): number } {
  let next = 1;
  const due = new Map<number, () => void>();
  return {
    setTimeout(fn) {
      const id = next++;
      due.set(id, fn);
      return id;
    },
    clearTimeout(handle) {
      due.delete(handle as number);
    },
    now: () => 1_700_000_000_000,
    runDue() {
      for (const [id, fn] of [...due]) {
        due.delete(id);
        fn();
      }
    },
    armed: () => due.size,
  };
}

interface Rig {
  readonly link: ComputerLink;
  readonly world: DemoWorld;
  readonly clock: ReturnType<typeof manualClock>;
  readonly updates: SessionUpdate[];
  readonly asks: PermissionRequest[];
  answer: (response: PermissionResponse) => void;
  dials: number;
  recovered: number;
}

const open: ComputerLink[] = [];
afterEach(async () => {
  for (const link of open.splice(0)) {
    await link.close().catch(() => {});
  }
});

async function rig(over: { declare?: readonly string[] } = {}): Promise<Rig> {
  const clock = manualClock();
  const inner = createDemoWorld({ sha256: sha256Hex, clock });
  const state = { dials: 0 };
  const world: DemoWorld = {
    dial: async () => {
      state.dials += 1;
      const channel = await inner.dial();
      if (over.declare === undefined) {
        return channel;
      }
      // An OLDER client (F5): rewrite its `initialize` declaration on the way out.
      return {
        ...channel,
        send(data: string) {
          const frame = JSON.parse(data) as { method?: string; params?: Record<string, unknown> };
          if (frame.method === "initialize" && frame.params !== undefined) {
            const caps = frame.params.clientCapabilities as Record<string, unknown>;
            frame.params.clientCapabilities = { ...caps, updates: over.declare };
          }
          channel.send(JSON.stringify(frame));
        },
      };
    },
    close: () => inner.close(),
    pendingTimers: () => inner.pendingTimers(),
  };
  const link = await openDemoComputer({ world });
  open.push(link);
  const updates: SessionUpdate[] = [];
  const asks: PermissionRequest[] = [];
  const r: Rig = {
    link,
    world,
    clock,
    updates,
    asks,
    answer: () => {},
    get dials() {
      return state.dials;
    },
    recovered: 0,
  };
  link.permissions.setRequester(
    (request) =>
      new Promise<PermissionResponse>((resolve) => {
        asks.push(request);
        r.answer = resolve;
      }),
  );
  await link.client.attachSession(DEMO_SESSION_ID, {
    output: (out) => {
      if (out.kind === "update") {
        updates.push(out.update);
      }
    },
    recovered: () => {
      r.recovered += 1;
    },
    linkClosed: () => {},
  });
  return r;
}

/** Fire the peer's timers until `pred` holds (throws on timeout). */
const drive = (r: Rig, pred: () => boolean) =>
  until(() => {
    r.clock.runDue();
    return pred();
  });

const ended = (r: Rig) => r.updates.some((u) => u.type === "turn_end");

async function tourToAsk(r: Rig): Promise<void> {
  await r.link.client.prompt(DEMO_SESSION_ID, "t1", "Show me this week");
  await drive(r, () => r.asks.length === 1);
}

describe("demo link: the core journey (T2)", () => {
  test("list → attach → prompt → ask reaches the link's broker → allow → chart artifact → turn end", async () => {
    const r = await rig();
    const list = await r.link.client.sessionList();
    expect(list.sessions.map((s) => s.sessionId)).toEqual([DEMO_SESSION_ID]);
    await tourToAsk(r);
    expect(r.asks[0]?.tool).toBe("fs_write");
    r.answer({ allowed: true, scope: "once" });
    await drive(r, () => ended(r));
    const result = r.updates.find((u) => u.type === "tool_call_update" && u.artifact !== undefined);
    const meta = result?.type === "tool_call_update" ? result.artifact : undefined;
    expect(meta?.kind).toBe("chart");
    const listed = await r.link.client.listArtifacts(DEMO_SESSION_ID);
    expect(listed.artifacts).toHaveLength(1);
    const bytes = await r.link.client.readArtifact(DEMO_SESSION_ID, meta as ArtifactMeta);
    expect(bytes).toEqual(demoChartBytes());
    expect(r.updates.at(-1)).toEqual({ type: "turn_end", turnId: "t1", stopReason: "end_turn" });
    // A later prompt (typed or dictated): the short scripted reply.
    r.updates.length = 0;
    await r.link.client.prompt(DEMO_SESSION_ID, "t2", "and now?");
    await drive(r, () => ended(r));
    expect(r.asks).toHaveLength(1);
  });

  test("deny: the scripted refusal, no artifact, the turn ends", async () => {
    const r = await rig();
    await tourToAsk(r);
    r.answer({ allowed: false });
    await drive(r, () => ended(r));
    expect(r.updates.some((u) => u.type === "tool_call_update" && u.artifact !== undefined)).toBe(
      false,
    );
    expect((await r.link.client.listArtifacts(DEMO_SESSION_ID)).artifacts).toEqual([]);
  });

  test("F5: a client that did not declare permission_request is never asked; the turn ends", async () => {
    // Mutation: drop the `askable` fallback (always raise the ask) → no turn_end → red.
    const r = await rig({ declare: ["agent_message_chunk", "tool_call", "tool_call_update"] });
    await r.link.client.prompt(DEMO_SESSION_ID, "t1", "go");
    await drive(r, () => ended(r));
    expect(r.asks).toEqual([]);
  });
});

describe("demo link: no network (T3)", () => {
  const saved = { ws: globalThis.WebSocket, fetch: globalThis.fetch };
  afterEach(() => {
    globalThis.WebSocket = saved.ws;
    globalThis.fetch = saved.fetch;
  });

  test("with WebSocket and fetch throwing, the journey and a forced redial pass", async () => {
    // Mutation: make the demo factory touch `fetch` before `world.dial()` → red.
    const touched: string[] = [];
    globalThis.WebSocket = class {
      constructor() {
        touched.push("WebSocket");
        throw new Error("network reached");
      }
    } as unknown as typeof WebSocket;
    globalThis.fetch = (() => {
      touched.push("fetch");
      throw new Error("network reached");
    }) as unknown as typeof fetch;
    const r = await rig();
    // Suspend + resume: the gate drops the channel and the client redials the SAME factory.
    r.link.suspend();
    r.link.resume();
    await drive(r, () => r.dials === 2 && r.recovered >= 1);
    await tourToAsk(r);
    r.answer({ allowed: true, scope: "once" });
    await drive(r, () => ended(r));
    expect(touched).toEqual([]);
  });
});

describe("demo link: exit mid-ask (T6)", () => {
  test("the link closes, the peer's timers stop, no unhandled rejection", async () => {
    // Mutation: drop `world.close()` from the demo link's `close` → timers stay armed → red.
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const r = await rig();
      await tourToAsk(r);
      await r.link.close();
      expect(r.world.pendingTimers()).toBe(0);
      expect(r.clock.armed()).toBe(0);
      await expect(r.world.dial()).rejects.toThrow(/ended/);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(rejections).toEqual([]);
      expect((r.link.client as RemoteClient).isAttached(DEMO_SESSION_ID)).toBe(false);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  test("exit mid-stream: the armed step timer is cancelled", async () => {
    const r = await rig();
    await r.link.client.prompt(DEMO_SESSION_ID, "t1", "go");
    await until(() => r.world.pendingTimers() > 0);
    await r.link.close();
    expect(r.world.pendingTimers()).toBe(0);
    expect(r.clock.armed()).toBe(0);
  });
});
