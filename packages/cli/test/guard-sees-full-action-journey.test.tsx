/**
 * docs/fix/guard-sees-full-action.md, core journey (TUI · worker): the person in
 * `guarded` on a plain `tentacle` — the REAL TUI over the REAL worker
 * (`startWorkerRuntime`), the decision guard a fake HTTP endpoint at its HTTP
 * boundary, built by the CLI's own `laptopGuard`.
 *
 * The model runs a ~2 KB shell command whose first part is a long repeated
 * path and whose LAST part is its effect, then writes a file. The guard
 * endpoint must receive the WHOLE command and the file's content (on main it
 * got `args: {}` and the command cut at 512 chars), and its allow runs both
 * with no dialog. A third command over the limit, with a hidden middle, never
 * reaches the guard: the person's dialog shows (code review round 1, F1).
 *
 * Rules it crosses: the single broker (every ask through the TUI's requester),
 * auto-accept `guarded` + D2, the wire (worker emit `args` → laptop
 * `guardArgs`), laptop persistence untouched.
 *
 * Red on main: `state.action.args` is `{}` (both expectations below).
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PermissionBroker,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
} from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import { App } from "@tentacle/tui";
import { render } from "ink-testing-library";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { poll, until } from "../../client/test/support/fakes.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { laptopGuard } from "../src/laptop-guard.ts";
import { startWorkerRuntime } from "../src/local-runtime.ts";
import { autoAcceptOf, routingAutoAccept } from "../src/session-auto-accept.ts";
import { SessionSaver } from "../src/session-saver.ts";

const [ENTER, SHIFT_TAB] = ["\r", "\u001b[Z"];
const LONG =
  "/nonexistent/must-gather.local.8346136752737750901/quay-io-openshift-release-dev-ocp-v4-0-art-dev-sha256-a0b073b66792957d93bde771469cfa3cb10598300c1fbc3fab5e70ee5f74ccd0";
/** Harmless on any host: listings of a path that does not exist, then an echo. */
const COMMAND = `${Array.from({ length: 10 }, (_, i) => `ls ${LONG}/pods/p${i} 2>/dev/null`).join("; ")}; echo the-effect-is-here`;
const CONTENT = `${"line of the summary\n".repeat(120)}END-OF-FILE\n`;
/**
 * Code review round 1, Finding 1: a command over the limit whose MIDDLE the
 * guard could not see (the reviewer's shape: 140 reads, one hidden segment, 40
 * reads). Harmless here (it really runs once the person allows it).
 */
const read = (i: number) => `ls /nonexistent/mg/ns/pods/pod-${i}/current.log 2>/dev/null`;
const HIDDEN_MIDDLE = [
  ...Array.from({ length: 140 }, (_, i) => read(i)),
  "echo hidden-middle",
  ...Array.from({ length: 40 }, (_, i) => read(200 + i)),
].join("; ");

let dir: string;
let calls: { name: string; args: unknown }[] = [];
let requests = 0;
let ended = 0;
/** What the guard endpoint was sent: each action's args. */
const seen: { tool: string; args: Record<string, unknown> }[] = [];

interface Wire {
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

function modelReply(body: Wire): string {
  if (body.tools !== undefined) requests += 1;
  const at = body.messages.findLastIndex((m) => m.role === "user");
  const round = (body.messages.length - 1 - at) >> 1;
  const next = body.tools === undefined ? undefined : calls[round];
  if (next === undefined && body.tools !== undefined) ended += 1;
  const delta =
    next === undefined
      ? { content: "done" }
      : {
          tool_calls: [
            {
              index: 0,
              id: `c-${body.messages.length}`,
              type: "function",
              function: { name: next.name, arguments: JSON.stringify(next.args) },
            },
          ],
        };
  const finish = next === undefined ? "stop" : "tool_calls";
  return [{ delta }, { delta: {}, finish_reason: finish }]
    .map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`)
    .concat("data: [DONE]\n\n")
    .join("");
}

let server: ReturnType<typeof Bun.serve>;
let config: TentacleConfig;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-gsfa-"));
  calls = [
    { name: "shell", args: { command: COMMAND, description: "list the pods" } },
    { name: "fs_write", args: { path: join(dir, "summary.md"), content: CONTENT } },
    { name: "shell", args: { command: HIDDEN_MIDDLE, description: "count errors" } },
  ];
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/chat/completions")) {
        return new Response(modelReply((await req.json()) as Wire), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (path === "/decide") {
        const body = (await req.json()) as {
          state: { action: { tool: string; args: Record<string, unknown> } };
        };
        seen.push({ tool: body.state.action.tool, args: body.state.action.args });
        return Response.json({
          answers: { guard: { probabilities: { allow: 0.97, block: 0.03 } } },
        });
      }
      return new Response("", { status: 404 });
    },
  });
  const base = await loadConfig({ cwd: dir });
  config = {
    ...base,
    configDir: join(dir, "config"),
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model: "test",
    decision: {
      url: `http://127.0.0.1:${server.port}/decide`,
      timeoutMs: 5000,
      allowAt: 0.9,
      maxConcurrent: 4,
    },
  };
});

afterAll(async () => {
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

class SpyBroker extends PermissionBroker {
  readonly asked: { readonly req: PermissionRequest; settled: boolean }[] = [];
  override async request(
    req: PermissionRequest,
    options?: PermissionRequestOptions,
  ): Promise<PermissionResponse> {
    const entry = { req, settled: false };
    this.asked.push(entry);
    try {
      return await super.request(req, options);
    } finally {
      entry.settled = true;
    }
  }
}

posixOnly("os")(
  "guarded on the worker: the guard sees the whole command and the file's content, its allow runs both",
  async () => {
    const permissions = new SpyBroker();
    const saver = new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {});
    const runtime = await startWorkerRuntime(
      config,
      { permissions, saver, resume: null },
      () => {},
    );
    const feed = routingAutoAccept();
    const laptop = laptopGuard(config);
    const app = render(
      <App
        createSession={() => {
          const controller = runtime.createSession();
          feed.use(autoAcceptOf(controller));
          return controller;
        }}
        permissions={permissions}
        autoAccept={feed}
        autoAcceptShared={feed}
        guard={laptop.guard}
        guardState={laptop.state}
        model="test"
        cwd={dir}
      />,
    );
    const frame = () => app.lastFrame() ?? "";
    const press = async (key: string, shown: () => boolean) => {
      for (let i = 0; !shown(); i += 1) {
        if (i === 50) throw new Error(`the key did nothing:\n${frame()}`);
        app.stdin.write(key);
        await poll(shown, 200);
      }
    };
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on"));
      await press(SHIFT_TAB, () => frame().includes("auto-accept guarded"));
      const before = requests;
      for (let i = 0; requests === before; i += 1) {
        if (i === 50) throw new Error(`never sent:\n${frame()}`);
        await until(() => frame().includes("Type a task or /command"), 10_000);
        app.stdin.write("list the pods and write the summary");
        if (!(await poll(() => frame().includes("❯ list the pods"), 500))) continue;
        await Bun.sleep(60);
        app.stdin.write(ENTER);
        await poll(() => requests > before, 1_000);
      }
      // The partial view is the PERSON's: the ordinary dialog, the guard never asked.
      await until(() => frame().includes("too large for the guard to see whole"), 20_000).catch(
        () => {
          throw new Error(`the hidden-middle command never reached the person:\n${frame()}`);
        },
      );
      const held = permissions.asked.find((e) => !e.settled);
      if (held === undefined) throw new Error("no open ask");
      expect(held.req.guardArgs).toEqual({ command: HIDDEN_MIDDLE, description: "count errors" });
      await press(ENTER, () => held.settled);
      await until(() => ended > 0, 20_000).catch(() => {
        throw new Error(`the turn never ended:\n${frame()}`);
      });
      // The guard saw the WHOLE action, not a 512-char prefix nor `{}`.
      expect(seen.map((s) => s.tool)).toEqual(["shell", "fs_write"]);
      expect(seen[0]?.args.command).toBe(COMMAND);
      expect(seen[0]?.args.description).toBeUndefined();
      expect(seen[1]?.args.content).toBe(CONTENT);
      // Its allow ran both; the third (partial) one was answered by the person.
      expect(seen).toHaveLength(2);
      expect(permissions.asked.every((e) => e.settled)).toBe(true);
      expect(await readFile(join(dir, "summary.md"), "utf8")).toBe(CONTENT);
    } finally {
      app.unmount();
      await runtime.dispose();
    }
  },
  60_000,
);
