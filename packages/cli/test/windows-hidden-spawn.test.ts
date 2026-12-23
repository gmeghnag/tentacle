import { describe, expect, test } from "bun:test";
import { type SpawnCall, recordBunSpawn } from "../../../scripts/test/support/fake-bun-spawn.ts";
import { resolveToken } from "../src/flags.ts";

describe("CLI daemon-reachable spawns", () => {
  test("the --token-command child carries windowsHide", async () => {
    const calls: SpawnCall[] = [];
    const restore = recordBunSpawn(calls, "tok\n");
    try {
      expect(await resolveToken(new Map([["token-command", "print-token"]]))).toBe("tok");
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
  });
});
