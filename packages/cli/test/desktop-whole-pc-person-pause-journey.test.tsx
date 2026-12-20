/**
 * feat/desktop-whole-pc P1, the owner's failed run (run A) as a journey: the REAL
 * TUI over the REAL worker, its desktop link spawning the fake helper from where an
 * installed one lives. The person gives the whole computer; while the launch they
 * just allowed runs, they press a key; later a key lands while a lent `type` runs.
 *
 * Before P1 the first key ended the consent and auto-accept's lend: every next step
 * asked again. Now it PAUSES: the consent stands, the terminal says paused and how to
 * resume, a person's Resume goes on with no question, and ⌃⌥⎋ is still a real end
 * that the terminal names.
 *
 * With `desktop.autoAllowApps` (P4 c) the same run has no question at all; the key
 * pauses it just the same, and after ⌃⌥⎋ the next app is asked about again.
 *
 * ⌃⌥⎋ between two steps, with «Allow for this session» and nothing armed, is the same
 * end: the model's next step asks, nothing is typed, and an open question is withdrawn.
 *
 * Mutations: `stopDisposition` stopping a hard one-shot again → a question after the
 * launch → red; no `paused` in the row's view → never shows the row → red.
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
const [ENTER, SHIFT_TAB, DOWN] = ["\r", "\u001b[Z", "\u001b[B"];

interface Wire {
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

/** «do launch Calculator, focus w-notes, type w-notes hi» → one tool per round, then «done». */
function modelReply(body: Wire): string {
  if (body.tools !== undefined) requests += 1;
  const at = body.messages.findLastIndex((m) => m.role === "user");
  const said = JSON.stringify(body.messages[at]?.content ?? "");
  const steps = /do ([A-Za-z0-9, -]+)/.exec(said)?.[1]?.split(", ") ?? [];
  const step =
    body.tools === undefined ? undefined : steps[(body.messages.length - 1 - at) >> 1]?.split(" ");
  if (step === undefined && body.tools !== undefined) ended += 1;
  const call = (name: string, args: unknown) => ({
    tool_calls: [
      {
        index: 0,
        id: `c-${body.messages.length}`,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  });
  const delta =
    step === undefined
      ? { content: "done" }
      : step[0] === "focus"
        ? call("desktop_focus", { window: step[1] })
        : step[0] === "type"
          ? call("desktop_type", { window: step[1], text: step[2] })
          : call("desktop_launch", { app: step[1] });
  const finish = step === undefined ? "stop" : "tool_calls";
  return [{ delta }, { delta: {}, finish_reason: finish }]
    .map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`)
    .concat("data: [DONE]\n\n")
    .join("");
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let config: TentacleConfig;
let requests = 0;
let ended = 0;
/** The last tool answer the model got. */
let told = "";
/** The model thinks for as long as `until` says, once it got this many tool answers. */
let think: { readonly after: number; readonly until: Promise<void>; began?: true } | undefined;
const path = (name: string) => join(dir, name);
const ops = (): string[] =>
  existsSync(path("ops")) ? readFileSync(path("ops"), "utf8").split("\n") : [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-wpc-pause-"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      if (!new URL(req.url).pathname.endsWith("/chat/completions")) {
        return new Response("", { status: 404 });
      }
      const body = (await req.json()) as Wire;
      const last = body.messages.at(-1);
      if (body.tools !== undefined && last?.role === "tool") told = JSON.stringify(last.content);
      const reply = modelReply(body);
      const answers = body.messages.filter((m) => m.role === "tool").length;
      if (body.tools !== undefined && think?.after === answers) {
        think.began = true;
        await think.until;
      }
      return new Response(reply, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const helper = join(dir, "config", "desktop", "bin", desktopHelperBinaryName());
  await mkdir(join(helper, ".."), { recursive: true });
  const env = [
    "FAKE_DESKTOP_PAUSE=1",
    "FAKE_DESKTOP_JUDGE=1",
    "FAKE_DESKTOP_PRESENT=1",
    `FAKE_DESKTOP_KEY_AT_FILE='${path("key")}'`,
    `FAKE_DESKTOP_IDLE_FILE='${path("idle")}'`,
    `FAKE_DESKTOP_LOG='${path("ops")}'`,
    `FAKE_DESKTOP_SAYS_FILE='${path("says")}'`,
  ].join(" ");
  await writeFile(helper, `#!/bin/sh\n${env} exec '${process.execPath}' '${FIXTURE}'\n`);
  await chmod(helper, 0o755);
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

async function tui(keyAt: string, autoAllowApps = false) {
  for (const name of ["ops", "says"]) await writeFile(path(name), "");
  await writeFile(path("idle"), "1000");
  await writeFile(path("key"), keyAt);
  const permissions = new PermissionBroker();
  const runtime = await startWorkerRuntime(
    { ...config, desktop: { ...config.desktop, autoAllowApps } },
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
      desktopUnasked={autoAllowApps}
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
      await Bun.sleep(60); // Only makes the retry rare.
      app.stdin.write(ENTER);
      await poll(() => requests > before, 1_000);
    }
  };
  const asks = () => frame().includes("Allow once");
  /** The n-th pause the helper was told to show, once it is. */
  const pauseShown = async (n: number): Promise<string> => {
    const shown = () => ops().filter((l) => l.startsWith("pause_show "));
    await until(() => shown().length >= n || asks(), 10_000).catch(() => {
      throw new Error(`no pause ${n}:\n${ops().join("\n")}\n${frame()}`);
    });
    expect(asks()).toBe(false);
    return shown()[n - 1]?.split(" ")[1] ?? "";
  };
  /** The person answers on the computer (the Mac's menu or ⌃⌥R): the helper says so. */
  const helperSays = (line: unknown) => appendFile(path("says"), `${JSON.stringify(line)}\n`);
  const close = () => {
    app.unmount();
    runtime.dispose();
  };
  return { frame, shows, press, say, asks, pauseShown, helperSays, close };
}

// The installed helper is a shell script here.
posixOnly("bin")(
  "run A: a key while the just-allowed launch runs pauses; the consent and the lend survive",
  async () => {
    // The key lands during the launch and during the type; the focus in between runs.
    const { frame, shows, press, say, asks, pauseShown, helperSays, close } =
      await tui("launch input");
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on (+desktop)"));
      await shows("%");
      const before = ended;
      await say("do launch Calculator, focus w-notes, type w-notes hi");
      await shows("Whole computer for ‹ 30 › min");
      await press(DOWN, () => frame().includes("❯ ▣ Whole computer"));
      await press(ENTER, () => !asks());

      // The launch ran, the key landed: a PAUSE, not an end. No question; the
      // consent is still on the bar; the row says paused and how to resume.
      const first = await pauseShown(1);
      // The helper was told the question was open while the person answered it, and
      // closed before the step it allowed ran (point 4: never while a step acts).
      const told = ops().filter((l) => /^(asking|launch) /.test(l));
      expect(
        told.map((l) => l.split(" ").slice(0, 1).concat(l.split(" ").slice(2)).join(" ")),
      ).toEqual(["asking true", "asking false", "launch"]);
      await shows("▣ PC 30 min");
      await shows("Desktop control paused: you pressed a key");
      await shows("Resume: ⌃⌥R or the menu-bar icon · ⌃⌥⎋ stops");

      // The person resumes on the computer: the turn goes on with no question.
      await helperSays({ event: "pause_answer", token: first, reason: "resume" });
      const second = await pauseShown(2);
      expect(
        ops()
          .filter((l) => /^(launch|focus|input) /.test(l))
          .map((l) => l.split(" ")[0]),
      ).toEqual(["launch", "focus", "input"]);
      await shows("Desktop control paused: you pressed a key");
      await helperSays({ event: "pause_answer", token: second, reason: "resume" });
      await until(() => ended > before || asks(), 10_000);
      expect(asks()).toBe(false);
      await until(() => !frame().includes("Desktop control paused"), 5_000);
      await shows("auto-accept on · ▣ PC 30 min · ⌃⌥⎋ stop");

      // ⌃⌥⎋ stays a real end, and the terminal names it.
      await helperSays({ event: "stopped", token: "*", reason: "hotkey" });
      await shows("Desktop control ended: ⌃⌥⎋ was pressed");
      await shows("auto-accept on (+desktop)");
    } finally {
      close();
    }
  },
  60_000,
);

// Mutations: the worker not passing the option → a question for Calculator → red; a stop
// that leaves the option on → no question after ⌃⌥⎋ → red.
posixOnly("bin")(
  "the option on: no question for any app, a key still pauses, ⌃⌥⎋ brings the questions back",
  async () => {
    const { frame, shows, press, say, asks, pauseShown, helperSays, close } = await tui(
      "launch input",
      true,
    );
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on (+desktop, no app questions)"));
      await shows("%");
      const before = ended;
      await say("do launch Calculator, focus w-notes, type w-notes hi");
      // `pauseShown` fails if a question is on the screen instead.
      for (const n of [1, 2]) {
        const pause = await pauseShown(n);
        await shows("Desktop control paused: you pressed a key");
        await helperSays({ event: "pause_answer", token: pause, reason: "resume" });
      }
      await until(() => ended > before || asks(), 10_000);
      expect(asks()).toBe(false);
      const acts = () => ops().filter((l) => /^(asking|launch|focus|input) /.test(l));
      expect(acts().map((l) => l.split(" ")[0])).toEqual(["launch", "focus", "input"]);
      await shows("auto-accept on (+desktop, no app questions)");

      await helperSays({ event: "stopped", token: "*", reason: "hotkey" });
      await until(() => !frame().includes("no app questions"), 5_000);
      await shows("auto-accept on (+desktop)");
      await say("do focus w-notes");
      await shows("Allow for this session");
      expect(acts().at(-1)).toContain("asking");
    } finally {
      close();
    }
  },
  60_000,
);

// Review finding 1. Mutation: the pause not looked at before a token is made → an `input`
// is sent while the row says paused → red.
posixOnly("bin")(
  "a key just BEFORE a step: the step waits and is not done; after Resume the next one runs",
  async () => {
    const { frame, shows, press, say, asks, pauseShown, helperSays, close } = await tui("windows");
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on (+desktop)"));
      await shows("%");
      const before = ended;
      await say("do launch Calculator, focus w-notes, type w-notes hi");
      await shows("Whole computer for ‹ 30 › min");
      await press(DOWN, () => frame().includes("❯ ▣ Whole computer"));
      await press(ENTER, () => !asks());

      // The key landed while the type looked its window up: paused, and nothing typed.
      const pause = await pauseShown(1);
      await shows("Desktop control paused: you pressed a key");
      const acts = () =>
        ops()
          .filter((l) => /^(launch|focus|input) /.test(l))
          .map((l) => l.split(" ")[0]);
      // Time for a wrong build to type.
      await poll(() => acts().includes("input") || ended > before, 300);
      expect(acts()).toEqual(["launch", "focus"]);
      expect(ended).toBe(before);

      await helperSays({ event: "pause_answer", token: pause, reason: "resume" });
      await until(() => ended > before || asks(), 10_000);
      expect(asks()).toBe(false);
      expect(acts()).toEqual(["launch", "focus"]);
      await say("do type w-notes hi");
      await until(() => acts().includes("input") || asks(), 10_000);
      expect(acts()).toEqual(["launch", "focus", "input"]);
    } finally {
      close();
    }
  },
  60_000,
);

// Owner 2026-12-19: ⌃⌥⎋ closes everything. Mutation: a kill that leaves the session's
// grants when nothing is armed → «b» is typed with no question → red.
posixOnly("bin")(
  "allowed for the session: ⌃⌥⎋ while the model thinks stops the next step; over a question it withdraws it",
  async () => {
    const { frame, shows, press, say, asks, helperSays, close } = await tui("never");
    const acts = () =>
      ops()
        .filter((l) => /^(launch|focus|input) /.test(l))
        .map((l) => l.split(" ")[0]);
    let goOn = () => {};
    const thought = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    think = { after: 1, until: thought };
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on (+desktop)"));
      await shows("%");
      const before = ended;
      await say("do focus w-notes, type w-notes b");
      await shows("Allow for this session");
      await press(ENTER, () => !asks());
      // Notes is allowed for the session, and between the two steps nothing is armed.
      await until(() => think?.began === true || asks(), 10_000);
      expect(asks()).toBe(false);
      expect(acts()).toEqual(["focus"]);

      await helperSays({ event: "stopped", token: "*", reason: "hotkey" });
      await shows("Desktop control ended: ⌃⌥⎋ was pressed");
      goOn();
      await until(() => asks() || ended > before, 10_000);
      expect(acts()).toEqual(["focus"]);
      expect(asks()).toBe(true);

      // Again over the open question: it goes away, and the model is told not to go on.
      await helperSays({ event: "stopped", token: "*", reason: "hotkey" });
      await until(() => ended > before, 10_000);
      await until(() => !asks(), 5_000);
      expect(told).toContain("the person pressed ⌃⌥⎋");
      expect(told).toContain("Do not try again");
      expect(acts()).toEqual(["focus"]);
    } finally {
      think = undefined;
      goOn();
      close();
    }
  },
  60_000,
);
