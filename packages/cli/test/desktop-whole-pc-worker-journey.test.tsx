/**
 * feat/desktop-whole-pc, the person's own path with a plain `tentacle`: the REAL
 * TUI over the REAL worker (`startWorkerRuntime`), its desktop link spawning the
 * fake helper from where an installed one lives. Nothing is faked between the key
 * presses and the helper.
 *
 * The other journey (`daemon/test/desktop-whole-pc-journey.test.ts`) hands its
 * host the desktop port itself, as `serve` does, so it could not see that the
 * worker's host had none and the bar never showed the consent.
 *
 * Mutation: no `desktop` port in `workerSessionHost` → no `▣` → red.
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { startWorkerRuntime } from "../src/local-runtime.ts";
import { autoAcceptOf, routingAutoAccept } from "../src/session-auto-accept.ts";
import { SessionSaver } from "../src/session-saver.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
const MIN = 60_000;
const [ENTER, SHIFT_TAB, DOWN, RIGHT] = ["\r", "\u001b[Z", "\u001b[B", "\u001b[C"];

interface Wire {
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

/** «launch A, B» → one `desktop_launch` per round, then «done». */
function modelReply(body: Wire): string {
  if (body.tools !== undefined) requests += 1;
  const at = body.messages.findLastIndex((m) => m.role === "user");
  const said = JSON.stringify(body.messages[at]?.content ?? "");
  const apps = /launch ([A-Za-z, ]+)/.exec(said)?.[1]?.split(", ") ?? [];
  const app = body.tools === undefined ? undefined : apps[(body.messages.length - 1 - at) >> 1];
  if (app === undefined && body.tools !== undefined) ended += 1;
  const delta =
    app === undefined
      ? { content: "done" }
      : {
          tool_calls: [
            {
              index: 0,
              id: `c-${body.messages.length}`,
              type: "function",
              function: { name: "desktop_launch", arguments: JSON.stringify({ app }) },
            },
          ],
        };
  const finish = app === undefined ? "stop" : "tool_calls";
  return [{ delta }, { delta: {}, finish_reason: finish }]
    .map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`)
    .concat("data: [DONE]\n\n")
    .join("");
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let config: TentacleConfig;
/** The agent's model calls so far (a title has no tools). */
let requests = 0;
/** The ones that ended a turn. */
let ended = 0;
const path = (name: string) => join(dir, name);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-wpc-"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) =>
      // Anything else is a probe of the engine's own routes.
      new URL(req.url).pathname.endsWith("/chat/completions")
        ? new Response(modelReply((await req.json()) as Wire), {
            headers: { "content-type": "text/event-stream" },
          })
        : new Response("", { status: 404 }),
  });
  const helper = join(dir, "config", "desktop", "bin", desktopHelperBinaryName());
  await mkdir(join(helper, ".."), { recursive: true });
  const env = `FAKE_DESKTOP_PRESENT=1 FAKE_DESKTOP_IDLE_FILE='${path("idle")}' FAKE_DESKTOP_LOG='${path("ops")}' FAKE_DESKTOP_SAYS_FILE='${path("says")}'`;
  await writeFile(helper, `#!/bin/sh\n${env} exec '${process.execPath}' '${FIXTURE}'\n`);
  await chmod(helper, 0o755);
  await writeFile(path("idle"), "1000");
  const base = await loadConfig({ cwd: dir });
  config = {
    ...base,
    configDir: join(dir, "config"),
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model: "test",
    toolsEnabled: { desktop: true },
  };
});

afterAll(async () => {
  server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

/** The TUI on a fresh worker, as a plain `tentacle`. */
async function tui() {
  for (const name of ["ops", "says"]) await writeFile(path(name), "");
  await writeFile(path("idle"), "1000");
  const permissions = new PermissionBroker();
  const runtime = await startWorkerRuntime(
    config,
    {
      permissions,
      saver: new SessionSaver(new LogSessionStore(path("sessions")), () => {}),
      resume: null,
    },
    () => {},
  );
  const feed = routingAutoAccept();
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
  const launched = () =>
    existsSync(path("ops"))
      ? readFileSync(path("ops"), "utf8")
          .split("\n")
          .filter((l) => l.startsWith("launch ")).length
      : 0;
  /** A key written before its screen listens is lost: press until it shows. */
  const press = async (key: string, shown: () => boolean) => {
    for (let i = 0; !shown(); i += 1) {
      if (i === 50) throw new Error(`the key did nothing:\n${frame()}`);
      app.stdin.write(key);
      await poll(shown, 200);
    }
  };
  /** The same for a prompt: typed again until the model is asked. */
  const say = async (text: string) => {
    const before = requests;
    for (let i = 0; requests === before; i += 1) {
      if (i === 50) throw new Error(`never sent «${text}»:\n${frame()}`);
      await shows("Type a task or /command");
      app.stdin.write(text);
      if (!(await poll(() => frame().includes(`❯ ${text}`), 500))) continue;
      await Bun.sleep(60); // Only makes the retry rare.
      app.stdin.write(ENTER);
      await poll(() => requests > before, 1_000);
    }
  };
  const asks = () => frame().includes("Allow once");
  /** Auto-accept on, then one first contact answered «the whole computer, 60 minutes». */
  const consent = async (apps: string) => {
    const before = ended;
    await say(`launch ${apps}`);
    await shows("Whole computer for ‹ 30 › min");
    await press(DOWN, () => frame().includes("❯ ▣ Whole computer"));
    await press(RIGHT, () => frame().includes("Whole computer for ‹ 60 › min"));
    await press(ENTER, () => !asks());
    await until(() => ended > before, 10_000);
  };
  const close = () => {
    app.unmount();
    runtime.dispose();
  };
  return { frame, shows, launched, press, say, asks, consent, close };
}

// The installed helper is a shell script here.
posixOnly("bin")(
  "the bar follows the consent: granted, paused when nobody is here, back by itself",
  async () => {
    const { frame, shows, launched, press, say, asks, consent, close } = await tui();
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on (+desktop)"));
      await shows("%"); // The context count: the session is open.

      // Step 2: Calculator asks, the person picks 60 minutes; TextEdit runs unasked.
      await consent("Calculator, TextEdit");
      expect(launched()).toBe(2);
      await shows("auto-accept on · ▣ PC 60 min · ⌃⌥⎋ stop");

      const allow = async () => {
        const before = ended;
        await press(ENTER, () => !asks());
        await until(() => ended > before, 10_000);
      };
      /** The daemon may hold what it read up to a second ago: launch until `stop`. */
      const launchUntil = async (stop: () => boolean) => {
        for (let turn = 0; !stop(); turn += 1) {
          if (turn === 50) throw new Error(`still not:\n${frame()}`);
          const before = ended;
          await say("launch Clock");
          await until(() => asks() || ended > before, 10_000);
          if (asks() && !stop()) await allow();
        }
      };

      // Nobody touches the computer for 15 minutes: the next app asks, the consent is
      // not on offer, and the bar says it is paused.
      await writeFile(path("idle"), String(15 * MIN + 1_000));
      await launchUntil(asks);
      expect(frame()).not.toContain("Whole computer");
      await shows("⏸ PC paused · Nobody at the PC");

      // The person comes back: a key is all it takes. An app runs unasked again, with
      // no new consent, and the bar says so.
      await writeFile(path("idle"), "1000");
      await allow();
      await launchUntil(() => frame().includes("auto-accept on · ▣ PC 60 min · ⌃⌥⎋ stop"));
      expect(asks()).toBe(false);

      // Auto-accept off ends it at once: back on, nothing of it is left.
      await press(SHIFT_TAB, () => frame().includes("auto-accept off"));
      await press(SHIFT_TAB, () => frame().includes("auto-accept on (+desktop)"));
    } finally {
      close();
    }
  },
  60_000,
);

// Nobody runs a desktop action in this test after the consent: the bar alone.
// Mutations: no `presence` event in the toolset, no read of the facts on it → red.
posixOnly("bin")(
  "the bar is true between two actions: nobody here, back, the kill switch",
  async () => {
    const { frame, shows, press, consent, close } = await tui();
    const helperSays = (event: string, reason?: string) =>
      appendFile(path("says"), `${JSON.stringify({ event, token: "*", reason })}\n`);
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on (+desktop)"));
      await consent("Calculator");
      await shows("▣ PC 60 min");

      await writeFile(path("idle"), String(15 * MIN + 1_000));
      await helperSays("presence");
      await shows("⏸ PC paused · Nobody at the PC");

      await writeFile(path("idle"), "0");
      await helperSays("presence");
      await shows("▣ PC 60 min");

      for (const reason of ["hotkey", "locked"]) {
        await helperSays("stopped", reason);
        await shows("auto-accept on (+desktop)");
        await consent("Calculator");
        await shows("▣ PC 60 min");
      }
    } finally {
      close();
    }
  },
  60_000,
);
