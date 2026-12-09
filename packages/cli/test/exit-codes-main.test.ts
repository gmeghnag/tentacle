// One meaning per exit code, through `main` (docs/fix/exit-codes.md).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";
import { simulateSilentTerminal } from "./silent-terminal.ts";

async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`until: timed out after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const CHUNK = `data: ${JSON.stringify({ choices: [{ delta: { content: "partial " } }] })}\n\n`;

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let chunkOut = false;
const saved: Record<string, string | undefined> = {};
let restoreTerminal: () => void = () => {};

beforeAll(async () => {
  restoreTerminal = simulateSilentTerminal();
  dir = await mkdtemp(join(tmpdir(), "tentacle-exit-"));
  server = Bun.serve({
    port: 0,
    fetch(req) {
      if (req.method !== "POST") {
        return new Response("not found", { status: 404 });
      }
      // One chunk, then the stream holds until the client aborts.
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(CHUNK));
          chunkOut = true;
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  for (const key of ["TENTACLE_CONFIG_DIR", "TENTACLE_MODEL_BASE_URL", "TENTACLE_MODEL"]) {
    saved[key] = process.env[key];
  }
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config");
  process.env.TENTACLE_MODEL_BASE_URL = `http://localhost:${server.port}/v1`;
  process.env.TENTACLE_MODEL = "test";
});

afterAll(async () => {
  restoreTerminal();
  server.stop(true);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = value;
    }
  }
  await rm(dir, { recursive: true, force: true });
});

async function run(args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["bun", "cli", ...args], {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    terminal: { stdin: false, stdout: false },
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("exit 0: done, including nothing to do", () => {
  test("daemon stop with no daemon running", async () => {
    const r = await run(["daemon", "stop"]);
    expect(r.code).toBe(0);
  });
});

describe("exit 1: a real failure, not a usage error", () => {
  test("logs of a well-formed uid that does not exist", async () => {
    const r = await run(["logs", "00000000-0000-4000-8000-000000000000"]);
    expect(r.code).toBe(1);
  });
});

describe("exit 2: every usage error", () => {
  for (const argv of [
    ["rm"],
    ["logs", "--tail", "abc"],
    ["voice", "bogus"],
    ["desktop", "bogus"],
    ["--"],
  ]) {
    test(JSON.stringify(argv), async () => {
      const r = await run(argv);
      expect(r.code).toBe(2);
    });
  }

  test("--json rm: the object's exit is 2 and equals the return", async () => {
    const r = await run(["--json", "rm"]);
    const line = r.err.trim().split("\n")[0] ?? "";
    const parsed = JSON.parse(line) as { code: string; exit: number };
    expect(parsed.code).toBe("usage.invalid");
    expect(parsed.exit).toBe(2);
    expect(r.code).toBe(parsed.exit);
  });
});

describe("exit 130: an interruption", () => {
  test("the one-shot's Ctrl+C", async () => {
    chunkOut = false;
    const done = run(["say", "hello"]);
    await until(() => chunkOut);
    await new Promise((r) => setTimeout(r, 50));
    process.emit("SIGINT");
    const r = await done;
    expect(r.code).toBe(130);
  });
});
