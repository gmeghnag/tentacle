/**
 * Bounded compaction (docs/feat/context-bounded-compaction.md): the tail kept
 * verbatim, the chunk plan, the rolling summary that always fits, and the
 * session install that stamps the summary only.
 */
import { describe, expect, test } from "bun:test";
import {
  COMPACTION_SUMMARY_HEAD,
  type ChatMessage,
  type ChatRequest,
  type ExecutionEnvironment,
  HeuristicTokenCounter,
  type ModelProvider,
  type StreamEvent,
  compactionOf,
} from "@tentacle/core";
import {
  SKILL_TOOL_NAME,
  ToolRegistry,
  activeSkillNames,
  createSkillActivator,
  createSkillTool,
} from "@tentacle/tools";
import { Agent } from "../src/agent.ts";
import {
  CompactError,
  compactedHistory,
  planSummaryChunks,
  recentTailStart,
  summarizeConversation,
  summarizeRolling,
} from "../src/compact.ts";
import { Session } from "../src/session.ts";

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

/** A provider whose window is measured the way the request will be sent (4 chars/token). */
class WindowProvider implements ModelProvider {
  readonly id = "windowed";
  readonly requests: ChatRequest[] = [];
  readonly prompts: number[] = [];
  overflows = 0;
  constructor(
    private readonly window: number,
    readonly maxOutputTokens: number,
    private readonly reply: (call: number) => string | Error = () => "BRIEF",
  ) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const prompt = Math.ceil(request.messages.reduce((n, m) => n + m.content.length, 0) / 4);
    this.requests.push(request);
    this.prompts.push(prompt);
    if (prompt > this.window) {
      throw refusal();
    }
    const cap = request.maxTokens ?? this.maxOutputTokens;
    if (prompt + cap > this.window) {
      this.overflows++;
    }
    const answer = this.reply(this.requests.length);
    if (answer instanceof Error) {
      throw answer;
    }
    yield { type: "text", delta: answer };
    yield {
      type: "done",
      stopReason: "stop",
      usage: { promptTokens: prompt, completionTokens: 10 },
    };
  }
}

/** A llama.cpp-worded 400 (isContextRefusal's shape). */
/** A stream whose first read rejects, for a provider that always refuses. */
function failedStream(): AsyncIterable<StreamEvent> {
  return {
    [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(refusal()) }),
  };
}

function refusal(): Error {
  return Object.assign(new Error("400"), {
    name: "ModelRequestError",
    status: 400,
    body: '{"error":{"message":"the request exceeds the available context size"}}',
  });
}

/** A `length` stop cut at the output limit, with the usage a server reports. */
class CutProvider implements ModelProvider {
  readonly id = "cut";
  readonly maxOutputTokens = 32_768;
  readonly requests: ChatRequest[] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    yield { type: "text", delta: "Goals: fix the" };
    yield { type: "done", stopReason: "length", usage: { promptTokens: 10, completionTokens: 5 } };
  }
}

/** A `length` stop with NO usage, on a model that declares no output cap. */
class NoUsageCutProvider implements ModelProvider {
  readonly id = "no-usage-cut";
  readonly requests: ChatRequest[] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    yield { type: "text", delta: "Goals: fix the" };
    yield { type: "done", stopReason: "length" };
  }
}

/** `target` estimated tokens of user/assistant pairs (4 chars/token, as the fake reads). */
function historyOfTokens(target: number): ChatMessage[] {
  const tokens = (history: readonly ChatMessage[]): number =>
    Math.ceil(history.reduce((n, m) => n + m.content.length, 0) / 4);
  const history: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; history.length < 4_000 && tokens(history) < target; i++) {
    history.push({ role: "user", content: `q${i} ${"u".repeat(4000)}` });
    history.push({ role: "assistant", content: `a${i} ${"a".repeat(16_000)}` });
  }
  return history;
}

const WINDOW = 32_768;

describe("summarizeConversation, bounded", () => {
  test("★ no request overflows a window it cannot fit: ~1.0x and ~1.15x window", async () => {
    for (const target of [WINDOW, Math.round(WINDOW * 1.15)]) {
      const model = new WindowProvider(WINDOW, WINDOW);
      const history = historyOfTokens(target);
      const summary = await summarizeConversation(model, history, undefined, [], {
        window: WINDOW,
        maxOutputTokens: WINDOW,
      });
      // The exact property that kills the bug: every request it sends fits.
      expect(model.overflows).toBe(0);
      expect(model.prompts.length).toBeGreaterThanOrEqual(2);
      expect(summary).not.toBe("");
    }
  });

  test("rolling: a later call carries the previous briefing; the last text wins", async () => {
    const model = new WindowProvider(WINDOW, WINDOW, (call) => `B${call}`);
    const history = historyOfTokens(WINDOW * 1.2);
    const summary = await summarizeConversation(model, history, undefined, [], {
      window: WINDOW,
      maxOutputTokens: WINDOW,
    });
    const second = model.requests[1]?.messages[1]?.content ?? "";
    expect(second).toStartWith(
      "Here is the briefing so far:\n\n<briefing>\nB1\n</briefing>\n\nUpdate it with the next part",
    );
    expect(model.requests[0]?.messages[1]?.content).toStartWith(
      "Summarise the following conversation (the first part; more follows) as a briefing to continue from:",
    );
    expect(summary).toBe(`B${model.requests.length}`);
  });

  test("single chunk: today's exact request, plus the output cap when bounded", async () => {
    const history: ChatMessage[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
    ];
    const exact =
      "Summarise the following conversation as a briefing to continue from:\n\n<transcript>\nUSER: a\n\nASSISTANT: b\n</transcript>";

    const plain = new WindowProvider(WINDOW, WINDOW);
    await summarizeConversation(plain, history);
    expect(plain.requests[0]?.messages[1]?.content).toBe(exact);
    expect(plain.requests[0]?.maxTokens).toBeUndefined();

    const bounded = new WindowProvider(WINDOW, WINDOW);
    await summarizeConversation(bounded, history, undefined, [], {
      window: WINDOW,
      maxOutputTokens: WINDOW,
    });
    expect(bounded.requests[0]?.messages[1]?.content).toBe(exact);
    // min(configured, max(floor, window / 8)) = 4,096.
    expect(bounded.requests[0]?.maxTokens).toBe(4_096);
  });

  test("an oversized message is split into [part i of n] pieces that each fit", () => {
    const counter = new HeuristicTokenCounter({ charsPerToken: 3 });
    const line = `${"x".repeat(9_000)}end`;
    const chunks = planSummaryChunks([line], 500, counter);
    const pieces = chunks.flat();
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces[0]).toStartWith("[part 1 of ");
    for (const piece of pieces) {
      expect(counter.countText(piece) + 1).toBeLessThanOrEqual(500);
    }
    const bodies = pieces.map((piece) => piece.replace(/^\[part \d+ of \d+\]\n/, ""));
    expect(bodies.join("")).toBe(line);
  });

  test("an oversized message is summarised across fitting requests", async () => {
    const model = new WindowProvider(16_384, 32_768);
    const history: ChatMessage[] = [{ role: "user", content: `q ${"u".repeat(60_000)}` }];
    const summary = await summarizeConversation(model, history, undefined, [], {
      window: 16_384,
      maxOutputTokens: 32_768,
    });
    expect(model.prompts.length).toBeGreaterThanOrEqual(2);
    expect(model.overflows).toBe(0);
    expect(summary).toBe("BRIEF");
  });

  test("reactive halving: a refused chunk is cut in two and succeeds", async () => {
    let first = true;
    const model: ModelProvider & { requests: ChatRequest[] } = {
      id: "refuse-once",
      maxOutputTokens: 32_768,
      requests: [],
      async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
        model.requests.push(request);
        if (first) {
          first = false;
          throw refusal();
        }
        yield { type: "text", delta: `B${model.requests.length}` };
        yield { type: "done", stopReason: "stop" };
      },
    };
    const history: ChatMessage[] = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
      { role: "assistant", content: "four" },
    ];
    const summary = await summarizeConversation(model, history, undefined, [], {
      window: WINDOW,
      maxOutputTokens: WINDOW,
    });
    expect(model.requests).toHaveLength(3); // refused + the two halves
    expect(summary).toBe("B3");
  });

  test("a chunk that always refuses fails after 3 halvings (4 requests)", async () => {
    const model: ModelProvider & { requests: ChatRequest[] } = {
      id: "always-refuse",
      maxOutputTokens: 32_768,
      requests: [],
      async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
        model.requests.push(request);
        yield* failedStream();
      },
    };
    const history: ChatMessage[] = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
      { role: "assistant", content: "four" },
    ];
    const attempt = summarizeConversation(model, history, undefined, [], {
      window: WINDOW,
      maxOutputTokens: WINDOW,
    });
    await expect(attempt).rejects.toBeInstanceOf(CompactError);
    await expect(attempt).rejects.toThrow(
      "does not fit the model's context window even when split",
    );
    expect(model.requests).toHaveLength(4);
  });

  test("a length stop with usage under the window is today's cut, no retry", async () => {
    const model = new CutProvider();
    await expect(
      summarizeConversation(model, [{ role: "user", content: "hi" }], undefined, [], {
        window: WINDOW,
        maxOutputTokens: WINDOW,
      }),
    ).rejects.toThrow("cut off (the output limit)");
    expect(model.requests).toHaveLength(1);
  });

  test("a length stop with no usage on a model without a declared cap is the cut, not a too-big part", async () => {
    // Mutation: hand `classifyStop` the model's configured cap (`undefined`
    // here) instead of the request's own cap (`plan.reserve`) → 4 requests and
    // "does not fit … even when split".
    const model = new NoUsageCutProvider();
    const attempt = summarizeConversation(model, historyOfTokens(27_000), undefined, [], {
      window: 131_072,
    });
    await expect(attempt).rejects.toThrow("model's summary was cut off (the output limit)");
    expect(model.requests).toHaveLength(1);
  });

  test("an empty intermediate summary stops compaction (no later call)", async () => {
    const model = new WindowProvider(WINDOW, WINDOW, () => "");
    const history = historyOfTokens(WINDOW * 1.2);
    await expect(
      summarizeConversation(model, history, undefined, [], {
        window: WINDOW,
        maxOutputTokens: WINDOW,
      }),
    ).rejects.toThrow("empty summary");
    expect(model.requests).toHaveLength(1);
  });

  test("a window too small to compact fails before any call", async () => {
    const model = new WindowProvider(WINDOW, WINDOW);
    await expect(
      summarizeConversation(model, [{ role: "user", content: "hi" }], undefined, [], {
        window: 4_096,
        maxOutputTokens: 32_768,
      }),
    ).rejects.toThrow("too small to compact");
    expect(model.requests).toHaveLength(0);
  });
});

describe("recentTailStart", () => {
  const counter = new HeuristicTokenCounter();
  // 100 tokens of window -> an 800-char tail budget (a message's 4-token overhead aside).
  const bounds = { window: 800, counter };

  test("the longest suffix within the budget", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "u".repeat(40) },
      { role: "assistant", content: "a".repeat(200) },
      { role: "user", content: "b".repeat(200) },
    ];
    expect(recentTailStart(messages, bounds)).toBe(3);
  });

  test("never starts on a tool message", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "u".repeat(4_000) },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "shell", arguments: "{}" }] },
      { role: "tool", content: "out", toolCallId: "c1" },
    ];
    expect(recentTailStart(messages, bounds)).toBe(2);
  });

  test("a call/result pair interleaved with a user steer is never split", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "u".repeat(4_000) },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "shell", arguments: "{}" }] },
      { role: "user", content: "steer" },
      { role: "tool", content: "out", toolCallId: "c1" },
    ];
    // Starting at the steer (3) would leave the tool's call behind: start at the call.
    expect(recentTailStart(messages, bounds)).toBe(2);
  });

  test("a pair whose call no longer fits is never split: no tail rather than a dangling result", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "u".repeat(4_000) },
      {
        role: "assistant",
        content: "a".repeat(4_000),
        toolCalls: [{ id: "c1", name: "shell", arguments: "{}" }],
      },
      { role: "user", content: "steer" },
      { role: "tool", content: "out", toolCallId: "c1" },
    ];
    // The steer (3) is a boundary only if the tool's call (2) comes with it, and
    // that call no longer fits the budget → no tail at all.
    expect(recentTailStart(messages, bounds)).toBe(messages.length);
  });

  test("starts after the last compaction summary", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "old" },
      { role: "assistant", content: "old answer" },
      { role: "user", content: `${COMPACTION_SUMMARY_HEAD}\n\nbrief` },
      { role: "user", content: "new question" },
      { role: "assistant", content: "new answer" },
    ];
    // Start after the last summary (index 3); without rule (c) it would be 2.
    expect(recentTailStart(messages, bounds)).toBe(4);
  });

  test("the head is never empty", () => {
    expect(
      recentTailStart(
        [
          { role: "system", content: "sys" },
          { role: "user", content: "only" },
        ],
        bounds,
      ),
    ).toBe(2);
  });

  test("no valid start -> an empty tail", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "u".repeat(4_000) },
      { role: "assistant", content: "a".repeat(4_000) },
    ];
    expect(recentTailStart(messages, bounds)).toBe(3);
    expect(recentTailStart([{ role: "user", content: "only" }], bounds)).toBe(1);
  });
});

describe("compactedHistory with a tail", () => {
  test("keeps the tail verbatim, dropping only its stale contextUsage stamps", () => {
    const tailUsage = { used: 97, window: 100 } as const;
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "old" },
      { role: "user", content: "recent", contextUsage: tailUsage },
      { role: "assistant", content: "answer" },
    ];
    const next = compactedHistory(messages, "gist", undefined, "", 2);
    expect(next).toHaveLength(4);
    expect(next[1]?.content).toBe(`${COMPACTION_SUMMARY_HEAD}\n\ngist`);
    expect(next[2]).toEqual({ role: "user", content: "recent" });
    expect(next[3]).toEqual({ role: "assistant", content: "answer" });
  });
});

// --- Session.compact with a tail ---------------------------------------------

const say = (text: string): StreamEvent[] => [{ type: "text", delta: text }, { type: "done" }];
const skillCall = (id: string): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name: SKILL_TOOL_NAME, arguments: JSON.stringify({ name: "deploy-app" }) },
});

class ScriptedProvider implements ModelProvider {
  readonly id = "scripted";
  readonly maxOutputTokens = 32_768;
  readonly requests: ChatRequest[] = [];
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    for (const event of this.script[this.requests.length - 1] ?? [{ type: "done" }]) {
      yield event;
    }
  }
}

function skillAgent(script: readonly (readonly StreamEvent[])[], body = "STEP") {
  const entries = [
    {
      name: "deploy-app",
      location: "/s/deploy-app/SKILL.md",
      dir: "/s/deploy-app",
      files: [],
      filesTruncated: false,
    },
  ];
  const reader = async () => ({ body, bodyLine: 5 });
  const tool = createSkillTool(entries, reader);
  if (!tool) {
    throw new Error("expected a skill tool");
  }
  const model = new ScriptedProvider(script);
  const agent = new Agent({
    model,
    tools: new ToolRegistry().register(tool),
    env: noopEnv,
    systemPrompt: "SYS",
    contextBudget: { window: WINDOW },
    skills: createSkillActivator(
      entries.map((e) => ({ ...e, userInvocable: true })),
      reader,
    ),
  });
  return { agent, model };
}

/** A history whose tail starts at index 2: an older exchange, then a skill round + a turn. */
function tailedHistory(): ChatMessage[] {
  return [
    { role: "system", content: "SYS" },
    { role: "user", content: "older question" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "c1", name: SKILL_TOOL_NAME, arguments: JSON.stringify({ name: "deploy-app" }) },
      ],
    },
    { role: "tool", content: '<skill_content name="deploy-app">\nSTEP', toolCallId: "c1" },
    { role: "user", content: "now deploy", contextUsage: { used: 97, window: 100 } },
    { role: "assistant", content: "deployed" },
  ];
}

describe("Session.compact keeps a verbatim tail", () => {
  test("history = system + summary + skills + tail; only the summary is a compaction", async () => {
    const { agent } = skillAgent([say("BRIEF")]);
    const history = tailedHistory();
    const session = new Session(agent, "tail", { messages: history });

    const result = await session.compact();

    expect(result.summary).toBe("BRIEF");
    expect(session.messages).toHaveLength(6); // system, summary, then the 4 tail messages
    expect(session.messages[0]).toEqual({ role: "system", content: "SYS" });
    expect(compactionOf(session.messages[1] ?? { role: "user", content: "" })).not.toBeNull();
    const compactions = session.messages.filter((m) => compactionOf(m) !== null);
    expect(compactions).toHaveLength(1);
    // The tail is verbatim, its stale awareness stamp stripped.
    expect(session.messages[4]).toEqual({ role: "user", content: "now deploy" });
    expect(session.messages[5]).toEqual({ role: "assistant", content: "deployed" });
    // The skill inside the tail is there once, not carried a second time.
    expect(activeSkillNames(session.messages)).toEqual(["deploy-app"]);
    expect(session.messages.filter((m) => m.role === "tool" && m.toolCallId === "c1")).toHaveLength(
      1,
    );
    expect(session.messages[1]?.content).not.toContain("their instructions still apply");
  });

  test("a skill activated inside the tail is re-read in place: an edit is picked up", async () => {
    // docs/feat/skills-compaction.md: /compact re-reads an active skill through
    // the real transforms, wherever it sits — a tail copy is no exception.
    const { agent } = skillAgent([say("BRIEF")], "STEP EDITED");
    const session = new Session(agent, "tail", { messages: tailedHistory() });

    await session.compact();

    const round = session.messages.find((m) => m.role === "tool" && m.toolCallId === "c1");
    expect(round?.content).toStartWith('<skill_content name="deploy-app">\nSTEP EDITED\n');
    expect(round?.content).not.toContain("\nSTEP\n");
    expect(activeSkillNames(session.messages)).toEqual(["deploy-app"]);
  });

  test("prepareCompaction does not mutate the array it is given", async () => {
    const { agent } = skillAgent([say("BRIEF")]);
    const history = tailedHistory();
    const snapshot = JSON.parse(JSON.stringify(history)) as unknown;
    const plan = await agent.prepareCompaction("s", history);
    expect(JSON.parse(JSON.stringify(history)) as unknown).toEqual(snapshot);
    expect(plan.tailStart).toBe(2);
    expect(plan.calls).toBe(1);
    expect(plan.summaryIndex).toBe(1);
  });

  test("an abort leaves a tailed history untouched and asks for no summary", async () => {
    const { agent, model } = skillAgent([say("BRIEF")]);
    const session = new Session(agent, "abort", { messages: tailedHistory() });
    const before = session.messages.map((m) => ({ ...m }));
    const controller = new AbortController();
    controller.abort();
    await expect(session.compact(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(session.messages).toEqual(before);
    expect(model.requests).toHaveLength(0);
  });
});
