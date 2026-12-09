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
import { until } from "../../client/test/support/fakes.ts";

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

/**
 * fix/tui-orphan-spin — the field bug, end to end: a TUI whose window closes but
 * that gets NO SIGHUP (outside the terminal's foreground group) saw its stdin
 * end, nobody acted on it, and it spun at one core forever, still attached to
 * the daemon. The REAL `startTui` runs as a grandchild in its OWN session (the
 * wrapper launches it `detached: true`), so the kernel's hang-up SIGHUP cannot
 * reach it; only the revoke does. Its unix socket stands in for the daemon link.
 * Red on main: no `exit 129`, the pid lives, the socket stays open.
 */
describe("a closed window with no SIGHUP ends the TUI (fix/tui-orphan-spin)", () => {
  const grandchildren: number[] = [];
  afterEach(() => {
    for (const pid of grandchildren.splice(0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone: the fix worked.
      }
    }
  });
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  posixOnly("os")(
    "stdin's EOF exits 129, the process is gone and its daemon socket closed",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "tui-orphan-"));
      dirs.push(dir);
      const tui = join(dir, "tui.ts");
      const wrap = join(dir, "wrap.ts");
      writeFileSync(tui, orphanTuiScript);
      writeFileSync(wrap, orphanWrapScript);
      const marks = join(dir, "marks");
      writeFileSync(marks, "");
      const sock = join(dir, "d.sock");
      let connected = false;
      let closed = false;
      const server = Bun.listen({
        unix: sock,
        socket: {
          open() {
            connected = true;
          },
          close() {
            closed = true;
          },
          data() {},
        },
      });
      try {
        let painted = "";
        const decoder = new TextDecoder();
        const child = Bun.spawn([process.execPath, wrap, tui, marks, sock], {
          cwd: dir,
          terminal: {
            cols: 100,
            rows: 30,
            data: (_t: unknown, chunk: Uint8Array) => {
              painted += decoder.decode(chunk);
            },
          },
        } as never) as unknown as {
          readonly terminal: { close(): void };
          kill(signal: "SIGKILL"): void;
        };
        children.push(child);
        const read = () => readFileSync(marks, "utf8");
        // Two bun starts (wrapper + TUI) on a loaded host: seen over 20 s.
        await until(() => /spawned \d+/.test(read()), 60_000);
        const pid = Number(/spawned (\d+)/.exec(read())?.[1]);
        grandchildren.push(pid);
        // Loading run.tsx + core is the slow part under load: its own bound.
        await until(() => read().includes(`ready ${pid}`), 90_000);
        // Mounted: Ink's input box is up, so stdin is being read.
        await until(() => connected && painted.includes("Type a task"), 30_000);

        child.terminal.close();
        await until(() => read().includes("exit 129"), 10_000);
        await until(() => !alive(pid), 10_000);
        await until(() => closed, 10_000);
        expect(read().trim().split("\n")).toEqual([`spawned ${pid}`, `ready ${pid}`, "exit 129"]);
      } finally {
        server.stop(true);
      }
    },
    240_000,
  );
});

// The heavy modules load AFTER the \`spawned\` mark, so a cold or contended load
// (over 20 s under the parallel gate) has its own bound, and a timeout names
// the slow phase.
const orphanTuiScript = `import { appendFileSync } from "node:fs";
const [marks, sock] = process.argv.slice(2);
const log = (line) => appendFileSync(String(marks), line + "\\n");
process.on("exit", (code) => log("exit " + code));
log("spawned " + process.pid);
const { PermissionBroker } = await import(${JSON.stringify(join(SRC, "..", "..", "core", "src", "index.ts"))});
const { startTui } = await import(${JSON.stringify(join(SRC, "run.tsx"))});
const { inertSession } = await import(${JSON.stringify(join(SRC, "..", "test", "session-stub.ts"))});
await Bun.connect({ unix: String(sock), socket: { data() {} } });
log("ready " + process.pid);
await startTui(null, {
  model: "m",
  cwd: "/work",
  theme: "dark",
  permissions: new PermissionBroker(),
  createSession: () => inertSession(),
});
`;

// A shell stand-in: the TUI on the pty's fds but in its OWN session, so the
// hang-up's SIGHUP never reaches it; the wrapper itself dies of it.
const orphanWrapScript = `const child = Bun.spawn([process.execPath, ...process.argv.slice(2)], {
  stdio: ["inherit", "inherit", "inherit"],
  detached: true,
});
child.unref();
process.on("SIGHUP", () => process.exit(129));
await child.exited;
`;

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
