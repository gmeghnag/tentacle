/**
 * The wait flow 54 uses instead of the screen's transient `turn-running`
 * (docs/fix/mobile-turn-error.md, review round 1 finding 2): a failing turn is
 * over in ~3 s, so the flow waits on the daemon's durable truth. The hook's own
 * contract is a poll with a THROWING timeout — never a fixed sleep (AGENTS §9) —
 * so these tests drive its clock and sleep by hand.
 */
import { describe, expect, test } from "bun:test";
import { SETTLED_TIMEOUT_MS, hookFor, untilSettled } from "../e2e/hooks.ts";

describe("untilSettled: the durable wait behind flow 54's `turn-settled`", () => {
  test("returns as soon as the fact is true, and reports how long it waited", async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const answers = [false, false, true];
    const result = await untilSettled(
      async () => {
        clock += 100;
        return answers.shift() === true;
      },
      "the turn",
      {
        now: () => clock,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    expect(result.waitedMs).toBe(300);
    expect(sleeps).toHaveLength(2);
  });

  test("THROWS at the timeout, naming the fact it waited for", async () => {
    let clock = 0;
    await expect(
      untilSettled(
        async () => {
          clock += 1_000;
          return false;
        },
        'the turn "MODELFAIL 401"',
        { now: () => clock, sleep: async () => {} },
      ),
    ).rejects.toThrow(`the turn "MODELFAIL 401" never settled within ${SETTLED_TIMEOUT_MS} ms`);
  });

  test("the hook flow 54's script reads is routed (an unrouted one answers 404)", () => {
    // `hookFor` is given `url.pathname`, so the query is not part of it.
    expect(hookFor("/turn-settled")).toBe("turn-settled");
    expect(hookFor("/not-a-hook")).toBeUndefined();
  });
});
