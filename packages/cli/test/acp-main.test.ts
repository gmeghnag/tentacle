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
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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

test("acp --local (acp-in-process): accepted, exit 0 at EOF, nothing on stdout", async () => {
  const ran = await run(["acp", "--local"], "closed");
  expect(ran.code).toBe(0);
  expect(ran.stdout).toBe("");
}, 20000);

test("acp --local --bogus: still the strict-args refusal", async () => {
  const ran = await run(["acp", "--local", "--bogus"], "ignore");
  expect(ran.code).toBe(2);
  expect(ran.stdout).toBe("");
  expect(ran.stderr).toContain("--bogus");
}, 20000);

test("acp --local, F-K: a key command that reads stdin never sees the editor's frames", async () => {
  // The model runs HERE, so `apiKeyCommand` runs at `session/new`. Had it
  // inherited stdin, `cat` would swallow the frames and block until EOF: the
  // `session/new` answer below would never come while stdin is still open.
  // Mutation: `stdin: "inherit"` in `@tentacle/config`'s `defaultRunner` → red.
  const dir = await mkdtemp(join(tmpdir(), "acp-fk-"));
  const configDir = join(dir, "config");
  const ran = join(dir, "key-command-ran");
  await mkdir(configDir, { recursive: true });
  await writeFile(
    join(configDir, "config.jsonc"),
    JSON.stringify({
      model: {
        baseURL: "http://127.0.0.1:1/v1",
        model: "m",
        autoTitle: false,
        apiKeyCommand: `cat >/dev/null; touch '${ran}'; echo k`,
      },
    }),
  );
  const child = spawn("bun", [MAIN, "acp", "--local"], {
    env: { ...process.env, TENTACLE_CONFIG_DIR: configDir },
    cwd: dir,
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const { stdin, stdout } = child;
    if (stdin === null || stdout === null) {
      throw new Error("stdio was not piped");
    }
    let out = "";
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    const frame = (value: object): void => {
      stdin.write(`${JSON.stringify(value)}\n`);
    };
    frame({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: {} },
    });
    frame({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: dir, mcpServers: [] } });
    // A frame AFTER the one that runs the key command: `cat` would eat it.
    frame({ jsonrpc: "2.0", id: 3, method: "session/list", params: { cwd: dir } });
    const answered = (id: number): boolean =>
      out.split("\n").some((line) => line.includes(`"id":${id},`) && line.includes('"result"'));
    for (let waited = 0; !(answered(2) && answered(3)); waited += 20) {
      if (waited > 15000) {
        throw new Error(`no answer to session/new and session/list: ${out}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await stat(ran).then(() => true)).toBe(true);
    stdin.end();
    const code = await new Promise<number>((resolve) => child.on("close", (c) => resolve(c ?? -1)));
    expect(code).toBe(0);
    // F6: every stdout line is a JSON-RPC frame.
    for (const line of out.split("\n").filter((l) => l !== "")) {
      expect((JSON.parse(line) as { jsonrpc?: string }).jsonrpc).toBe("2.0");
    }
  } finally {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test("acp with stdin closed: detach and exit 0, nothing on stdout", async () => {
  const ran = await run(["acp"], "closed");
  expect(ran.code).toBe(0);
  expect(ran.stdout).toBe("");
}, 20000);
