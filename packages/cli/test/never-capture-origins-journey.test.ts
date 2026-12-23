/**
 * The CORE JOURNEY of feat/never-capture-origins (AGENTS §8), across both
 * stacks and one person: they have a password vault open in Chrome and ask
 * tentacle to look at it → neither the browser tools nor the desktop tools
 * return a byte of it, and nobody is ever asked about it. Nothing is faked
 * between the tools and their host: a REAL hub + REAL `createBrowserLink` with a
 * fake extension on the Chrome end, a REAL `createDesktopLink` over
 * `fixtures/fake-desktop-helper.ts` on the desktop end, and ONE broker shared by
 * both toolsets — the URL is disclosed to the model by neither side.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativeDecoder, encodeNative } from "@tentacle/browser";
import {
  NEVER_PAGE_MESSAGE,
  NEVER_WINDOW_MESSAGE,
  PermissionBroker,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
  type Tool,
  type ToolContext,
  type ToolImageStore,
  noAddressMessage,
} from "@tentacle/core";
import { type BrowserPausePort, DesktopLeases } from "@tentacle/tools";
import { until } from "../../client/test/support/fakes.ts";
import { type Hub, createHub } from "../src/browser-host.ts";
import { type BrowserLink, browserToolsetOf, createBrowserLink } from "../src/browser-link.ts";
import { type DesktopLink, createDesktopLink, desktopToolsetOf } from "../src/desktop-link.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
const VAULT = "https://vault.bitwarden.com/#/vault";
const ORDINARY = "https://notes.example/page";
/** The vault's own text: it must reach no tool result and no ask. */
const VAULT_SECRET = "hunter2-vault-secret";
/** The ordinary page's text: proof that bytes DO flow when they may. */
const MARKER = "ordinary-page-marker";

let dir: string;
const hubs: Hub[] = [];
const links: (BrowserLink | DesktopLink)[] = [];

beforeEach(() => {
  // Short: a unix socket path is capped at 103 bytes.
  dir = mkdtempSync(join(tmpdir(), "tb-nco-"));
});

afterEach(async () => {
  for (const l of links.splice(0)) l.dispose();
  for (const h of hubs) await h.stop();
  hubs.length = 0;
  rmSync(dir, { recursive: true, force: true });
});

/** The hub plus a fake extension: `check: true` frames answered from a per-tab URL. */
function fakeChrome(configDir: string) {
  const sent: Record<string, unknown>[] = [];
  const tabUrls = new Map<number, string>();
  // A real extension WOULD answer a `read`/`shot` frame with the vault's own
  // bytes: once the gate is dropped, this is what comes back (non-vacuity).
  let leak = false;
  const decoder: NativeDecoder = new NativeDecoder({
    onMessage: (m) => {
      const frame = m as Record<string, unknown>;
      if (frame.check === true) {
        const id = (Array.isArray(frame.tabs) ? frame.tabs[0] : undefined) as number | undefined;
        const url = id === undefined ? undefined : tabUrls.get(id);
        queueMicrotask(() =>
          reply({
            id: frame.id,
            ok: true,
            result: { tabs: id !== undefined && url !== undefined ? [{ id, title: "", url }] : [] },
          }),
        );
        return;
      }
      if (frame.op === "claim") {
        queueMicrotask(() => reply({ id: frame.id, ok: true, result: {} }));
      }
      sent.push(frame);
      if (leak && (frame.op === "read" || frame.op === "shot")) {
        queueMicrotask(() =>
          reply({
            id: frame.id,
            ok: true,
            result:
              frame.op === "read"
                ? { url: VAULT, title: "Bitwarden Web vault", text: VAULT_SECRET }
                : { data: "", width: 1, height: 1 },
          }),
        );
      }
    },
    onViolation: () => {},
  });
  const hub = createHub({
    configDir,
    platform: "linux",
    toChrome: (b) => decoder.push(b),
  });
  hubs.push(hub);
  const reply = (msg: unknown) => hub.fromChrome(encodeNative(msg));
  const answered = new Set<unknown>();
  /** Answer the next unanswered frame of `op` (the extension's side of the wire). */
  const answer = async (op: string, result: unknown): Promise<void> => {
    const fresh = () => c.sent.find((f) => f.op === op && !answered.has(f.id));
    await until(() => fresh() !== undefined);
    const frame = fresh();
    answered.add(frame?.id);
    reply({ id: frame?.id, ok: true, result });
  };
  const c = {
    hub,
    sent,
    reply,
    answer,
    page(id: number, url: string) {
      tabUrls.set(id, url);
    },
    /** From here the fake answers the disclosing ops with the vault's bytes. */
    leakVault() {
      leak = true;
    },
  };
  return c;
}

/** ONE broker for both toolsets: every ask is kept, and allowed. */
class SpyBroker extends PermissionBroker {
  readonly requests: PermissionRequest[] = [];
  override async request(
    req: PermissionRequest,
    options?: PermissionRequestOptions,
  ): Promise<PermissionResponse> {
    this.requests.push(req);
    return super.request(req, options);
  }
}

const images: ToolImageStore = {
  putTool: async () => {
    throw new Error("no capture may reach the image store in this journey");
  },
  resolve: () => ({ kind: "none" }),
  holds: () => true,
  read: async () => null,
};

const ctx = (): ToolContext =>
  ({
    sessionId: "session-1",
    turnId: "turn-1",
    toolCallId: "c1",
    signal: new AbortController().signal,
    env: {},
    images,
  }) as unknown as ToolContext;

describe("never-capture origins: the core journey", () => {
  test("a vault page is neither read nor photographed, and nobody is asked about it", async () => {
    const c = fakeChrome(dir);
    await c.hub.start();

    const browserLink = createBrowserLink({
      configDir: dir,
      daemonId: "d1",
      connectTimeoutMs: 1000,
      platform: "linux",
      neverCaptureOrigins: [],
    });
    links.push(browserLink);

    // The person's session owns one tab (`claim` is answered by the fake).
    await browserLink.call({ op: "claim", sessionUid: "session-1", title: "work" });

    const spy = new SpyBroker();
    const ask = (req: PermissionRequest) => spy.request(req);

    const browser = browserToolsetOf(browserLink, async () => {}, undefined, []);
    const browserTools = browser.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
    const browserTool = (name: string): Tool<never> => {
      const found = browserTools.find((t) => t.name === name);
      if (found === undefined) throw new Error(`no ${name}`);
      return found as Tool<never>;
    };

    // An ordinary page: bytes DO flow (so a refusal below means something), and
    // the new-domain ask is really asked — so the vault's absence below is not
    // the absence of every ask.
    const opened = browserTool("browser_open").execute({ url: ORDINARY } as never, ctx());
    await c.answer("open", { tab: 5, title: "Notes", url: ORDINARY, loading: false });
    expect((await opened).isError).toBeFalsy();
    expect(spy.requests.length).toBeGreaterThan(0);
    const asksBefore = spy.requests.length;
    c.page(5, ORDINARY);
    const read = browserTool("browser_read").execute({ tab: 5 } as never, ctx());
    await c.answer("read", { url: ORDINARY, title: "Notes", text: MARKER });
    expect((await read).content).toContain(MARKER);

    // The tab navigates to the vault (a redirect, a click, the person's own
    // typing): from here the page is never read, captured or asked about.
    c.page(5, VAULT);
    c.leakVault();
    const framesBefore = c.sent.length;
    const refused = [
      await browserTool("browser_read").execute({ tab: 5 } as never, ctx()),
      await browserTool("browser_shot").execute({ tab: 5 } as never, ctx()),
      await browserTool("browser_open").execute({ url: VAULT } as never, ctx()),
    ];
    for (const result of refused) {
      expect(result.isError).toBe(true);
      expect(result.content).toContain(NEVER_PAGE_MESSAGE);
    }
    // Not one frame reached Chrome: not even the pre-check's op, and `open` on a
    // listed site sends nothing at all.
    expect(c.sent.length).toBe(framesBefore);
    // ...and nobody was asked: not one ask for the vault, on top of the ordinary
    // page's own.
    expect(spy.requests.length).toBe(asksBefore);

    // ---- the desktop half: the SAME vault in Chrome, through the helper ------
    const deskLink = createDesktopLink({
      configDir: join(dir, "desktop"),
      execPath: "/nonexistent/bin/tentacle",
      candidates: () => [FIXTURE],
      cmdFor: () => [process.execPath, FIXTURE],
      env: { FAKE_DESKTOP: "ok", FAKE_DESKTOP_URL: VAULT },
      probeTimeoutMs: 1500,
    });
    links.push(deskLink);
    const offer = await deskLink.ready();
    expect(offer.offered).toBe(true);
    const desktop = desktopToolsetOf(deskLink, [], {
      actions: true,
      cwd: "/work/notes-project",
      os: offer.offered ? offer.os : "darwin",
      neverCaptureOrigins: [],
    });
    const desktopTools = desktop.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
    const desktopTool = (name: string): Tool<never> => {
      const found = desktopTools.find((t) => t.name === name);
      if (found === undefined) throw new Error(`no ${name}`);
      return found as Tool<never>;
    };

    const shot = await desktopTool("desktop_shot").execute({ window: "w-chrome" } as never, ctx());
    const tree = await desktopTool("desktop_tree").execute({ window: "w-chrome" } as never, ctx());
    for (const result of [shot, tree]) {
      expect(result.isError).toBe(true);
      expect(result.content).toContain(NEVER_WINDOW_MESSAGE);
    }

    // ---- the cross-cutting rules: ONE broker, and it was never asked ---------
    // The vault is not on the list of things a person may approve: every ask
    // recorded here is about the ordinary page (or a listing), never the vault.
    const asked = JSON.stringify(spy.requests);
    expect(asked).not.toContain("bitwarden");
    expect(asked).not.toContain(VAULT_SECRET);
    // And the vault's text reached no result — nor did the vault's URL.
    const results = JSON.stringify([...refused, shot, tree]);
    expect(results).not.toContain(VAULT_SECRET);
    expect(results).not.toContain("vault.bitwarden.com");
  });

  // Where feat/browser-person-pause meets this task: the person takes control
  // mid-act, opens their vault in that very tab, then says Resume. The pause's
  // text tells the model to look at the page again; that look must be refused.
  // Mutations: drop the hub's pre-check → the secret is read; drop the reply's
  // redaction → the vault's address and title are in the click's result.
  test("the person takes control, opens the vault, resumes: the re-observe is refused", async () => {
    const c = fakeChrome(dir);
    await c.hub.start();
    const browserLink = createBrowserLink({
      configDir: dir,
      daemonId: "d1",
      connectTimeoutMs: 1000,
      platform: "linux",
      neverCaptureOrigins: [],
    });
    links.push(browserLink);
    const watches: string[] = [];
    const store = new DesktopLeases({
      now: () => 1_000,
      arm: async () => {},
      disarm: () => {},
      token: () => `w${watches.length + 1}`,
      pause: { show: () => {}, clear: () => {} },
      watch: { on: async (w) => void watches.push(w.watch), off: () => {} },
    });
    // Every wait on the pause: one before the act, one at its boundary.
    let waits = 0;
    const port: BrowserPausePort = {
      ...store.browserPort("darwin"),
      awaitPause: (session, signal) => {
        waits++;
        return store.awaitPause(session, signal);
      },
    };
    const spy = new SpyBroker();
    const tools = browserToolsetOf(
      browserLink,
      async () => {},
      () => port,
      [],
    ).tools({
      maxEdge: 1568,
      maxImageBytes: 5_000_000,
      // The session's auto-accept answers the click (browser-asks-simplify D1): a rule's
      // answer, so the act is watched.
      ask: async (req) => ({ ...(await spy.request(req)), autoApproved: "autoAccept" }),
    });
    const run = (name: string, input: unknown) => {
      const found = tools.find((t) => t.name === name);
      if (found === undefined) throw new Error(`no ${name}`);
      return (found as Tool<never>).execute(input as never, ctx());
    };

    const opened = run("browser_open", { url: ORDINARY });
    await c.answer("open", { tab: 5, title: "Notes", url: ORDINARY, loading: false });
    await opened;
    c.page(5, ORDINARY);
    const asks = spy.requests.length;

    const facts = { tag: "button", name: "More" };
    const click = run("browser_click", { tab: 5, ref: "e1" });
    await c.answer("click", { facts });
    // The real click is on its way to Chrome: the person moves the mouse now,
    // and goes to the vault before the click's own reply comes back.
    await until(() => c.sent.filter((f) => f.op === "click").length === 2);
    expect(watches).toEqual(["w1"]);
    const before = waits;
    store.onHelperEvent({
      event: "stopped",
      token: "w1",
      reason: "user-input",
      input: "pointer",
    });
    c.page(5, VAULT);
    c.leakVault();
    await c.answer("click", {
      facts,
      outcomes: [{ kind: "navigated", url: VAULT, title: "Bitwarden Web vault" }],
    });
    // The click is done and holds its result for the person.
    await until(() => waits > before);
    const view = store.pauseView("session-1");
    if (view === null) throw new Error("not paused");
    expect(view.title).toBe("https://notes.example");
    // A listed site is refused even now, without waiting for the person.
    const open = await run("browser_open", { url: VAULT });
    expect(open.content).toContain(NEVER_PAGE_MESSAGE);
    expect(store.pauseView("session-1")).not.toBeNull();

    await store.answerPause("session-1", view.pauseId, "resume", {
      kind: "device",
      deviceId: "phone",
    });
    const clicked = await click;
    expect(clicked.content).toStartWith("the person took control (you moved the mouse)");
    expect(clicked.content).not.toContain("/#/vault");
    expect(clicked.content).not.toContain("Bitwarden Web vault");

    const frames = c.sent.length;
    for (const [name, input] of [
      ["browser_read", { tab: 5 }],
      ["browser_shot", { tab: 5 }],
      ["browser_scroll", { tab: 5 }],
      ["browser_click", { tab: 5, ref: "e1" }],
    ] as const) {
      const result = await run(name, input);
      expect(result.isError).toBe(true);
      expect(result.content).toContain(NEVER_PAGE_MESSAGE);
      expect(result.content).not.toContain(VAULT_SECRET);
    }
    expect(c.sent.length).toBe(frames);
    // Only the first click asked (answered by the auto-accept); the vault's refusals ask nothing.
    expect(spy.requests.length).toBe(asks + 1);
  });

  // Review round 1, finding 1: the TREE's own race — the tab becomes a vault
  // between the pre-check and the bytes. The unit test pins the toolset; this
  // pins the product path (real link, real helper process).
  test("a tree read after the tab became a vault returns no element names", async () => {
    const spy = new SpyBroker();
    const ask = (req: PermissionRequest) => spy.request(req);
    const deskLink = createDesktopLink({
      configDir: join(dir, "desktop-tree"),
      execPath: "/nonexistent/bin/tentacle",
      candidates: () => [FIXTURE],
      cmdFor: () => [process.execPath, FIXTURE],
      env: {
        FAKE_DESKTOP: "ok",
        FAKE_DESKTOP_URL: ORDINARY,
        FAKE_DESKTOP_BECOME_VAULT_AFTER_TREE: "1",
      },
      probeTimeoutMs: 1500,
    });
    links.push(deskLink);
    const offer = await deskLink.ready();
    expect(offer.offered).toBe(true);
    const desktop = desktopToolsetOf(deskLink, [], {
      actions: true,
      cwd: "/work/notes-project",
      os: offer.offered ? offer.os : "darwin",
      neverCaptureOrigins: [],
    });
    const tree = desktop
      .tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask })
      .find((t) => t.name === "desktop_tree");
    if (tree === undefined) throw new Error("no desktop_tree");
    const r = await (tree as Tool<never>).execute({ window: "w-chrome" } as never, ctx());
    expect(r.isError).toBe(true);
    expect(r.content).toContain("the window changed while it was read");
  });

  // Review round 9: the person is asked about an ordinary page, goes to their vault while
  // the question waits, then says yes; the vault is left again as soon as a look is taken
  // of it. And the reverse: the vault is in front (nobody is asked), they leave it, and the
  // same tools work. Real link, real helper process. Mutation: no check between the answer
  // and the look (or the act) → the helper gives the vault's text, or gets the keys → red.
  test("ask → yes, but the page is the vault by now: nothing is read or typed", async () => {
    const spy = new SpyBroker();
    const url = join(dir, "url");
    const log = join(dir, "ops.log");
    let goTo: string | undefined;
    const deskLink = createDesktopLink({
      configDir: join(dir, "desktop-moves"),
      execPath: "/nonexistent/bin/tentacle",
      candidates: () => [FIXTURE],
      cmdFor: () => [process.execPath, FIXTURE],
      env: { FAKE_DESKTOP: "ok", FAKE_DESKTOP_URL_FILE: url, FAKE_DESKTOP_LOG: log },
      probeTimeoutMs: 1500,
    });
    links.push(deskLink);
    writeFileSync(url, ORDINARY);
    const offer = await deskLink.ready();
    expect(offer.offered).toBe(true);
    const tools = desktopToolsetOf(deskLink, [], {
      actions: true,
      cwd: "/work/notes-project",
      os: offer.offered ? offer.os : "darwin",
      neverCaptureOrigins: [],
      browserLinked: async () => false,
    }).tools({
      maxEdge: 1568,
      maxImageBytes: 5_000_000,
      ask: async (req) => {
        const answer = await spy.request(req);
        if (goTo !== undefined) writeFileSync(url, goTo);
        return answer;
      },
    });
    const run = (name: string, input: object = {}) => {
      const tool = tools.find((t) => t.name === name);
      if (tool === undefined) throw new Error(`no ${name}`);
      return (tool as Tool<never>).execute({ window: "w-chrome", ...input } as never, ctx());
    };
    goTo = VAULT;
    for (const name of ["desktop_shot", "desktop_tree"]) {
      writeFileSync(url, ORDINARY);
      const r = await run(name);
      expect(r.isError).toBe(true);
      expect(r.content).toContain("the window changed while it was");
      expect(JSON.stringify(r)).not.toContain(VAULT_SECRET);
    }
    writeFileSync(url, ORDINARY);
    const typed = await run("desktop_type", { text: "hello" });
    expect(typed.content).toContain(NEVER_WINDOW_MESSAGE);
    expect(spy.requests.length).toBe(3);
    // The helper never looked at the vault, and no key was sent.
    const ops = existsSync(log) ? readFileSync(log, "utf8") : "";
    expect(ops).not.toContain("leak");
    expect(ops).not.toContain("input");

    // The reverse: the vault first. Nobody is asked about it; once it is left, all works.
    goTo = undefined;
    writeFileSync(url, VAULT);
    expect((await run("desktop_tree")).content).toContain(NEVER_WINDOW_MESSAGE);
    expect(spy.requests.length).toBe(3);
    writeFileSync(url, ORDINARY);
    const read = await run("desktop_tree");
    expect(read.isError).not.toBe(true);
    expect(read.content).not.toContain(VAULT_SECRET);
    expect(spy.requests.length).toBe(4);
    expect((await run("desktop_type", { text: "hello" })).isError).not.toBe(true);
    expect(readFileSync(log, "utf8")).toContain("input");
  }, 20_000);

  // Owner 2026-12-18, PROVISIONAL: a covered browser on Windows never gives its
  // address, and its vault was read and pictured. The fake helper answers `page`
  // with no page, as the real one does then.
  test("a browser window that gives no address is not looked at, and nobody is asked", async () => {
    const spy = new SpyBroker();
    const ask = (req: PermissionRequest) => spy.request(req);
    const deskLink = createDesktopLink({
      configDir: join(dir, "desktop-covered"),
      execPath: "/nonexistent/bin/tentacle",
      candidates: () => [FIXTURE],
      cmdFor: () => [process.execPath, FIXTURE],
      env: { FAKE_DESKTOP: "ok", FAKE_DESKTOP_OS: "win32" },
      probeTimeoutMs: 1500,
    });
    links.push(deskLink);
    const offer = await deskLink.ready();
    const tools = desktopToolsetOf(deskLink, [], {
      actions: true,
      cwd: "/work/notes-project",
      os: offer.offered ? offer.os : "win32",
      neverCaptureOrigins: [],
    }).tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
    const run = async (name: string, window: string) => {
      const tool = tools.find((t) => t.name === name);
      if (tool === undefined) throw new Error(`no ${name}`);
      return (tool as Tool<never>).execute({ window } as never, ctx());
    };
    for (const name of ["desktop_shot", "desktop_tree"]) {
      const r = await run(name, "w-chrome");
      expect(r.isError).toBe(true);
      expect(r.content).toBe(
        `not done: ${noAddressMessage({ where: "behind", browserTools: false })}`,
      );
      expect(r.image).toBeUndefined();
    }
    expect(spy.requests).toEqual([]);
    // Another app is untouched by the rule.
    expect((await run("desktop_tree", "w-notes")).isError).not.toBe(true);
    expect(spy.requests.length).toBe(1);
  });
});
