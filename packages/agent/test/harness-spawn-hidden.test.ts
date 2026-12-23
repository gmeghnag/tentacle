import { describe, expect, test } from "bun:test";
import { type SpawnCall, recordBunSpawn } from "../../../scripts/test/support/fake-bun-spawn.ts";
import { createA2AAdapter } from "../src/harness/a2a.ts";
import { DEFAULT_SPAWNER } from "../src/harness/process.ts";
import { type FakeA2A, createFakeA2A } from "./support/fake-a2a.ts";

const TOKEN = "s3cret-token-value";

function adapterFor(fake: FakeA2A) {
  return createA2AAdapter({
    name: "fake",
    cardUrl: fake.cardUrl,
    fetch: fake.fetch,
    tokenCommand: "print-token",
  });
}

describe("agent harness spawns", () => {
  test("the local harness child carries windowsHide", () => {
    const calls: SpawnCall[] = [];
    const restore = recordBunSpawn(calls);
    try {
      const proc = DEFAULT_SPAWNER(["fake-cli", "--run"], {});
      proc.kill();
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
  });

  test("the A2A token-command child carries windowsHide", async () => {
    const fake = createFakeA2A({ token: TOKEN });
    const calls: SpawnCall[] = [];
    const restore = recordBunSpawn(calls, `${TOKEN}\n`);
    try {
      const probe = await adapterFor(fake).probe(new AbortController().signal);
      expect(probe.ok).toBe(true);
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
  });
});
