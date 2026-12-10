// Spawned by scripts/test/env-guard.test.ts (T3): reports the scratch this file
// ran under, so the parent can check that it is gone after the run.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";

test("the scratch exists while the file runs", () => {
  const seen = { tmp: tmpdir(), home: process.env.HOME ?? "" };
  expect(existsSync(seen.tmp)).toBe(true);
  console.log(`SCRATCH-SEEN ${JSON.stringify(seen)}`);
});
