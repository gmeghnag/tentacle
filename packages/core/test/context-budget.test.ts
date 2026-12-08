/**
 * The pure context-budget planner and stop classifier
 * (docs/feat/context-exhaustion-s1.md). Constructed numbers only: the rule is
 * what is under test, not a provider.
 */
import { describe, expect, test } from "bun:test";
import {
  CONTEXT_FLOOR_TOKENS,
  CONTEXT_MARGIN_DIVISOR,
  type ContextBudget,
  type StopClass,
  classifyStop,
  effectiveWindow,
  isContextFull,
  isContextRefusal,
  planContextBudget,
} from "../src/index.ts";
import type { ModelStopReason, Usage } from "../src/model.ts";
import { describeContextFull } from "../src/truncation.ts";

const WINDOW = 115000;
const CAP = 32768;

const plan = (promptTokens: number, configuredMaxTokens?: number): ContextBudget =>
  planContextBudget({ window: WINDOW, promptTokens, configuredMaxTokens });

const usage = (promptTokens: number, completionTokens: number): Usage => ({
  promptTokens,
  completionTokens,
});

/**
 * The real error field names, as plain objects: `core` depends only on
 * `protocol`, so it must never import the provider classes — the shapes are
 * matched structurally (see `packages/providers/src/openai-provider.ts:78-111`).
 */
const requestError = (status: number, body: string): unknown => ({
  name: "ModelRequestError",
  status,
  body,
  message: `model request failed with status ${status}`,
});

const serverError = (serverMessage: string, serverCode?: string | number): unknown => ({
  name: "ModelServerError",
  serverMessage,
  serverCode,
  message: `model server error: ${serverMessage}`,
});

describe("constants", () => {
  test("margin is 2 % of the window, floor 4096", () => {
    expect(CONTEXT_MARGIN_DIVISOR).toBe(50);
    expect(CONTEXT_FLOOR_TOKENS).toBe(4096);
  });
});

describe("planContextBudget", () => {
  test.each([
    [100411, 12289, "ok"],
    [100412, 12288, "warn"],
    [106555, 6145, "warn"],
    [106556, 6144, "ultimatum"],
    [108604, 4096, "ultimatum"],
    [108605, 4095, "full"],
  ] as const)("prompt %i leaves room %i (%s)", (promptTokens, room, level) => {
    const budget = plan(promptTokens, CAP);
    expect(budget.window).toBe(WINDOW);
    expect(budget.promptTokens).toBe(promptTokens);
    expect(budget.room).toBe(room);
    expect(budget.level).toBe(level);
  });

  test("a prompt past the window leaves negative room and sends 0", () => {
    const budget = plan(113000, CAP);
    expect(budget.room).toBe(-300);
    expect(budget.maxTokens).toBe(0);
    expect(budget.level).toBe("full");
  });

  test.each([
    [79932, CAP, false],
    [79933, CAP - 1, true],
  ] as const)("prompt %i → maxTokens %i, clamped %s", (promptTokens, maxTokens, clamped) => {
    const budget = plan(promptTokens, CAP);
    expect(budget.maxTokens).toBe(maxTokens);
    expect(budget.clamped).toBe(clamped);
    expect(budget.configuredMaxTokens).toBe(CAP);
  });

  test.each([undefined, 0, -1, Number.NaN])("cap %p is unset: the room is the cap", (cap) => {
    const budget = plan(20000, cap);
    expect(budget.maxTokens).toBe(budget.room);
    expect(budget.clamped).toBe(true);
    expect(budget.configuredMaxTokens).toBeUndefined();
  });

  test("the level reads the room, never the cap", () => {
    const budget = plan(20000, 1000);
    expect(budget.maxTokens).toBe(1000);
    expect(budget.level).toBe("ok");
  });

  test.each([
    [130048, 2601],
    [1000000, 20000],
    [32768, 656],
  ] as const)("window %i → margin %i", (window, margin) => {
    expect(planContextBudget({ window, promptTokens: 0 }).margin).toBe(margin);
  });

  test.each([
    [{ window: 0, promptTokens: 0 }],
    [{ window: Number.NaN, promptTokens: 0 }],
    [{ window: 1.5, promptTokens: 0 }],
    [{ window: WINDOW, promptTokens: -1 }],
    [{ window: WINDOW, promptTokens: Number.NaN }],
    [{ window: WINDOW, promptTokens: Number.POSITIVE_INFINITY }],
  ])("bad input %p is a RangeError", (input) => {
    expect(() => planContextBudget(input)).toThrow(RangeError);
  });

  test("a fractional prompt is rounded up", () => {
    const budget = planContextBudget({ window: WINDOW, promptTokens: 10.2 });
    expect(budget.promptTokens).toBe(11);
    expect(budget.room).toBe(budget.window - 11 - budget.margin);
  });
});

describe("effectiveWindow", () => {
  test("no server window: the configured one", () => {
    expect(effectiveWindow(WINDOW)).toBe(WINDOW);
    expect(effectiveWindow(WINDOW, undefined)).toBe(WINDOW);
  });

  test("a smaller server window wins", () => {
    expect(effectiveWindow(WINDOW, 32768)).toBe(32768);
  });

  test("a larger server window never overrides the config", () => {
    expect(effectiveWindow(WINDOW, 130048)).toBe(WINDOW);
  });

  test.each([0, -1, Number.NaN, 1.5])("an invalid server window %p is ignored", (server) => {
    expect(effectiveWindow(WINDOW, server)).toBe(WINDOW);
  });
});

describe("classifyStop — length", () => {
  test.each([
    // budget prompt, usage prompt, usage completion, expected, pinned property
    [111800, 111800, 1000, "context_full", "the 27/11 shape"],
    [20000, 20000, CAP, "output_limit", "the configured cap, really hit"],
    [79932, 79932, CAP, "output_limit", "3a before 3b"],
    [20000, 111700, 1000, "context_full", "3b boundary"],
    [20000, 111699, 1000, "output_limit", "3b boundary − 1"],
    [100000, 99000, 12700, "context_full", "3c, the window's cap hit"],
    [100000, 100000, 500, "output_limit", "clamped, cap not hit"],
    [100000, 0, 500, "output_limit", "prompt unknown, cap not hit"],
    [100000, 100000, 0, "context_full", "completion unknown"],
    [100000, 0, 0, "context_full", "zeros mean unknown"],
  ] as const)(
    "plan %i, usage %i/%i → %s (%s)",
    (budgetPrompt, promptTokens, completionTokens, expected, _label) => {
      expect(
        classifyStop({
          stopReason: "length",
          usage: usage(promptTokens, completionTokens),
          budget: plan(budgetPrompt, CAP),
          produced: true,
        }),
      ).toBe(expected as StopClass);
    },
  );

  test.each([
    [100000, "context_full", "counted prompt fallback (clamped)"],
    [20000, "output_limit", "unclamped fallback"],
  ] as const)("plan %i with no usage → %s (%s)", (budgetPrompt, expected, _label) => {
    expect(
      classifyStop({ stopReason: "length", budget: plan(budgetPrompt, CAP), produced: true }),
    ).toBe(expected as StopClass);
  });

  test("no budget → output_limit, as today", () => {
    expect(classifyStop({ stopReason: "length", usage: usage(111800, 1000), produced: true })).toBe(
      "output_limit",
    );
  });

  test.each([
    [20000, 500, "output_limit", "short of the room"],
    [20000, 92700, "context_full", "room filled"],
  ] as const)(
    "cap unset, prompt %i, completion %i → %s (%s)",
    (prompt, completion, expected, _label) => {
      expect(
        classifyStop({
          stopReason: "length",
          usage: usage(prompt, completion),
          budget: plan(prompt),
          produced: true,
        }),
      ).toBe(expected as StopClass);
    },
  );

  test("an empty answer on a length stop is still classified", () => {
    expect(
      classifyStop({
        stopReason: "length",
        usage: usage(111800, 1000),
        budget: plan(111800, CAP),
        produced: false,
      }),
    ).toBe("context_full");
  });
});

describe("classifyStop — the rest", () => {
  test.each([true, false])("other → stream_cut (produced %s)", (produced) => {
    expect(classifyStop({ stopReason: "other", produced })).toBe("stream_cut");
  });

  test.each([
    ["stop", true, "completed"],
    ["stop", false, "empty"],
    ["tool_calls", true, "completed"],
    ["tool_calls", false, "empty"],
    [undefined, true, "completed"],
    [undefined, false, "empty"],
  ] as const)("stopReason %p produced %s → %s", (stopReason, produced, expected) => {
    expect(classifyStop({ stopReason: stopReason as ModelStopReason | undefined, produced })).toBe(
      expected as StopClass,
    );
  });

  test("an error wins over a length stop", () => {
    const error = requestError(
      400,
      JSON.stringify({ error: { message: "the request exceeds the available context size" } }),
    );
    expect(
      classifyStop({ stopReason: "length", usage: usage(111800, 1000), error, produced: false }),
    ).toBe("server_refused_context");
  });

  test("an error this module does not know is not a stop at all", () => {
    expect(
      classifyStop({ stopReason: "length", error: requestError(500, "internal"), produced: false }),
    ).toBeUndefined();
  });
});

describe("isContextRefusal", () => {
  test.each([
    [
      "OpenAI-style message",
      requestError(
        400,
        JSON.stringify({
          error: {
            message:
              "This model's maximum context length: the request exceeds the available context size",
          },
        }),
      ),
    ],
    [
      "OpenAI-style code",
      requestError(400, JSON.stringify({ error: { code: "context_length_exceeded" } })),
    ],
    [
      "Anthropic-shaped",
      requestError(
        400,
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "prompt is too long: 210000 tokens > 200000 maximum",
          },
        }),
      ),
    ],
    ["plain text body", requestError(400, "error: prompt is too long")],
    [
      "in-band server error by message",
      serverError("the request exceeds the available context size"),
    ],
    ["in-band server error by code", serverError("bad request", "context_length_exceeded")],
    // Strata `/v1/chat/completions` 400: `{type, message}`, no code
    // (docs/fix/context-window-engines.md D2; engine-src/strata_overflow.py:84-85).
    [
      "Strata exceeds the context window",
      requestError(
        400,
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            message:
              "request exceeds the context window (32768): prompt (40000 tokens) does not fit; requests are never truncated",
          },
        }),
      ),
    ],
    // SGLang on `main`: `get_input_length_error` (managers/utils.py) ends with
    // "Requested token count exceeds the model's maximum context length."
    [
      "SGLang maximum context length",
      requestError(
        400,
        JSON.stringify({
          object: "error",
          message: "Requested token count exceeds the model's maximum context length.",
          type: "BadRequestError",
          code: 400,
        }),
      ),
    ],
    // SGLang's RELEASED wording, `get_input_length_error` / the `context_len`
    // guard (v0.4.6, and still v0.5.9: tokenizer_manager.py). SGLang's own
    // tests and issue reports quote this, and no editor MAXIMUM phrase is in it.
    [
      "SGLang longer than the model's context length",
      requestError(
        400,
        JSON.stringify({
          object: "error",
          message:
            "The input (9000 tokens) is longer than the model's context length (8192 tokens).",
          type: "BadRequestError",
          code: 400,
        }),
      ),
    ],
    // TensorRT-LLM, whose chat path may set no code (engine-src/trt-utils.py:152-154).
    [
      "TensorRT-LLM maximum context length, no code",
      requestError(
        400,
        JSON.stringify({
          object: "error",
          message:
            "This model's maximum context length is 4096 tokens. However, your messages resulted in 5000 tokens. Please reduce the length of the messages.",
          type: "BadRequestError",
          code: 400,
        }),
      ),
    ],
  ] as const)("%s is a refusal", (_label, error) => {
    expect(isContextRefusal(error)).toBe(true);
  });

  test.each([
    ["status 500", requestError(500, "prompt is too long")],
    ["status 0", requestError(0, "prompt is too long")],
    ["a plain Error", new Error("prompt is too long")],
    ["400 other body", requestError(400, "bad tool schema")],
    [
      "the phrase only in another field",
      requestError(
        400,
        JSON.stringify({ error: { message: "bad tool schema" }, input: "prompt is too long" }),
      ),
    ],
    ["null", null],
    ["a string", "prompt is too long"],
    ["undefined", undefined],
  ] as const)("%s is not", (_label, error) => {
    expect(isContextRefusal(error)).toBe(false);
  });
});

describe("describeContextFull with no known window", () => {
  test("refused: the server's words, and no size we did not measure", () => {
    const line = describeContextFull("refused", undefined, undefined, "request exceeds it");
    expect(line).toContain("request exceeds it");
    expect(line).toContain("refused the prompt");
    expect(line).not.toContain("k tokens");
    expect(line).not.toContain("~");
    expect(line).not.toContain("128");
  });

  test("length/preflight without a window never print 0/NaN", () => {
    for (const stage of ["length", "preflight"] as const) {
      const line = describeContextFull(stage, undefined, undefined);
      expect(line).toContain("the context window is full");
      expect(line).not.toContain("0 of");
      expect(line).not.toContain("NaN");
    }
  });
});

describe("describeContextFull: the recovery ladder's outcome (T10)", () => {
  test("off: says so, adding no size it does not know", () => {
    const line = describeContextFull("preflight", 255_200, 262_144, undefined, { kind: "off" });
    expect(line).toContain("automatic compaction is off (context.autoCompact)");
    expect(line).toContain("the context window is full");
  });

  test("compacted: the figures it compacted to", () => {
    const line = describeContextFull("length", 255_200, 262_144, undefined, {
      kind: "compacted",
      fromTokens: 255_200,
      toTokens: 40_100,
    });
    expect(line).toContain("compacted 255.2k → 40.1k tokens, still does not fit");
  });

  test("failed: the reason it failed with", () => {
    const line = describeContextFull("refused", 255_200, 262_144, "too big", {
      kind: "failed",
      reason: "the window is too small to compact",
    });
    expect(line).toContain("automatic compaction failed: the window is too small to compact");
    expect(line).toContain("too big");
  });

  test("no ladder outcome → today's exact sentence, unchanged", () => {
    const line = describeContextFull("preflight", 100_000, 128_000);
    expect(line).not.toContain("automatic compaction");
    expect(line).not.toContain("compacted");
  });
});

describe("isContextFull", () => {
  test.each([
    ["context_full", true],
    ["server_refused_context", true],
    ["completed", false],
    ["output_limit", false],
    ["stream_cut", false],
    ["empty", false],
    [undefined, false],
  ] as const)("%p → %s", (stop, expected) => {
    expect(isContextFull(stop as StopClass | undefined)).toBe(expected);
  });
});
