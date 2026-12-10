import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "@tentacle/core";

// Refresh at the third message (docs/feat/session-title-refresh.md), pure part.
// Loaded dynamically: on a tree without it every case fails on its assertion.
type Mod = Record<string, unknown>;
const mod: Mod = await import("../src/session-title.ts").catch(() => ({}));
const fn = <T extends (...args: never[]) => unknown>(name: string): T => {
  const f = mod[name];
  expect(typeof f).toBe("function");
  return f as T;
};

const user = (content: string): ChatMessage => ({ role: "user", content });
const asst = (content: string): ChatMessage => ({ role: "assistant", content });
const summary = {
  role: "user",
  content: "summary",
  compacted: { fromTokens: 10, toTokens: 2 },
} as ChatMessage;
const note: ChatMessage = { role: "user", content: "n", note: { kind: "still_running" } };
const three = [user("ciao"), asst("a1"), user("b"), asst("a2"), user("c"), asst("a3")];

interface JobArgs {
  state: unknown;
  messages: readonly ChatMessage[];
  failures: number;
  inFlight: boolean;
  closed: boolean;
  refreshArmed: boolean;
}
const base: JobArgs = {
  state: { source: "model", text: "T" },
  messages: three,
  failures: 0,
  inFlight: false,
  closed: false,
  refreshArmed: true,
};
const job = (over: Partial<JobArgs>) =>
  fn<(a: JobArgs) => string | null>("titleJob")({ ...base, ...over });

describe("title refresh (pure)", () => {
  test("P1 titleJob: first / refresh / null", () => {
    expect(job({ state: { source: "auto" }, messages: three.slice(0, 2) })).toBe("first");
    expect(job({})).toBe("refresh");
    expect(job({ messages: three.slice(0, 4) })).toBeNull();
    expect(job({ refreshArmed: false })).toBeNull();
    expect(job({ state: { source: "user", text: "U" } })).toBeNull();
    expect(job({ inFlight: true })).toBeNull();
    expect(job({ closed: true })).toBeNull();
    expect(job({ failures: 2 })).toBeNull();
    // notes and a compaction summary are not real user messages
    expect(
      job({ messages: [user("a"), asst("x"), user("b"), note, summary, asst("y")] }),
    ).toBeNull();
  });

  test("P2 refreshPast", () => {
    const past = fn<(m: readonly ChatMessage[]) => boolean>("refreshPast");
    expect(past(three.slice(0, 4))).toBe(false);
    expect(past(three)).toBe(true);
    expect(past([summary, user("a"), asst("x")])).toBe(true);
  });

  test("P3 refreshInput / refreshRequest", () => {
    const input =
      fn<(m: readonly ChatMessage[]) => { users: string[]; lastReply: string } | null>(
        "refreshInput",
      );
    const many: ChatMessage[] = [];
    for (let i = 0; i < 8; i++) many.push(user(`u${i}${"x".repeat(900)}`), asst(`r${i}`));
    const got = input(many);
    expect(got?.users.length).toBe(6);
    expect(got?.users[0]?.length).toBe(600);
    expect(got?.users[0]?.startsWith("u0")).toBe(true);
    expect(got?.lastReply).toBe("r7");
    expect(input([user("a")])).toBeNull();
    const req = fn<(i: unknown) => Record<string, unknown>>("refreshRequest")({
      users: ["one", "two"],
      lastReply: "last",
    });
    const first = fn<(i: unknown) => Record<string, unknown>>("titleRequest")({
      firstUser: "a",
      firstReply: "b",
    });
    for (const k of ["maxTokens", "reasoning", "priority", "tools"]) {
      expect(req[k]).toEqual(first[k]);
    }
    const content = (req.messages as { content: string }[])[1]?.content ?? "";
    expect(content.indexOf("one")).toBeLessThan(content.indexOf("two"));
    expect(content).toContain("last");
  });

  test("P4 applyRefreshed replaces model, never user", () => {
    const apply = fn<(s: unknown, t: string) => unknown>("applyRefreshed");
    expect(apply({ source: "model", text: "A" }, "B")).toEqual({ source: "model", text: "B" });
    const u = { source: "user", text: "U" };
    expect(apply(u, "B")).toBe(u);
  });
});
