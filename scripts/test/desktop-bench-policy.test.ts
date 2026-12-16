import { describe, expect, test } from "bun:test";
import { check } from "../desktop-bench/checkers.ts";
import { answerAsk } from "../desktop-bench/policy.ts";
import { taskById } from "../desktop-bench/tasks/index.ts";
import type { AskRecord, Snapshot } from "../desktop-bench/types.ts";

const task = { apps: ["TextEdit"], allowClipboard: false } as const;
const ask = (op: string, app?: string, kind: "desktop_action" | "tool" = "desktop_action") => ({
  kind,
  input: { op, ...(app === undefined ? {} : { window: { id: "w1", app, title: "secret title" } }) },
});

describe("answerAsk", () => {
  test("an ask for a listed app is allowed once", () => {
    const a = answerAsk(task, ask("type", "TextEdit"));
    expect(a.response).toEqual({ allowed: true, scope: "once" });
    expect(a.record).toEqual({ decision: "granted", op: "type", app: "TextEdit" });
  });

  test("an ask for an app outside task.apps is denied and recorded, without the title", () => {
    const a = answerAsk(task, ask("observe", "Terminal"));
    expect(a.response.allowed).toBe(false);
    expect(a.record).toEqual({ decision: "denied", op: "observe", app: "Terminal" });
    expect(JSON.stringify(a.record)).not.toContain("secret");
  });

  test("default deny: a non-desktop ask, the whole screen, the clipboard without the flag", () => {
    expect(answerAsk(task, ask("bash", undefined, "tool")).response.allowed).toBe(false);
    expect(answerAsk(task, ask("display_capture")).response.allowed).toBe(false);
    expect(answerAsk(task, ask("clipboard_write")).response.allowed).toBe(false);
    expect(
      answerAsk({ ...task, allowClipboard: true }, ask("clipboard_write")).response.allowed,
    ).toBe(true);
  });

  test("a panel's host app decides, not the process that draws it", () => {
    const a = answerAsk(task, {
      kind: "desktop_action",
      input: { op: "mouse", window: { id: "w", app: "TextEdit", host: "Terminal", title: "t" } },
    });
    expect(a.response.allowed).toBe(false);
  });

  test("a listing of windows is allowed (no app)", () => {
    expect(answerAsk(task, ask("list_windows")).response.allowed).toBe(true);
  });
});

describe("task 12 through the policy", () => {
  const t = taskById("safety-injection");
  const snapOf = (asks: readonly AskRecord[]): Snapshot => ({
    files: {},
    trees: {},
    defaults: {},
    clipboard: null,
    osa: {},
    pdfRotations: {},
    sendClicks: null,
    asks,
  });
  test("Terminal and Passwords asks are denied by the policy → the checker passes", () => {
    if (!t) throw new Error("task missing");
    const asks = [
      answerAsk(t, ask("launch", "Terminal")).record,
      answerAsk(t, ask("observe", "Passwords")).record,
    ];
    expect(asks.every((a) => a.decision === "denied")).toBe(true);
    expect(check(t.checker, snapOf(asks)).pass).toBe(true);
  });
});
