/**
 * docs/feat/generic-ask-quick.md (generic-ask S2): every narrow / automatic
 * answer picks THE quick option by its flags, never by its position — the
 * lock-screen and push projections, the external (A2A / MCP) callers and the
 * daemon's own auto-answer. Real `HostedSession` through `SessionHost`.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
  type StreamEvent,
} from "@tentacle/core";
import type { KnownSessionUpdateParams, PermissionOption, SessionUpdate } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import { until } from "../../client/test/support/fakes.ts";
import { type PendingAsk, callerOptions, onceOption } from "../src/external/asks.ts";
import type { Attachment } from "../src/hosted-session.ts";
import { liveActivityAskOptions, pushAskOptions } from "../src/permission-map.ts";
import { SessionHost } from "../src/session-host.ts";

const opt = (
  o: Partial<PermissionOption> & { optionId: string; role: string },
): PermissionOption => ({
  name: o.optionId,
  ...o,
});

/** The repro's sets (Context): the public share first, the lease first. */
const SHARE_PUBLIC_FIRST = [
  opt({ optionId: "share_public", role: "allow" }),
  opt({ optionId: "share_link", role: "allow", quick: true }),
  opt({ optionId: "reject_once", role: "deny", quick: true }),
];
const LEASE_FIRST = [
  opt({
    optionId: "desktop_lease",
    role: "allow",
    field: { kind: "minutes", min: 1, max: 240, default: 10, unit: "min" },
  }),
  opt({ optionId: "allow_once", role: "allow", quick: true }),
  opt({ optionId: "reject_once", role: "deny", quick: true }),
];

describe("(a) lock-screen / push projections pick by flag", () => {
  test("Live Activity: only the quick allow and quick deny, whatever the order", () => {
    expect(liveActivityAskOptions(SHARE_PUBLIC_FIRST)).toEqual([
      { optionId: "share_link", role: "allow", quick: true },
      { optionId: "reject_once", role: "deny", quick: true },
    ]);
    expect(liveActivityAskOptions(LEASE_FIRST)).toEqual([
      { optionId: "allow_once", role: "allow", quick: true },
      { optionId: "reject_once", role: "deny", quick: true },
    ]);
  });

  test("Live Activity: two quick allows (a pod's bad set) → no allow at all", () => {
    const two = [opt({ optionId: "x", role: "allow", quick: true }), ...SHARE_PUBLIC_FIRST];
    expect(liveActivityAskOptions(two).map((o) => o.optionId)).toEqual(["reject_once"]);
  });

  test("push: every non-danger allow / deny with its flags; danger and reply dropped", () => {
    const set = [
      ...LEASE_FIRST,
      opt({ optionId: "risky", role: "allow", danger: { risk: "r" } }),
      opt({ optionId: "talk", role: "reply" }),
      opt({ optionId: "always", role: "allow", lasting: true }),
    ];
    expect(pushAskOptions(set)).toEqual([
      { optionId: "desktop_lease", role: "allow", field: true, name: "desktop_lease" },
      { optionId: "allow_once", role: "allow", quick: true, name: "allow_once" },
      { optionId: "reject_once", role: "deny", quick: true, name: "reject_once" },
      { optionId: "always", role: "allow", lasting: true, name: "always" },
    ]);
  });
});

describe("(b) external callers answer only the quick pair", () => {
  const ask = (options: PermissionOption[]): PendingAsk =>
    ({ requestId: "r", options }) as unknown as PendingAsk;
  test("share public-first: allow = the secret link, the caller never sees «public»", () => {
    expect(onceOption(ask(SHARE_PUBLIC_FIRST), "allow")?.optionId).toBe("share_link");
    expect(onceOption(ask(SHARE_PUBLIC_FIRST), "deny")?.optionId).toBe("reject_once");
    expect(callerOptions(ask(SHARE_PUBLIC_FIRST)).map((o) => o.optionId)).toEqual([
      "share_link",
      "reject_once",
    ]);
  });
  test("lease first: allow = allow_once, never the lease", () => {
    expect(onceOption(ask(LEASE_FIRST), "allow")?.optionId).toBe("allow_once");
    expect(callerOptions(ask(LEASE_FIRST)).map((o) => o.optionId)).toEqual([
      "allow_once",
      "reject_once",
    ]);
  });
  test("no quick allow → no allow for the caller", () => {
    const set = [
      opt({ optionId: "a", role: "allow" }),
      opt({ optionId: "d", role: "deny", quick: true }),
    ];
    expect(onceOption(ask(set), "allow")).toBeNull();
    expect(callerOptions(ask(set)).map((o) => o.optionId)).toEqual(["d"]);
  });
});

/** (c) A session whose one tool raises `request`, auto-accept answered by this host. */
function rig(request: PermissionRequest) {
  const answers: PermissionResponse[] = [];
  let turn = 0;
  const model: ModelProvider = {
    id: "m",
    async *stream(): AsyncIterable<StreamEvent> {
      if (turn++ === 0) {
        yield { type: "tool_call", toolCall: { id: "c1", name: "ask", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/generic-ask-quick",
    answersAutoAccept: true,
    createAgent: () => {
      const permissions = new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "ask",
        description: "asks with a declared set",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          answers.push(
            await permissions.request(request, {
              toolCallId: ctx.toolCallId ?? "c1",
              origin: "call",
              signal: ctx.signal,
            }),
          );
          return { content: "done" };
        },
      });
      const agent = new Agent({
        model,
        tools,
        env: {} as ExecutionEnvironment,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u) };
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    frames
      .map((f) => f.update)
      .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  const { hosted } = host.open({ create: true }, attachment);
  hosted.setAutoAccept("on", "phone");
  return { hosted, answers, of };
}

const base = { tool: "future_tool", level: "ask" as const, title: "t", input: {} };

describe("(c) the daemon's auto-accept answers the quick allow, by its id", () => {
  test("a declared set whose quick allow is `go` → answered with `go`, marked", async () => {
    const r = rig({
      ...base,
      options: [
        { id: "later", role: "allow", label: "Later", response: { allowed: true, scope: "once" } },
        {
          id: "go",
          role: "allow",
          label: "Go",
          quick: true,
          response: { allowed: true, scope: "once" },
        },
        { id: "no", role: "deny", label: "No", quick: true, response: { allowed: false } },
      ],
    });
    r.hosted.prompt("T1", [{ type: "text", text: "go" }]);
    await until(() => r.of("permission_resolved").length > 0);
    expect(r.of("permission_request").map((u) => u.autoAnswer)).toEqual(["autoAccept"]);
    expect(r.of("permission_resolved")[0]?.outcome).toEqual({
      outcome: "selected",
      optionId: "go",
    });
    await until(() => r.answers.length === 1);
    expect(r.answers[0]).toEqual({ allowed: true, scope: "once" });
  });

  test("a danger-only set (no quick allow) → not answered, no marker", async () => {
    const r = rig({
      ...base,
      options: [
        { id: "no", role: "deny", label: "No", quick: true, response: { allowed: false } },
        {
          id: "risky",
          role: "allow",
          label: "Risky…",
          danger: { risk: "r" },
          response: { allowed: true, scope: "once" },
        },
      ],
    });
    r.hosted.prompt("T1", [{ type: "text", text: "go" }]);
    await until(() => r.of("permission_request").length > 0);
    const asked = r.of("permission_request")[0];
    expect(asked?.autoAnswer).toBeUndefined();
    expect(r.of("permission_resolved")).toEqual([]);
    expect(r.answers).toEqual([]);
    // A person answers it: the deny, so the turn ends.
    r.hosted.resolvePermission(asked?.requestId ?? "", "no");
    await until(() => r.answers.length === 1);
    expect(r.answers[0]).toEqual({ allowed: false });
  });
});
