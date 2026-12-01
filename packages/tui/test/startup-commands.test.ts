// docs/feat/remote-access-pair.md OD5/OD6: which startup commands, and when.
import { describe, expect, test } from "bun:test";
import { nextStartup, startupCommands } from "../src/startup-commands.ts";

describe("startupCommands", () => {
  test("worker: /remote-control then /pair, in that order", () => {
    expect(startupCommands({ remoteControl: true, pair: true }, "worker")).toEqual([
      "/remote-control",
      "/pair",
    ]);
    expect(startupCommands({ remoteControl: false, pair: false }, "worker")).toEqual([]);
  });

  test("a session that starts on the daemon drops /remote-control (already satisfied)", () => {
    // Mutation: keep /remote-control on a daemon start → a second hop is asked.
    expect(startupCommands({ remoteControl: true, pair: false }, "daemon")).toEqual([]);
    expect(startupCommands({ remoteControl: true, pair: true }, "daemon")).toEqual(["/pair"]);
  });
});

describe("nextStartup", () => {
  test("/pair waits while the hop is in flight or queued, then goes", () => {
    // Mutation: ignore hopBusy (dispatch both at once) → /pair while hopping.
    const queue = ["/pair"];
    expect(nextStartup(queue, { hopBusy: true, pairOpen: false })).toBeNull();
    expect(nextStartup(queue, { hopBusy: false, pairOpen: false })).toBe("/pair");
  });

  test("nothing while a /pair view is open; null on an empty queue", () => {
    expect(nextStartup(["/pair"], { hopBusy: false, pairOpen: true })).toBeNull();
    expect(nextStartup([], { hopBusy: false, pairOpen: false })).toBeNull();
  });
});
