import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { applyTestEnvGuard, testScratchBase } from "./test-env-guard.ts";

// Bun `[test] preload` (bunfig.toml): runs before any test file — once PER FILE
// under `--parallel` (each file gets a fresh env), once per run serially. The
// scratch (HOME, the temp dir) is this file's own and is removed after it:
// `afterAll` here fires after each file in parallel, at the end serially; an
// `exit` handler never fires (docs/fix/process-tests-parallel-flake.md).
const scratch = mkdtempSync(join(testScratchBase(process.platform), "tentacle-test-home-"));
mkdirSync(join(scratch, "tmp"));
applyTestEnvGuard(process.env, scratch);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
