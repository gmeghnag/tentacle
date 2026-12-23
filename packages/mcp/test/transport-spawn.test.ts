import { describe, expect, test } from "bun:test";
import { type SpawnCall, recordBunSpawn } from "../../../scripts/test/support/fake-bun-spawn.ts";
import { createStdioTransport } from "../src/transport.ts";

describe("MCP stdio spawn", () => {
  test("the server child carries windowsHide", () => {
    const calls: SpawnCall[] = [];
    const restore = recordBunSpawn(calls);
    try {
      const transport = createStdioTransport({ command: "fake-mcp", args: ["--stdio"] });
      transport.close();
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(calls[0]?.options).toMatchObject({ windowsHide: true });
  });
});
