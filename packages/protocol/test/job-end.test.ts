import { describe, expect, test } from "bun:test";
import { ChatMessageSchema } from "../src/session.ts";
import { SessionUpdateSchema } from "../src/updates.ts";

// docs/fix/job-end-parity.md: the end facts are additive and fail-soft.
const noted = (end: unknown) =>
  ChatMessageSchema.parse({
    role: "user",
    content: "x",
    note: { kind: "subagent_report", id: "sa-1", end },
  }).note;

describe("note.end", () => {
  test("a good one is kept", () => {
    const end = { stopReason: "error", description: "d", why: "w" };
    expect(noted(end)).toEqual({ kind: "subagent_report", id: "sa-1", end });
  });

  test("a bad one is dropped ALONE: kind and id stay (the ledger needs the id)", () => {
    for (const end of [{ why: "w".repeat(2001) }, { exitCode: "1" }, "nope"]) {
      const note = noted(end);
      expect(note?.kind).toBe("subagent_report");
      expect(note?.id).toBe("sa-1");
      expect(note?.end).toBeUndefined();
    }
  });
});

test("a frame with a very long `agent.error` still parses", () => {
  const parsed = SessionUpdateSchema.parse({
    type: "background_exit",
    jobId: "sa-1",
    command: "c",
    status: "exited",
    exitCode: null,
    agent: { stopReason: "error", toolUses: 0, error: "e".repeat(100_000) },
  });
  expect(parsed.type === "background_exit" && parsed.agent?.error?.length).toBe(100_000);
});
