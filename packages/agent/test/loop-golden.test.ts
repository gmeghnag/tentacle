/**
 * Golden traces of the agent round loop (docs/feat/tentacle-devkit.md, S2a
 * step 1). Recorded on the UNCHANGED loop, before it moves into the kernel:
 * each scenario's ordered timeline — every `AgentEvent`, every request handed
 * to `model.stream` (minus `signal`), and every side effect the loop causes
 * (hook notifications, `turn_end` / `turn_start` hooks, trace spans,
 * `onTurnFinished`, `agentJobs.userMessage`, permission asks) — interleaved in
 * the order they happen, plus the final history. The refactor must keep every
 * fixture byte-identical (compared as canonical JSON: `JSON.stringify` of the
 * parsed file, so formatting is free and content is not).
 *
 * Deterministic: a counter clock (`now`), fixed server windows, no real I/O.
 * Re-record (only on purpose, never to make a refactor pass):
 * `LOOP_GOLDEN_WRITE=1 bun test packages/agent/test/loop-golden.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type SkillInfo, composeSystemPrompt } from "@tentacle/config";
import type {
  ChatMessage,
  ChatRequest,
  ExecutionEnvironment,
  ModelProvider,
  PermissionRequester,
  StreamEvent,
  Tool,
  ToolCall,
} from "@tentacle/core";
import { AgentJobs, DSML_REASK_NOTE, ToolCallLeakError } from "@tentacle/core";
import {
  CONTEXT_RESET_TOOL_NAME,
  ToolRegistry,
  createContextResetTool,
  createTaskTool,
} from "@tentacle/tools";
import { z } from "zod";
import { NO_CAPABILITIES } from "../src/capabilities.ts";
import {
  Agent,
  type AgentConfig,
  type AgentEvent,
  type AgentType,
  HookRunner,
  type RunOptions,
  type SteerItem,
  createSubagentRunner,
} from "../src/index.ts";
import type { SkillListing } from "../src/session-skills.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "loop-golden");
const WRITE = process.env.LOOP_GOLDEN_WRITE === "1";

// ── recording ──────────────────────────────────────────────────────────────

/** JSON with `undefined` kept as a marker (a key's presence is part of the shape). */
function snap(value: unknown): unknown {
  const text = JSON.stringify(value, (key, v: unknown) => {
    if (key === "signal") {
      return "$signal";
    }
    if (v === undefined) {
      return "$undefined";
    }
    if (typeof v === "function") {
      return "$function";
    }
    if (v instanceof Error) {
      return { $error: v.name, message: v.message };
    }
    return v;
  });
  return text === undefined ? null : JSON.parse(text);
}

class Recorder {
  readonly timeline: unknown[] = [];
  /** Called after each push (a scenario waiting on a recorded fact). */
  onPush: ((kind: string, data: unknown) => void) | undefined;
  push(kind: string, data?: unknown): void {
    this.timeline.push(data === undefined ? [kind] : [kind, snap(data)]);
    this.onPush?.(kind, data);
  }
}

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

type Step = readonly StreamEvent[] | Error | ((request: ChatRequest) => AsyncIterable<StreamEvent>);

interface ModelExtras {
  readonly maxOutputTokens?: number;
  readonly serverContextWindow?: () => Promise<number | undefined>;
  readonly countTokens?: (request: ChatRequest) => Promise<number | undefined>;
}

/** One scripted step per model call; a step may route by request. */
function model(
  rec: Recorder,
  script: readonly Step[] | ((request: ChatRequest, n: number) => Step),
  extras: ModelExtras = {},
): ModelProvider {
  let n = 0;
  return {
    id: "golden",
    ...extras,
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      rec.push("model.stream", request);
      const i = n++;
      const step: Step =
        typeof script === "function"
          ? script(request, i)
          : (script[i] ?? [{ type: "done", stopReason: "stop" }]);
      if (step instanceof Error) {
        throw step;
      }
      if (typeof step === "function") {
        yield* step(request);
        return;
      }
      for (const event of step as readonly StreamEvent[]) {
        yield event;
      }
    },
  };
}

/** A hook runner that records every call the loop makes and answers from a script. */
class RecordingHooks extends HookRunner {
  constructor(
    private readonly rec: Recorder,
    private readonly events: ReadonlySet<string>,
    private readonly answers: {
      readonly turnStart?: { notes: string[]; stop: boolean; reason: string };
      readonly turnEnd?: { continue: boolean; reason: string }[];
    } = {},
  ) {
    super({ specs: [], env: noopEnv, cwd: "/w" });
  }
  override needsProjectTrust(): boolean {
    return false;
  }
  override hasAny(event: string): boolean {
    return this.events.has(event);
  }
  override async turnStart(i: { readonly sessionId: string; readonly prompt: string }) {
    this.rec.push("hooks.turnStart", { sessionId: i.sessionId, prompt: i.prompt });
    return this.answers.turnStart ?? { notes: [], stop: false, reason: "" };
  }
  override async turnEnd(i: {
    readonly sessionId: string;
    readonly reason: "end_turn";
    readonly lastAssistantMessage: string;
    readonly continued: number;
  }) {
    this.rec.push("hooks.turnEnd", {
      sessionId: i.sessionId,
      reason: i.reason,
      lastAssistantMessage: i.lastAssistantMessage,
      continued: i.continued,
    });
    return this.answers.turnEnd?.shift() ?? { continue: false, reason: "" };
  }
  override async turnEndNotify(i: { readonly sessionId: string; readonly reason: string }) {
    this.rec.push("hooks.turnEndNotify", { sessionId: i.sessionId, reason: i.reason });
  }
  override notifyModelRequest(i: {
    readonly sessionId: string;
    readonly iteration: number | "final";
    readonly messages: readonly ChatMessage[];
    readonly toolNames: readonly string[];
  }): void {
    this.rec.push("hooks.notifyModelRequest", {
      sessionId: i.sessionId,
      iteration: i.iteration,
      messages: i.messages.length,
      toolNames: i.toolNames,
    });
  }
  override forgetModelRequestBaseline(sessionId: string): void {
    this.rec.push("hooks.forgetModelRequestBaseline", { sessionId });
  }
}

class RecordingJobs extends AgentJobs {
  constructor(private readonly rec: Recorder) {
    super(2);
    let n = 0;
    this.bind({ launched: () => ({ agentId: `sa-${++n}` }), ended: () => {} });
  }
  override userMessage(): void {
    this.rec.push("agentJobs.userMessage");
    super.userMessage();
  }
}

/** The common recorded config: counter clock, trace, onTurnFinished. */
function base(rec: Recorder): Pick<AgentConfig, "now" | "trace" | "onTurnFinished" | "env"> {
  let t = 0;
  return {
    env: noopEnv,
    now: () => {
      t += 1;
      return t * 1000;
    },
    trace: (span) => rec.push("trace", span),
    onTurnFinished: (sessionId) => rec.push("onTurnFinished", { sessionId }),
  };
}

function asker(rec: Recorder, allowed: boolean): PermissionRequester {
  return async (req) => {
    rec.push("permission", req);
    return allowed ? { allowed: true } : { allowed: false };
  };
}

/** Drive one turn, recording every event and a thrown error. */
async function turn(
  rec: Recorder,
  agent: Agent,
  messages: ChatMessage[],
  o: {
    readonly signal?: AbortSignal;
    readonly drain?: () => readonly (string | SteerItem)[];
    readonly opts?: RunOptions;
  } = {},
): Promise<void> {
  rec.push("turn", { messages: messages.length });
  try {
    for await (const event of agent.runMessages(messages, "S", o.signal, o.drain, {
      newFrom: messages.length - 1,
      userMessage: true,
      ...o.opts,
    })) {
      rec.push("event", event);
    }
  } catch (error) {
    rec.push("error", error);
  }
}

// ── tools and script helpers ───────────────────────────────────────────────

const call = (id: string, name: string, args: unknown = {}): ToolCall => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
const calls = (...c: ToolCall[]): StreamEvent[] => [
  ...c.map((toolCall): StreamEvent => ({ type: "tool_call", toolCall })),
  { type: "done", stopReason: "tool_calls", usage: { promptTokens: 30, completionTokens: 4 } },
];
const say = (text: string, usage = { promptTokens: 40, completionTokens: 3 }): StreamEvent[] => [
  { type: "reasoning", delta: "thinking " },
  { type: "text", delta: text },
  { type: "done", stopReason: "stop", usage },
];

function echoTool(rec: Recorder, onRun?: () => void): Tool<{ text: string }> {
  return {
    name: "echo",
    description: "Echo text back.",
    inputSchema: z.object({ text: z.string() }),
    permission: "none",
    async execute(input) {
      rec.push("tool.echo", input);
      onRun?.();
      return { content: `echo: ${input.text}` };
    },
  };
}

function readTool(rec: Recorder): Tool<{ path: string }> {
  return {
    name: "read",
    description: "read",
    inputSchema: z.object({ path: z.string() }),
    permission: "none",
    concurrency: (input) => {
      const path = (input as { path?: unknown }).path;
      return typeof path === "string" ? [{ mode: "read", resource: `path:${path}` }] : "exclusive";
    },
    async execute(input) {
      rec.push("tool.read", input);
      return { content: `read ${input.path}` };
    },
  };
}

const askTool: Tool<{ text: string }> = {
  name: "danger",
  description: "needs an ask",
  inputSchema: z.object({ text: z.string() }),
  permission: "ask",
  async execute(input) {
    return { content: `ran ${input.text}` };
  },
};

const user = (content: string): ChatMessage[] => [{ role: "user", content }];

// ── scenarios ──────────────────────────────────────────────────────────────

type Scenario = (rec: Recorder) => Promise<ChatMessage[]>;

const WINDOW = 262_144;
const isSummary = (request: ChatRequest): boolean => {
  const last = request.messages.at(-1)?.content ?? "";
  return (
    last.startsWith("Summarise the following conversation") ||
    last.startsWith("Here is the briefing so far")
  );
};

/** Text rounds whose `done` reports `usages[i]`; a summarisation answers "BRIEF". */
function climbing(
  rec: Recorder,
  usages: readonly number[],
  extras: ModelExtras = {},
  override?: (n: number) => Step | undefined,
): ModelProvider {
  let round = 0;
  return model(
    rec,
    (request) => {
      if (isSummary(request)) {
        return [
          { type: "text", delta: "BRIEF" },
          { type: "done", stopReason: "stop", usage: { promptTokens: 10, completionTokens: 2 } },
        ];
      }
      const forced = override?.(round);
      const prompt = usages[round] ?? 200;
      round += 1;
      if (forced !== undefined) {
        return forced;
      }
      return [
        { type: "text", delta: "ok" },
        { type: "done", stopReason: "stop", usage: { promptTokens: prompt, completionTokens: 1 } },
      ];
    },
    extras,
  );
}

const refused = (): Error =>
  new FakeRequestError(
    400,
    '{"error":{"code":400,"message":"the request exceeds the available context size","type":"exceed_context_size_error"}}',
  );

function ladderAgent(rec: Recorder, m: ModelProvider, extra: Partial<AgentConfig> = {}): Agent {
  const noop: Tool = {
    name: "noop",
    description: "does nothing",
    inputSchema: z.object({}),
    permission: "none",
    execute: () => Promise.resolve({ content: "ok", isError: false }),
  };
  return new Agent({
    ...base(rec),
    model: m,
    tools: new ToolRegistry().register(noop).register(createContextResetTool()),
    contextBudget: { window: WINDOW },
    contextReset: {
      maxPerMessage: -1,
      refresh: async () => ({ systemPrompt: "FRESH SYSTEM", skills: {} }),
    },
    autoCompact: true,
    ...extra,
  });
}

/** A structural `ModelRequestError` (core matches by name/status/body). */
class FakeRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`model request failed (${status}): ${body}`);
    this.name = "ModelRequestError";
  }
}

const scenarios: Record<string, Scenario> = {
  "plain-answer": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("Hello")]),
      tools: new ToolRegistry().register(echoTool(rec)),
      hooks: new RecordingHooks(rec, new Set(["turn_start", "turn_end", "model_request"])),
      agentJobs: new RecordingJobs(rec),
    });
    const messages = user("hi");
    await turn(rec, agent, messages);
    return messages;
  },

  "one-tool-round": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "echo", { text: "x" })), say("done")]),
      tools: new ToolRegistry().register(echoTool(rec)),
      hooks: new RecordingHooks(rec, new Set(["model_request"])),
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "parallel-tools": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        calls(call("r1", "read", { path: "a" }), call("r2", "read", { path: "b" })),
        say("both read"),
      ]),
      tools: new ToolRegistry().register(readTool(rec)),
      toolExecution: { mode: "read-only", maxParallel: 8 },
    });
    const messages = user("read two");
    await turn(rec, agent, messages);
    return messages;
  },

  "agent-task-lane": async (rec) => {
    const WORKER: AgentType = { name: "worker", description: "w", prompt: "work", tools: "all" };
    let parentTurn = 0;
    const m = model(rec, (request) => {
      const first = request.messages.find((x) => x.role === "user")?.content ?? "";
      if (first === "parent") {
        return parentTurn++ === 0
          ? [
              ...[
                { id: "t1", prompt: "one" },
                { id: "t2", prompt: "two" },
              ].map(
                (t): StreamEvent => ({
                  type: "tool_call",
                  toolCall: call(t.id, "agent_task", {
                    description: `task ${t.id}`,
                    prompt: t.prompt,
                    subagent_type: "worker",
                  }),
                }),
              ),
              { type: "done", stopReason: "tool_calls" },
            ]
          : say("children done");
      }
      // The children overlap, but child "two" answers only once the parent
      // has yielded child one's result: the trace pins completion order, not
      // how many microtasks a child's events take to reach the parent.
      return async function* () {
        if (first === "two") {
          await oneDone.promise;
        }
        yield { type: "text", delta: `report of ${first}` };
        yield { type: "done", stopReason: "stop" };
      };
    });
    const oneDone = Promise.withResolvers<void>();
    rec.onPush = (kind, data) => {
      const e = data as { type?: string; id?: string } | undefined;
      if (kind === "event" && e?.type === "tool_result" && e.id === "t1") {
        oneDone.resolve();
      }
    };
    const tools = new ToolRegistry();
    const { run, types, readOnlyType } = createSubagentRunner({
      model: m,
      env: noopEnv,
      tools,
      types: [WORKER],
    });
    tools.register(createTaskTool((o, c) => run(o, c), types, { readOnlyType }));
    const agent = new Agent({
      ...base(rec),
      model: m,
      tools,
      subagentExecution: { mode: "parallel", maxParallel: 2 },
    });
    const messages = user("parent");
    await turn(rec, agent, messages);
    return messages;
  },

  "permission-deny": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("d1", "danger", { text: "rm" })), say("ok, not run")]),
      tools: new ToolRegistry().register(askTool),
      requestPermission: asker(rec, false),
    });
    const messages = user("do it");
    await turn(rec, agent, messages);
    return messages;
  },

  "permission-allow": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("d1", "danger", { text: "ls" })), say("ran")]),
      tools: new ToolRegistry().register(askTool),
      requestPermission: asker(rec, true),
    });
    const messages = user("do it");
    await turn(rec, agent, messages);
    return messages;
  },

  "cancel-before-round": async (rec) => {
    const ac = new AbortController();
    ac.abort();
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("never")]),
      tools: new ToolRegistry(),
      hooks: new RecordingHooks(rec, new Set(["turn_end"])),
    });
    const messages = user("hi");
    await turn(rec, agent, messages, { signal: ac.signal });
    return messages;
  },

  "cancel-mid-stream": async (rec) => {
    const ac = new AbortController();
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        async function* () {
          yield { type: "text", delta: "partial" };
          ac.abort();
          throw new DOMException("aborted", "AbortError");
        },
      ]),
      tools: new ToolRegistry(),
      hooks: new RecordingHooks(rec, new Set(["turn_end"])),
    });
    const messages = user("hi");
    await turn(rec, agent, messages, { signal: ac.signal });
    return messages;
  },

  "cancel-after-stream": async (rec) => {
    const ac = new AbortController();
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        async function* () {
          yield { type: "text", delta: "late" };
          ac.abort();
          yield { type: "done", stopReason: "stop" };
        },
      ]),
      tools: new ToolRegistry(),
    });
    const messages = user("hi");
    await turn(rec, agent, messages, { signal: ac.signal });
    return messages;
  },

  "cancel-during-tool": async (rec) => {
    const ac = new AbortController();
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        calls(call("c1", "echo", { text: "a" }), call("c2", "echo", { text: "b" })),
        say("never"),
      ]),
      tools: new ToolRegistry().register(echoTool(rec, () => ac.abort())),
    });
    const messages = user("go");
    await turn(rec, agent, messages, { signal: ac.signal });
    return messages;
  },

  "leak-reask": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [new ToolCallLeakError("dsml", 42, DSML_REASK_NOTE), say("real answer")]),
      tools: new ToolRegistry().register(echoTool(rec)),
      maxIterations: 2,
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "leak-twice-fails": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        async function* () {
          yield { type: "text", delta: "<|DSML|" };
          throw new ToolCallLeakError("dsml", 42, DSML_REASK_NOTE);
        },
        new ToolCallLeakError("dsml", 42, DSML_REASK_NOTE),
      ]),
      tools: new ToolRegistry().register(echoTool(rec)),
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "truncation-reask": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        [
          { type: "text", delta: "part one" },
          { type: "done", stopReason: "length" },
        ],
        [{ type: "done", stopReason: "length" }],
      ]),
      tools: new ToolRegistry(),
    });
    const messages = user("write a lot");
    await turn(rec, agent, messages);
    return messages;
  },

  "truncation-empty-reask": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [[{ type: "done", stopReason: "length" }], say("short")]),
      tools: new ToolRegistry(),
    });
    const messages = user("write");
    await turn(rec, agent, messages);
    return messages;
  },

  "empty-nudge-then-empty-turn": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        [{ type: "done", stopReason: "stop" }],
        [{ type: "done", stopReason: "stop" }],
        [{ type: "done", stopReason: "stop" }],
      ]),
      tools: new ToolRegistry(),
      hooks: new RecordingHooks(rec, new Set(["turn_end"])),
    });
    const messages = user("hi");
    await turn(rec, agent, messages);
    return messages;
  },

  "stream-cut": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        [
          { type: "text", delta: "half" },
          { type: "done", stopReason: "other" },
        ],
      ]),
      tools: new ToolRegistry(),
    });
    const messages = user("hi");
    await turn(rec, agent, messages);
    return messages;
  },

  "cut-tool-call": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        [
          { type: "text", delta: "calling" },
          { type: "tool_call", toolCall: call("c1", "echo", { text: "x" }) },
          { type: "done", stopReason: "length" },
        ],
      ]),
      tools: new ToolRegistry().register(echoTool(rec)),
    });
    const messages = user("hi");
    await turn(rec, agent, messages);
    return messages;
  },

  "max-iterations-final": async (rec) => {
    const queue: string[] = [];
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        calls(call("c1", "echo", { text: "a" })),
        async function* () {
          queue.push("during the report");
          yield* say("final report");
        },
      ]),
      tools: new ToolRegistry().register(echoTool(rec, () => queue.push("during the tool"))),
      maxIterations: 1,
      hooks: new RecordingHooks(rec, new Set(["turn_end", "model_request"])),
    });
    const messages = user("go");
    await turn(rec, agent, messages, { drain: () => queue.splice(0) });
    return messages;
  },

  // The forced final report is projected with the capabilities read AT the
  // report (`this.capabilities()`), not the last round's snapshot. A skill
  // switched off during the last tool: the round's request still carries its
  // catalog entry; the report's system message no longer does.
  "final-report-fresh-capabilities": async (rec) => {
    const names = ["k8s", "damajs"];
    const prompt = composeSystemPrompt({
      identity: "ID",
      agentsMd: undefined,
      agentsEnabled: false,
      skills: names.map(
        (name): SkillInfo => ({
          name,
          description: `does ${name}`,
          location: `/s/${name}/SKILL.md`,
          dir: `/s/${name}`,
          scope: "user",
          files: [],
          filesTruncated: false,
          modelInvocable: true,
          userInvocable: true,
        }),
      ),
    }).systemPrompt;
    const skillListing: SkillListing = {
      skills: names.map((name) => ({
        name,
        description: `does ${name}`,
        scope: "user" as const,
        user: true,
        model: true,
        location: `/s/${name}/SKILL.md`,
      })),
      problems: [],
    };
    const agent: Agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "echo", { text: "a" })), say("report")]),
      tools: new ToolRegistry().register(
        echoTool(rec, () => agent.setCapabilities({ ...NO_CAPABILITIES, disabledSkills: ["k8s"] })),
      ),
      systemPrompt: prompt,
      skillListing,
      maxIterations: 1,
    });
    const messages: ChatMessage[] = [
      { role: "system", content: prompt },
      { role: "user", content: "go" },
    ];
    await turn(rec, agent, messages);
    return messages;
  },

  "max-iterations-final-fails": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "echo", { text: "a" })), new Error("final down")]),
      tools: new ToolRegistry().register(echoTool(rec)),
      maxIterations: 1,
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "max-token-budget": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "echo", { text: "a" })), say("report")]),
      tools: new ToolRegistry().register(echoTool(rec)),
      maxTokens: 20,
      hooks: new RecordingHooks(rec, new Set(["turn_end"])),
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "max-token-budget-prose": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("answer", { promptTokens: 50, completionTokens: 5 })]),
      tools: new ToolRegistry(),
      maxTokens: 20,
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "context-ladder-retry": async (rec) => {
    const agent = ladderAgent(rec, climbing(rec, [240_000, 246_000, 252_000, 255_200]));
    const messages = user("one");
    for (const text of ["one", "two", "three", "four", "five"]) {
      if (text !== "one") {
        messages.push({ role: "user", content: text });
      }
      await turn(rec, agent, messages);
    }
    return messages;
  },

  "context-ladder-fail": async (rec) => {
    const agent = ladderAgent(rec, climbing(rec, [255_200]), { autoCompact: false });
    const messages = user("one");
    await turn(rec, agent, messages);
    messages.push({ role: "user", content: "two" });
    await turn(rec, agent, messages);
    return messages;
  },

  "context-full-length": async (rec) => {
    const full: StreamEvent[] = [
      { type: "text", delta: "partial" },
      {
        type: "done",
        stopReason: "length",
        usage: { promptTokens: 113_900, completionTokens: 1_000 },
      },
    ];
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [full, full], { maxOutputTokens: 32_768 }),
      tools: new ToolRegistry(),
      contextBudget: { window: 115_000 },
    });
    const messages = user("resettati");
    await turn(rec, agent, messages);
    return messages;
  },

  "context-refused-by-server": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(
        rec,
        [
          new FakeRequestError(
            400,
            '{"error":{"code":400,"message":"the request exceeds the available context size","type":"exceed_context_size_error"}}',
          ),
        ],
        { maxOutputTokens: 32_768 },
      ),
      tools: new ToolRegistry(),
      contextBudget: { window: 115_000 },
    });
    const messages = user("big");
    await turn(rec, agent, messages);
    return messages;
  },

  "context-reset": async (rec) => {
    const other: Tool<Record<string, never>> = {
      name: "other",
      description: "another tool",
      inputSchema: z.object({}),
      permission: "none",
      async execute() {
        return { content: "ok" };
      },
    };
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        calls(call("c1", "other")),
        calls(call("c2", CONTEXT_RESET_TOOL_NAME, { prompt: "goal: X" })),
        say("on"),
      ]),
      tools: new ToolRegistry().register(other).register(createContextResetTool()),
      systemPrompt: "OLD SYSTEM",
      requestPermission: asker(rec, true),
      contextReset: {
        maxPerMessage: -1,
        refresh: async () => ({ systemPrompt: "FRESH SYSTEM", skills: {} }),
      },
      maxIterations: 2,
      hooks: new RecordingHooks(rec, new Set(["model_request"])),
    });
    const messages: ChatMessage[] = [
      { role: "system", content: "OLD SYSTEM" },
      { role: "user", content: "hello" },
    ];
    await turn(rec, agent, messages);
    return messages;
  },

  "steering-mid-and-late": async (rec) => {
    const queue: (string | SteerItem)[] = [];
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        calls(call("c1", "echo", { text: "a" })),
        async function* () {
          yield { type: "text", delta: "almost" };
          queue.push("a late steer");
          yield { type: "done", stopReason: "stop" };
        },
        say("answered the late steer"),
      ]),
      tools: new ToolRegistry().register(echoTool(rec, () => queue.push("a mid steer"))),
      agentJobs: new RecordingJobs(rec),
    });
    const messages = user("go");
    await turn(rec, agent, messages, { drain: () => queue.splice(0) });
    return messages;
  },

  "child-note-mid-turn": async (rec) => {
    const jobs = new RecordingJobs(rec);
    const gate = Promise.withResolvers<{ report: string; toolUses: number; stopReason: string }>();
    const started = jobs.start(
      { callId: "k1", agentType: "general", description: "map repo" },
      () => gate.promise,
    );
    const agentId = started.ok ? started.agentId : "none";
    const notifyTool: Tool<{ text: string }> = {
      name: "notify_now",
      description: "fires a child notify from inside a call",
      inputSchema: z.object({ text: z.string() }),
      permission: "none",
      async execute(input) {
        jobs.notify(agentId, input.text);
        return { content: "ok" };
      },
    };
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "notify_now", { text: "found X" })), say("seen")]),
      tools: new ToolRegistry().register(notifyTool),
      agentJobs: jobs,
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    gate.resolve({ report: "R", toolUses: 0, stopReason: "end_turn" });
    return messages;
  },

  "turn-end-hook-continue": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("first"), say("second")]),
      tools: new ToolRegistry(),
      hooks: new RecordingHooks(rec, new Set(["turn_end"]), {
        turnEnd: [{ continue: true, reason: "keep going" }],
      }),
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "turn-start-hook-note": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("noted")]),
      tools: new ToolRegistry(),
      hooks: new RecordingHooks(rec, new Set(["turn_start"]), {
        turnStart: { notes: ["[hook turn_start] remember X"], stop: false, reason: "" },
      }),
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "turn-start-hook-stop": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("never")]),
      tools: new ToolRegistry(),
      hooks: new RecordingHooks(rec, new Set(["turn_start"]), {
        turnStart: { notes: [], stop: true, reason: "blocked" },
      }),
    });
    const messages = user("go");
    await turn(rec, agent, messages, { drain: () => ["queued while the hook ran"] });
    return messages;
  },

  "resume-suspended-call": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("resumed and done")]),
      tools: new ToolRegistry().register(echoTool(rec)),
      requestPermission: asker(rec, true),
    });
    const messages: ChatMessage[] = [
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: "",
        toolCalls: [call("c1", "echo", { text: "one" }), call("c2", "echo", { text: "two" })],
      },
      { role: "tool", content: "echo: one", toolCallId: "c1" },
    ];
    await turn(rec, agent, messages, { opts: { resumeFrom: "c2", userMessage: false } });
    return messages;
  },

  "provider-error-after-text": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        async function* () {
          yield { type: "text", delta: "I was saying" };
          throw new Error("connection lost");
        },
      ]),
      tools: new ToolRegistry(),
    });
    const messages = user("hi");
    await turn(rec, agent, messages);
    return messages;
  },

  "voice-reasoning-off": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "echo", { text: "a" })), say("spoken answer")]),
      tools: new ToolRegistry().register(echoTool(rec)),
    });
    const messages = user("talk");
    await turn(rec, agent, messages, { opts: { voice: { reasoning: "off" } } });
    return messages;
  },

  "privacy-notice": async (rec) => {
    const sensor: Tool = {
      name: "sensor",
      description: "reads health data",
      inputSchema: z.object({}),
      permission: "none",
      offerNotice: () => "sensor data goes to the provider",
      async execute() {
        return { content: "72 bpm" };
      },
    };
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "sensor")), say("72")]),
      tools: new ToolRegistry().register(sensor),
    });
    const messages = user("pulse?");
    await turn(rec, agent, messages);
    return messages;
  },

  "server-window-smaller": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("ok")], {
        maxOutputTokens: 32_768,
        serverContextWindow: async () => 32_000,
      }),
      tools: new ToolRegistry(),
      contextBudget: { window: 115_000 },
      contextAwareness: { window: 115_000, stepPercent: 1 },
    });
    const messages = user("word ".repeat(2_000));
    await turn(rec, agent, messages);
    return messages;
  },

  // ── paths the second S2a review found unpinned (recorded on the OLD loop) ──

  "cancel-in-server-window": async (rec) => {
    const ac = new AbortController();
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [say("never")], {
        maxOutputTokens: 32_768,
        serverContextWindow: async () => {
          ac.abort();
          return 32_000;
        },
      }),
      tools: new ToolRegistry(),
      contextBudget: { window: 115_000 },
      hooks: new RecordingHooks(rec, new Set(["turn_end"])),
    });
    const messages = user("hi");
    await turn(rec, agent, messages, { signal: ac.signal });
    return messages;
  },

  "cancel-in-preflight-count": async (rec) => {
    const ac = new AbortController();
    let armed = false;
    const agent = ladderAgent(
      rec,
      climbing(rec, [255_200], {
        countTokens: async () => {
          if (armed) {
            ac.abort();
          }
          return 300_000;
        },
      }),
      // No compaction: without the loop's own abort check the ladder would FAIL
      // the turn (ContextFullError) instead of ending it cancelled.
      { autoCompact: false },
    );
    const messages = user("one");
    await turn(rec, agent, messages);
    messages.push({ role: "user", content: "two" });
    armed = true;
    await turn(rec, agent, messages, { signal: ac.signal });
    return messages;
  },

  "cancel-in-final-catch": async (rec) => {
    const ac = new AbortController();
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        calls(call("c1", "echo", { text: "a" })),
        async function* () {
          yield { type: "text", delta: "rep" };
          ac.abort();
          throw new DOMException("aborted", "AbortError");
        },
      ]),
      tools: new ToolRegistry().register(echoTool(rec)),
      maxIterations: 1,
      hooks: new RecordingHooks(rec, new Set(["turn_end"])),
    });
    const messages = user("go");
    await turn(rec, agent, messages, { signal: ac.signal });
    return messages;
  },

  "refused-retry-keeps-the-step": async (rec) => {
    const agent = ladderAgent(
      rec,
      climbing(rec, [200_000], {}, (n) => (n === 1 ? refused() : undefined)),
      { maxIterations: 1 },
    );
    const messages = user("one");
    await turn(rec, agent, messages);
    messages.push({ role: "user", content: "two" });
    await turn(rec, agent, messages);
    return messages;
  },

  "length-retry-keeps-the-step": async (rec) => {
    const agent = ladderAgent(
      rec,
      climbing(rec, [200_000], {}, (n) =>
        n === 1
          ? [
              { type: "text", delta: "partial" },
              {
                type: "done",
                stopReason: "length",
                usage: { promptTokens: 261_000, completionTokens: 1_000 },
              },
            ]
          : undefined,
      ),
      { maxIterations: 1 },
    );
    const messages = user("one");
    await turn(rec, agent, messages);
    messages.push({ role: "user", content: "two" });
    await turn(rec, agent, messages);
    return messages;
  },

  "empty-rounds-reset-by-progress": async (rec) => {
    const empty: StreamEvent[] = [{ type: "done", stopReason: "stop" }];
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [empty, calls(call("c1", "echo", { text: "a" })), empty, empty, empty]),
      tools: new ToolRegistry().register(echoTool(rec)),
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "voice-steer-before-report": async (rec) => {
    const queue: string[] = [];
    let pending = false;
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "echo", { text: "a" })), say("spoken report")]),
      tools: new ToolRegistry().register(
        echoTool(rec, () => {
          queue.push("a spoken steer");
          pending = true;
        }),
      ),
      maxIterations: 1,
    });
    const messages = user("go");
    await turn(rec, agent, messages, {
      drain: () => queue.splice(0),
      opts: {
        voiceMark: () => {
          if (!pending) {
            return undefined;
          }
          pending = false;
          return { reasoning: "off", restarted: true };
        },
      },
    });
    return messages;
  },

  "steer-before-note-at-round-top": async (rec) => {
    const jobs = new RecordingJobs(rec);
    const gate = Promise.withResolvers<{ report: string; toolUses: number; stopReason: string }>();
    const started = jobs.start(
      { callId: "k1", agentType: "general", description: "map repo" },
      () => gate.promise,
    );
    const agentId = started.ok ? started.agentId : "none";
    const queue: string[] = [];
    const both: Tool<{ text: string }> = {
      name: "both_now",
      description: "a child note and a user steer from inside a call",
      inputSchema: z.object({ text: z.string() }),
      permission: "none",
      async execute(input) {
        jobs.notify(agentId, input.text);
        queue.push("a steer too");
        return { content: "ok" };
      },
    };
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [calls(call("c1", "both_now", { text: "found X" })), say("seen both")]),
      tools: new ToolRegistry().register(both),
      agentJobs: jobs,
    });
    const messages = user("go");
    await turn(rec, agent, messages, { drain: () => queue.splice(0) });
    gate.resolve({ report: "R", toolUses: 0, stopReason: "end_turn" });
    return messages;
  },

  "leak-twice-second-text-dropped": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(rec, [
        new ToolCallLeakError("dsml", 42, DSML_REASK_NOTE),
        async function* () {
          yield { type: "text", delta: "<tool_call>again" };
          throw new ToolCallLeakError("xml", 16, "call it for real");
        },
      ]),
      tools: new ToolRegistry().register(echoTool(rec)),
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "final-plan-full-not-sent": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(
        rec,
        [
          [
            { type: "tool_call", toolCall: call("c1", "echo", { text: "a" }) },
            {
              type: "done",
              stopReason: "tool_calls",
              usage: { promptTokens: 113_000, completionTokens: 10 },
            },
          ],
          say("never"),
        ],
        { maxOutputTokens: 32_768 },
      ),
      tools: new ToolRegistry().register(echoTool(rec)),
      contextBudget: { window: 115_000 },
      maxIterations: 1,
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "final-plan-counts-the-nudge": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(
        rec,
        [
          [
            { type: "tool_call", toolCall: call("c1", "echo", { text: "a" }) },
            {
              type: "done",
              stopReason: "tool_calls",
              usage: { promptTokens: 100_000, completionTokens: 10 },
            },
          ],
          say("report"),
        ],
        { maxOutputTokens: 32_768 },
      ),
      tools: new ToolRegistry().register(echoTool(rec)),
      contextBudget: { window: 115_000 },
      maxIterations: 1,
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    return messages;
  },

  "ladder-retry-context-line": async (rec) => {
    const agent = ladderAgent(rec, climbing(rec, [240_000, 255_200]), {
      contextAwareness: { window: WINDOW, stepPercent: 1 },
    });
    const messages = user("one");
    await turn(rec, agent, messages);
    for (const text of ["two", "three"]) {
      messages.push({ role: "user", content: text });
      await turn(rec, agent, messages);
    }
    return messages;
  },

  "final-report-anchors-nothing": async (rec) => {
    const agent = new Agent({
      ...base(rec),
      model: model(
        rec,
        [
          [
            { type: "tool_call", toolCall: call("c1", "echo", { text: "a" }) },
            {
              type: "done",
              stopReason: "tool_calls",
              usage: { promptTokens: 20_000, completionTokens: 10 },
            },
          ],
          say("report", { promptTokens: 90_000, completionTokens: 10 }),
          say("next turn"),
        ],
        { maxOutputTokens: 32_768 },
      ),
      tools: new ToolRegistry().register(echoTool(rec)),
      contextBudget: { window: 115_000 },
      contextAwareness: { window: 115_000, stepPercent: 1 },
      maxIterations: 1,
    });
    const messages = user("go");
    await turn(rec, agent, messages);
    messages.push({ role: "user", content: "and now?" });
    await turn(rec, agent, messages);
    return messages;
  },
};

describe("loop golden traces (S2a: byte-identical through the kernel move)", () => {
  for (const [name, scenario] of Object.entries(scenarios)) {
    test(name, async () => {
      const rec = new Recorder();
      const messages = await scenario(rec);
      const actual = { timeline: rec.timeline, messages: snap(messages) };
      const path = join(FIXTURES, `${name}.json`);
      if (WRITE || !existsSync(path)) {
        if (!WRITE) {
          throw new Error(`missing golden ${path} (record with LOOP_GOLDEN_WRITE=1)`);
        }
        mkdirSync(FIXTURES, { recursive: true });
        writeFileSync(path, `${JSON.stringify(actual, null, 2)}\n`);
      }
      const expected = JSON.stringify(JSON.parse(readFileSync(path, "utf8")));
      expect(JSON.stringify(actual)).toBe(expected);
    });
  }
});

/** A golden that a deliberately different trace does NOT match (the comparison is not vacuous). */
test("a perturbed trace does not match its golden", async () => {
  const rec = new Recorder();
  const messages = await scenarios["one-tool-round"]?.(rec);
  const timeline = [...rec.timeline];
  const commit = timeline.findIndex(
    (e) => Array.isArray(e) && (e[1] as { type?: string })?.type === "history_commit",
  );
  const start = timeline.findIndex(
    (e) => Array.isArray(e) && (e[1] as { type?: string })?.type === "tool_start",
  );
  expect(commit).toBeGreaterThan(-1);
  expect(start).toBeGreaterThan(-1);
  [timeline[commit], timeline[start]] = [timeline[start], timeline[commit]];
  const expected = JSON.stringify(
    JSON.parse(readFileSync(join(FIXTURES, "one-tool-round.json"), "utf8")),
  );
  expect(JSON.stringify({ timeline, messages: snap(messages) })).not.toBe(expected);
});
