/**
 * The kernel's round loop at the devkit level (docs/feat/tentacle-devkit.md
 * S2a): no tentacle hooks — the plain loop and each stop reason — plus the
 * steering window (no MACROTASK fits between the last `drain` /
 * `betweenRounds` and the `turn_end` yield) and the moved symbols' identity.
 * Tentacle's own behaviour through the same loop is pinned by
 * `packages/agent/test/loop-golden.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_MAX_ITERATIONS } from "@tentacle/config";
import * as core from "@tentacle/core";
import { kernelToolRound as minimalExecutor } from "../src/executor.ts";
import {
  CONTINUE_NUDGE,
  type ChatRequest,
  DEFAULT_MAX_ROUNDS,
  type KernelEvent,
  type KernelMessage,
  type LoopHooks,
  type LoopInjection,
  type ModelProvider,
  ModelStreamCutError,
  type StreamEvent,
  ToolCallLeakError,
  runLoop,
} from "../src/internal.ts";

type Step = readonly StreamEvent[] | ((signal?: AbortSignal) => AsyncIterable<StreamEvent>);

function scripted(steps: readonly Step[]): ModelProvider & { readonly sent: number[] } {
  const sent: number[] = [];
  let n = 0;
  return {
    id: "scripted",
    sent,
    async *stream(request) {
      sent.push(request.messages.length);
      const step = steps[n++] ?? [{ type: "done", stopReason: "stop" }];
      if (typeof step === "function") {
        yield* step(request.signal);
        return;
      }
      yield* step as readonly StreamEvent[];
    },
  };
}

const text = (t: string, usage = { promptTokens: 5, completionTokens: 5 }): StreamEvent[] => [
  { type: "text", delta: t },
  { type: "done", stopReason: "stop", usage },
];
const toolRound: StreamEvent[] = [
  { type: "tool_call", toolCall: { id: "c1", name: "echo", arguments: '{"x":"a"}' } },
  { type: "done", stopReason: "tool_calls", usage: { promptTokens: 5, completionTokens: 5 } },
];
const echo = {
  name: "echo",
  description: "echo",
  parameters: { type: "object", properties: { x: { type: "string" } }, required: ["x"] },
  execute: async (input: unknown) => `echo ${(input as { x: string }).x}`,
};

async function drive<E>(
  gen: AsyncGenerator<E | KernelEvent, void>,
): Promise<{ events: (E | KernelEvent)[]; error?: unknown }> {
  const events: (E | KernelEvent)[] = [];
  try {
    for await (const event of gen) {
      events.push(event);
    }
  } catch (error) {
    return { events, error };
  }
  return { events };
}

const types = (events: readonly unknown[]): string[] =>
  events.map((e) => (e as { type: string }).type);
const lastStop = (events: readonly unknown[]): string | undefined =>
  (events.at(-1) as { reason?: string } | undefined)?.reason;

describe("the plain loop (no hooks)", () => {
  test("a text answer: text, then end_turn; the assistant message is pushed", async () => {
    const messages: KernelMessage[] = [{ role: "user", content: "hi" }];
    const { events } = await drive(runLoop({ model: scripted([text("hello")]), messages }));
    expect(types(events)).toEqual(["text", "usage", "turn_end"]);
    expect(lastStop(events)).toBe("end_turn");
    expect(messages.at(-1)).toEqual({ role: "assistant", content: "hello" });
  });

  test("a tool round through the executor, then the answer; history stays paired", async () => {
    const messages: KernelMessage[] = [{ role: "user", content: "go" }];
    const { events } = await drive(
      runLoop({
        model: scripted([toolRound, text("done")]),
        messages,
        hooks: { runTools: minimalExecutor([echo], messages) },
      }),
    );
    expect(types(events)).toEqual([
      "usage",
      "history_commit",
      "tool_start",
      "tool_phase",
      "tool_result",
      "history_commit",
      "text",
      "usage",
      "turn_end",
    ]);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(messages[2]).toEqual({ role: "tool", toolCallId: "c1", content: "echo a" });
  });

  test("cancelled: an abort before the round ends the turn with no request", async () => {
    const model = scripted([text("never")]);
    const ac = new AbortController();
    ac.abort();
    const { events } = await drive(
      runLoop({ model, messages: [{ role: "user", content: "hi" }], signal: ac.signal }),
    );
    expect(events).toEqual([{ type: "turn_end", reason: "cancelled" }]);
    expect(model.sent).toEqual([]);
  });

  test("cancelled mid-stream: no half-written assistant message", async () => {
    const ac = new AbortController();
    const messages: KernelMessage[] = [{ role: "user", content: "hi" }];
    const { events } = await drive(
      runLoop({
        model: scripted([
          async function* () {
            yield { type: "text", delta: "par" };
            ac.abort();
            throw new DOMException("aborted", "AbortError");
          },
        ]),
        messages,
        signal: ac.signal,
      }),
    );
    expect(lastStop(events)).toBe("cancelled");
    expect(messages).toEqual([{ role: "user", content: "hi" }]);
  });

  test("tool calls with no runTools hook: a named error within one round, never a silent loop (S3a)", async () => {
    const messages: KernelMessage[] = [{ role: "user", content: "go" }];
    let rounds = 0;
    const model: ModelProvider = {
      id: "always-tools",
      async *stream() {
        // The guard THROWS (a hang or a silent loop would be red on it, not a timeout).
        if (++rounds > 5) {
          throw new Error("guard: the loop kept going without runTools");
        }
        yield* toolRound;
      },
    };
    const { error } = await drive(runLoop({ model, messages }));
    expect(String(error)).toContain("runLoop: the model called tools but no runTools hook is set");
    expect(rounds).toBe(1);
  });

  test("max_iterations: the cap, then ONE no-tools final round whose report is kept", async () => {
    const messages: KernelMessage[] = [{ role: "user", content: "go" }];
    const model = scripted([toolRound, text("report")]);
    const { events } = await drive(
      runLoop({
        model,
        messages,
        maxRounds: 1,
        hooks: { runTools: minimalExecutor([echo], messages) },
      }),
    );
    expect(lastStop(events)).toBe("max_iterations");
    expect(messages.at(-1)).toEqual({ role: "assistant", content: "report" });
    expect(model.sent).toHaveLength(2);
  });

  test("max_token_budget: the loop's own spend counter stops it", async () => {
    const messages: KernelMessage[] = [{ role: "user", content: "go" }];
    const { events } = await drive(
      runLoop({
        model: scripted([toolRound, text("report")]),
        messages,
        tokenBudget: 10,
        hooks: { runTools: minimalExecutor([echo], messages) },
      }),
    );
    expect(lastStop(events)).toBe("max_token_budget");
  });

  test("an empty round is nudged, bounded, then empty_turn + end_turn", async () => {
    const messages: KernelMessage[] = [{ role: "user", content: "hi" }];
    const empty: StreamEvent[] = [{ type: "done", stopReason: "stop" }];
    const { events } = await drive(runLoop({ model: scripted([empty, empty, empty]), messages }));
    expect(types(events)).toEqual(["context_note", "empty_turn", "turn_end"]);
    expect(messages.map((m) => m.content)).toEqual(["hi", CONTINUE_NUDGE, ""]);
  });

  test("a leaked tool call is re-asked once; a second leak throws", async () => {
    const leak = (): AsyncIterable<StreamEvent> => ({
      // biome-ignore lint/correctness/useYield: throws before its first event
      async *[Symbol.asyncIterator]() {
        throw new ToolCallLeakError("dsml", 3, "call the tool for real");
      },
    });
    const { events, error } = await drive(
      runLoop({ model: scripted([leak, leak]), messages: [{ role: "user", content: "x" }] }),
    );
    expect(types(events)).toEqual(["dsml_leak"]);
    expect(error).toBeInstanceOf(ToolCallLeakError);
  });

  test("a stream with no stop reason fails the turn (ModelStreamCutError), text kept", async () => {
    const messages: KernelMessage[] = [{ role: "user", content: "x" }];
    const { error } = await drive(
      runLoop({
        model: scripted([
          [
            { type: "text", delta: "half" },
            { type: "done", stopReason: "other" },
          ],
        ]),
        messages,
      }),
    );
    expect(error).toBeInstanceOf(ModelStreamCutError);
    expect(messages.at(-1)).toEqual({ role: "assistant", content: "half" });
  });
});

/**
 * The steering window: a `setTimeout(0)` queued from inside the LAST `drain` /
 * `betweenRounds` must fire AFTER the consumer has seen `turn_end` — a
 * transport message (a macrotask) can never land between them. Microtask gaps
 * (the `yield`s) are inherent and not asserted.
 */
describe("the steering window", () => {
  const cases: [string, readonly Step[], number | undefined][] = [
    ["end_turn (the late drain)", [text("answer")], undefined],
    ["max_iterations (the final report's drain)", [toolRound, text("report")], 1],
  ];
  for (const hook of ["drain", "betweenRounds"] as const) {
    // `betweenRounds` runs in the late window only; the final report's window has the drain.
    for (const [label, steps, maxRounds] of hook === "drain" ? cases : cases.slice(0, 1)) {
      test(`${hook}: no macrotask fits before turn_end — ${label}`, async () => {
        const messages: KernelMessage[] = [{ role: "user", content: "go" }];
        let ended = false;
        const atNextMacrotask: boolean[] = [];
        const queue = (): void => {
          setTimeout(() => atNextMacrotask.push(ended), 0);
        };
        const hooks: LoopHooks<KernelMessage, unknown, ChatRequest> = {
          runTools: minimalExecutor([echo], messages),
          ...(hook === "drain"
            ? {
                drain: (): readonly LoopInjection<KernelMessage, unknown>[] => {
                  queue();
                  return [];
                },
              }
            : {
                betweenRounds: (): readonly unknown[] => {
                  queue();
                  return [];
                },
              }),
        };
        for await (const event of runLoop({
          model: scripted(steps),
          messages,
          ...(maxRounds !== undefined ? { maxRounds } : {}),
          hooks,
        })) {
          if ((event as { type: string }).type === "turn_end") {
            ended = true;
          }
        }
        await new Promise((r) => setTimeout(r, 5));
        expect(atNextMacrotask.length).toBeGreaterThan(0);
        expect(atNextMacrotask.at(-1)).toBe(true);
      });
    }
  }
});

describe("one definition", () => {
  test("the loop's default round cap is tentacle's DEFAULT_MAX_ITERATIONS", () => {
    expect(DEFAULT_MAX_ROUNDS).toBe(DEFAULT_MAX_ITERATIONS);
  });

  test("core re-exports the moved symbols, never redefines them", () => {
    expect(core.ModelStreamCutError).toBe(ModelStreamCutError);
  });
});
