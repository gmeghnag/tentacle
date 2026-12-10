// docs/feat/oneshot-session-log.md: a one-shot run (and `--plain`) is a saved
// session — the same file, writer and locks as an interactive one — with one
// `usage` entry per model request and the tool times. Each test names the
// mutation that turns it red (AGENTS §9).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { loadConfig } from "@tentacle/config";
import { main } from "../src/index.ts";
import { agentEventsOnly, createOneshotSession } from "../src/oneshot-session.ts";
import { RunUsage } from "../src/run-usage.ts";
import { laptopSessionStore, sessionStoreDir } from "../src/session-dirs.ts";
import { buildAgent } from "../src/wiring.ts";
import { simulateSilentTerminal } from "./silent-terminal.ts";

const sse = (events: unknown[]): string =>
  `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`;
const toolCall = (id: string, name: string, args: unknown) => ({
  choices: [
    {
      delta: {
        tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }],
      },
    },
  ],
});
const spend = (p: number, c: number, k: number) => ({
  choices: [],
  usage: { prompt_tokens: p, completion_tokens: c, prompt_tokens_details: { cached_tokens: k } },
});
const toolTurn = (name: string, args: unknown): string =>
  sse([
    toolCall("c1", name, args),
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    spend(100, 10, 60),
  ]);
const answerTurn = (): string =>
  sse([
    { choices: [{ delta: { content: "done 42" } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    spend(200, 20, 150),
  ]);

let server: ReturnType<typeof Bun.serve>;
let root: string;
let dir: string;
let queue: Array<string | (() => string)> = [];
let bodies: Array<Record<string, unknown>> = [];
let delayMs = 0;
let restoreTerminal: () => void = () => {};
const saved: Record<string, string | undefined> = {};
const launch = process.cwd();

beforeAll(async () => {
  restoreTerminal = simulateSilentTerminal();
  root = await mkdtemp(join(tmpdir(), "tentacle-oneshot-"));
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.method !== "POST") {
        return new Response("not found", { status: 404 });
      }
      bodies.push((await req.json()) as Record<string, unknown>);
      // Take the turn BEFORE the delay: a cancelled request must not take the next test's turn.
      const next = queue.shift();
      if (delayMs > 0) {
        await Bun.sleep(delayMs);
      }
      if (next === undefined) {
        return new Response("boom", { status: 400 });
      }
      return new Response(typeof next === "function" ? next() : next, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  for (const key of ["TENTACLE_CONFIG_DIR", "TENTACLE_MODEL_BASE_URL", "TENTACLE_MODEL"]) {
    saved[key] = process.env[key];
  }
  process.env.TENTACLE_MODEL_BASE_URL = `http://localhost:${server.port}/v1`;
  process.env.TENTACLE_MODEL = "test";
});

beforeEach(async () => {
  queue = [];
  bodies = [];
  delayMs = 0;
  dir = await mkdtemp(join(root, "run-"));
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config");
  process.chdir(dir);
});

afterAll(async () => {
  process.chdir(launch);
  restoreTerminal();
  server.stop(true);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = value;
    }
  }
  await rm(root, { recursive: true, force: true });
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

/** The project's sessions dir of the current run, as the store sees it. */
async function sessionsDir(): Promise<string> {
  const config = await loadConfig();
  return sessionStoreDir(config.configDir, config.cwd);
}

async function files(): Promise<string[]> {
  return (await readdir(await sessionsDir()).catch(() => [])).sort();
}

interface LogLine {
  type?: string;
  stopReason?: string;
  promptTokens?: number;
  cachedPromptTokens?: number;
  message?: { role: string; durationMs?: number };
}

async function logEntries(file: string): Promise<LogLine[]> {
  const text = await readFile(join(await sessionsDir(), file), "utf8");
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
}

function uidOf(err: string): string {
  const m = /^tentacle --resume ([0-9a-f-]{36})$/m.exec(err);
  return m?.[1] ?? "";
}

describe("agentEventsOnly", () => {
  test("drops the client-only events, keeps the agent's", () => {
    // Mutation: return true for everything → history_reset reaches AnswerSplit.
    expect(agentEventsOnly({ type: "history_reset" })).toBe(false);
    expect(agentEventsOnly({ type: "user_message" })).toBe(false);
    expect(agentEventsOnly({ type: "unsupported" })).toBe(false);
    expect(agentEventsOnly({ type: "text" })).toBe(true);
  });
});

describe("a one-shot run is a saved session", () => {
  test("1+2: one file with the messages and one usage entry per request; resumable, listed, no sidecar", async () => {
    // Red before the change: no file at all. Mutation: build the agent directly → no file.
    queue = [toolTurn("fs_write", { path: "a.txt", content: "x" }), answerTurn()];
    const r = await run(["--", "write", "a.txt"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("done 42\n");
    const uid = uidOf(r.err);
    expect(uid).not.toBe("");
    expect(await files()).toEqual([`${uid}.jsonl`]); // no <uid>.state.json
    const entries = await logEntries(`${uid}.jsonl`);
    const usage = entries.filter((e) => e.type === "usage");
    expect(usage.map((e) => [e.promptTokens, e.cachedPromptTokens])).toEqual([
      [100, 60],
      [200, 150],
    ]);
    const roles = entries.filter((e) => e.message !== undefined).map((e) => e.message?.role);
    expect(roles).toEqual(["system", "user", "assistant", "tool", "assistant"]);
    const tool = entries.find((e) => e.message?.role === "tool");
    expect(typeof tool?.message?.durationMs).toBe("number");
    expect(entries.at(-2)?.type).toBe("turn_end");
    // The [usage] line comes from the saved rows: the cache split is there.
    expect(r.err.trimEnd().split("\n").at(-1)).toContain("rounds=2 prompt=300 cached=210");
    // Listed, and the history resolves for --resume.
    const store = laptopSessionStore(await sessionsDir());
    const listed = (await store.list()).records.map((x) => x.id);
    expect(listed).toContain(uid);
  });

  test("3+4: the first call fails: the file ends in turn_end error, the error shows no class", async () => {
    // Mutations: drop `saveNow()` → no file; print the client's error → `TurnFailedError`.
    const r = await run(["--", "go"]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("⎿ model request failed with status 400");
    expect(r.err).not.toContain("ModelRequestError");
    expect(r.err).not.toContain("TurnFailedError");
    const uid = uidOf(r.err);
    const entries = await logEntries(`${uid}.jsonl`);
    const end = entries.filter((e) => e.type === "turn_end").at(-1);
    expect(end?.stopReason).toBe("error");
    expect(entries.some((e) => e.message?.role === "user")).toBe(true);
    expect(r.err.trimEnd().split("\n").at(-1)).toContain("Usage · not reported");
  });

  test("5: the request offers exactly today's tools, and no title request is sent", async () => {
    // Mutations: use the worker's host → more tools; leave `autoTitle` on → a third request.
    queue = [answerTurn()];
    await run(["--", "go"]);
    // An absence cannot be polled: give a stray title request time to arrive.
    await Bun.sleep(300);
    expect(bodies).toHaveLength(1);
    const names = (b: Record<string, unknown> | undefined): string[] =>
      ((b?.tools ?? []) as Array<{ function: { name: string } }>)
        .map((t) => t.function.name)
        .sort();
    const viaSession = names(bodies[0]);
    // Today's way: the agent run directly.
    bodies = [];
    queue = [answerTurn()];
    const config = await loadConfig();
    const { agent } = buildAgent(config, {});
    for await (const _ of agent.run(
      "x",
      [{ role: "user", content: "go" }],
      new AbortController().signal,
    )) {
      // drain
    }
    expect(viaSession.length).toBeGreaterThan(3);
    expect(viaSession).toEqual(names(bodies[0]));
  });

  test("6: an unwritable sessions folder: the answer prints, one `not saved` line, exit 0", async () => {
    // Mutation: let the save error escape → exit 1 / no answer.
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(join(dir, "config", "sessions"), "a file where the folder should be");
    queue = [answerTurn()];
    const r = await run(["--", "go"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("done 42\n");
    expect(r.err.match(/Warning · Session \S+ not saved/g)?.length).toBe(1);
    expect(r.err.trimEnd().split("\n").at(-1)).toContain("Usage · rounds=1");
  });

  test("7: Ctrl+C mid-turn: saved, and the turn closed as cancelled", async () => {
    // Mutation: skip the final save → the cut turn is not on disk.
    delayMs = 400;
    queue = [answerTurn()];
    const config = await loadConfig();
    const usage = new RunUsage();
    const session = await createOneshotSession({ config, err: () => {}, usage });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    try {
      for await (const _ of session.send("go", controller.signal)) {
        // drain
      }
    } catch {
      // a cancelled turn may end in a throw or in a clean end
    }
    expect(await session.finish()).toEqual([]);
    const entries = await logEntries(`${session.uid}.jsonl`);
    const end = entries.filter((e) => e.type === "turn_end").at(-1);
    expect(end?.stopReason).toBe("cancelled");
  });

  test("8: a tool that needs approval runs without a prompt; project hooks do not run", async () => {
    // Mutation: an interactive broker / a trust store → the write waits or the hook runs.
    await mkdir(join(dir, ".tentacle"), { recursive: true });
    queue = [toolTurn("fs_write", { path: "out.txt", content: "hello" }), answerTurn()];
    const r = await run(["--", "write", "it"]);
    expect(r.code).toBe(0);
    expect(await readFile(join(dir, "out.txt"), "utf8")).toBe("hello");
  });

  test("8b: a project hooks file is present and its command does not run", async () => {
    // Mutation: pass a trust store that trusts the file → the marker appears.
    await mkdir(join(dir, ".agents"), { recursive: true });
    await writeFile(
      join(dir, ".agents", "hooks.json"),
      JSON.stringify({
        hooks: [{ event: "tool_call", command: `touch ${join(dir, "hook-ran.txt")}` }],
      }),
    );
    queue = [toolTurn("fs_write", { path: "out2.txt", content: "x" }), answerTurn()];
    const r = await run(["--", "write", "again"]);
    expect(r.code).toBe(0);
    expect(await readFile(join(dir, "out2.txt"), "utf8")).toBe("x");
    expect(await Bun.file(join(dir, "hook-ran.txt")).exists()).toBe(false);
  });

  test("11: sessions.keepSuperseded keeps the chat a context_reset dropped", async () => {
    // Mutation: do not pass keepSuperseded to the store → only the fresh context is saved.
    queue = [
      toolTurn("shell", { command: "echo before" }),
      sse([
        toolCall("r1", "context_reset", { prompt: "goal: G" }),
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        spend(1000, 10, 0),
      ]),
      answerTurn(),
    ];
    const base = await loadConfig();
    const config = { ...base, sessions: { keepSuperseded: true } };
    const session = await createOneshotSession({ config, err: () => {}, usage: new RunUsage() });
    for await (const _ of session.send("first question")) {
      // drain
    }
    expect(await session.finish()).toEqual([]);
    const text = await readFile(join(await sessionsDir(), `${session.uid}.jsonl`), "utf8");
    // The round BEFORE the reset (100 tokens) and the reset's own (1000) are both kept.
    expect(text).toContain('"promptTokens":100,');
    expect(text).toContain('"promptTokens":1000,');
    expect(text).toContain("first question");
  });

  test("two prompts of one session land in one file; no prompt leaves no file", async () => {
    // Mutation: a file written at creation → the second half fails.
    const config = await loadConfig();
    const idle = await createOneshotSession({ config, err: () => {}, usage: new RunUsage() });
    expect(idle.opened).toBe(false);
    expect(await idle.finish()).toEqual([]);
    expect(await files()).toEqual([]);

    queue = [answerTurn(), answerTurn()];
    const session = await createOneshotSession({ config, err: () => {}, usage: new RunUsage() });
    for (const prompt of ["one", "two"]) {
      for await (const _ of session.send(prompt)) {
        // drain
      }
      // A stray title request (autoTitle on) lands between the turns; an absence cannot be polled.
      await Bun.sleep(300);
      expect(bodies.length).toBe(prompt === "one" ? 1 : 2);
    }
    expect(await session.finish()).toEqual([]);
    expect(await files()).toEqual([`${session.uid}.jsonl`]);
    const users = (await logEntries(`${session.uid}.jsonl`)).filter(
      (e) => e.message?.role === "user",
    );
    expect(users).toHaveLength(2);
  });

  test("9: a background job's exit prints once", async () => {
    // Mutation: also forward the jobs' own exit stream → two lines.
    queue = [
      toolTurn("shell", { command: "echo bg", run_in_background: true }),
      toolTurn("shell", { command: "sleep 0.6; echo waited" }),
      answerTurn(),
    ];
    const r = await run(["--", "go"]);
    expect(r.code).toBe(0);
    expect(r.err.match(/○ Job /g)?.length ?? 0).toBe(1);
  });

  test("10: an MCP tool is in the first request", async () => {
    // Mutation: do not register the connected tools on the build → absent.
    const server = join(import.meta.dir, "fixtures", "mcp-stdio-server.ts");
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(
      join(dir, "config", "config.jsonc"),
      JSON.stringify({
        mcpServers: {
          echo: {
            type: "stdio",
            command: process.execPath,
            args: [server],
            startupTimeoutMs: 30_000,
          },
        },
      }),
    );
    const config = await loadConfig();
    expect(Object.keys(config.mcpServers)).toContain("echo");
    queue = [answerTurn()];
    const r = await run(["--", "go"]);
    expect(r.code).toBe(0);
    const names = ((bodies[0]?.tools ?? []) as Array<{ function: { name: string } }>).map(
      (t) => t.function.name,
    );
    expect(names.some((n) => n.includes("echo"))).toBe(true);
  }, 30_000); // spawns a real MCP stdio server: > 5 s under the parallel gate (04/12 main gate)
});

// docs/fix/oneshot-image-input.md: the one-shot's image handling follows the worker's.
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of bytes) {
    let v = (c ^ x) & 0xff;
    for (let k = 0; k < 8; k++) {
      v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
    }
    c = v ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const td = new Uint8Array([...new TextEncoder().encode(type), ...data]);
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(td, 4);
  v.setUint32(8 + data.length, crc32(td));
  return out;
}

/** A real 4×4 RGB PNG. */
function tinyPng(): Uint8Array {
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 4);
  new DataView(ihdr.buffer).setUint32(4, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...pngChunk("IHDR", ihdr),
    ...pngChunk("IDAT", new Uint8Array(deflateSync(new Uint8Array(4 * 13)))),
    ...pngChunk("IEND", new Uint8Array()),
  ]);
}

type Msg = { role: string; content: unknown };
const lastMessages = (): Msg[] => (bodies.at(-1)?.messages ?? []) as Msg[];

/** Drives fs_read(shot.png) → image_view(ref from the fs_read result) → answer. */
async function imageRun(images: boolean | undefined): Promise<void> {
  await writeFile(join(dir, "shot.png"), tinyPng());
  const refTurn = (): string => {
    const ref = /ref ([0-9a-f]{12})/.exec(JSON.stringify(lastMessages()))?.[1];
    return ref === undefined ? answerTurn() : toolTurn("image_view", { ref });
  };
  queue = [toolTurn("fs_read", { path: "shot.png" }), refTurn, answerTurn()];
  const base = await loadConfig();
  const config = images === undefined ? base : { ...base, images };
  const session = await createOneshotSession({ config, err: () => {}, usage: new RunUsage() });
  for await (const _ of session.send("look at shot.png")) {
    // drain
  }
  await session.finish();
}

describe("a one-shot run and images", () => {
  test("T1: a vision model reads an image file: fs_read keeps it, image_view sends it", async () => {
    // Mutations: drop the `images` spread; drop the `toolImages` forward; drop `attachments`.
    await imageRun(true);
    expect(JSON.stringify(lastMessages())).toContain('"url":"data:image/png;base64,');
    expect(bodies).toHaveLength(3);
    const tool = (bodies[1]?.messages as Msg[]).find((m) => m.role === "tool");
    expect(String(tool?.content)).toStartWith("[image ");
  });

  test("T2: a text-only model: no image_view, the plain fs_read", async () => {
    // Mutation: an unconditional store AND no vision gate in buildAgent → image_view appears.
    for (const images of [false, undefined]) {
      bodies = [];
      await imageRun(images);
      const tools = (bodies[0]?.tools ?? []) as Array<{
        function: { name: string; description?: string };
      }>;
      expect(tools.map((t) => t.function.name)).not.toContain("image_view");
      const fsRead = tools.find((t) => t.function.name === "fs_read");
      expect(fsRead?.function.description ?? "").not.toContain("image_view");
    }
  });
});

// Keep the unused import honest for platforms where chmod is skipped.
void chmod;
