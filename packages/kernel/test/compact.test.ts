/**
 * The kernel's compaction core (docs/feat/tentacle-devkit.md S3c-1): the
 * caller's prompts reach the requests, the overhead is planned from THOSE
 * prompts, the texts are the caller's, and the usage sum covers every sent
 * request — the over-full attempt included.
 */
import { describe, expect, test } from "bun:test";
import {
  type ChatRequest,
  CompactError,
  type KernelMessage,
  type ModelProvider,
  type StreamEvent,
  type SummaryWords,
  planSummaryBudget,
  summarizeRolling,
} from "../src/internal.ts";

const WORDS: SummaryWords = {
  prompts: {
    system: "SYS-PROMPT",
    instruction: "ONE-CALL:",
    first: "FIRST-PART:",
    next: (briefing) => `NEXT<${briefing}>:`,
  },
  texts: {
    empty: "EMPTY-TEXT",
    cut: (reason) => `CUT-${reason}`,
    noFit: "NOFIT-TEXT",
    tooSmall: (window) => `SMALL-${window}`,
  },
};

class Recorder implements ModelProvider {
  readonly id = "rec";
  readonly requests: ChatRequest[] = [];
  constructor(private readonly answer: (call: number) => readonly StreamEvent[]) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    for (const event of this.answer(this.requests.length)) {
      yield event;
    }
  }
}

const ok = (call: number): StreamEvent[] => [
  { type: "text", delta: `B${call}` },
  {
    type: "done",
    stopReason: "stop",
    usage: { promptTokens: 1000 * call, completionTokens: call },
  },
];

function history(pairs: number): KernelMessage[] {
  const out: KernelMessage[] = [{ role: "system", content: "s" }];
  for (let i = 0; i < pairs; i++) {
    out.push({ role: "user", content: `q${i} ${"u".repeat(3000)}` });
    out.push({ role: "assistant", content: `a${i} ${"a".repeat(9000)}` });
  }
  return out;
}

const WINDOW = 32_768;

describe("kernel summariser", () => {
  test("the caller's prompts are in the requests (one call and multi-call)", async () => {
    const one = new Recorder(ok);
    await summarizeRolling(one, history(1), { words: WORDS });
    expect(one.requests[0]?.messages[0]?.content).toBe("SYS-PROMPT");
    expect(one.requests[0]?.messages[1]?.content).toStartWith("ONE-CALL:\n\n<transcript>\n");

    const many = new Recorder(ok);
    await summarizeRolling(many, history(14), {
      words: WORDS,
      bounds: { window: WINDOW, maxOutputTokens: WINDOW },
    });
    expect(many.requests.length).toBeGreaterThan(1);
    expect(many.requests[0]?.messages[1]?.content).toStartWith("FIRST-PART:");
    expect(many.requests[1]?.messages[1]?.content).toStartWith("NEXT<B1>:");
  });

  test("the overhead is planned from the caller's prompts", () => {
    const bounds = { window: WINDOW, maxOutputTokens: WINDOW };
    const short = planSummaryBudget(bounds, WORDS);
    const long = planSummaryBudget(bounds, {
      ...WORDS,
      prompts: { ...WORDS.prompts, system: "x".repeat(6000) },
    });
    // 6000 chars at 3 chars/token = 2000 tokens, against "SYS-PROMPT"'s ceil(10 / 3) = 4.
    expect(short.chunkTokens - long.chunkTokens).toBe(2000 - 4);
  });

  test("the caller's texts: empty, cut, too small", async () => {
    const empty = new Recorder(() => [{ type: "done", stopReason: "stop" }]);
    await expect(summarizeRolling(empty, history(1), { words: WORDS })).rejects.toMatchObject({
      name: "CompactError",
      message: "EMPTY-TEXT",
    });
    const cut = new Recorder(() => [
      { type: "text", delta: "half" },
      { type: "done", stopReason: "length" },
    ]);
    await expect(summarizeRolling(cut, history(1), { words: WORDS })).rejects.toThrow("CUT-length");
    expect(() => planSummaryBudget({ window: 8000 }, WORDS)).toThrow(
      new CompactError("SMALL-8000"),
    );
  });

  test("usage: the sum of every SENT request, the over-full attempt included", async () => {
    const model = new Recorder((call) =>
      call === 1
        ? [
            { type: "text", delta: "partial" },
            {
              type: "done",
              stopReason: "length",
              usage: { promptTokens: WINDOW - 10, completionTokens: 1, cachedPromptTokens: 5 },
            },
          ]
        : ok(call),
    );
    const run = await summarizeRolling(model, history(14), {
      words: WORDS,
      bounds: { window: WINDOW, maxOutputTokens: WINDOW },
    });
    const sent = model.requests.length;
    expect(sent).toBeGreaterThanOrEqual(3);
    let prompt = WINDOW - 10;
    let completion = 1;
    for (let call = 2; call <= sent; call++) {
      prompt += 1000 * call;
      completion += call;
    }
    expect(run.usage).toEqual({
      promptTokens: prompt,
      completionTokens: completion,
      cachedPromptTokens: 5,
    });
  });

  test("usage: a request refused before it is sent adds nothing", async () => {
    // A provider count far over the room: the first chunk is split unsent.
    const model = new Recorder(ok);
    const counted: ModelProvider = {
      id: "counted",
      stream: (request) => model.stream(request),
      countTokens: async (request) => {
        const text = request.messages.map((m) => m.content).join("");
        return text.length > 30_000 ? 999_999 : 10;
      },
    };
    const run = await summarizeRolling(counted, history(14), {
      words: WORDS,
      bounds: { window: WINDOW, maxOutputTokens: WINDOW },
    });
    expect(run.calls).toBeGreaterThan(model.requests.length);
    let prompt = 0;
    let completion = 0;
    for (let call = 1; call <= model.requests.length; call++) {
      prompt += 1000 * call;
      completion += call;
    }
    expect(run.usage).toEqual({ promptTokens: prompt, completionTokens: completion });
  });
});
