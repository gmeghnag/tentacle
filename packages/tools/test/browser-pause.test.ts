// feat/browser-person-pause D1 (T1): which browser acts are watched, and the four texts.
import { describe, expect, test } from "bun:test";
import { BROWSER_PAUSE_APP, browserPauseText, watchedAct } from "../src/browser-pause.ts";

describe("watchedAct", () => {
  test("an act with no ask, or a rule's answer, is watched; a person's answer is not", () => {
    expect(watchedAct("none")).toBe(true);
    expect(watchedAct("rule")).toBe(true);
    expect(watchedAct("person")).toBe(false);
  });
});

describe("browserPauseText", () => {
  test("waited, then resumed: not done, re-observe", () => {
    const text = browserPauseText("resumed", "pointer", false);
    expect(text).toStartWith("not done: the person took control (you moved the mouse)");
    expect(text).toContain("This action was not performed.");
    expect(text).toContain("browser_read or browser_shot");
  });

  test("waited, then stopped: not done, every action asks", () => {
    const text = browserPauseText("stopped", "key", false);
    expect(text).toBe(
      "not done: the person stopped browser actions (you pressed a key). Every browser action in this turn now asks them first.",
    );
  });

  test("cut during the act, resumed: it completed, read again", () => {
    const text = browserPauseText("resumed", "click", true);
    expect(text).toContain(
      "(you clicked) while this action ran and then chose Resume: it completed",
    );
    expect(text).toContain("read it again before the next step");
    expect(text).not.toContain("not done");
  });

  test("cut during the act, stopped: it completed, every action asks", () => {
    const text = browserPauseText("stopped", undefined, true);
    expect(text).toContain("(you used the computer) while this action ran and then chose Stop");
    expect(text).toContain("every browser action in this turn now asks them first");
  });

  test("the chip's app label", () => {
    expect(BROWSER_PAUSE_APP).toBe("Chrome");
  });
});
