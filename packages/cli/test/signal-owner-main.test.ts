/**
 * How long the local TUI owns the stop signals (docs/fix/apps-down-on-exit.md,
 * Review round 1 finding 1): exactly as long as its own handler exists. The REAL
 * `main` runs in a REAL process; the worker and Ink are the fakes. A third-party
 * listener stands for Ink's `signal-exit` one, which never exits while another
 * listener is there.
 *
 * POSIX only: win32 installs no signal net.
 */
import { afterEach, describe, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";

const SRC = join(import.meta.dir, "..", "src");
const REPO = join(import.meta.dir, "..", "..");
const dirs: string[] = [];
const children: { kill(signal: "SIGKILL"): void }[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Where the signal lands: with the TUI mounted, or in the quit teardown. */
type Phase = "mounted" | "teardown";

const script = (phase: Phase, signal: string): string => `
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { trackGroup } from ${JSON.stringify(join(REPO, "exec", "src", "process-group.ts"))};
import { installTerminalRestore } from ${JSON.stringify(join(REPO, "tui", "src", "terminal.ts"))};
import { main } from ${JSON.stringify(join(SRC, "main.ts"))};
const log = (line) => appendFileSync(String(process.argv[2]), line + "\\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A shell command ran (the job net listens), a third party listens, the signal comes. */
const hit = async () => {
  const job = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  trackGroup(job.pid);
  process.on(${JSON.stringify(signal)}, () => {});
  process.on("exit", () => log("exit"));
  process.kill(process.pid, ${JSON.stringify(signal)});
  await sleep(1500);
  log("survived");
};
const off = () => () => {};
const runtime = {
  createSession: () => ({}),
  jobs: { onStart: off, onExit: off, list: () => [] },
  link: { onLinkStatus: off },
  mcpStatus: async () => [],
  appsOffline: async () => {
    await sleep(200);
    log("work done");
  },
  dispose: async () => {
    ${phase === "teardown" ? "await hit();" : ""}
  },
};
const code = await main(["bun", "cli", "-i"], {
  err: () => {},
  out: () => {},
  terminal: { stdin: true, stdout: true },
  startWorkerRuntime: async () => runtime,
  // What \`startTui\` does with the signals: its handler lives as long as the mount.
  startTui: async (_agent, options) => {
    const uninstall = installTerminalRestore(
      process,
      () => log("restored"),
      process.platform,
      options.onStopSignal,
    );
    try {
      ${phase === "mounted" ? "await hit();" : ""}
    } finally {
      uninstall();
    }
  },
});
process.exit(code);
`;

async function run(phase: Phase, signal: "SIGTERM" | "SIGHUP") {
  const dir = mkdtempSync(join(tmpdir(), "signal-owner-main-"));
  dirs.push(dir);
  const file = join(dir, "child.ts");
  const out = join(dir, "log");
  writeFileSync(file, script(phase, signal));
  writeFileSync(out, "");
  // Default dispositions: a runner under `nohup` must not make the net skip.
  const child = Bun.spawn(
    ["/bin/sh", "-c", `trap - HUP TERM; exec "$0" "$@"`, process.execPath, file, out],
    {
      cwd: dir,
      env: {
        ...process.env,
        HOME: dir,
        TENTACLE_CONFIG_DIR: join(dir, "config"),
        TENTACLE_MODEL_API_KEY: "k",
        TENTACLE_MODEL_BASE_URL: "http://127.0.0.1:1/v1",
        TENTACLE_MODEL: "test",
      },
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  children.push(child);
  const code = await child.exited;
  return { code, log: readFileSync(out, "utf8").trim().split("\n") };
}

describe("the local TUI owns the stop signals only while its handler exists", () => {
  for (const [signal, exit] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    posixOnly("os")(
      `${signal} while mounted: the apps go offline before the process exits`,
      async () => {
        expect(await run("mounted", signal)).toEqual({
          code: exit,
          log: ["work done", "restored", "exit"],
        });
      },
      30_000,
    );

    posixOnly("os")(
      `${signal} in the quit teardown: the process is not left deaf, it exits`,
      async () => {
        expect(await run("teardown", signal)).toEqual({ code: exit, log: ["exit"] });
      },
      30_000,
    );
  }
});
