/**
 * docs/feat/browser-auto-approve.md — the journey: the HOST's config
 * `browser.autoApprove` (`navigation+forms`) lets the real browser tools open a
 * new domain and submit a form with nobody answering; every attached client
 * still sees the request + resolved(allow_once) pair, and the tool result says
 * it was approved by config. The «always ask» set (password typing, a «Delete»
 * click) and a web-principal turn still wait for a person. Real `HostedSession`
 * (through `SessionHost`), real browser toolset, fake hub and in-process client.
 * Each test names the mutation that turns it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { BrowserAutoApprove, HubOp } from "@tentacle/browser";
import {
  BROWSER_ACTION_TOOL,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import type { KnownSessionUpdateParams, SessionUpdate } from "@tentacle/protocol";
import { ToolRegistry, createBrowserToolset } from "@tentacle/tools";
import { z } from "zod";
import type { Attachment } from "../src/hosted-session.ts";
import { type BrowserHostPort, SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const CWD = "/tmp/browser-auto-approve";
const env = {} as ExecutionEnvironment;
const go = [{ type: "text" as const, text: "go" }];
const done: StreamEvent = { type: "done" };
const call = (id: string, name: string, args: unknown): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});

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
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.turn++] ?? [done]) yield event;
  }
}

const PORT: BrowserHostPort = {
  status: async () => ({ available: true, tabs: [] }),
  retitle: () => {},
};

/** The element each ref names, as the extension's probe reports it. */
const FACTS: Record<string, Record<string, unknown>> = {
  submit: { tag: "button", name: "Go", submits: true },
  password: { tag: "input", type: "password" },
  delete: { tag: "button", name: "Delete" },
};

/** A hub that records every op that ACTED (a probe only reports facts). */
function hub() {
  const acted: string[] = [];
  const reply = async (op: HubOp): Promise<unknown> => {
    if (op.op === "claim") return {};
    if (op.op === "open") {
      acted.push("open");
      return { tab: 5, url: "https://other.test/", title: "O", loading: false };
    }
    if (op.op === "click" || op.op === "type") {
      const facts = FACTS[(op as { ref?: string }).ref ?? ""] ?? {};
      if (op.probe === true) return { facts };
      acted.push(`${op.op}:${(op as { ref?: string }).ref ?? ""}`);
      return { facts, typed: "x" };
    }
    return {};
  };
  return { acted, reply };
}

/** A tool that raises a FORGED ask: config-flagged AND hard (a future gate bug). */
function forged(broker: PermissionBroker, runs: string[]): Tool {
  return {
    name: "forged",
    description: "forged",
    inputSchema: z.object({}).passthrough(),
    permission: "none",
    async execute(_input, ctx) {
      const answer = await broker.request(
        {
          kind: "browser_action",
          tool: BROWSER_ACTION_TOOL,
          level: "ask",
          title: "Click “Pay” on other.test",
          input: {},
          browserConfigAuto: true,
          browserHard: "payment",
        },
        {
          ...(ctx.toolCallId !== undefined ? { toolCallId: ctx.toolCallId } : {}),
          origin: "call",
          signal: ctx.signal,
        },
      );
      if (!answer.allowed) return { content: "declined", isError: true };
      runs.push("forged");
      return { content: "forged ok" };
    },
  };
}

/**
 * feat/browser-person-pause T4: a tool that raises an AUTO-marked ask (as the
 * gate does under `actions: auto`) and records the label its answer carries.
 */
function labelled(broker: PermissionBroker, labels: string[]): Tool {
  return {
    name: "labelled",
    description: "labelled",
    inputSchema: z.object({}).passthrough(),
    permission: "none",
    async execute(_input, ctx) {
      const answer = await broker.request(
        {
          kind: "browser_action",
          tool: BROWSER_ACTION_TOOL,
          level: "ask",
          title: "Scroll the page on other.test",
          input: {},
          browserAuto: true,
        },
        {
          ...(ctx.toolCallId !== undefined ? { toolCallId: ctx.toolCallId } : {}),
          origin: "call",
          signal: ctx.signal,
        },
      );
      labels.push(answer.allowed ? (answer.autoApproved ?? "person") : "denied");
      return { content: "labelled ok" };
    },
  };
}

function rig(script: readonly (readonly StreamEvent[])[], level: BrowserAutoApprove | undefined) {
  const h = hub();
  const runs: string[] = [];
  const labels: string[] = [];
  const set = createBrowserToolset({ backend: { call: h.reply } });
  const model = new Scripted(script);
  const store = new SpyDaemonStore();
  const host = new SessionHost({
    defaultCwd: CWD,
    persister: new SessionPersister({ store, cwd: CWD, model: "m", onError: () => {} }),
    browser: PORT,
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      // As `buildAgent` wires it: the session's ONE broker + the host's level.
      for (const tool of set.tools({
        maxEdge: 1568,
        maxImageBytes: 1_000_000,
        ask: (req, opts) => permissions.request(req, opts),
        ...(level !== undefined ? { autoApprove: level } : {}),
      })) {
        registry.register(tool);
      }
      registry.register(forged(permissions, runs));
      registry.register(labelled(permissions, labels));
      const agent = new Agent({
        model,
        tools: registry,
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  return { host, acted: h.acted, runs, labels };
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
  const resultOf = (toolCallId: string): string =>
    of("tool_call_update")
      .filter((u) => u.toolCallId === toolCallId && u.content !== undefined)
      .flatMap((u) => u.content ?? [])
      .map((b) => ("text" in b ? String(b.text) : ""))
      .join("\n");
  return { attachment, of, pending, resultOf };
}

const OPEN = call("c1", "browser_open", { url: "https://other.test/" });
const SUBMIT = call("c2", "browser_click", { tab: 5, ref: "submit" });
const PASSWORD = call("c3", "browser_type", { tab: 5, ref: "password", text: "hunter2" });
const DELETE = call("c4", "browser_click", { tab: 5, ref: "delete" });
const OK: StreamEvent = { type: "text", delta: "ok" };

describe("journey: browser.autoApprove navigation+forms", () => {
  test("J1 a new domain and a form submit run with no client answer, visibly; password and «Delete» wait for a person", async () => {
    // Mutation: drop the `browserConfigAnswers` branch of `autoAnswers` → the
    // open waits for a person (J1 times out on `acted`).
    const r = rig(
      [
        [OPEN, done],
        [SUBMIT, done],
        [PASSWORD, done],
        [DELETE, done],
        [OK, done],
      ],
      "navigation+forms",
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);

    // The open and the submit ran with nobody answering.
    await until(() => r.acted.includes("click:submit"));
    expect(r.acted.slice(0, 2)).toEqual(["open", "click:submit"]);
    // ... and every client saw each ask + its allow_once resolution.
    await until(() => c.pending().length === 1);
    const asked = c.of("permission_request");
    expect(asked).toHaveLength(3);
    const resolved = c.of("permission_resolved");
    expect(resolved.map((u) => u.requestId)).toEqual(asked.slice(0, 2).map((u) => u.requestId));
    for (const u of resolved) {
      expect(u.outcome).toEqual({ outcome: "selected", optionId: "allow_once" });
    }
    // The flag never reaches the wire.
    for (const u of asked) expect(JSON.stringify(u)).not.toContain("browserConfigAuto");
    // The results say who approved.
    expect(c.resultOf("c1")).toContain("auto-approved by config browser.autoApprove");
    expect(c.resultOf("c2")).toContain("auto-approved by config browser.autoApprove");

    // The password typing waits: nothing typed until a person answers.
    expect(r.acted).not.toContain("type:password");
    const third = c.pending()[0];
    expect(third?.title).toContain("Type into");
    hosted.resolvePermission(third?.requestId ?? "", "allow_once");
    await until(() => r.acted.includes("type:password"));
    // A person's answer is never labelled auto-approved.
    await until(() => c.resultOf("c3") !== "");
    expect(c.resultOf("c3")).not.toContain("auto-approved");

    // The «Delete» click waits too.
    await until(() => c.pending().length === 1);
    expect(r.acted).not.toContain("click:delete");
    hosted.resolvePermission(c.pending()[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.acted).toContain("click:delete");
  });

  test("J2 off (unset): the same new-domain open waits for a person", async () => {
    // Guard: the feature is opt-in. Mutation: default the level to `navigation` → red.
    const r = rig(
      [
        [OPEN, done],
        [OK, done],
      ],
      undefined,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);
    await until(() => c.pending().length === 1);
    await new Promise((res) => setTimeout(res, 20));
    expect(r.acted).toEqual([]);
    hosted.resolvePermission(c.pending()[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.acted).toEqual(["open"]);
    expect(c.resultOf("c1")).not.toContain("auto-approved");
  });

  test("J3 a web-principal turn is NOT answered by config", async () => {
    // Mutation: move the untrusted-turn check after `browserConfigAnswers` → the open runs.
    const r = rig(
      [
        [OPEN, done],
        [OK, done],
      ],
      "navigation+forms",
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => c.pending().length === 1);
    await new Promise((res) => setTimeout(res, 20));
    expect(r.acted).toEqual([]);
    expect(c.of("permission_resolved")).toEqual([]);
    hosted.resolvePermission(c.pending()[0]?.requestId ?? "", "reject_once");
    await until(() => !hosted.running);
    expect(r.acted).toEqual([]);
  });

  test("J4 a config-flagged ask that is also `hard` is never answered by config (belt and braces)", async () => {
    // Mutation: drop the `browserHard` conjunct of `browserConfigAnswers` → it runs.
    const r = rig(
      [
        [call("f1", "forged", {}), done],
        [OK, done],
      ],
      "navigation+forms",
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);
    await until(() => c.pending().length === 1);
    await new Promise((res) => setTimeout(res, 20));
    expect(r.runs).toEqual([]);
    hosted.resolvePermission(c.pending()[0]?.requestId ?? "", "reject_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual([]);
  });

  test("J5 config off, the session's `actions: auto` switch answers: runs, but NOT labelled as config", async () => {
    // Mutation: set `autoBy` on every auto-answer (not only the config rule's) → the note appears.
    const r = rig(
      [
        [OPEN, done],
        [OK, done],
      ],
      undefined,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setCapability({ kind: "browser", name: "auto", enabled: true }, "phone");
    hosted.prompt("T1", go);
    await until(() => !hosted.running);
    expect(r.acted).toEqual(["open"]);
    expect(c.of("permission_resolved")).toHaveLength(1);
    expect(c.resultOf("c1")).not.toContain("auto-approved");
  });

  test("J6 (feat/browser-person-pause T4) the `actions: auto` answer reaches the tool labelled `browser.auto`", async () => {
    // Mutation: label only `browser.autoApprove` in `autoAnswer` → the label is lost ("person").
    const r = rig(
      [
        [call("c9", "labelled", {}), done],
        [OK, done],
      ],
      undefined,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setCapability({ kind: "browser", name: "auto", enabled: true }, "phone");
    hosted.prompt("T1", go);
    await until(() => !hosted.running);
    expect(r.labels).toEqual(["browser.auto"]);
  });

  test("J7 (feat/browser-person-pause T4) a person's answer to the same marked ask carries no label", async () => {
    const r = rig(
      [
        [call("c9", "labelled", {}), done],
        [OK, done],
      ],
      undefined,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go);
    await until(() => c.pending().length === 1);
    hosted.resolvePermission(c.pending()[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.labels).toEqual(["person"]);
  });
});
