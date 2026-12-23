import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnRelayProcess } from "../src/relay.ts";

describe("spawnRelayProcess", () => {
  test("the detached relay child carries windowsHide (no console window on Windows)", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-hidden-"));
    const seen: Record<string, unknown>[] = [];
    const fake = ((_cmd: string, _args: string[], options: Record<string, unknown>) => {
      seen.push(options);
      return { once: () => {}, unref: () => {} };
    }) as never;
    spawnRelayProcess(join(dir, "spec.json"), dir, dir, fake);
    expect(seen.length).toBe(1);
    expect(seen[0]).toMatchObject({ detached: true, windowsHide: true });
  });
});
