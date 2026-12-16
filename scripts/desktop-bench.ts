/**
 * `bun run desktop:bench -- --models <ids> --tasks <ids|all> [--vm] [--repeat N] [--out file]`
 * (docs/feat/desktop-bench-vm.md). Entry point only: the logic is in `desktop-bench/`.
 * Refuses to run (exit 2) unless this Mac is a marked bench host.
 */
import { homedir } from "node:os";
import { main, parseArgs, realDeps } from "./desktop-bench/cli.ts";
import { openRuntimeDriver } from "./desktop-bench/runtime-driver.ts";
import { startSendServer } from "./desktop-bench/send-server.ts";

const argv = process.argv.slice(2).filter((a) => a !== "--");
const parsed = parseArgs(argv);
const deps = realDeps(
  homedir(),
  (model, mask) => async (ctx) =>
    openRuntimeDriver({
      model,
      task: ctx.task,
      configDir: ctx.configDir,
      broker: ctx.broker,
      mask,
      cwd: process.cwd(),
    }),
  startSendServer,
);
if (typeof parsed === "string") {
  deps.log(parsed);
  process.exit(2);
}
process.exit(await main(argv, deps));
