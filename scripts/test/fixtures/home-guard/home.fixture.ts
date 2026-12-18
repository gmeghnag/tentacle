// Spawned by scripts/test/test-home-guard.test.ts: a FRESH process (serial and
// --parallel) whose preload must answer the scratch on every route, also when
// the driver started it with `HOME` already set.
import { expect, test } from "bun:test";
import * as os from "node:os";

test("every route answers this run's scratch", () => {
  const seen = {
    env: process.env.HOME ?? "",
    homedir: os.homedir(),
    userInfo: os.userInfo().homedir,
    sh: Bun.spawnSync(["sh", "-c", "printf %s ~"]).stdout.toString(),
  };
  console.log(`HOME-SEEN ${JSON.stringify(seen)}`);
  expect(seen.homedir).toBe(seen.env);
  expect(seen.userInfo).toBe(seen.env);
  expect(seen.sh).toBe(seen.env);
});
