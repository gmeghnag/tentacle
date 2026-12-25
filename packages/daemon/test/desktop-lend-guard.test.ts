/**
 * docs/feat/decision-guard.md D11: the session's two desktop readers.
 * `desktopLend(turnId)` — `"auto"` under plain `on`, `"guard"` under `guarded`
 * with a guard, `"unavailable"` otherwise (never plain `on` for `guarded`);
 * `desktopGuard(action)` — the person's requests + the desktop's own facts, seen
 * WHOLE (too large → a block with no call), every verdict logged as `guard`.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type DecisionQuestion,
  type ExecutionEnvironment,
  type Guard,
  type GuardResult,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import type { LogResult } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import type { HostedSession } from "../src/hosted-session.ts";
import { SessionHost } from "../src/session-host.ts";

const ENDPOINT = "0123456789ab";
const ALLOW: GuardResult = {
  verdict: "allow",
  cause: "model",
  reason: "",
  latencyMs: 3,
  endpoint: ENDPOINT,
};

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  async *stream(): AsyncIterable<StreamEvent> {
    if (this.turn++ === 0) {
      yield { type: "tool_call", toolCall: { id: "c1", name: "probe", arguments: "{}" } };
    }
    yield { type: "done" };
  }
}

/**
 * A `serve`-shape host (or the worker's, `shape: "worker"`) whose one tool reads
 * the session's lend while the turn runs, and holds until released.
 */
function rig(shape: "serve" | "worker", guard: () => Guard | undefined) {
  const seen: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const at: { hosted?: HostedSession } = {};
  const probe: Tool = {
    name: "probe",
    description: "probe",
    inputSchema: z.object({}).passthrough(),
    permission: "none",
    async execute(_input, ctx) {
      seen.push(at.hosted?.desktopLend(ctx.turnId ?? "") ?? "none");
      await held;
      return { content: "ok" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/desktop-lend-guard",
    sharedAutoAccept: true,
    ...(shape === "serve" ? { answersAutoAccept: true, guard } : { desktopGuard: guard }),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      registry.register(probe);
      const agent = new Agent({
        model: new Scripted(),
        tools: registry,
        env: {} as ExecutionEnvironment,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const opened = host.open({ create: true }, { send: () => {} }).hosted;
  at.hosted = opened;
  return { hosted: opened, seen, release: () => release() };
}

const allowing = (asked: DecisionQuestion[] = []): Guard => ({
  endpoint: ENDPOINT,
  check: async (q) => {
    asked.push(q);
    return ALLOW;
  },
});

describe("desktopLend (D11)", () => {
  test("`guarded` with a guard → guard; plain `on` → auto; `guarded` with none → unavailable", async () => {
    // Mutation: `desktopLend` answering `"auto"` for `guarded` → the first row
    // reads `auto` (red): a guarded lend made by plain auto-accept.
    for (const [mode, hasGuard, want] of [
      ["guarded", true, "guard"],
      ["on", true, "auto"],
      ["off", true, "unavailable"],
    ] as const) {
      const r = rig("serve", () => (hasGuard ? allowing() : undefined));
      r.hosted.setAutoAccept(mode, "phone");
      r.hosted.prompt(
        "T1",
        [{ type: "text", text: "go" }],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
      );
      await until(() => r.seen.length === 1);
      expect(r.seen).toEqual([want]);
      r.release();
      await until(() => !r.hosted.running);
    }
  });

  test("a guard gone mid-session: `guarded` stays, the lend is `unavailable` (never `auto`)", async () => {
    let guard: Guard | undefined = allowing();
    const r = rig("serve", () => guard);
    r.hosted.setAutoAccept("guarded", "phone");
    guard = undefined;
    r.hosted.prompt(
      "T1",
      [{ type: "text", text: "go" }],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    await until(() => r.seen.length === 1);
    expect(r.seen).toEqual(["unavailable"]);
    expect(r.hosted.autoAccept).toBe("guarded");
    r.release();
  });

  test("a turn that is not the person's (no `own`) never lends", async () => {
    const r = rig("serve", () => allowing());
    r.hosted.setAutoAccept("guarded", "phone");
    r.hosted.prompt("T1", [{ type: "text", text: "go" }]);
    await until(() => r.seen.length === 1);
    expect(r.seen).toEqual(["unavailable"]);
    r.release();
  });

  test("the worker's own desktop guard (built from the laptop's config) is the one used", async () => {
    // Mutation: drop `desktopGuard` from the SessionHost → HostedSession → `unavailable` (red).
    const r = rig("worker", () => allowing());
    // The worker holds `guarded` only from a client that declared a guard (D7).
    r.hosted.setAutoAccept("guarded", "tui", true);
    r.hosted.prompt(
      "T1",
      [{ type: "text", text: "go" }],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    await until(() => r.seen.length === 1);
    expect(r.seen).toEqual(["guard"]);
    r.release();
  });
});

describe("desktopGuard (D11, R4.2)", () => {
  const guards = (hosted: HostedSession) =>
    (hosted.logRead() as LogResult).entries.filter((e) => e.type === "guard");

  test("the person's request and the desktop's facts go to the guard; the verdict is logged", async () => {
    const asked: DecisionQuestion[] = [];
    const r = rig("serve", () => allowing(asked));
    r.hosted.setAutoAccept("guarded", "phone");
    r.hosted.prompt(
      "T1",
      [{ type: "text", text: "tidy my notes" }],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    await until(() => r.seen.length === 1);
    const result = await r.hosted.desktopGuard(
      { kind: "desktop_action", tool: "type", args: { payload: "hi" }, facts: { app: "Notes" } },
      { callId: "c1" },
    );
    expect(result.verdict).toBe("allow");
    expect(asked[0]?.context).toMatchObject({
      requests: [{ author: "person", text: "tidy my notes" }],
      action: { kind: "desktop_action", tool: "type", facts: { app: "Notes" } },
    });
    expect(guards(r.hosted)).toEqual([
      expect.objectContaining({
        type: "guard",
        kind: "desktop_action",
        tool: "type",
        callId: "c1",
        verdict: "allow",
      }),
    ]);
    r.release();
  });

  test("a batch too large to see whole → a `too-large` block, the guard is never called", async () => {
    // Mutation: build the question without `whole: true` → the guard is called (red).
    const asked: DecisionQuestion[] = [];
    const r = rig("serve", () => allowing(asked));
    const result = await r.hosted.desktopGuard(
      {
        kind: "desktop_action",
        tool: "type",
        args: { steps: [{ input: { kind: "type", text: "x".repeat(600) } }] },
      },
      {},
    );
    expect(result).toMatchObject({ verdict: "block", cause: "too-large" });
    expect(asked).toEqual([]);
    expect(guards(r.hosted)).toEqual([
      expect.objectContaining({ verdict: "block", cause: "too-large" }),
    ]);
  });

  // docs/fix/guard-sees-full-action.md F1: the desktop keeps EXACTLY today's
  // limits (512 chars per string, 4 KB of JSON), although the tool asks' new
  // bounds are larger. Mutation: route `whole: true` through the new shaper →
  // the 513-char and 4 097-byte batches reach the guard (red).
  test("the desktop's limits are today's: 512 chars → the guard, 513 → too-large; 4 096 B → the guard, 4 097 → too-large", async () => {
    const asked: DecisionQuestion[] = [];
    const r = rig("serve", () => allowing(asked));
    const lend = (args: unknown) =>
      r.hosted.desktopGuard({ kind: "desktop_action", tool: "type", args }, {});
    expect((await lend({ text: "k".repeat(512) })).cause).not.toBe("too-large");
    expect(await lend({ text: "k".repeat(513) })).toMatchObject({ cause: "too-large" });
    const at = (last: number) => [
      ...Array.from({ length: 8 }, () => "d".repeat(500)),
      "e".repeat(last),
    ];
    expect(JSON.stringify(at(68)).length).toBe(4096);
    expect((await lend(at(68))).cause).not.toBe("too-large");
    expect(await lend(at(69))).toMatchObject({ cause: "too-large" });
    expect(asked).toHaveLength(2);
  });
});
