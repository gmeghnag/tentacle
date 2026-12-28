/**
 * Golden recordings of tentacle's compaction requests (docs/feat/tentacle-devkit.md
 * S3c, revision 1 R4). Recorded on the UNCHANGED compaction, before its core
 * moves into the kernel: every summariser request IN ORDER (`messages`,
 * `maxTokens`, `tools`; `signal` marked) and what the compaction returns. The
 * move must keep every fixture byte-identical (compared as canonical JSON).
 *
 * Scenarios: a bounded multi-chunk run that splits once after a `length` stop
 * at a full window; the unbounded single call (no window) with a carried
 * skill (`renderMessage`'s `kept` line); and `Agent.prepareCompaction` on both
 * paths. Re-record (only on purpose, never to make a refactor pass):
 * `COMPACT_GOLDEN_WRITE=1 bun test packages/agent/test/compact-golden.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ChatMessage,
  ChatRequest,
  ExecutionEnvironment,
  ModelProvider,
  StreamEvent,
} from "@tentacle/core";
import {
  SKILL_TOOL_NAME,
  ToolRegistry,
  createSkillActivator,
  createSkillTool,
} from "@tentacle/tools";
import { Agent } from "../src/agent.ts";
import { summarizeRolling } from "../src/compact.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "compact-golden");
const WRITE = process.env.COMPACT_GOLDEN_WRITE === "1";

/** JSON with `undefined` kept as a marker and the signal named, not serialised. */
function snap(value: unknown): unknown {
  const text = JSON.stringify(value, (key, v: unknown) => {
    if (key === "signal") {
      return "$signal";
    }
    if (v === undefined) {
      return "$undefined";
    }
    return v;
  });
  return JSON.parse(text);
}

function golden(name: string, actual: unknown): void {
  const path = join(FIXTURES, `${name}.json`);
  const value = snap(actual);
  if (WRITE || !existsSync(path)) {
    if (!WRITE) {
      throw new Error(`missing golden ${path} (record with COMPACT_GOLDEN_WRITE=1)`);
    }
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  }
  const expected = JSON.stringify(JSON.parse(readFileSync(path, "utf8")));
  expect(JSON.stringify(value)).toBe(expected);
}

/** Records every request; `answer(call)` scripts the stream. */
class RecordingProvider implements ModelProvider {
  readonly id = "recording";
  readonly requests: ChatRequest[] = [];
  constructor(
    readonly maxOutputTokens: number | undefined,
    private readonly answer: (call: number, request: ChatRequest) => readonly StreamEvent[],
  ) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    for (const event of this.answer(this.requests.length, request)) {
      yield event;
    }
  }
}

const brief = (call: number): StreamEvent[] => [
  { type: "text", delta: `BRIEF ${call}` },
  { type: "done", stopReason: "stop", usage: { promptTokens: 100 * call, completionTokens: 7 } },
];

const WINDOW = 32_768;

/** About `target` tokens (4 chars/token) of user/assistant pairs after a system message. */
function longHistory(target: number): ChatMessage[] {
  const history: ChatMessage[] = [{ role: "system", content: "SYS" }];
  let chars = 0;
  for (let i = 0; chars / 4 < target; i++) {
    const user = `q${i} ${"u".repeat(3000)}`;
    const assistant = `a${i} ${"a".repeat(9000)}`;
    history.push({ role: "user", content: user }, { role: "assistant", content: assistant });
    chars += user.length + assistant.length;
  }
  return history;
}

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

function skillAgent(model: ModelProvider, window: number | undefined) {
  const entries = [
    {
      name: "deploy-app",
      location: "/s/deploy-app/SKILL.md",
      dir: "/s/deploy-app",
      files: [],
      filesTruncated: false,
    },
  ];
  const reader = async () => ({ body: "STEP", bodyLine: 5 });
  const tool = createSkillTool(entries, reader);
  if (!tool) {
    throw new Error("expected a skill tool");
  }
  return new Agent({
    model,
    tools: new ToolRegistry().register(tool),
    env: noopEnv,
    systemPrompt: "SYS",
    ...(window !== undefined ? { contextBudget: { window } } : {}),
    skills: createSkillActivator(
      entries.map((e) => ({ ...e, userInvocable: true })),
      reader,
    ),
  });
}

/** A skill activated in the HEAD, then a long exchange, then a short turn. */
function skillHistory(): ChatMessage[] {
  return [
    { role: "system", content: "SYS" },
    { role: "user", content: "deploy it" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "c1", name: SKILL_TOOL_NAME, arguments: JSON.stringify({ name: "deploy-app" }) },
      ],
    },
    { role: "tool", content: '<skill_content name="deploy-app">\nSTEP', toolCallId: "c1" },
    { role: "assistant", content: "deploying", attachments: [] },
    ...longHistory(6_000).slice(1),
    { role: "user", content: "and now?" },
    { role: "assistant", content: "done" },
  ];
}

describe("compaction golden (S3c-1 byte-identity gate)", () => {
  test("bounded, multi-chunk, one split after a `length` stop at a full window", async () => {
    const model = new RecordingProvider(WINDOW, (call) => {
      if (call === 1) {
        // A reply cut at a FULL window: the chunk is halved and re-sent.
        return [
          { type: "text", delta: "partial" },
          {
            type: "done",
            stopReason: "length",
            usage: { promptTokens: WINDOW - 10, completionTokens: 1 },
          },
        ];
      }
      return brief(call);
    });
    const run = await summarizeRolling(model, longHistory(WINDOW * 1.6), undefined, [], {
      window: WINDOW,
      maxOutputTokens: WINDOW,
    });
    expect(run.calls).toBeGreaterThan(model.requests.length - 1);
    expect(model.requests.length).toBeGreaterThanOrEqual(4);
    golden("bounded-split", { requests: model.requests, run });
  });

  test("unbounded single call with a carried skill (the `kept` line)", async () => {
    const model = new RecordingProvider(undefined, brief);
    const history = skillHistory();
    const run = await summarizeRolling(model, history, undefined, [
      {
        name: "deploy-app",
        call: { id: "c1", name: SKILL_TOOL_NAME, arguments: '{"name":"deploy-app"}' },
        content: '<skill_content name="deploy-app">\nSTEP',
        source: "fresh",
        resultIndex: 3,
      },
    ]);
    expect(model.requests).toHaveLength(1);
    golden("unbounded-kept", { requests: model.requests, run });
  });

  test("prepareCompaction with no window: unbounded, the head's skill carried", async () => {
    const model = new RecordingProvider(32_768, brief);
    const plan = await skillAgent(model, undefined).prepareCompaction("s", skillHistory());
    golden("prepare-unbounded", { requests: model.requests, plan });
  });

  test("prepareCompaction with a window: the verbatim tail, bounded chunks", async () => {
    const model = new RecordingProvider(8_192, brief);
    const plan = await skillAgent(model, 16_384).prepareCompaction("s", skillHistory());
    expect(plan.tailStart).toBeLessThan(skillHistory().length);
    golden("prepare-bounded", { requests: model.requests, plan });
  });
});
