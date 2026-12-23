/**
 * docs/feat/browser-asks-simplify.md R3-5 / R4-4: the extension's «Ferma» is never
 * silently lost. The worker sends `{event:"stop"}` and waits (2 s) for the hub's
 * `stop_result`; the popup and the badge say one of three things.
 */
import { describe, expect, test } from "bun:test";
import { STOP_WAIT_MS, createStopper, stopWords } from "../src/stop.js";

const NOT_DELIVERED = "Not delivered: update tentacle, or press Esc in the terminal";

describe("«Ferma»: the words", () => {
  test("turns cancelled → «Stopped (N turns)», badge ■", () => {
    expect(stopWords({ cancelled: 2, daemons: 1, reported: 1 })).toEqual({
      badge: "■",
      text: "Stopped (2 turns)",
    });
    expect(stopWords({ cancelled: 1, daemons: 2, reported: 2 }).text).toBe("Stopped (1 turn)");
  });

  test("every daemon reported, none was running → «Nothing was running in Chrome», badge –", () => {
    expect(stopWords({ cancelled: 0, daemons: 1, reported: 1 })).toEqual({
      badge: "–",
      text: "Nothing was running in Chrome",
    });
    expect(stopWords({ cancelled: 0, daemons: 0, reported: 0 }).text).toBe(
      "Nothing was running in Chrome",
    );
  });

  test("an older daemon did not report, or no result at all → «Not delivered», badge !", () => {
    expect(stopWords({ cancelled: 0, daemons: 2, reported: 1 })).toEqual({
      badge: "!",
      text: NOT_DELIVERED,
    });
    expect(stopWords(undefined)).toEqual({ badge: "!", text: NOT_DELIVERED });
    // Even with a turn stopped: someone may still be running.
    expect(stopWords({ cancelled: 1, daemons: 2, reported: 1 }).text).toBe(NOT_DELIVERED);
  });
});

describe("«Ferma»: the round trip", () => {
  const timers = () => {
    const armed: { fn: () => void; ms: number; cleared: boolean }[] = [];
    return {
      armed,
      set: ((fn: () => void, ms: number) => {
        const t = { fn, ms, cleared: false };
        armed.push(t);
        return t;
      }) as never,
      clear: ((t: { cleared: boolean }) => {
        t.cleared = true;
      }) as never,
    };
  };

  test("sent to the hub; the hub's result answers it", async () => {
    const sent: unknown[] = [];
    const t = timers();
    const s = createStopper({
      send: (m) => {
        sent.push(m);
        return true;
      },
      setTimer: t.set,
      clearTimer: t.clear,
    });
    const words = s.press();
    expect(sent).toEqual([{ event: "stop" }]);
    expect(s.onMessage({ event: "stop_result", cancelled: 1, daemons: 1, reported: 1 })).toBe(true);
    expect((await words).text).toBe("Stopped (1 turn)");
    expect(t.armed[0]?.cleared).toBe(true);
  });

  test("no result within 2 s (an older hub drops the event) → «Not delivered»", async () => {
    const t = timers();
    const s = createStopper({ send: () => true, setTimer: t.set, clearTimer: t.clear });
    const words = s.press();
    expect(t.armed[0]?.ms).toBe(STOP_WAIT_MS);
    expect(STOP_WAIT_MS).toBe(2000);
    t.armed[0]?.fn();
    expect((await words).text).toBe(NOT_DELIVERED);
    // A result that comes after is nobody's.
    expect(s.onMessage({ event: "stop_result", cancelled: 1, daemons: 1, reported: 1 })).toBe(
      false,
    );
  });

  test("no link to the host at all → «Not delivered» at once", async () => {
    const t = timers();
    const s = createStopper({ send: () => false, setTimer: t.set, clearTimer: t.clear });
    expect((await s.press()).text).toBe(NOT_DELIVERED);
    expect(t.armed).toEqual([]);
  });

  test("other messages are not a result", () => {
    const s = createStopper({ send: () => true });
    expect(s.onMessage({ id: 3, op: "tabs" })).toBe(false);
    expect(s.onMessage({ event: "stop_result", cancelled: 0, daemons: 0, reported: 0 })).toBe(
      false,
    );
  });
});
