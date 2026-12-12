/**
 * docs/feat/mobile-demo-mode.md T1: every scripted frame parses with its
 * `@tentacle/protocol` schema, so the demo can never drift from what a real
 * daemon sends. Mutation: corrupt one field (e.g. a `turn_end` with
 * `stopReason: "done"`) → red.
 */
import { describe, expect, test } from "bun:test";
import { canonicalChartJson, validateChartSpec } from "@tentacle/core";
import {
  ArtifactMetaSchema,
  ChatMessageSchema,
  PermissionRequestUpdateSchema,
  SessionUpdateSchema,
} from "@tentacle/protocol";
import {
  DEMO_CHART,
  DEMO_HISTORY,
  type DemoStep,
  demoCancelled,
  demoChartBytes,
  demoChartMeta,
  demoReplyTurn,
  demoTourTurn,
} from "../src/demo/demo-script.ts";
import { sha256Hex } from "../src/hash.ts";

const bytes = demoChartBytes();
const META = demoChartMeta(sha256Hex(bytes), bytes.length, 1_700_000_000_000);

function parsesAll(steps: readonly DemoStep[]): void {
  for (const step of steps) {
    const parsed = SessionUpdateSchema.safeParse(step.update);
    if (!parsed.success) {
      throw new Error(`${step.update.type}: ${parsed.error.message}`);
    }
    // A strip schema drops unknown fields: what we send must survive the parse whole.
    expect(parsed.data).toEqual(step.update);
    expect(step.delayMs).toBeGreaterThanOrEqual(0);
  }
}

describe("demo script (T1)", () => {
  test("history messages parse as wire ChatMessages", () => {
    for (const message of DEMO_HISTORY) {
      expect(ChatMessageSchema.parse(message)).toEqual(message);
    }
  });

  test("the tour turn: lead, ask, allowed and denied branches parse", () => {
    const tour = demoTourTurn("t1", "Show me the week", META);
    parsesAll(tour.lead);
    parsesAll(tour.allowed);
    parsesAll(tour.denied);
    const ask = { ...tour.ask, requestId: "r1" };
    expect(PermissionRequestUpdateSchema.parse(ask)).toEqual(ask);
    // Each branch starts/ends the turn exactly once.
    expect(tour.lead[0]?.update).toEqual({
      type: "turn_start",
      turnId: "t1",
      prompt: "Show me the week",
    });
    expect(tour.allowed.at(-1)?.update.type).toBe("turn_end");
    expect(tour.denied.at(-1)?.update.type).toBe("turn_end");
  });

  test("the later reply and a cancel parse", () => {
    parsesAll(demoReplyTurn("t2", "hello"));
    expect(SessionUpdateSchema.parse(demoCancelled("t2"))).toEqual(demoCancelled("t2"));
  });

  test("the chart is a valid spec, its bytes the canonical JSON, its meta a valid record", () => {
    const validation = validateChartSpec(DEMO_CHART);
    expect(validation.ok).toBe(true);
    if (validation.ok) {
      expect(new TextDecoder().decode(bytes)).toBe(canonicalChartJson(validation.spec));
    }
    expect(ArtifactMetaSchema.parse(META)).toEqual(META);
  });
});
