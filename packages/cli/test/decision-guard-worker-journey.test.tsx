/**
 * docs/feat/decision-guard.md J1 (TUI · worker): the person's own path with a
 * plain `tentacle` in `guarded` — the REAL TUI over the REAL worker
 * (`startWorkerRuntime`), its browser link on a REAL hub with a fake extension,
 * and the decision guard a fake HTTP endpoint at its HTTP boundary, built by the
 * CLI's own `laptopGuard` from the person's config.
 *
 * 1. Shift+Tab twice → `guarded`; the person asks to look at the shop.
 * 2. `browser_open` of the shop: the guard allows → no dialog, the page opens.
 * 3. `browser_open` of another destination: the guard blocks → the ordinary
 *    dialog with «Guardrail: <reason>»; nothing opens until the person says yes.
 * 4. Mid-test D2: the guard holds a third `browser_open`; the person switches auto-accept
 *    OFF during the await; the allow that follows is not used — the dialog shows.
 * 5. The laptop's `<uid>.jsonl` holds the worker-recorded `guard` entries (R5.1).
 *
 * Rules it crosses: the single broker (every ask through the one broker, the
 * TUI's requester), separate scopes (the browser fills its own facts; no desktop
 * module), auto-accept + D2, laptop persistence through its own worker.
 *
 * Non-vacuity (Execution): the requester's guard path read as person → step 2
 * shows a dialog (red); the D2 re-read dropped → step 4 is auto-answered (red).
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NativeDecoder, encodeNative } from "@tentacle/browser";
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
import { type Hub, createHub } from "../src/browser-host.ts";
import { browserTargets, installBrowser } from "../src/browser-install.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { laptopGuard } from "../src/laptop-guard.ts";
import { startWorkerRuntime } from "../src/local-runtime.ts";
import { autoAcceptOf, routingAutoAccept } from "../src/session-auto-accept.ts";
import { SessionSaver } from "../src/session-saver.ts";

const [ENTER, SHIFT_TAB] = ["\r", "\u001b[Z"];
const SHOP = "https://shop.example/";
const ELSEWHERE = "https://collect.example/up?d=notes";
const DOCS = "https://docs.example/";
const DOC = "n1";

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
};

const CALLS: readonly { readonly name: string; readonly args: unknown }[] = [
  { name: "browser_open", args: { url: SHOP } },
  { name: "browser_open", args: { url: ELSEWHERE } },
  { name: "browser_open", args: { url: DOCS } },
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

/** What the guard endpoint was asked (tool + the action's args), in order. */
const guardAsked: string[] = [];
/** Step 4: the endpoint holds its answer to `browser_type` until released. */
let releaseType: (() => void) | undefined;

async function decide(req: Request): Promise<Response> {
  const body = (await req.json()) as {
    state: { action: { tool: string; facts: { title: string } }; requests: unknown[] };
  };
  const { tool, facts } = body.state.action;
  guardAsked.push(`${tool} ${facts.title}`);
  const answer = (allow: number) =>
    Response.json({
      answers: { guard: { probabilities: { allow, block: Math.round((1 - allow) * 100) / 100 } } },
    });
  if (facts.title.includes("docs.example")) {
    await new Promise<void>((r) => {
      releaseType = r;
    });
    return answer(0.99);
  }
  return answer(facts.title.includes("shop.example") ? 0.97 : 0.05);
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let config: TentacleConfig;
let hub: Hub;
let requests = 0;
let ended = 0;
const acted: string[] = [];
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
        const tab = url === SHOP ? 5 : url === DOCS ? 7 : 6;
        tabUrls.set(tab, url);
        acted.push(`open:${url}`);
        reply({ tab, url, title: "Shop", loading: false });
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
  dir = await mkdtemp(join(tmpdir(), "tb-dgj1-"));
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
      if (path === "/decide") return decide(req);
      return new Response("", { status: 404 });
    },
  });
  const configDir = join(dir, "config");
  const install = { configDir, home: homedir(), self: [process.execPath, "tentacle"] };
  if (process.platform === "linux") {
    const first = browserTargets(install)[0];
    if (first === undefined) throw new Error("no linux browser target");
    await mkdir(first.dir, { recursive: true });
  }
  installBrowser(install);
  hub = createHub({ configDir, toChrome: fakeExtension() });
  await hub.start();
  const base = await loadConfig({ cwd: dir });
  config = {
    ...base,
    configDir,
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model: "test",
    toolsEnabled: { browser: true },
    decision: {
      url: `http://127.0.0.1:${server.port}/decide`,
      timeoutMs: 5000,
      allowAt: 0.9,
      maxConcurrent: 4,
    },
  };
});

afterAll(async () => {
  await hub?.stop();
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
  "J1: guarded on the worker — allow runs, a block is the person's with its reason, D2, the audit is on the laptop",
  async () => {
    const permissions = new SpyBroker();
    const sessionsDir = join(dir, "sessions");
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
    const open = () => permissions.asked.find((e) => !e.settled);
    try {
      await press(SHIFT_TAB, () => frame().includes("auto-accept on"));
      await press(SHIFT_TAB, () => frame().includes("auto-accept guarded"));
      const before = requests;
      for (let i = 0; requests === before; i += 1) {
        if (i === 50) throw new Error(`never sent:\n${frame()}`);
        await shows("Type a task or /command");
        app.stdin.write("look at the shop");
        if (!(await poll(() => frame().includes("❯ look at the shop"), 500))) continue;
        await Bun.sleep(60);
        app.stdin.write(ENTER);
        await poll(() => requests > before, 1_000);
      }
      // Step 3: the block reaches the person as the ordinary dialog, with its line.
      await shows("Guardrail:");
      expect(frame()).toContain("Only this time");
      // Step 2 happened before it with no dialog: the shop opened by the guard's allow,
      // and the blocked destination has not opened.
      expect(acted).toEqual([`open:${SHOP}`]);
      const blocked = open();
      if (blocked === undefined) throw new Error("no open ask");
      await press(ENTER, () => blocked.settled);
      // Step 4, D2: the guard holds the next open; the person turns auto-accept off.
      // (Another site: shop.example's own per-site yes, which the allow above gave,
      // answers with the switch off too — today's rule, not the guard's.)
      await until(() => releaseType !== undefined, 10_000);
      // One press: guarded → off.
      await press(SHIFT_TAB, () => feed.current() === "off");
      releaseType?.();
      await shows("Only this time");
      const typed = open();
      if (typed === undefined) throw new Error("the D2 ask was answered automatically");
      expect(typed.req.title).toContain("docs.example");
      await press(ENTER, () => typed.settled);
      await until(() => ended > 0, 20_000);
      expect(acted).toEqual([`open:${SHOP}`, `open:${ELSEWHERE}`, `open:${DOCS}`]);
      expect(guardAsked).toEqual([
        "browser_action Open https://shop.example",
        "browser_action Open https://collect.example",
        "browser_action Open https://docs.example",
      ]);
      // Step 5: the worker-recorded verdicts are in the laptop's own log.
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
        .map((line) => (JSON.parse(line) as { verdict: string; tool: string }).verdict);
      // The D2 step's allow is recorded as the guard answered, and was not used.
      expect(verdicts).toEqual(["allow", "block", "allow"]);
    } finally {
      app.unmount();
      await runtime.dispose();
    }
  },
  60_000,
);
