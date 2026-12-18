/**
 * feat/never-capture-origins, review round 5 finding 1: the two HOSTS hand the
 * helper's `page` fact and the person's sites to the desktop tools. A real
 * `startDaemon` and a real worker thread, a scripted model that asks for the
 * browser window's tree, and the fake helper installed where a real one is. With
 * either line removed from `serve.ts` or `worker.ts` every other test stayed green.
 * Round 6 found the same of the BROWSER tools' two lines: the sites reach the hub (the
 * link's hello) and `browser_open`'s own refusal, over a fake hub.
 *
 * Mutations, per host: no `page:` → the ordinary page is refused → red; no
 * `neverCaptureOrigins:` → the person's own site is read → red.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { NEVER_PAGE_MESSAGE, OLD_HELPER_PAGE_MESSAGE } from "@tentacle/core";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { hubSocketPath } from "../src/browser-host.ts";
import { browserTargets, installBrowser } from "../src/browser-install.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { HOSTS, oneTurn } from "./fixtures/desktop-page-host.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
const HOST = join(import.meta.dir, "fixtures", "desktop-page-host.ts");
const ORDINARY = "https://notes.example/page";
/** A site only the PERSON listed: no default covers it. */
const OWN_SITE = "https://bank.example/accounts";

const sse = (events: unknown[]): Response =>
  new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });

let model: ReturnType<typeof Bun.serve>;
let root = "";
/** The installed helper is a `#!/bin/sh` wrapper (win32 wants an `.exe`). */
const onSh = posixOnly("bin");
/** What the tool answered, as the model was told it. */
let told: string[] = [];
/** The one tool the model calls. */
let wanted: { name: string; input: Record<string, unknown> };

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "dp-"));
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method === "GET") return new Response("not found", { status: 404 });
      const body = (await req.json()) as {
        tools?: unknown;
        messages: { role: string; content?: unknown }[];
      };
      const results = body.messages.filter((m) => m.role === "tool");
      if (body.tools === undefined || results.length > 0) {
        told.push(...results.map((m) => JSON.stringify(m.content)));
        return sse([
          { choices: [{ delta: { content: "done" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ]);
      }
      const call = { name: wanted.name, arguments: JSON.stringify(wanted.input) };
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: call }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ]);
    },
  });
});

afterAll(async () => {
  model.stop(true);
  await rm(root, { recursive: true, force: true });
});

/** The hub the link dials: it keeps every hello, and answers any op with an error. */
interface Hub {
  readonly hellos: Record<string, unknown>[];
  readonly stop: () => Promise<void>;
}
async function fakeHub(configDir: string): Promise<Hub> {
  const path = hubSocketPath(configDir);
  await mkdir(dirname(path), { recursive: true });
  const hellos: Record<string, unknown>[] = [];
  const server = createServer((socket) => {
    const lines = createInterface({ input: socket });
    let greeted = false;
    lines.on("line", (line) => {
      const frame = JSON.parse(line) as Record<string, unknown>;
      if (!greeted) {
        greeted = true;
        hellos.push(frame);
        socket.write(`${JSON.stringify({ ok: true })}\n`);
        return;
      }
      socket.write(`${JSON.stringify({ id: frame.id, ok: false, error: "fake hub" })}\n`);
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  return {
    hellos,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * The child's world, whatever this process has: a home under `root` (on Linux the
 * browsers' folders follow `XDG_CONFIG_HOME`, never `HOME` alone), and a `PATH` with
 * nothing in it but a stub `open`. So no browser can be started, even when the link
 * gives up on the hub and the tools try to (`launchChrome`); the stub keeps a record.
 */
async function childEnv() {
  const home = join(root, "home");
  const bin = join(root, "only-stubs");
  const record = join(root, "launches");
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "open"), `#!/bin/sh\necho "$@" >> '${record}'\n`);
  await chmod(join(bin, "open"), 0o755);
  const { CHROME_CONFIG_HOME: _, ...rest } = process.env;
  const env = {
    ...rest,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    PATH: bin,
  };
  const launches = () => readFile(record, "utf8").catch(() => "");
  return { home, env, launches };
}

let count = 0;
/** A config whose desktop helper is the fake one, showing `env`'s page. */
async function configWith(
  env: Record<string, string>,
  // Off for the rows that run in this process: they have no use for it.
  tools: { readonly browser?: true } = {},
): Promise<TentacleConfig> {
  count += 1;
  const cwd = join(root, `p${count}`);
  const bin = join(cwd, "config", "desktop", "bin");
  await mkdir(bin, { recursive: true });
  const helper = join(bin, "tentacle-desktop");
  const vars = Object.entries(env).map(([key, value]) => `${key}='${value}'`);
  await writeFile(helper, `#!/bin/sh\n${vars.join(" ")} exec '${process.execPath}' '${FIXTURE}'\n`);
  await chmod(helper, 0o755);
  const base = await loadConfig({
    cwd,
    configDir: join(cwd, "config"),
    scaffold: false,
    env: {
      HOME: cwd,
      TENTACLE_MODEL_API_KEY: "k",
      TENTACLE_MODEL_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      TENTACLE_MODEL: "test",
    },
  });
  return {
    ...base,
    toolsEnabled: { desktop: true, browser: tools.browser === true },
    desktop: { ...base.desktop, neverCaptureOrigins: ["bank.example"] },
  };
}

describe("the page rule, through each real host", () => {
  for (const name of HOSTS) {
    /** One turn that looks at the browser window: what the model was told, and the asks. */
    const look = async (env: Record<string, string>) => {
      const config = await configWith(env);
      wanted = { name: "desktop_tree", input: { window: "w-chrome" } };
      told = [];
      const asked = await oneTurn(name, config);
      return { told: told.join("\n"), asked };
    };

    onSh(
      `${name}: the browser tools and their hub get the person's own sites`,
      async () => {
        const config = await configWith({}, { browser: true });
        const { home, env, launches } = await childEnv();
        const at = { self: ["true"], configDir: config.configDir, home, env };
        // Linux writes only for a browser that has run once.
        const first = browserTargets(at)[0];
        if (first === undefined || !first.dir.startsWith(`${root}/`))
          throw new Error("not a scratch");
        await mkdir(first.dir, { recursive: true });
        installBrowser(at);
        const hub = await fakeHub(config.configDir);
        const open = async (url: string) => {
          wanted = { name: "browser_open", input: { url } };
          told = [];
          const child = Bun.spawn([process.execPath, HOST, name, JSON.stringify(config)], {
            env,
            stdout: "pipe",
            stderr: "pipe",
          });
          const out = await new Response(child.stdout).text();
          if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text());
          return { told: told.join("\n"), ...(JSON.parse(out) as { asked: string[] }) };
        };
        try {
          // Refused by the tool itself: no hub is dialled, and no person is asked.
          const own = await open(OWN_SITE);
          expect(own.told).toContain(NEVER_PAGE_MESSAGE);
          expect(own.asked).toEqual([]);
          expect(hub.hellos).toEqual([]);
          const ordinary = await open(ORDINARY);
          expect(ordinary.told).toContain("fake hub");
          expect(hub.hellos.map((h) => h.neverCaptureOrigins)).toEqual([["bank.example"]]);
          expect(await launches()).toBe("");
        } finally {
          await hub.stop();
        }
      },
      60_000,
    );

    onSh(
      `${name}: an ordinary page is read, the person's own site is not`,
      async () => {
        const ordinary = await look({ FAKE_DESKTOP_URL: ORDINARY });
        expect(ordinary.told).toContain("AXSecureTextField");
        expect(ordinary.asked).toEqual(["desktop_action"]);
        const own = await look({ FAKE_DESKTOP_URL: OWN_SITE });
        expect(own.told).toContain(NEVER_PAGE_MESSAGE);
        expect(own.told).not.toContain("AXSecureTextField");
        expect(own.asked).toEqual([]);
      },
      60_000,
    );

    onSh(
      `${name}: a helper that cannot report pages reads no browser`,
      async () => {
        const old = await look({ FAKE_DESKTOP_URL: ORDINARY, FAKE_DESKTOP_NO_PAGE: "1" });
        expect(old.told).toContain(OLD_HELPER_PAGE_MESSAGE);
        expect(old.asked).toEqual([]);
      },
      60_000,
    );
  }
});
