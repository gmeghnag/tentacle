/**
 * T5 — the terminal restore is also the WORKLOAD net's carrier (docs/feat/windows-signals.md):
 * a signal with no listener ends the process without running `exit` handlers, and
 * §7's `--rm` delete-on-exit child is one. Proven on a REAL process, because a
 * fake `process` cannot show delivery or the absence of an `exit` handler.
 *
 * Red on main, on the property: the same script with `installTerminalRestore`'s
 * SIGHUP listener missing exits `signalCode: "SIGHUP"` and writes NO marker
 * (Execution step 0, `.tentacle/tmp/windows-signals/probe-hup.ts`).
 *
 * POSIX only: on win32 no other process can deliver SIGHUP/SIGTERM to this one
 * (Bun's `kill` gives ENOSYS or a hard terminate), so the signal itself is what
 * the platform lacks, not the code under test.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";

const SRC = join(import.meta.dir, "..", "src");
const dirs: string[] = [];
const children: { kill(signal: "SIGKILL"): void }[] = [];
afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const childScript = `import { writeFileSync } from "node:fs";
import { installTerminalRestore } from ${JSON.stringify(join(SRC, "terminal.ts"))};
const [restored, exited] = process.argv.slice(2);
installTerminalRestore(process, () => writeFileSync(String(restored), "restored"));
process.once("exit", () => writeFileSync(String(exited), "exit"));
console.log("ready");
setInterval(() => {}, 1000);
`;

describe("a signalled TUI runs its exit nets", () => {
  posixOnly("os")(
    "SIGHUP restores once, reaches the `exit` handler and exits 129",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "tui-exit-net-"));
      dirs.push(dir);
      const script = join(dir, "tui.ts");
      writeFileSync(script, childScript);
      const restored = join(dir, "restored");
      const exited = join(dir, "exit-ran");
      const child = Bun.spawn([process.execPath, script, restored, exited], {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      });
      children.push(child);
      const decoder = new TextDecoder();
      let out = "";
      const drained = child.stdout.pipeTo(
        new WritableStream({
          write(chunk: Uint8Array) {
            out += decoder.decode(chunk);
          },
        }),
      );
      // The listeners are installed before the ready line is printed.
      const deadline = Date.now() + 20_000;
      while (!out.includes("ready") && Date.now() < deadline) {
        await Bun.sleep(20);
      }
      expect(out).toContain("ready");

      child.kill("SIGHUP");
      const code = await child.exited;
      await drained;

      expect({
        code,
        signal: child.signalCode,
        restored: existsSync(restored) ? readFileSync(restored, "utf8") : null,
        exitRan: existsSync(exited) ? readFileSync(exited, "utf8") : null,
      }).toEqual({ code: 129, signal: null, restored: "restored", exitRan: "exit" });
    },
    30_000,
  );

  // The window really closes: the TUI keeps rendering during the wait, and an
  // unhandled `EIO` on stdout ended the process before the work was done.
  posixOnly("os")(
    "a closed terminal does not cut the work short: it finishes, then exit 129",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "tui-hangup-"));
      dirs.push(dir);
      const script = join(dir, "tui.ts");
      writeFileSync(script, hangUpScript);
      const marks = join(dir, "marks");
      writeFileSync(marks, "");
      const child = Bun.spawn([process.execPath, script, marks], {
        cwd: dir,
        terminal: { cols: 80, rows: 24, data: () => {} },
      } as never) as unknown as {
        readonly exited: Promise<number>;
        readonly terminal: { close(): void };
        kill(signal: "SIGKILL"): void;
      };
      children.push(child);
      const deadline = Date.now() + 20_000;
      while (!readFileSync(marks, "utf8").includes("ready") && Date.now() < deadline) {
        await Bun.sleep(20);
      }
      expect(readFileSync(marks, "utf8")).toContain("ready");

      child.terminal.close();
      const code = await child.exited;
      expect({ code, marks: readFileSync(marks, "utf8").trim().split("\n") }).toEqual({
        code: 129,
        marks: ["ready", "work started", "work done"],
      });
    },
    30_000,
  );
});

const hangUpScript = `import { appendFileSync } from "node:fs";
import { installTerminalRestore } from ${JSON.stringify(join(SRC, "terminal.ts"))};
const log = (line) => appendFileSync(String(process.argv[2]), line + "\\n");
installTerminalRestore(
  process,
  () => {},
  process.platform,
  async () => {
    log("work started");
    await new Promise((r) => setTimeout(r, 600));
    log("work done");
  },
  { terminal: [process.stdin, process.stdout, process.stderr] },
);
// A TUI that keeps painting.
setInterval(() => process.stdout.write("frame\\r"), 10);
log("ready");
`;
