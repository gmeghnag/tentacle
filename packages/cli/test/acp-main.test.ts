/**
 * acp-adapter-daemon — the dispatch and stdout-purity contract (F6) on the REAL
 * binary entrypoint: `tentacle acp` is reached from `main`, writes NOTHING to
 * stdout but ACP frames, and a bad argument is refused before any of it (the
 * editor owns stdio: a stray line corrupts the protocol, AGENTS §7).
 *
 * Spawned rather than called in-process because the point IS the process's own
 * stdout/stderr split.
 */
import { expect, test } from "bun:test";
import { type StdioOptions, spawn } from "node:child_process";
import { join } from "node:path";

const MAIN = join(import.meta.dir, "..", "src", "main.ts");
/** Never a real config, daemon or model: `tentacle acp` must not reach one. */
const ENV = { ...process.env, TENTACLE_CONFIG_DIR: join(import.meta.dir, ".acp-dispatch-none") };

interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** `stdin`: `"ignore"` (closed at start) or `"closed"` (an empty stream, then EOF). */
function run(args: readonly string[], stdin: "ignore" | "closed"): Promise<Ran> {
  const stdio: StdioOptions = [stdin === "ignore" ? "ignore" : "pipe", "pipe", "pipe"];
  return new Promise<Ran>((resolve, reject) => {
    const child = spawn("bun", [MAIN, ...args], { env: ENV, stdio });
    const out = child.stdout;
    const err = child.stderr;
    if (out === null || err === null) {
      reject(new Error("stdout/stderr were not piped"));
      return;
    }
    let stdout = "";
    let stderr = "";
    out.setEncoding("utf8");
    err.setEncoding("utf8");
    out.on("data", (chunk: string) => {
      stdout += chunk;
    });
    err.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
    child.stdin?.end();
  });
}

test("acp with a bad flag: refused, nothing on stdout", async () => {
  const ran = await run(["acp", "--nope"], "ignore");
  expect(ran.code).toBe(2);
  expect(ran.stdout).toBe("");
  expect(ran.stderr).toContain("--nope");
  expect(ran.stderr).toContain("tentacle acp");
}, 20000);

test("acp with stdin closed: detach and exit 0, nothing on stdout", async () => {
  const ran = await run(["acp"], "closed");
  expect(ran.code).toBe(0);
  expect(ran.stdout).toBe("");
}, 20000);
