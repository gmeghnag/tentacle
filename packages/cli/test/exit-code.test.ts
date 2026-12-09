import { describe, expect, test } from "bun:test";
import { SIGNAL_EXIT_CODE } from "@tentacle/core";
import { EXIT, oneshotExit } from "../src/exit-code.ts";
import { createVoice } from "../src/say.ts";

describe("exit codes", () => {
  test("the four codes", () => {
    expect(EXIT).toEqual({ ok: 0, failed: 1, usage: 2, interrupted: 130 });
  });

  test("interrupted is the SIGINT code", () => {
    expect(EXIT.interrupted as number).toBe(SIGNAL_EXIT_CODE.SIGINT);
  });

  test("oneshotExit: aborted wins, else failed", () => {
    expect(oneshotExit({ aborted: true, failed: true })).toBe(130);
    expect(oneshotExit({ aborted: true, failed: false })).toBe(130);
    expect(oneshotExit({ aborted: false, failed: true })).toBe(1);
    expect(oneshotExit({ aborted: false, failed: false })).toBe(0);
  });

  test("a usage synopsis only goes with exit 2 (type-level)", () => {
    const say = createVoice({ colour: false, format: "text" });
    // @ts-expect-error a usage error is exit 2, never 1
    say.error("usage.invalid", { what: "x", usage: "u", exit: 1 });
  });
});
