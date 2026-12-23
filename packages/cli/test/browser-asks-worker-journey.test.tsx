/**
 * docs/feat/browser-asks-simplify.md J1w (review F3): the person's own path with
 * a plain `tentacle` — the REAL TUI over the REAL worker (`startWorkerRuntime`),
 * whose browser link dials a REAL hub with a fake extension on the Chrome end.
 * In the worker nobody daemon-side answers auto-accept: the TUI does, from the
 * request it rebuilt off the wire (`toPermissionRequest`, which carries `human`).
 *
 * Auto-accept ON, the shop flow: open, search + Enter, a result, login
 * (password + one-time code), «Place order». The person sees exactly two
 * dialogs: the form's login fields (K2) and the payment click (K3).
 *
 * Mutations: `autoApproves` excluding `browser_action` again → five dialogs →
 * red; the wire's `human` dropped on K3 → the TUI auto-answers the payment
 * click → one dialog → red.
 *
 * J3 on the same real path (review «fix + S5-S9» finding 1): the extension's
 * «Ferma» while the model is typing in the page reaches the worker's REAL glue
 * (`worker.ts` `stopTurn` → `SessionHost.cancelCurrent`): the turn ends
 * `cancelled` and the extension hears `stop_result {cancelled: 1}`. The same case
 * through `startDaemon` (`serve.ts`' own glue), over its real WebSocket. Mutation,
 * per host: its `stopTurn` returning `false` → `cancelled: 0` → red.
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NativeDecoder, encodeNative } from "@tentacle/browser";
import { webSocketChannelFactory } from "@tentacle/client";
import {
  PermissionBroker,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
  allowAll,
} from "@tentacle/core";
import { LogSessionStore } from "@tentacle/daemon";
import { App } from "@tentacle/tui";
import { render } from "ink-testing-library";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { poll, until } from "../../client/test/support/fakes.ts";
import { type Hub, createHub } from "../src/browser-host.ts";
import { browserTargets, installBrowser } from "../src/browser-install.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { type LocalRuntime, createLocalRuntime, startWorkerRuntime } from "../src/local-runtime.ts";
import { startDaemon } from "../src/serve.ts";
import { autoAcceptOf, routingAutoAccept } from "../src/session-auto-accept.ts";
import { SessionSaver } from "../src/session-saver.ts";

const [ENTER, SHIFT_TAB] = ["\r", "\u001b[Z"];
const SHOP = "https://shop.example/";
const DOC = "n1";

/** The element each ref names, as the extension's probe reports it. */
const FACTS: Record<string, Record<string, unknown>> = {
  search: {
    tag: "input",
    type: "search",
    name: "Search",
    inForm: true,
    submits: false,
    formMethod: "get",
    formAction: "https://shop.example/search",
    form: `${DOC}.0`,
    page: SHOP,
  },
  result: { tag: "a", name: "Red shoes", href: "https://shop.example/p/1", page: SHOP },
  password: {
    tag: "input",
    type: "password",
    autocomplete: "current-password",
    name: "Password",
    inForm: true,
    submits: false,
    formMethod: "post",
    formAction: "https://shop.example/login",
    form: `${DOC}.1`,
    page: SHOP,
  },
  otp: {
    tag: "input",
    type: "text",
    autocomplete: "one-time-code",
    name: "Code",
    inForm: true,
    submits: false,
    formMethod: "post",
    formAction: "https://shop.example/login",
    form: `${DOC}.1`,
    page: SHOP,
  },
  order: {
    tag: "button",
    name: "Place order",
    submits: true,
    inForm: true,
    formMethod: "post",
    formAction: "https://shop.example/checkout",
    form: `${DOC}.2`,
    page: SHOP,
  },
};

/** The model's tool calls, one per round after the person's prompt. */
const CALLS: readonly { readonly name: string; readonly args: unknown }[] = [
  { name: "browser_open", args: { url: SHOP } },
  { name: "browser_type", args: { tab: 5, ref: "search", text: "shoes", submit: true } },
  { name: "browser_click", args: { tab: 5, ref: "result" } },
  { name: "browser_type", args: { tab: 5, ref: "password", text: "hunter2" } },
  { name: "browser_type", args: { tab: 5, ref: "otp", text: "123456" } },
  { name: "browser_click", args: { tab: 5, ref: "order" } },
];

interface Wire {
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

function modelReply(body: Wire): string {
  if (body.tools !== undefined) requests += 1;
  const at = body.messages.findLastIndex((m) => m.role === "user");
  const round = (body.messages.length - 1 - at) >> 1;
  const next = body.tools === undefined ? undefined : CALLS[round];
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
let dir: string;
let config: TentacleConfig;
let hub: Hub;
let requests = 0;
let ended = 0;
/** What acted in «Chrome» (a probe only reports facts). */
const acted: string[] = [];
/** J3: hold every acting `type` (the model «is typing» in the page); `held` answers them. */
let holdTyping = false;
const held: (() => void)[] = [];
/** What the hub sent the extension that is not a request (`stop_result`, …). */
const toExtension: Record<string, unknown>[] = [];

/** The fake extension: answers every frame the hub sends it. */
function fakeExtension(): (bytes: Uint8Array) => void {
  const tabUrls = new Map<number, string>();
  const decoder: NativeDecoder = new NativeDecoder({
    onMessage: (m) => {
      const frame = m as Record<string, unknown>;
      if (frame.event !== undefined) {
        toExtension.push(frame);
        return;
      }
      const reply = (result: unknown) =>
        queueMicrotask(() => hub.fromChrome(encodeNative({ id: frame.id, ok: true, result })));
      if (frame.check === true) {
        const id = (Array.isArray(frame.tabs) ? frame.tabs[0] : undefined) as number | undefined;
        const url = id === undefined ? undefined : tabUrls.get(id);
        reply({ tabs: id !== undefined && url !== undefined ? [{ id, title: "", url }] : [] });
        return;
      }
      if (frame.op === "open") {
        const url = String(frame.url);
        tabUrls.set(5, url);
        acted.push(`open:${url}`);
        reply({ tab: 5, url, title: "Shop", loading: false });
        return;
      }
      if (frame.op === "click" || frame.op === "type") {
        const ref = String(frame.ref ?? "");
        const facts = FACTS[ref] ?? { tag: "div" };
        if (frame.probe === true) {
          reply({ facts });
          return;
        }
        acted.push(`${String(frame.op)}:${ref}`);
        if (holdTyping && frame.op === "type") {
          held.push(() => reply({ facts, typed: "x", outcomes: [{ kind: "none" }] }));
          return;
        }
        reply({ facts, typed: "x", outcomes: [{ kind: "none" }] });
        return;
      }
      if (frame.id !== undefined) reply({});
    },
    onViolation: () => {},
  });
  return (bytes) => decoder.push(bytes);
}

beforeAll(async () => {
  // Short: a unix socket path is capped at 103 bytes.
  dir = await mkdtemp(join(tmpdir(), "tb-baw-"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) =>
      new URL(req.url).pathname.endsWith("/chat/completions")
        ? new Response(modelReply((await req.json()) as Wire), {
            headers: { "content-type": "text/event-stream" },
          })
        : new Response("", { status: 404 }),
  });
  const configDir = join(dir, "config");
  // The native host «installed» (the worker offers the browser group only then).
  // On Linux a browser counts as installed only if its profile root exists (what a
  // Chrome that has run once leaves); the test home is empty, so make it (macOS
  // needs nothing). The real install path runs, not a faked platform.
  const install = { configDir, home: homedir(), self: [process.execPath, "tentacle"] };
  if (process.platform === "linux") {
    // The product's own lookup (CHROME_CONFIG_HOME first, then XDG), never a guess.
    const first = browserTargets(install)[0];
    if (first === undefined) throw new Error("no linux browser target");
    await mkdir(first.dir, { recursive: true });
  }
  installBrowser(install);
  const toChrome = fakeExtension();
  hub = createHub({ configDir, toChrome });
  await hub.start();
  const base = await loadConfig({ cwd: dir });
  config = {
    ...base,
    configDir,
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model: "test",
    toolsEnabled: { browser: true },
  };
});

afterAll(async () => {
  await hub?.stop();
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

/** The ONE broker: records each ask the runtime raised, and when it settled. */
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
  "auto-accept ON: the TUI shows exactly two browser dialogs, the login fields and «Place order»",
  async () => {
    const permissions = new SpyBroker();
    const runtime = await startWorkerRuntime(
      config,
      {
        permissions,
        saver: new SessionSaver(new LogSessionStore(join(dir, "sessions")), () => {}),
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
    const asks = () => frame().includes("Allow once");
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on"));
      const before = requests;
      for (let i = 0; requests === before; i += 1) {
        if (i === 50) throw new Error(`never sent:\n${frame()}`);
        await shows("Type a task or /command");
        app.stdin.write("shop");
        if (!(await poll(() => frame().includes("❯ shop"), 500))) continue;
        await Bun.sleep(60);
        app.stdin.write(ENTER);
        await poll(() => requests > before, 1_000);
      }
      // Play the person: every dialog drawn is answered «Allow once» (its first row).
      const shown: string[] = [];
      const deadline = Date.now() + 30_000;
      while (ended === 0) {
        if (Date.now() > deadline) throw new Error(`the turn never ended:\n${frame()}`);
        const open = permissions.asked.find((e) => !e.settled);
        if (asks() && open !== undefined) {
          shown.push(open.req.title);
          await press(ENTER, () => open.settled);
        }
        await poll(() => ended > 0 || asks(), 50);
      }
      expect(shown).toEqual([
        expect.stringContaining("Type into the password fields of this form"),
        expect.stringContaining("Click “Place order”"),
      ]);
      expect(acted).toEqual([
        `open:${SHOP}`,
        "type:search",
        "click:result",
        "type:password",
        "type:otp",
        "click:order",
      ]);
      // Every other browser ask reached the TUI and was answered by its auto-accept.
      expect(permissions.asked.filter((e) => e.req.kind === "browser_action")).toHaveLength(6);
    } finally {
      app.unmount();
      runtime.dispose();
    }
  },
  60_000,
);

/** The two real hosts whose glue wires «Ferma» to `cancelCurrent`. */
const HOSTS: Record<
  string,
  (saver: SessionSaver) => Promise<{ runtime: LocalRuntime; stop: () => Promise<void> }>
> = {
  worker: async (saver) => {
    const runtime = await startWorkerRuntime(
      config,
      { permissions: new PermissionBroker(allowAll), saver, resume: null },
      () => {},
    );
    return { runtime, stop: async () => runtime.dispose() };
  },
  serve: async (saver) => {
    const daemon = await startDaemon(config, { host: "127.0.0.1", port: 0 });
    const runtime = await createLocalRuntime({
      channel: await webSocketChannelFactory(daemon.url, {})(),
      disposeTransport: () => {},
      permissions: new PermissionBroker(allowAll),
      saver,
      cwd: config.cwd,
      model: "test",
      resume: null,
    });
    return {
      runtime,
      stop: async () => {
        await runtime.release();
        await daemon.stop();
      },
    };
  },
};

for (const [name, start] of Object.entries(HOSTS)) {
  posixOnly("os")(
    `J3 ${name}: «Ferma» from the extension, the model typing in the page: the turn ends cancelled, stop_result {cancelled: 1}`,
    async () => {
      acted.length = 0;
      toExtension.length = 0;
      holdTyping = true;
      const { runtime, stop } = await start(
        new SessionSaver(new LogSessionStore(join(dir, `sessions-j3-${name}`)), () => {}),
      );
      try {
        const controller = runtime.createSession();
        const events: { type: string; reason?: unknown }[] = [];
        const turn = (async () => {
          for await (const event of controller.send("shop")) {
            events.push(event as { type: string; reason?: unknown });
          }
        })();
        // The model's second call, `browser_type` into the search box, is in Chrome now.
        await until(() => acted.includes("type:search"), 15_000);
        hub.fromChrome(encodeNative({ event: "stop" }));
        await until(() => toExtension.some((f) => f.event === "stop_result"), 5_000);
        expect(toExtension.find((f) => f.event === "stop_result")).toEqual({
          event: "stop_result",
          cancelled: 1,
          daemons: 1,
          reported: 1,
        });
        // Chrome finishes the keystrokes it was given (a held op ends the turn only once it
        // returns, as after Esc: the same cancel). The turn must not go on to the next round.
        for (const release of held.splice(0)) release();
        await turn;
        expect(events.filter((e) => e.type === "turn_end").map((e) => e.reason)).toEqual([
          "cancelled",
        ]);
        // Nothing acted after the typing it stopped.
        expect(acted).toEqual([`open:${SHOP}`, "type:search"]);
      } finally {
        holdTyping = false;
        for (const release of held.splice(0)) release();
        await stop();
      }
    },
    30_000,
  );
}
