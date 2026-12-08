/**
 * The recovery ladder inside the loop (docs/feat/context-recovery-ladder.md):
 * the room-left instructions, then prune → compaction → ONE retry at a
 * context-full exit, instead of today's immediate `ContextFullError`.
 *
 * The 08/12 trigger (T1): a 262,144 window, anchored usage climbing to 255.2k,
 * no `context_reset` call by the model. On main: no instruction at the two
 * zones, then `ContextFullError("preflight")`.
 */
import { describe, expect, test } from "bun:test";
import type {
  ChatMessage,
  ChatRequest,
  ExecutionEnvironment,
  ModelProvider,
  StreamEvent,
  Tool,
} from "@tentacle/core";
import { ContextFullError } from "@tentacle/core";
import { ToolRegistry, createContextResetTool, createImageViewTool } from "@tentacle/tools";
import { z } from "zod";
import type { AgentConfig, AgentEvent } from "../src/index.ts";
import { Agent } from "../src/index.ts";

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

const noop: Tool = {
  name: "noop",
  description: "does nothing",
  inputSchema: z.object({}),
  permission: "none",
  execute: () => Promise.resolve({ content: "ok", isError: false }),
};

const WINDOW = 262_144;

/** A summarisation request is the compaction's own model call, not a round. */
const isSummary = (request: ChatRequest): boolean => {
  const last = request.messages.at(-1)?.content ?? "";
  return (
    last.startsWith("Summarise the following conversation") ||
    last.startsWith("Here is the briefing so far")
  );
};

/**
 * One text-only round per turn, `done` reporting `usages[i]` — the anchor the
 * NEXT round is planned at. A summarisation request answers "BRIEF".
 */
function climbing(
  usages: readonly number[],
  override?: (request: ChatRequest) => AsyncIterable<StreamEvent> | undefined,
): ModelProvider & { readonly requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let round = 0;
  return {
    id: "climbing",
    requests,
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      requests.push(request);
      const forced = override?.(request);
      if (forced !== undefined) {
        yield* forced;
        return;
      }
      if (isSummary(request)) {
        yield { type: "text", delta: "BRIEF" };
        yield {
          type: "done",
          stopReason: "stop",
          usage: { promptTokens: 10, completionTokens: 2 },
        };
        return;
      }
      const prompt = usages[round] ?? 200;
      round += 1;
      yield { type: "text", delta: "ok" };
      yield {
        type: "done",
        stopReason: "stop",
        usage: { promptTokens: prompt, completionTokens: 1 },
      };
    },
  };
}

async function drive(
  agent: Agent,
  messages: ChatMessage[],
  newFrom = messages.length - 1,
): Promise<{ events: AgentEvent[]; error?: unknown }> {
  const events: AgentEvent[] = [];
  try {
    for await (const event of agent.runMessages(messages, "s1", undefined, undefined, {
      newFrom,
    })) {
      events.push(event);
    }
  } catch (error) {
    return { events, error };
  }
  return { events };
}

function agentWith(model: ModelProvider, extra: Partial<AgentConfig> = {}): Agent {
  return new Agent({
    model,
    tools: new ToolRegistry().register(noop).register(createContextResetTool()),
    env: noopEnv,
    contextBudget: { window: WINDOW },
    // Offered, so the room-left instructions are (D3): the loop's own guard.
    contextReset: {
      maxPerMessage: -1,
      refresh: async () => ({ systemPrompt: "FRESH SYSTEM", skills: {} }),
    },
    autoCompact: true,
    ...extra,
  });
}

/** The rounds (summarisation calls dropped), in the order the model got them. */
const rounds = (requests: readonly ChatRequest[]): ChatRequest[] =>
  requests.filter((request) => !isSummary(request));

const last = (request: ChatRequest | undefined): string => request?.messages.at(-1)?.content ?? "";

/**
 * Five turns on one history: 240k → 246k → 252k → 255.2k measured, then the
 * fill. Returns the messages and every event, per turn.
 */
async function climb(
  agent: Agent,
): Promise<{ messages: ChatMessage[]; turns: AgentEvent[][]; errors: unknown[] }> {
  const messages: ChatMessage[] = [{ role: "user", content: "one" }];
  const turns: AgentEvent[][] = [];
  const errors: unknown[] = [];
  for (const text of ["one", "two", "three", "four", "five"]) {
    if (text !== "one") {
      messages.push({ role: "user", content: text });
    }
    const { events, error } = await drive(agent, messages);
    turns.push(events);
    errors.push(error);
  }
  return { messages, turns, errors };
}

describe("T1: the 262,144 trigger", () => {
  test("★ warn at 246k, ultimatum at 252k, none at 240k, then compaction + retry", async () => {
    const model = climbing([240_000, 246_000, 252_000, 255_200]);
    const agent = agentWith(model);
    const { messages, turns, errors } = await climb(agent);

    // No turn failed: the fifth was recovered (on main it is ContextFullError).
    expect(errors.every((error) => error === undefined)).toBe(true);

    const sent = rounds(model.requests);
    expect(last(sent[0])).not.toContain("[context:");
    expect(last(sent[1])).not.toContain("[context:");
    expect(last(sent[2])).toContain("~10.9k tokens of room left in a 262.1k window");
    expect(last(sent[2])).toContain("call context_reset");
    expect(last(sent[3])).toContain("only ~4.9k tokens of room left");
    expect(last(sent[3])).toContain("Call context_reset now");

    // At 255.2k no round was sent for that plan: the ladder ran instead — ONE
    // event, the summary stamped, the retry round sent on the new history.
    const resets = turns[4]?.filter((event) => event.type === "context_reset") ?? [];
    expect(resets).toEqual([
      {
        type: "context_reset",
        messages: expect.any(Array),
        cause: "auto_compact",
      },
    ]);
    const summary = messages.find((message) => message.compacted !== undefined);
    expect(summary?.compacted?.fromTokens).toBeGreaterThanOrEqual(255_200);
    // The ladder's compaction is TOLD, right after its barrier, with the
    // figures it computed (D3). On main this step only emitted the barrier.
    expect(turns[4]?.filter((event) => event.type === "turn_notice")).toEqual([
      {
        type: "turn_notice",
        cause: "context_full",
        action: "compacted",
        outcome: "retrying",
        before: summary?.compacted?.fromTokens,
        after: summary?.compacted?.toTokens,
      },
    ]);
    const retried = sent.at(-1);
    expect(retried).toBeDefined();
    expect(retried?.messages).toContainEqual(summary);
    // The retry is a real request: its estimate fits window − margin − floor.
    const retryText = retried?.messages.map((message) => message.content).join(" ") ?? "";
    expect(retryText).not.toContain("[context:");
    expect(turns[4]?.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });

  test("T5: the retry does not spend a step (maxIterations 1 still completes)", async () => {
    const model = climbing([255_200]);
    // One agent, one anchor: the turn-1 measurement lives in ITS map.
    const agent = agentWith(model, { maxIterations: 1 });
    const messages: ChatMessage[] = [{ role: "user", content: "one" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "two" });
    const { events, error } = await drive(agent, messages);
    expect(error).toBeUndefined();
    expect(events.some((event) => event.type === "context_reset")).toBe(true);
    expect(rounds(model.requests).length).toBe(2);
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });
});

describe("T3: the three exits, the ladder's outcomes", () => {
  test("autoCompact off → today's failure, and the notice says why", async () => {
    const model = climbing([255_200]);
    const agent = agentWith(model, { autoCompact: false });
    const messages: ChatMessage[] = [{ role: "user", content: "one" }];
    await drive(agent, messages);
    const before = messages.length;
    messages.push({ role: "user", content: "two" });
    const { events, error } = await drive(agent, messages);
    expect(error).toBeInstanceOf(ContextFullError);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("preflight");
    expect(error instanceof Error ? error.message : "").toContain(
      "automatic compaction is off (context.autoCompact)",
    );
    expect(events.some((event) => event.type === "context_reset")).toBe(false);
    // The fail step stays the error: no turn notice duplicates the failure line
    // (D3, Orchestrator decision 2).
    expect(events.some((event) => event.type === "turn_notice")).toBe(false);
    expect(messages.length).toBe(before + 1); // only the user's own message
  });

  test("a sub-agent (no autoCompact) keeps today's ContextFullError — T7", async () => {
    const model = climbing([255_200]);
    const agent = new Agent({
      model,
      tools: new ToolRegistry().register(noop),
      env: noopEnv,
      contextBudget: { window: WINDOW },
    });
    const messages: ChatMessage[] = [{ role: "user", content: "one" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "two" });
    const { events, error } = await drive(agent, messages);
    expect(error).toBeInstanceOf(ContextFullError);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("preflight");
    // No compaction: the model got no summarisation call, and no reset event.
    expect(model.requests.some((request) => isSummary(request))).toBe(false);
    expect(events.some((event) => event.type === "context_reset")).toBe(false);
  });

  test("compaction fails → the failure names its reason, history untouched", async () => {
    // 4k window: every round is pre-flight full, and it is too small to compact.
    const model = climbing([100], (request) => {
      if (isSummary(request)) {
        return (async function* () {
          yield { type: "text", delta: "too small" };
          yield { type: "done", stopReason: "stop" };
        })();
      }
      return undefined;
    });
    const messages: ChatMessage[] = [{ role: "user", content: "hi" }];
    const { events, error } = await drive(
      new Agent({
        model,
        tools: new ToolRegistry().register(noop),
        env: noopEnv,
        contextBudget: { window: 4_096 },
        autoCompact: true,
      }),
      messages,
    );
    expect(error).toBeInstanceOf(ContextFullError);
    expect(error instanceof Error ? error.message : "").toContain("automatic compaction failed:");
    expect(events.some((event) => event.type === "context_reset")).toBe(false);
    expect(messages).toEqual([{ role: "user", content: "hi" }]);
  });

  test("abort during compaction → cancelled, history untouched", async () => {
    const controller = new AbortController();
    const model = climbing([255_200], (request) => {
      if (isSummary(request)) {
        controller.abort();
        return undefined;
      }
      return undefined;
    });
    const agent = agentWith(model);
    const messages: ChatMessage[] = [{ role: "user", content: "one" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "two" });
    const before = [...messages];
    const events: AgentEvent[] = [];
    for await (const event of agent.runMessages(messages, "s1", controller.signal, undefined, {
      newFrom: 1,
    })) {
      events.push(event);
    }
    // The abort wins over the summary the fake still produced.
    expect(events.some((event) => event.type === "context_reset")).toBe(false);
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "cancelled" });
    expect(messages).toEqual(before);
  });

  test("a forced prune that fits retries without compacting", async () => {
    // An OLD big `shell` result (the recent round is protected): the real
    // estimate overflows a 32k window, the stub does not — one forced batch,
    // then the same round is sent, with no compaction at all.
    let issued = 0;
    const model = climbing([], (request) => {
      if (isSummary(request)) {
        return undefined;
      }
      const call = (id: string, size: number): StreamEvent[] => [
        { type: "tool_call", toolCall: { id, name: "shell", arguments: JSON.stringify({ size }) } },
        { type: "done", stopReason: "stop" },
      ];
      // Two calls, in order — never again after the compaction drops them.
      const script =
        issued === 0 ? call("c1", 80_000) : issued === 1 ? call("c2", 80_000) : undefined;
      issued = Math.min(issued + 1, 2);
      return script === undefined
        ? (async function* () {
            yield { type: "text", delta: "done" };
            yield { type: "done", stopReason: "stop" };
          })()
        : (async function* () {
            yield* script;
          })();
    });
    const messages: ChatMessage[] = [{ role: "user", content: "go" }];
    const { events, error } = await drive(
      new Agent({
        model,
        tools: new ToolRegistry().register({
          name: "shell",
          description: "a big output",
          inputSchema: z.object({ size: z.number() }),
          permission: "none",
          execute: (input) =>
            Promise.resolve({
              content: `exit 0\n${"x".repeat(input.size)}`,
              isError: false,
            }),
        }),
        env: noopEnv,
        contextBudget: { window: 32_768 },
        contextPrune: {
          window: 32_768,
          pruneAtPercent: 100,
          minGainPercent: 100,
          keepRecentRounds: 1,
          outputChars: 2000,
        },
        autoCompact: true,
      }),
      messages,
    );
    expect(error).toBeUndefined();
    expect(events.some((event) => event.type === "context_reset")).toBe(false);
    expect(model.requests.some((request) => isSummary(request))).toBe(false);
    // A prune that made room is TOLD, with the before → after estimate the fit
    // check itself computed (D3). On main this step was silent.
    const pruned = events.filter((event) => event.type === "turn_notice");
    expect(pruned).toHaveLength(1);
    expect(pruned[0]).toMatchObject({
      cause: "context_full",
      action: "pruned",
      outcome: "retrying",
    });
    const [notice] = pruned;
    const before = notice?.type === "turn_notice" ? notice.before : undefined;
    const after = notice?.type === "turn_notice" ? notice.after : undefined;
    expect(before).toBeGreaterThan(0);
    expect(after).toBeGreaterThan(0);
    expect(before).toBeGreaterThan(after ?? 0);
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });
});
describe("T4: the instruction is live only", () => {
  test("never in `messages`, never with `contextReset` unset, never on a soft window", async () => {
    const model = climbing([240_000, 246_000]);
    const agent = agentWith(model);
    const { messages } = await climb(agent);
    expect(messages.some((message) => message.content.includes("[context:"))).toBe(false);

    // The same zone with `context_reset` not configured: no instruction at all.
    const tools = new ToolRegistry().register(noop);
    const quiet = climbing([240_000, 246_000]);
    const messages2: ChatMessage[] = [{ role: "user", content: "one" }];
    const bare = new Agent({
      model: quiet,
      tools,
      env: noopEnv,
      contextBudget: { window: WINDOW },
      autoCompact: true,
    });
    await drive(bare, messages2);
    messages2.push({ role: "user", content: "two" });
    await drive(bare, messages2);
    messages2.push({ role: "user", content: "three" });
    await drive(bare, messages2);
    const zones = rounds(quiet.requests).filter((request) => last(request).startsWith("[context:"));
    expect(zones).toEqual([]);
  });
});

describe("T3: the `length` and `refused` exits", () => {
  test("★ a `length` stop at a full window: compacted, and the retry ends on a USER turn", async () => {
    // Turn 1 anchors a healthy fill; turn 2's round is sent and then stops for
    // lack of room (measured prompt + output fill the window), so the partial
    // text is kept and the ladder runs. Review round 1 M1: a retry whose
    // history ends on the cut assistant text is a prefill to some providers.
    let cut = false;
    const model = climbing([240_000, 240_000], (request) => {
      if (isSummary(request) || !cut) return undefined;
      cut = false; // ONE cut: the retry's answer is a normal round
      return (async function* () {
        yield { type: "text", delta: "partial answer" };
        yield {
          type: "done",
          stopReason: "length",
          usage: { promptTokens: 261_000, completionTokens: 6_000 },
        };
      })();
    });
    const agent = agentWith(model);
    const messages: ChatMessage[] = [{ role: "user", content: "one" }];
    await drive(agent, messages);
    cut = true;
    messages.push({ role: "user", content: "two" });
    const { events, error } = await drive(agent, messages);

    expect(error).toBeUndefined();
    expect(events.some((event) => event.type === "context_reset")).toBe(true);
    expect(events.some((event) => event.type === "context_note")).toBe(true);
    // The partial text is still in the history (today's rule)…
    expect(messages.some((m) => m.role === "assistant" && m.content === "partial answer")).toBe(
      true,
    );
    // …and the retry is a real request ending on the user's continuation ask.
    const retried = rounds(model.requests).at(-1);
    expect(retried?.messages.at(-1)?.role).toBe("user");
    expect(last(retried)).toContain("cut off at the output limit");
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });

  test("a server refusal: compacted, retried, the turn completes", async () => {
    let refuse = false;
    const model = climbing([240_000, 240_000], (request) => {
      if (isSummary(request) || !refuse) return undefined;
      refuse = false; // ONE refusal: the retry's answer is a normal round
      // The provider's 400 shape, which `isContextRefusal` reads.
      throw Object.assign(new Error("400 prompt is too long"), {
        name: "ModelRequestError",
        status: 400,
        body: JSON.stringify({ message: "prompt is too long: 300000 tokens > 262144 maximum" }),
      });
    });
    const agent = agentWith(model);
    const messages: ChatMessage[] = [{ role: "user", content: "one" }];
    await drive(agent, messages);
    refuse = true;
    messages.push({ role: "user", content: "two" });
    const { events, error } = await drive(agent, messages);

    expect(error).toBeUndefined();
    expect(events.some((event) => event.type === "context_reset")).toBe(true);
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });

  test("★ still full after the compaction: ONE compaction, the notice says from → to", async () => {
    // A 65k window that CAN compact, and a summary too large to fit: the retry
    // is planned, still full, and the ladder refuses a second compaction (D5).
    const huge = "B".repeat(300_000);
    const model = climbing([65_000], (request) => {
      if (!isSummary(request)) return undefined;
      return (async function* () {
        yield { type: "text", delta: huge };
        yield { type: "done", stopReason: "stop" };
      })();
    });
    const agent = new Agent({
      model,
      tools: new ToolRegistry().register(noop),
      env: noopEnv,
      contextBudget: { window: 65_536 },
      autoCompact: true,
    });
    const messages: ChatMessage[] = [{ role: "user", content: "hi" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "and now?" });
    const { events, error } = await drive(agent, messages);

    expect(error).toBeInstanceOf(ContextFullError);
    const message = error instanceof Error ? error.message : "";
    expect(message).toContain("compacted ");
    expect(message).toContain("still does not fit");
    expect(events.filter((event) => event.type === "context_reset").length).toBe(1);
  });
});

describe("T6: the current turn's image survives the compaction", () => {
  const image = { id: "b".repeat(64), mimeType: "image/png" as const, size: 10 };
  const store = {
    putTool: async () => ({ refused: "not used" }),
    resolve: () => ({ kind: "none" as const }),
    holds: () => true,
    read: async () => null,
  };

  /** A history long enough that a 65k window summarises a head and keeps a tail. */
  function longHistory(): ChatMessage[] {
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 10; i++) {
      messages.push({ role: "user", content: `q${i} ${"x".repeat(4000)}` });
      messages.push({ role: "assistant", content: `a${i} ${"y".repeat(4000)}` });
    }
    return messages;
  }

  function imageAgent(model: ModelProvider): Agent {
    const tools = new ToolRegistry().register(noop);
    tools.register(createImageViewTool());
    return new Agent({
      model,
      tools,
      env: noopEnv,
      contextBudget: { window: 65_536 },
      attachments: { read: async () => null },
      toolImages: store,
      autoCompact: true,
    });
  }

  /** The retry request carries the picture (no aging placeholder for it). */
  function expectPictureRetried(model: ModelProvider & { readonly requests: ChatRequest[] }): void {
    const retried = rounds(model.requests).at(-1);
    expect(
      retried?.messages.some((m) => (m.attachments ?? []).some((a) => a.id === image.id)),
    ).toBe(true);
    expect((retried?.messages ?? []).some((m) => m.content.includes("image_view"))).toBe(false);
  }

  test("★ the retry request still carries the picture, not an aged placeholder", async () => {
    // This turn BEGINS at the picture and already holds TWO answers after it
    // (a steer/hook-continued turn), so `turnFrom` must move onto the
    // replacement: a stale index (the OLD one, or `newLength`) ages it out.
    const model = climbing([65_000]);
    const agent = imageAgent(model);
    const messages = longHistory();
    messages.push({ role: "user", content: "one" });
    await drive(agent, messages); // anchor the window at 65k
    const opener = messages.length;
    messages.push({ role: "user", content: "look", attachments: [image] });
    messages.push({ role: "assistant", content: "first answer" });
    messages.push({ role: "user", content: "go on" });
    messages.push({ role: "assistant", content: "second answer" });
    const { events, error } = await drive(agent, messages, opener);

    expect(error).toBeUndefined();
    expect(events.some((event) => event.type === "context_reset")).toBe(true);
    expectPictureRetried(model);
  });

  test("★ a `length` exit: the re-ask retry still carries the picture", async () => {
    // A `length` exit keeps the cut reply's partial text, so the ladder appends
    // a re-ask. Two cut answers follow the picture, so a `turnFrom` computed
    // past the re-ask (or left stale) ages it out of the retry request.
    let cutting = false;
    let cuts = 0;
    const model = climbing([40_000], (request) => {
      if (isSummary(request) || !cutting || cuts >= 2) return undefined;
      cuts++;
      const last = cuts === 2;
      return (async function* () {
        yield { type: "text", delta: `partial ${cuts}` };
        yield {
          type: "done",
          stopReason: "length",
          usage: { promptTokens: last ? 65_000 : 40_000, completionTokens: 5 },
        };
      })();
    });
    const agent = imageAgent(model);
    const messages = longHistory();
    messages.push({ role: "user", content: "one" });
    await drive(agent, messages); // anchor at 40k
    const opener = messages.length;
    messages.push({ role: "user", content: "look", attachments: [image] });
    cutting = true;
    const { events, error } = await drive(agent, messages, opener);

    expect(error).toBeUndefined();
    expect(events.some((event) => event.type === "context_reset")).toBe(true);
    expectPictureRetried(model);
    // The re-ask's retry ends on a user turn, never the cut assistant text.
    expect(rounds(model.requests).at(-1)?.messages.at(-1)?.role).toBe("user");
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });
});

describe("T8: a steer queued during a slow compaction", () => {
  test("★ is delivered on the retry, in the same turn (never lost)", async () => {
    const queued: string[] = [];
    const model = climbing([255_200], (request) => {
      // The person types while the summariser runs.
      if (isSummary(request)) queued.push("STEER MID");
      return undefined;
    });
    const agent = agentWith(model);
    const messages: ChatMessage[] = [{ role: "user", content: "one" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "two" });
    const events: AgentEvent[] = [];
    for await (const event of agent.runMessages(messages, "s1", undefined, () => queued.splice(0), {
      newFrom: messages.length - 1,
    })) {
      events.push(event);
    }

    expect(events).toContainEqual({ type: "steer", text: "STEER MID" });
    const retried = rounds(model.requests).at(-1);
    expect(retried?.messages.at(-1)?.content).toBe("STEER MID");
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });
});
