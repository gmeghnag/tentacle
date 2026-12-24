/**
 * docs/fix/guard-unavailable-notice.md — the core journey: the person's own
 * `tentacle` in `guarded`, the decision endpoint answering 404 (`decision.model`
 * unset, so the adapter sent "default"). The REAL TUI over the REAL worker
 * (`startWorkerRuntime`), the endpoint a fake HTTP server, the guard built by the
 * CLI's own `laptopGuard`, its failures told through the main's ONE notifier to
 * the real `NoticeHub` the TUI listens to.
 *
 * A. The TUI requester's path (a `shell` ask): the person sees the ordinary ask
 *    with «Guardrail: the guard could not be reached» AND, once, why — the 404, the
 *    unset `decision.model`, what to set. A second ask adds no second notice.
 * B. The worker's own path (a desktop lend, decided on the worker thread): the
 *    worker posts only the failure's fixed fields; the main says it, once.
 *
 * Rules it crosses: fail-closed (every ask still reaches the person), the single
 * broker, auto-accept (the mode stays `guarded`), the worker is not trusted with
 * the words of a notice.
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Notice, PermissionBroker } from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import { App } from "@tentacle/tui";
import { render } from "ink-testing-library";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { poll, until } from "../../client/test/support/fakes.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { desktopHelperBinaryName } from "../src/desktop-link.ts";
import { createFailureNotifier, failureWordsOf } from "../src/guard-failure.ts";
import { laptopGuard } from "../src/laptop-guard.ts";
import { startWorkerRuntime } from "../src/local-runtime.ts";
import { NoticeHub } from "../src/notice-hub.ts";
import { autoAcceptOf, routingAutoAccept } from "../src/session-auto-accept.ts";
import { SessionSaver } from "../src/session-saver.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
const [ENTER, SHIFT_TAB] = ["\r", "\u001b[Z"];

const CALLS: Readonly<Record<string, { readonly name: string; readonly args: unknown }>> = {
  "run one": { name: "shell", args: { command: "echo one", description: "one" } },
  "run two": { name: "shell", args: { command: "echo two", description: "two" } },
  "launch Clock": { name: "desktop_launch", args: { app: "Clock" } },
};

interface Wire {
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

let requests = 0;
let ended = 0;
let decideCalls = 0;

function modelReply(body: Wire): string {
  if (body.tools !== undefined) requests += 1;
  const at = body.messages.findLastIndex((m) => m.role === "user");
  const said = JSON.stringify(body.messages[at]?.content ?? "");
  const key = Object.keys(CALLS).find((k) => said.includes(k));
  const first = body.messages.length - 1 === at;
  const next = body.tools !== undefined && first && key !== undefined ? CALLS[key] : undefined;
  if (next === undefined && body.tools !== undefined) ended += 1;
  const delta =
    next === undefined
      ? { content: "done" }
      : {
          tool_calls: [
            {
              index: 0,
              id: `c-${requests}`,
              type: "function",
              function: { name: next.name, arguments: JSON.stringify(next.args) },
            },
          ],
        };
  return [{ delta }, { delta: {}, finish_reason: next === undefined ? "stop" : "tool_calls" }]
    .map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`)
    .concat("data: [DONE]\n\n")
    .join("");
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let config: TentacleConfig;
const path = (name: string) => join(dir, name);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-gunj-"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const at = new URL(req.url).pathname;
      if (at.endsWith("/chat/completions")) {
        return new Response(modelReply((await req.json()) as Wire), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (at === "/decide") {
        decideCalls += 1;
        return Response.json({ detail: "model not found" }, { status: 404 });
      }
      return new Response("", { status: 404 });
    },
  });
  const helper = join(dir, "config", "desktop", "bin", desktopHelperBinaryName());
  await mkdir(join(helper, ".."), { recursive: true });
  const env = `FAKE_DESKTOP_PRESENT=1 FAKE_DESKTOP_LOG='${path("ops")}'`;
  await writeFile(helper, `#!/bin/sh\n${env} exec '${process.execPath}' '${FIXTURE}'\n`);
  await chmod(helper, 0o755);
  const base = await loadConfig({ cwd: dir });
  config = {
    ...base,
    configDir: join(dir, "config"),
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model: "test",
    toolsEnabled: { desktop: true },
    desktop: { ...base.desktop, autoAllowApps: true },
    // No `model`: the adapter sends "default", the endpoint answers 404.
    decision: {
      url: `http://127.0.0.1:${server.port}/decide`,
      timeoutMs: 2000,
      allowAt: 0.9,
      maxConcurrent: 4,
    },
  };
});

afterAll(async () => {
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

async function journey(
  tag: string,
  run: (h: {
    frame: () => string;
    say: (text: string) => Promise<void>;
    shows: (text: string) => Promise<void>;
    press: (key: string, shown: () => boolean) => Promise<void>;
    told: Notice[];
  }) => Promise<void>,
): Promise<void> {
  const told: Notice[] = [];
  const hub = new NoticeHub();
  const real = hub.notify.bind(hub);
  hub.notify = (notice) => {
    told.push(notice);
    real(notice);
  };
  const report = createFailureNotifier((n) => hub.notify(n), failureWordsOf(config));
  const permissions = new PermissionBroker();
  const sessionsDir = path(`sessions-${tag}`);
  const saver = new SessionSaver(new LogSessionStore(sessionsDir), () => {});
  const runtime = await startWorkerRuntime(
    config,
    { permissions, saver, resume: null },
    () => {},
    { guardReport: report },
  );
  const feed = routingAutoAccept();
  const laptop = laptopGuard(config, undefined, report);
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
      notices={hub}
      model="test"
      cwd={dir}
      desktopControl
    />,
  );
  const frame = () => app.lastFrame() ?? "";
  const shows = (text: string) =>
    until(() => frame().includes(text), 10_000).catch(() => {
      throw new Error(`never showed «${text}»:\n${frame()}`);
    });
  const press = async (key: string, shown: () => boolean) => {
    for (let i = 0; !shown(); i += 1) {
      if (i === 50) throw new Error(`the key did nothing:\n${frame()}`);
      app.stdin.write(key);
      await poll(shown, 200);
    }
  };
  const say = async (text: string) => {
    const before = requests;
    for (let i = 0; requests === before; i += 1) {
      if (i === 50) throw new Error(`never sent «${text}»:\n${frame()}`);
      await shows("Type a task or /command");
      app.stdin.write(text);
      if (!(await poll(() => frame().includes(`❯ ${text}`), 500))) continue;
      await Bun.sleep(60);
      app.stdin.write(ENTER);
      await poll(() => requests > before, 1_000);
    }
  };
  try {
    await press(SHIFT_TAB, () => frame().includes("auto-accept on"));
    await press(SHIFT_TAB, () => frame().includes("auto-accept guarded"));
    await run({ frame, say, shows, press, told });
  } finally {
    app.unmount();
    await runtime.dispose();
  }
}

const WHY = "decision.model is not set";

posixOnly("bin")(
  "A: a 404 from the endpoint — the ask carries its reason line, and the person is told why, once",
  async () => {
    await journey("a", async ({ frame, say, shows, press, told }) => {
      const asks = () => frame().includes("Allow once");
      let before = ended;
      await say("run one");
      await shows("Guardrail:");
      expect(frame()).toContain("the guard could not be reached");
      await shows(WHY);
      expect(frame()).toContain("answered 404");
      expect(frame()).toContain("auto-accept guarded");
      expect(told.length).toBe(1);
      await press(ENTER, () => !asks());
      await until(() => ended > before, 10_000).catch(() => {
        throw new Error(`no end:\n${frame()}`);
      });
      // The second ask: still the person's, with its line, and NO second notice.
      before = ended;
      const checks = decideCalls;
      await say("run two");
      await shows("Guardrail:");
      await until(() => decideCalls > checks, 5_000);
      expect(told.length).toBe(1);
      await press(ENTER, () => !asks());
      await until(() => ended > before, 10_000);
      expect(told.length).toBe(1);
    });
  },
  60_000,
);

posixOnly("bin")(
  "B: the worker's desktop lend fails — the worker posts fixed fields, the main says it once",
  async () => {
    await writeFile(path("ops"), "");
    await journey("b", async ({ frame, say, shows, press, told }) => {
      const asks = () => frame().includes("Allow once");
      const before = ended;
      await say("launch Clock");
      await shows("Guardrail:");
      await shows(WHY);
      expect(told.length).toBe(1);
      expect(told[0]?.level).toBe("warning");
      await press(ENTER, () => !asks());
      await until(() => ended > before, 10_000);
      expect(told.length).toBe(1);
    });
  },
  60_000,
);
