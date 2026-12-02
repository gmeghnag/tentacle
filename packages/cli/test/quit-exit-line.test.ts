/**
 * The `[remote]` line a typed `/quit` prints after Ink unmounts: the TRUTH about
 * what its `session/close{ifLast}` did (docs/feat/session-verbs.md D3, review
 * round 4 MEDIUM 2). It used to claim «ended and archived» whenever a close had
 * been ASKED for — including an `ifLast` close the daemon refused because the
 * phone was still attached, where the session keeps running for it.
 */
import { describe, expect, test } from "bun:test";
import { quitExitLine, settledQuitClose } from "../src/quit-exit.ts";

const id = "ab12cd34-0000-4000-8000-000000000001";

describe("`/quit`'s exit line says what the daemon ACTUALLY did", () => {
  test("closed: ended and archived, and how to reopen it", () => {
    expect(quitExitLine({ id, closed: true })).toBe(
      `[remote] session ${id} ended and archived — reopen: tentacle attach --resume ${id} (or /sessions)\n`,
    );
  });

  test("an `ifLast` close the daemon REFUSED: the session stays open for the other client", () => {
    // RED before the fix: main.ts printed «ended and archived» for every asked
    // close, this test's first assertion included. Mutation: `quitExitLine`
    // ignoring `closed` (the pre-fix line) → this fails.
    const line = quitExitLine({ id, closed: false }) ?? "";
    expect(line).not.toContain("ended and archived");
    expect(line).toContain(`left session ${id}`);
    expect(line).toContain("stays open");
    expect(line).toContain(`tentacle attach --resume ${id}`);
  });

  test("no close was asked (a plain detach): nothing to say", () => {
    expect(quitExitLine(null)).toBeNull();
  });

  test("the answer is bounded and never rejects: a wedged daemon cannot hold the exit", async () => {
    // Mutation: `settledQuitClose` = the bare promise → the first case hangs.
    const never = new Promise<boolean>(() => {});
    expect(await settledQuitClose(never, 20)).toBe(false);
    expect(await settledQuitClose(Promise.resolve(true), 20)).toBe(true);
    // A close that failed outright is the same "not confirmed ended".
    expect(await settledQuitClose(Promise.reject(new Error("link down")), 20)).toBe(false);
  });
});
