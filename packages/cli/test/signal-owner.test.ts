/**
 * Who exits on a stop signal (docs/fix/apps-down-on-exit.md): the shell-job net
 * exits at once on SIGHUP/SIGTERM, which used to cut `serve`'s stop — and a
 * TUI's bounded work — short as soon as one command had run. Proven on REAL
 * processes (a fake `process` cannot show two listeners and a real delivery).
 *
 * POSIX only: win32 installs no signal net.
 */
import { afterEach, describe, expect, test } from "bun:test";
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

/** `owner`: the code that installs the stop-signal listener under test. */
const script = (owner: string): string => `
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { holdSignalExit, trackGroup } from ${JSON.stringify(join(REPO, "exec", "src", "process-group.ts"))};
import { awaitServeShutdown } from ${JSON.stringify(join(SRC, "serve-signals.ts"))};
import { installTerminalRestore } from ${JSON.stringify(join(REPO, "tui", "src", "terminal.ts"))};
const log = (line) => appendFileSync(String(process.argv[2]), line + "\\n");
const work = async () => {
  await new Promise((r) => setTimeout(r, 200));
  log("work done");
};
setInterval(() => {}, 1000);
${owner}
// One shell command ran: the job net installs its own signal listeners.
const job = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
trackGroup(job.pid);
process.on("exit", () => log("exit"));
console.log("ready");
`;

const SERVE = `
const shutdown = awaitServeShutdown(process, work);
void shutdown.done.then(() => process.exit(0));
`;
const TUI = `
holdSignalExit();
installTerminalRestore(process, () => log("restored"), process.platform, work);
`;
const NOBODY = "holdSignalExit();";
const UNHELD = `process.on("SIGTERM", () => {});`;

async function signalled(owner: string, signal: "SIGTERM" | "SIGHUP") {
  const dir = mkdtempSync(join(tmpdir(), "signal-owner-"));
  dirs.push(dir);
  const file = join(dir, "child.ts");
  const out = join(dir, "log");
  writeFileSync(file, script(owner));
  writeFileSync(out, "");
  // Default dispositions: a runner under `nohup` must not make the net skip.
  const child = Bun.spawn(
    ["/bin/sh", "-c", `trap - HUP TERM; exec "$0" "$@"`, process.execPath, file, out],
    { cwd: dir, stdout: "pipe", stderr: "pipe" },
  );
  children.push(child);
  const reader = child.stdout.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain("ready");
  child.kill(signal);
  const code = await child.exited;
  return { code, log: readFileSync(out, "utf8").trim().split("\n") };
}

describe("a stop signal after a shell command ran", () => {
  for (const [signal, tuiCode] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    posixOnly("os")(
      `${signal}: serve's stop finishes before the process exits`,
      async () => {
        expect(await signalled(SERVE, signal)).toEqual({ code: 0, log: ["work done", "exit"] });
      },
      30_000,
    );

    posixOnly("os")(
      `${signal}: a TUI's work finishes, then restore and the exit net`,
      async () => {
        expect(await signalled(TUI, signal)).toEqual({
          code: tuiCode,
          log: ["work done", "restored", "exit"],
        });
      },
      30_000,
    );
  }

  posixOnly("os")(
    "held with no other listener: the net still exits",
    async () => {
      expect(await signalled(NOBODY, "SIGTERM")).toEqual({ code: 143, log: ["exit"] });
    },
    30_000,
  );

  posixOnly("os")(
    "not held: another listener changes nothing, the net exits",
    async () => {
      expect(await signalled(UNHELD, "SIGTERM")).toEqual({ code: 143, log: ["exit"] });
    },
    30_000,
  );
});
