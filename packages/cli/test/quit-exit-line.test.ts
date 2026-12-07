/**
 * The line a typed `/quit` prints after Ink unmounts is only the runnable
 * command, dimmed on a terminal (docs/fix/exit-resume-line.md). It claims
 * nothing about what the close did, so a refused one cannot be misreported.
 */
import { describe, expect, test } from "bun:test";
import { quitExitLine, settledQuitClose } from "../src/quit-exit.ts";

const id = "ab12cd34-0000-4000-8000-000000000001";

describe("`/quit`'s exit line is just the command", () => {
  test("no colour: the bare command, no escape bytes", () => {
    expect(quitExitLine(id, false)).toBe(`tentacle attach --resume ${id}\n`);
  });

  test("colour: the command dimmed, the newline outside the escape", () => {
    expect(quitExitLine(id, true)).toBe(`\x1b[2mtentacle attach --resume ${id}\x1b[22m\n`);
  });

  test("no close was asked (a plain detach): nothing to say", () => {
    expect(quitExitLine(null, false)).toBeNull();
    expect(quitExitLine(null, true)).toBeNull();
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
