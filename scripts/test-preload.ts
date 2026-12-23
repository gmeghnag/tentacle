import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { applyTestEnvGuard, testScratchBase, testTmpDir } from "./test-env-guard.ts";
import { applyHomeGuard } from "./test-home-guard.ts";
import { installSpawnRetry } from "./test-spawn-retry.ts";

// Bun `[test] preload` (bunfig.toml): runs before any test file — once PER FILE
// under `--parallel` (each file gets a fresh env), once per run serially. The
// scratch (HOME) and its sibling temp dir are this file's own and is removed after it:
// `afterAll` here fires after each file in parallel, at the end serially; an
// `exit` handler never fires (docs/fix/process-tests-parallel-flake.md).
const scratch = mkdtempSync(join(testScratchBase(process.platform), "tentacle-test-home-"));
const tmp = testTmpDir(scratch);
mkdirSync(tmp);
const { liveDocker } = applyTestEnvGuard(process.env, scratch);
applyHomeGuard(scratch, { liveDocker });
// Bun on Linux sometimes throws epoll_ctl EINVAL/EBADF from a spawn (docs/library-bugs.md):
// every test spawn retries ONLY that throw, bounded. Test-only; product code is untouched.
installSpawnRetry();
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(tmp, { recursive: true, force: true });
});
