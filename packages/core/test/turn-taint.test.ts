/**
 * docs/feat/turn-taint.md D1: the pure turn-taint module. `ESCALATE_AFTER_WEB`
 * is pinned here — the ONE place a relaxation of the owner's provisional rule
 * (Q3, 2026-12-17) is reviewed.
 */
import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../src/model.ts";
import {
  ESCALATE_AFTER_WEB,
  type RiskClass,
  TAINT_SOURCES_CAP,
  TurnTaints,
  escalatesAfterWeb,
  historyTaint,
  taintNote,
} from "../src/turn-taint.ts";

const tainted = { sources: ["example.com"] };

describe("ESCALATE_AFTER_WEB (owner Q3, orchestrator O1)", () => {
  test("is exactly the O1 set", () => {
    expect([...ESCALATE_AFTER_WEB].sort() as string[]).toEqual(
      ["chord", "clipboard_write", "delete", "launch", "pay", "publish", "send", "terminal"].sort(),
    );
  });

  test("escalates each listed class in a tainted turn", () => {
    for (const risk of ESCALATE_AFTER_WEB) {
      expect(escalatesAfterWeb(risk, tainted)).toBe(true);
    }
  });

  test("never escalates in a clean turn (undefined or empty)", () => {
    for (const risk of ESCALATE_AFTER_WEB) {
      expect(escalatesAfterWeb(risk, undefined)).toBe(false);
      expect(escalatesAfterWeb(risk, { sources: [] })).toBe(false);
    }
  });

  test("the left-out classes never escalate, even tainted", () => {
    const left: RiskClass[] = ["close", "confirm", "consent", "submit"];
    for (const risk of left) {
      expect(escalatesAfterWeb(risk, tainted)).toBe(false);
    }
  });

  test("an injected set replaces the default", () => {
    expect(escalatesAfterWeb("close", tainted, new Set<RiskClass>(["close"]))).toBe(true);
    expect(escalatesAfterWeb("send", tainted, new Set<RiskClass>(["close"]))).toBe(false);
  });
});

describe("taintNote", () => {
  test("names one, two, or two and the count of the rest", () => {
    expect(taintNote({ sources: ["example.com"] })).toBe("after reading example.com");
    expect(taintNote({ sources: ["a.com", "b.com"] })).toBe("after reading a.com, b.com");
    expect(taintNote({ sources: ["a.com", "b.com", "c.com", "d.com"] })).toBe(
      "after reading a.com, b.com and 2 more",
    );
  });
});

describe("TurnTaints — keyed by (session, turn)", () => {
  test("a steer (same turn) keeps the taint", () => {
    const store = new TurnTaints();
    store.mark("s", "t1", "example.com");
    expect(store.view("s", "t1")).toEqual({ sources: ["example.com"] });
    expect(store.view("s", "t1")).toEqual({ sources: ["example.com"] });
  });

  test("a new turn id is clean, and its mark replaces the stale entry", () => {
    const store = new TurnTaints();
    store.mark("s", "t1", "example.com");
    expect(store.view("s", "t2")).toBeUndefined();
    store.mark("s", "t2", "other.org");
    expect(store.view("s", "t2")).toEqual({ sources: ["other.org"] });
    expect(store.view("s", "t1")).toBeUndefined();
  });

  test("sessions are independent", () => {
    const store = new TurnTaints();
    store.mark("s1", "t", "example.com");
    expect(store.view("s2", "t")).toBeUndefined();
  });

  test("turnFinished drops only a matching turn", () => {
    const store = new TurnTaints();
    store.mark("s", "t1", "example.com");
    store.turnFinished("s", "t0");
    expect(store.view("s", "t1")).toEqual({ sources: ["example.com"] });
    store.turnFinished("s", "t1");
    expect(store.view("s", "t1")).toBeUndefined();
  });

  test("dedupes and caps the sources", () => {
    const store = new TurnTaints();
    for (let i = 0; i < 20; i++) {
      store.mark("s", "t", `site${i % 12}.com`);
    }
    store.mark("s", "t", "site0.com");
    const view = store.view("s", "t");
    expect(view?.sources.length).toBe(TAINT_SOURCES_CAP);
    expect(new Set(view?.sources).size).toBe(TAINT_SOURCES_CAP);
  });

  test("an empty turn id is a key like any other: tainted once marked (fail closed)", () => {
    const store = new TurnTaints();
    store.mark("s", "", "example.com");
    expect(store.view("s", "")).toEqual({ sources: ["example.com"] });
  });

  test("a blank source still taints, as «a web page»", () => {
    const store = new TurnTaints();
    store.mark("s", "t", " ");
    expect(store.view("s", "t")).toEqual({ sources: ["a web page"] });
  });
});

describe("historyTaint — the restart fallback (O6)", () => {
  const user: ChatMessage = { role: "user", content: "go" };
  const read: ChatMessage = {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "c1", name: "browser_read", arguments: "{}" }],
  };
  const result: ChatMessage = { role: "tool", content: "page", toolCallId: "c1" };
  const other: ChatMessage = {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "c2", name: "fs_read", arguments: "{}" }],
  };

  test("a browser_* call after the last user message taints", () => {
    expect(historyTaint([user, read, result])).toEqual({ sources: ["a web page"] });
  });

  test("a browser_* call before the last user message does not", () => {
    expect(historyTaint([user, read, result, user, other])).toBeUndefined();
  });

  test("undefined or browser-free history is clean", () => {
    expect(historyTaint(undefined)).toBeUndefined();
    expect(historyTaint([user, other])).toBeUndefined();
  });

  test("view adds the history's taint to a fresh turn (only ever adds)", () => {
    const store = new TurnTaints();
    expect(store.view("s", "resumed", [user, read, result])).toEqual({ sources: ["a web page"] });
    store.mark("s", "resumed", "example.com");
    expect(store.view("s", "resumed", [user, read, result])).toEqual({
      sources: ["example.com", "a web page"],
    });
  });
});
