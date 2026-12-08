import { describe, expect, test } from "bun:test";
import type {
  BackgroundJob,
  ChatMessage,
  ChatRequest,
  ExecutionEnvironment,
  JobController,
  ModelProvider,
  StreamEvent,
  Tool,
} from "@tentacle/core";
import { VOICE_SPOKEN_LINE } from "@tentacle/core";
import { ToolRegistry, shellOutputTool } from "@tentacle/tools";
import { z } from "zod";
import { Agent } from "../src/agent.ts";
import { Session } from "../src/session.ts";

/** Records each request's messages so we can assert what the model saw. */
class RecordingProvider implements ModelProvider {
  readonly id = "rec";
  readonly seen: ChatMessage[][] = [];
  /** When each request started (ms), for the steer-wake latency check. */
  readonly at: number[] = [];
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.seen.push(request.messages.map((m) => ({ ...m })));
    this.at.push(Date.now());
    const events = this.script[this.turn++] ?? [{ type: "done" }];
    for (const event of events) {
      yield event;
    }
  }
}

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

/** Resolve once `cond` holds (polls microtasks/macrotasks; throws on timeout). */
async function until(cond: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) {
      throw new Error("until: timed out");
    }
    await new Promise((r) => setTimeout(r, 1));
  }
}

describe("steering (enqueue mid-turn)", () => {
  test("injects a queued message before the next model round and emits a steer event", async () => {
    // Round 1 produces plain text (no tool calls) → the loop would normally end.
    // We enqueue during round 1, so the agent injects it and runs round 2.
    const model = new RecordingProvider([
      [{ type: "text", delta: "step one" }, { type: "done" }],
      [{ type: "text", delta: "handled the steer" }, { type: "done" }],
    ]);
    const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv });
    const session = new Session(agent);

    const events = [];
    for await (const event of session.send("start")) {
      if (event.type === "text" && event.delta === "step one") {
        session.enqueue("actually, also do X"); // queued mid-turn
      }
      events.push(event);
    }

    // A steer event was emitted with the queued text.
    const steer = events.find((e) => e.type === "steer");
    expect(steer).toMatchObject({ type: "steer", text: "actually, also do X" });

    // The model's second round saw the injected user message.
    expect(model.seen).toHaveLength(2);
    const round2 = model.seen[1] ?? [];
    expect(round2.some((m) => m.role === "user" && m.content === "actually, also do X")).toBe(true);

    // The turn only ends after the steer is handled.
    expect(events.at(-1)).toMatchObject({ type: "turn_end", reason: "end_turn" });
  });

  test("a turn with no steering ends normally", async () => {
    const model = new RecordingProvider([[{ type: "text", delta: "done" }, { type: "done" }]]);
    const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv });
    const session = new Session(agent);
    const events = [];
    for await (const event of session.send("hi")) {
      events.push(event);
    }
    expect(events.some((e) => e.type === "steer")).toBe(false);
    expect(model.seen).toHaveLength(1);
  });

  test("enqueue clears between turns (a leftover never leaks into the next send)", async () => {
    const model = new RecordingProvider([
      [{ type: "text", delta: "a" }, { type: "done" }],
      [{ type: "text", delta: "b" }, { type: "done" }],
    ]);
    const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv });
    const session = new Session(agent);

    // Queue before any turn runs; the next send starts fresh and must NOT inject it.
    session.enqueue("stale");
    for await (const _ of session.send("one")) {
      // drain
    }
    for await (const _ of session.send("two")) {
      // drain
    }
    const everyMessage = model.seen.flat();
    expect(everyMessage.some((m) => m.content === "stale")).toBe(false);
  });

  // A round that only calls a tool; with `maxIterations: 1` the cap is hit right
  // after it and the agent gives the model ONE final no-tools round.
  const toolRound: readonly StreamEvent[] = [
    { type: "tool_call", toolCall: { id: "c1", name: "missing", arguments: "{}" } },
    { type: "done" },
  ];

  test("a message queued during the last allowed round reaches the final report (max_iterations)", async () => {
    const model = new RecordingProvider([
      toolRound,
      [{ type: "text", delta: "report" }, { type: "done" }],
    ]);
    const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv, maxIterations: 1 });
    const session = new Session(agent);

    const events = [];
    for await (const event of session.send("start")) {
      if (event.type === "tool_start") {
        session.enqueue("also X"); // queued while the last allowed round runs
      }
      events.push(event);
    }

    expect(events.filter((e) => e.type === "steer")).toEqual([{ type: "steer", text: "also X" }]);
    // The final (no-tools) round saw it, so the report can address it.
    const final = model.seen[1] ?? [];
    expect(final.some((m) => m.role === "user" && m.content === "also X")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "turn_end", reason: "max_iterations" });
  });

  test("a message queued during the final report is kept in history, not dropped (max_iterations)", async () => {
    const model = new RecordingProvider([
      toolRound,
      [{ type: "text", delta: "report" }, { type: "done" }],
      [{ type: "text", delta: "next" }, { type: "done" }],
    ]);
    const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv, maxIterations: 1 });
    const session = new Session(agent);

    const events = [];
    for await (const event of session.send("start")) {
      if (event.type === "text" && event.delta === "report") {
        session.enqueue("also Y"); // no round is left to run it in
      }
      events.push(event);
    }

    // Echoed (the client clears its pending entry) and the turn still ends capped…
    expect(events.filter((e) => e.type === "steer")).toEqual([{ type: "steer", text: "also Y" }]);
    expect(events.at(-1)).toMatchObject({ type: "turn_end", reason: "max_iterations" });
    // …and it is in the history, so the model sees it on the next turn.
    for await (const _ of session.send("go on")) {
      // drain
    }
    const next = model.seen[2] ?? [];
    expect(next.some((m) => m.role === "user" && m.content === "also Y")).toBe(true);
  });
});

describe("unqueue (docs/feat/queue-unqueue.md)", () => {
  test("T1 an undrained steer is taken back with its voice mark; a drained or unknown one is not", async () => {
    const model = new RecordingProvider([
      [{ type: "text", delta: "step one" }, { type: "done" }],
      [{ type: "text", delta: "step two" }, { type: "done" }],
    ]);
    const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv });
    const session = new Session(agent);
    const answers: boolean[] = [];
    const steers: string[] = [];
    for await (const event of session.send("start")) {
      if (event.type === "text" && event.delta === "step one") {
        session.enqueue("A", undefined, "a");
        session.enqueue("B", { reasoning: "off" }, "b");
        session.enqueue("C", undefined, "c");
        answers.push(session.unqueue("b"), session.unqueue("b"), session.unqueue("nope"));
        expect(session.pendingSteering()).toEqual(["A", "C"]);
      }
      if (event.type === "steer") {
        steers.push(event.text);
        // Drained: no longer in the queue, so no longer removable.
        answers.push(session.unqueue("a"));
      }
    }
    expect(answers).toEqual([true, false, false, false, false]);
    expect(steers).toEqual(["A", "C"]);
    const round2 = model.seen[1] ?? [];
    expect(round2.filter((m) => m.role === "user").map((m) => m.content)).toEqual([
      "start",
      "A",
      "C",
    ]);
    // The cancelled voice steer's mark went with it: round 2 is not a voice round.
    expect(round2.some((m) => m.role === "system" && m.content === VOICE_SPOKEN_LINE)).toBe(false);
  });
});

describe("a steer wakes a blocking shell_output wait (docs/feat/steer-wakes-wait.md)", () => {
  const job: BackgroundJob = {
    id: "bg-1",
    command: "x",
    startedAt: 0,
    status: "running",
    exitCode: null,
  };
  function neverWritingJobs(): JobController & { readonly kills: number[] } {
    const kills: number[] = [];
    return {
      kills,
      start() {
        throw new Error("unused");
      },
      read: (id: string) => (id === "bg-1" ? { job, output: "" } : undefined),
      list: () => [job],
      kill: () => {
        kills.push(1);
        return false;
      },
      onExit: () => () => {},
      onOutput: () => () => {},
    } as unknown as JobController & { readonly kills: number[] };
  }
  const waitRound = (waitS: number): readonly StreamEvent[] => [
    {
      type: "tool_call",
      toolCall: {
        id: "c1",
        name: "shell_output",
        arguments: JSON.stringify({ job_id: "bg-1", wait_s: waitS, until: "exit" }),
      },
    },
    { type: "done" },
  ];
  function sessionWith(model: ModelProvider, jobs: JobController): Session {
    return new Session(
      new Agent({
        model,
        tools: new ToolRegistry().register(shellOutputTool),
        env: noopEnv,
        jobs,
      }),
    );
  }

  test("T6 end-to-end: the queued message wakes the wait and is injected at once", async () => {
    const model = new RecordingProvider([
      waitRound(60),
      [{ type: "text", delta: "answered" }, { type: "done" }],
    ]);
    const jobs = neverWritingJobs();
    const session = sessionWith(model, jobs);
    const events: { type: string; text?: string }[] = [];
    const ac = new AbortController();
    let steerAt = 0;
    const run = (async () => {
      for await (const event of session.send("go", ac.signal)) {
        events.push(event);
        if (event.type === "tool_start") {
          steerAt = Date.now();
          session.enqueue("answer me");
        }
      }
    })();
    try {
      await until(() => model.seen.length >= 2, 1500);
    } finally {
      ac.abort();
      await run;
    }
    expect((model.at[1] ?? Number.POSITIVE_INFINITY) - steerAt).toBeLessThan(1000);
    const round2 = model.seen[1] ?? [];
    expect(round2.slice(-2).map((m) => `${m.role}: ${String(m.content)}`)).toEqual([
      "tool: [bg-1 · wait interrupted: the user sent a message]",
      "user: answer me",
    ]);
    expect(events.filter((e) => e.type === "steer").map((e) => e.text)).toEqual(["answer me"]);
    expect(events.at(-1)).toMatchObject({ type: "turn_end", reason: "end_turn" });
    expect(jobs.kills).toEqual([]);
  }, 3000);

  test("T7 a cancel during the wait still ends the turn cancelled, with no round 2", async () => {
    const model = new RecordingProvider([
      waitRound(60),
      [{ type: "text", delta: "never" }, { type: "done" }],
    ]);
    const jobs = neverWritingJobs();
    const session = sessionWith(model, jobs);
    const events: { type: string; reason?: string }[] = [];
    const ac = new AbortController();
    for await (const event of session.send("go", ac.signal)) {
      events.push(event);
      if (event.type === "tool_start") {
        ac.abort();
      }
    }
    expect(events.at(-1)).toMatchObject({ type: "turn_end", reason: "cancelled" });
    expect(model.seen).toHaveLength(1);
  }, 3000);

  test("T8 a steer taken back before the wait blocks: no wake, the wait times out", async () => {
    const model = new RecordingProvider([
      waitRound(0.05),
      [{ type: "text", delta: "timed out" }, { type: "done" }],
    ]);
    const jobs = neverWritingJobs();
    const session = sessionWith(model, jobs);
    const events: { type: string; text?: string }[] = [];
    for await (const event of session.send("go")) {
      events.push(event);
      if (event.type === "tool_start") {
        session.enqueue("never sent", undefined, "k1");
        expect(session.unqueue("k1")).toBe(true);
      }
    }
    const round2 = model.seen[1] ?? [];
    expect(round2.some((m) => m.content === "never sent")).toBe(false);
    expect(String(round2.at(-1)?.content)).toMatch(/wait ended at the timeout/);
    expect(events.some((e) => e.type === "steer")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "turn_end", reason: "end_turn" });
  }, 3000);
});

describe("Session.enqueue wakes the turn's tool context (push side)", () => {
  test("T9 a subscribed tool is woken; a throwing listener does not break the enqueue", async () => {
    const woke: string[] = [];
    let subscribed = false;
    let threw = false;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const probe: Tool<{ n: number }> = {
      name: "probe_wait",
      description: "block until a steer lands",
      inputSchema: z.object({ n: z.number() }),
      permission: "none",
      async execute(_input, ctx) {
        expect(ctx.steer).toBeDefined();
        // A broken listener must not make the steer's `enqueue` throw.
        ctx.steer?.onSteer(() => {
          threw = true;
          throw new Error("boom");
        });
        ctx.steer?.onSteer(() => {
          woke.push("woke");
          release();
        });
        subscribed = true;
        await held;
        return { content: "released", isError: false };
      },
    };
    const model = new RecordingProvider([
      [
        { type: "tool_call", toolCall: { id: "c1", name: "probe_wait", arguments: '{"n":1}' } },
        { type: "done" },
      ],
      [{ type: "text", delta: "ok" }, { type: "done" }],
    ]);
    const session = new Session(
      new Agent({ model, tools: new ToolRegistry().register(probe), env: noopEnv }),
    );
    const ac = new AbortController();
    const run = (async () => {
      for await (const _ of session.send("go", ac.signal)) {
        // drain
      }
    })();
    try {
      await until(() => subscribed, 1500);
      session.enqueue("hello");
      await until(() => woke.length === 1 && model.seen.length === 2, 1500);
    } finally {
      ac.abort();
      await run;
    }
    expect(threw).toBe(true);
    expect(woke).toEqual(["woke"]);
    expect(model.seen[1]?.some((m) => m.role === "user" && m.content === "hello")).toBe(true);
  }, 3000);
});
