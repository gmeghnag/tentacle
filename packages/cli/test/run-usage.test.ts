/** docs/feat/shell-wait-and-usage.md B5: the one-shot's `[usage]` line. */
import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@tentacle/agent";
import type { KnownLogEntry } from "@tentacle/protocol";
import { AnswerSplit } from "../src/render.ts";
import { RunUsage } from "../src/run-usage.ts";

function usage(
  promptTokens: number,
  completionTokens: number,
  cached?: number,
  final = false,
): AgentEvent {
  return {
    type: "usage",
    usage: {
      promptTokens,
      completionTokens,
      ...(cached !== undefined ? { cachedPromptTokens: cached } : {}),
    },
    ...(final ? { final: true as const } : { round: 0 }),
  };
}

function run(events: AgentEvent[]): RunUsage {
  const u = new RunUsage(() => 0);
  for (const e of events) {
    u.push(e);
  }
  return u;
}

describe("RunUsage (B5)", () => {
  test("sums every round, the forced final report included; full cache split", () => {
    const u = run([usage(100, 10, 80), usage(200, 20, 150), usage(50, 5, 40, true)]);
    expect(u.line(134_249)).toBe(
      "[usage] rounds=3 prompt=350 cached=270 completion=35 wall=134.2s",
    );
  });

  test("no round reported a cache split → cached=—, never 0", () => {
    expect(run([usage(100, 10), usage(100, 10)]).line(1000)).toBe(
      "[usage] rounds=2 prompt=200 cached=— completion=20 wall=1.0s",
    );
  });

  test("some rounds reported it → the sum plus cachedRounds=k/n", () => {
    expect(run([usage(100, 10, 50), usage(100, 10), usage(100, 10, 30)]).line(2500)).toBe(
      "[usage] rounds=3 prompt=300 cached=80 completion=30 wall=2.5s cachedRounds=2/3",
    );
  });

  test("sub-agent fields only when there were sub-agent rounds", () => {
    const events: AgentEvent[] = [
      usage(100, 10, 0),
      { type: "subagent_usage", id: "c1", promptTokens: 40, completionTokens: 4 },
      { type: "subagent_usage", id: "c1", promptTokens: 60, completionTokens: 6 },
      { type: "text", delta: "x" },
    ];
    expect(run(events).line(0)).toBe(
      "[usage] rounds=1 prompt=100 cached=0 completion=10 wall=0.0s subagentRounds=2 subagentPrompt=100 subagentCompletion=10",
    );
  });

  test("no usage event at all → the provider reported none", () => {
    expect(run([{ type: "text", delta: "hi" }]).line(3000)).toBe(
      "[usage] rounds=0 (the provider reported no usage) wall=3.0s",
    );
  });
});

describe("RunUsage.pushLog (docs/feat/oneshot-session-log.md)", () => {
  const logEntry = (id: string, p: number, c: number, cached?: number): KnownLogEntry =>
    ({
      type: "usage",
      critical: false,
      seq: 1,
      id,
      ts: 1,
      round: 0,
      promptTokens: p,
      completionTokens: c,
      ...(cached !== undefined ? { cachedPromptTokens: cached } : {}),
    }) as unknown as KnownLogEntry;

  test("log rows beat the live rows (the live update has no cache split)", () => {
    // Mutation: always total `this.rows` → cached=— instead of 60.
    const u = run([usage(100, 10)]);
    u.pushLog([logEntry("a/1", 100, 10, 60)]);
    expect(u.line(1000)).toBe("[usage] rounds=1 prompt=100 cached=60 completion=10 wall=1.0s");
  });

  test("the same entry presented twice counts once", () => {
    // Mutation: drop the id guard → rounds=2.
    const u = new RunUsage(() => 0);
    u.pushLog([logEntry("a/1", 100, 10, 60)]);
    u.pushLog([logEntry("a/1", 100, 10, 60), logEntry("a/2", 50, 5, 20)]);
    expect(u.line(1000)).toContain("rounds=2 prompt=150 cached=80 completion=15");
  });

  test("no log rows → the live rows", () => {
    const u = run([usage(100, 10, 80)]);
    u.pushLog([{ type: "title" } as unknown as KnownLogEntry]);
    expect(u.line(1000)).toContain("rounds=1 prompt=100 cached=80");
  });
});

describe("AnswerSplit.trailer (B5)", () => {
  test("adds a newline only when stderr is mid-line", () => {
    const split = new AnswerSplit();
    expect(split.trailer("[usage] x\n")).toBe("[usage] x\n");
    // A shared terminal with a mid-line answer: the line must not glue to it.
    const mid = new AnswerSplit(true);
    mid.push({ type: "text", delta: "answer without newline" });
    expect(mid.trailer("[usage] x\n")).toBe("\n[usage] x\n");
  });
});
