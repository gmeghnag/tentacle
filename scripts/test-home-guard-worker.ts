/**
 * The worker-side half of the test home guard (docs/fix/test-real-home, fix
 * round 1). A `Worker` is a fresh realm: its default env comes from the OS (not
 * the guard's mutated `process.env`), and the parent's `node:os` mock does not
 * reach it — measured, `process.env.HOME`, `os.homedir()`,
 * `userInfo().homedir`, a CJS `require("node:os")` and a default-env child all
 * answered the developer's home. `applyHomeGuard`'s `Worker` wrapper makes
 * every worker preload THIS module with the file's scratch in
 * `TENTACLE_TEST_HOME`, so the same patch applies inside the worker.
 *
 * `import.meta.path` is the preload for a worker THIS realm starts, so a nested
 * worker is guarded too.
 */
import { WORKER_SCRATCH_ENV, applyRealmGuard } from "./test-home-guard.ts";

const scratch = process.env[WORKER_SCRATCH_ENV] || process.env.HOME || process.env.USERPROFILE;

// An explicit worker env with no home at all is the caller's own choice (the
// same contract an explicit spawn `env` gets): leave that realm as configured.
if (scratch) applyRealmGuard(scratch, { preloadPath: import.meta.path });
