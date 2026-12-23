/**
 * docs/feat/decision-guard.md J3 (TUI · worker · desktop, R3.4): the person's own
 * path with a plain `tentacle` in `guarded` — the REAL TUI over the REAL worker
 * (`startWorkerRuntime`), its desktop link spawning the fake helper from where an
 * installed one lives, and the decision guard a fake HTTP endpoint at its HTTP
 * boundary. The person's config says `desktop.autoAllowApps` (ordinary apps go
 * alone under auto-accept), so every desktop act here is a lend ONLY the switch
 * makes: in `guarded` each one goes to the guard first.
 *
 * 1. An allow: a 2-step `desktop_do` in Notes runs with no ask; the guard saw
 *    both steps (R4.2).
 * 2. A block: the next batch is the ordinary desktop ask with «Guardrail:
 *    <reason>»; nothing is armed or sent before the person's yes.
 * 3. A timeout: the guard never answers a `launch`: the `launch` ask, with its
 *    reason line; nothing is launched before the yes.
 * 4. D2: the switch goes OFF while the guard holds a `launch`; the allow that
 *    follows is not used — the person is asked.
 * 5. The laptop's `<uid>.jsonl` holds the worker's `guard` entries
 *    (`kind: desktop_action`).
 *
 * Not in this journey: the dialog's destructive button (R3.4 step 3). The fake
 * helper's dialog is a process-wide mode, so it is pinned at the toolset
 * (`tools/test/desktop-dialog-choice.test.ts`, site #2) instead.
 *
 * Rules it crosses: separate scopes (the desktop fills its own facts; no browser
 * module), the single broker (every block reaches the person through the
 * desktop's own ask), auto-accept + D2, laptop persistence (the worker's log).
 *
 * Non-vacuity (Execution): `decideGuarded` returning `live` without the guard →
 * step 2 runs unasked (red); no re-read after the guard → step 4 lends (red).
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionBroker } from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import { App } from "@tentacle/tui";
import { render } from "ink-testing-library";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { poll, until } from "../../client/test/support/fakes.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { desktopHelperBinaryName } from "../src/desktop-link.ts";
import { laptopGuard } from "../src/laptop-guard.ts";
import { startWorkerRuntime } from "../src/local-runtime.ts";
import { autoAcceptOf, routingAutoAccept } from "../src/session-auto-accept.ts";
import { SessionSaver } from "../src/session-saver.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
const [ENTER, SHIFT_TAB] = ["\r", "\u001b[Z"];

/** What each prompt makes the model do: one call, then «done». */
const CALLS: Readonly<Record<string, { readonly name: string; readonly args: unknown }>> = {
  "write in notes": {
    name: "desktop_do",
    args: {
      window: "w-notes",
      steps: [
        { do: "type", text: "milk" },
        { do: "keys", keys: "enter" },
      ],
      look: "none",
    },
  },
  "type the secret": {
    name: "desktop_do",
    args: { window: "w-notes", steps: [{ do: "type", text: "secret" }], look: "none" },
  },
  "launch Clock": { name: "desktop_launch", args: { app: "Clock" } },
  "launch Maps": { name: "desktop_launch", args: { app: "Maps" } },
};

interface Wire {
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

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

/** What the guard endpoint was asked: `<tool> <app> <steps' texts>`. */
const guardAsked: string[] = [];
/** Step 4: the endpoint holds its answer to `launch Maps` until released. */
let releaseMaps: (() => void) | undefined;
const hangs: (() => void)[] = [];

async function decide(req: Request): Promise<Response> {
  const body = (await req.json()) as {
    state: {
      action: {
        tool: string;
        args?: { steps?: { input?: { text?: string } }[] };
        facts?: { app?: string };
      };
    };
  };
  const { tool, args, facts } = body.state.action;
  const texts = (args?.steps ?? []).map((s) => s.input?.text ?? "").filter((t) => t !== "");
  guardAsked.push([tool, facts?.app ?? "", ...texts].join(" "));
  const answer = (allow: number) =>
    Response.json({
      answers: { guard: { probabilities: { allow, block: Math.round((1 - allow) * 100) / 100 } } },
    });
  if (tool === "launch" && facts?.app === "Clock") {
    // Never in time: the guard's own budget ends it (a block, `timeout`).
    await new Promise<void>((r) => hangs.push(r));
    return answer(0.99);
  }
  if (tool === "launch" && facts?.app === "Maps") {
    await new Promise<void>((r) => {
      releaseMaps = r;
    });
    return answer(0.99);
  }
  return answer(texts.includes("secret") ? 0.05 : 0.97);
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let config: TentacleConfig;
let requests = 0;
let ended = 0;
const path = (name: string) => join(dir, name);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-dgj3-"));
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
      if (at === "/decide") return decide(req);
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
    decision: {
      url: `http://127.0.0.1:${server.port}/decide`,
      timeoutMs: 2000,
      allowAt: 0.9,
      maxConcurrent: 4,
    },
  };
});

afterAll(async () => {
  for (const r of hangs.splice(0)) r();
  releaseMaps?.();
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

// The installed helper is a shell script here.
posixOnly("bin")(
  "J3: guarded on the worker's desktop — allow lends, a block and a timeout are the person's ask with the reason, D2, the audit on the laptop",
  async () => {
    await writeFile(path("ops"), "");
    const permissions = new PermissionBroker();
    const sessionsDir = path("sessions");
    const saver = new SessionSaver(new LogSessionStore(sessionsDir), () => {});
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
        desktopControl
      />,
    );
    const frame = () => app.lastFrame() ?? "";
    const shows = (text: string) =>
      until(() => frame().includes(text), 10_000).catch(() => {
        throw new Error(`never showed «${text}»:\n${frame()}`);
      });
    const ops = (op: string) =>
      existsSync(path("ops"))
        ? readFileSync(path("ops"), "utf8")
            .split("\n")
            .filter((l) => l.startsWith(`${op} `)).length
        : 0;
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
    const asks = () => frame().includes("Allow once");
    const turn = async (text: string) => {
      const before = ended;
      await say(text);
      return before;
    };
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on"));
      await press(SHIFT_TAB, () => frame().includes("auto-accept guarded"));
      await shows("%");

      // 1. An allow: the 2-step batch runs with no ask, and the guard saw both steps.
      let before = await turn("write in notes");
      await until(() => ended > before, 10_000);
      expect(asks()).toBe(false);
      expect(ops("input")).toBe(2);
      expect(guardAsked).toEqual(["type Notes milk"]);

      // 2. A block: the ordinary desktop ask with its reason; nothing sent yet.
      const inputs = ops("input");
      before = await turn("type the secret");
      await shows("Guardrail:");
      expect(frame()).toContain("Allow once");
      expect(ops("input")).toBe(inputs);
      await press(ENTER, () => !asks());
      await until(() => ended > before, 10_000);
      expect(ops("input")).toBe(inputs + 1);

      // 3. A timeout: the `launch` ask with its reason; nothing launched yet.
      before = await turn("launch Clock");
      await shows("the guard did not answer in time");
      expect(ops("launch")).toBe(0);
      await press(ENTER, () => !asks());
      await until(() => ended > before, 10_000);
      expect(ops("launch")).toBe(1);

      // 4. D2: the guard holds the next launch; the person turns auto-accept off.
      before = await turn("launch Maps");
      await until(() => releaseMaps !== undefined, 10_000);
      await press(SHIFT_TAB, () => feed.current() === "off");
      releaseMaps?.();
      await shows("Allow once");
      expect(frame()).not.toContain("Guardrail:");
      expect(ops("launch")).toBe(1);
      await press(ENTER, () => !asks());
      await until(() => ended > before, 10_000);
      expect(ops("launch")).toBe(2);
      expect(guardAsked).toEqual([
        "type Notes milk",
        "type Notes secret",
        "launch Clock",
        "launch Maps",
      ]);

      // 5. The worker's verdicts are in the laptop's own log.
      await runtime.dispose();
      await saver.drain();
      const files = (await readdir(sessionsDir, { recursive: true })).filter((f) =>
        String(f).endsWith(".jsonl"),
      );
      const text = (
        await Promise.all(files.map((f) => readFile(join(sessionsDir, String(f)), "utf8")))
      ).join("\n");
      const verdicts = text
        .split("\n")
        .filter((line) => line.includes('"type":"guard"'))
        .map(
          (line) =>
            JSON.parse(line) as { kind: string; tool: string; verdict: string; cause: string },
        );
      expect(verdicts.map((v) => `${v.kind} ${v.tool} ${v.verdict} ${v.cause}`)).toEqual([
        "desktop_action type allow model",
        "desktop_action type block model",
        "desktop_action launch block timeout",
        "desktop_action launch allow model",
      ]);
    } finally {
      app.unmount();
      for (const r of hangs.splice(0)) r();
      await runtime.dispose();
    }
  },
  60_000,
);
