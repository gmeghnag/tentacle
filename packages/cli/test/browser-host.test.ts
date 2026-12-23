import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BROWSER_EXTENSION_ID, BROWSER_LINK_VERSION, NativeDecoder } from "@tentacle/browser";
import { encodeNative } from "@tentacle/browser";
import { BROWSER_NEVER_ORIGINS_DEFAULTS, NEVER_PAGE_MESSAGE } from "@tentacle/browser";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import { until } from "../../client/test/support/fakes.ts";
import {
  CHROME_CLOSED_MESSAGE,
  type Hub,
  NO_EXTENSION_MESSAGE,
  VERSION_MESSAGE,
  browserDir,
  createHub,
  hubEndpoint,
  hubRecordPath,
  hubSocketPath,
  originAllowed,
  readHubRecord,
} from "../src/browser-host.ts";
import { statusBrowser } from "../src/browser-install.ts";
import { createBrowserLink, wireBrowserStop } from "../src/browser-link.ts";

let dir: string;
let hubs: Hub[] = [];
const links: { dispose(): void }[] = [];
beforeEach(() => {
  // Short: a unix socket path is capped at 103 bytes.
  dir = mkdtempSync(join(tmpdir(), "tb-"));
});
afterEach(async () => {
  for (const l of links.splice(0)) l.dispose();
  for (const h of hubs) await h.stop();
  hubs = [];
  rmSync(dir, { recursive: true, force: true });
});

/**
 * The POSIX shape on any host: a `hub.sock` file and its mode. win32's pipe +
 * token has its own describe at the end of this file.
 */
const POSIX_PLATFORM = "linux";

/** A hub with a fake extension: frames it sends to Chrome are collected. */
function fakeChrome(configDir = dir, opTimeoutMs?: number, stopWaitMs?: number) {
  const sent: Record<string, unknown>[] = [];
  // feat/never-capture-origins: the page each tab shows, answered to the hub's
  // `check: true` frames (which are kept apart, so frame counts stay readable).
  const tabUrls = new Map<number, string>();
  const checks: Record<string, unknown>[] = [];
  let autoCheck = true;
  const decoder = new NativeDecoder({
    onMessage: (m) => {
      const frame = m as Record<string, unknown>;
      if (frame.check === true) {
        checks.push(frame);
        const id = (Array.isArray(frame.tabs) ? frame.tabs[0] : undefined) as number | undefined;
        if (!autoCheck) return;
        const url = id === undefined ? undefined : tabUrls.get(id);
        queueMicrotask(() =>
          reply({
            id: frame.id,
            ok: true,
            result: {
              tabs: id !== undefined && url !== undefined ? [{ id, title: "", url }] : [],
            },
          }),
        );
        return;
      }
      sent.push(frame);
    },
    onViolation: () => {},
  });
  const hub = createHub({
    configDir,
    platform: POSIX_PLATFORM,
    toChrome: (b) => decoder.push(b),
    ...(opTimeoutMs === undefined ? {} : { opTimeoutMs }),
    ...(stopWaitMs === undefined ? {} : { stopWaitMs }),
  });
  hubs.push(hub);
  const reply = (msg: unknown) => hub.fromChrome(encodeNative(msg));
  return {
    hub,
    sent,
    checks,
    reply,
    /** The page tab `id` shows; `undefined` = the tab just closed. */
    page(id: number, url: string | undefined) {
      if (url === undefined) tabUrls.delete(id);
      else tabUrls.set(id, url);
    },
    noAutoCheck() {
      autoCheck = false;
    },
    yesAutoCheck() {
      autoCheck = true;
    },
  };
}

function link(daemonId: string, configDir = dir) {
  const l = createBrowserLink({
    configDir,
    daemonId,
    connectTimeoutMs: 1000,
    platform: POSIX_PLATFORM,
  });
  links.push(l);
  return l;
}

describe("browser hub: origin, stale socket, second profile", () => {
  test("only the pinned extension origin may spawn the host", () => {
    expect(originAllowed(`chrome-extension://${BROWSER_EXTENSION_ID}/`)).toBe(true);
    expect(originAllowed("chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/")).toBe(false);
    expect(originAllowed(undefined)).toBe(false);
  });

  test("with a store id, the dev AND the store copy may spawn the host — no other", () => {
    const ids = [BROWSER_EXTENSION_ID, "abcdefghijklmnopabcdefghijklmnop"];
    expect(originAllowed(`chrome-extension://${BROWSER_EXTENSION_ID}/`, ids)).toBe(true);
    expect(originAllowed("chrome-extension://abcdefghijklmnopabcdefghijklmnop/", ids)).toBe(true);
    expect(originAllowed("chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/", ids)).toBe(false);
    expect(originAllowed("chrome-extension://abcdefghijklmnopabcdefghijklmnop", ids)).toBe(false);
    expect(originAllowed(undefined, ids)).toBe(false);
  });

  // win32 cannot `stat` a bound socket file (EACCES), so "is that stale file
  // live?" is a POSIX property; win32's pipe has its own second-start row.
  posixOnly("os")(
    "a stale socket file is replaced; a LIVE hub makes the second host exit",
    async () => {
      mkdirSync(browserDir(dir), { recursive: true });
      writeFileSync(hubSocketPath(dir), "stale");
      const first = fakeChrome();
      expect(await first.hub.start()).toBe(true);
      const second = fakeChrome();
      expect(await second.hub.start()).toBe(false);
      // The live hub is untouched by the refused second host.
      const claim = link("d1").call({ op: "claim", sessionUid: "s1", title: "t" });
      await until(() => first.sent.length === 1);
      first.reply({ id: first.sent[0]?.id, ok: true, result: {} });
      await claim;
      expect(second.sent).toEqual([]);
    },
  );
});

describe("browser hub: ops and ownership (D1)", () => {
  test("claim → open → read reach the extension; an unowned tab never does", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = link("d1");
    const claim = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    expect(c.sent[0]).toMatchObject({ op: "claim", sessionUid: "s1" });
    c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
    await claim;

    const open = l.call({ op: "open", sessionUid: "s1", url: "https://a.test/" });
    await until(() => c.sent.length === 2);
    c.reply({ id: c.sent[1]?.id, ok: true, result: { tab: 5, title: "A" } });
    expect(await open).toEqual({ tab: 5, title: "A" });

    const read = l.call({ op: "read", sessionUid: "s1", tab: 5, mode: "text" });
    await until(() => c.sent.length === 3);
    c.reply({ id: c.sent[2]?.id, ok: true, result: "hello" });
    expect(await read).toBe("hello");

    // Tab 9 is not ours: refused by the HUB, no frame reaches Chrome.
    await expect(l.call({ op: "read", sessionUid: "s1", tab: 9, mode: "text" })).rejects.toThrow(
      /not one of this session's tabs/,
    );
    expect(c.sent.length).toBe(3);
  });

  test("an op from a session that never claimed is refused without reaching Chrome", async () => {
    const c = fakeChrome();
    await c.hub.start();
    await expect(
      link("d1").call({ op: "open", sessionUid: "nobody", url: "https://a.test/" }),
    ).rejects.toThrow(/does not hold the browser/);
    expect(c.sent).toEqual([]);
  });

  test("two daemons, one session: the second claim is refused; after the first leaves it can claim", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const a = link("dA");
    const p = a.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
    await p;
    await expect(link("dB").call({ op: "claim", sessionUid: "s1", title: "T" })).rejects.toThrow(
      /held by another tentacle process/,
    );
    a.dispose();
    // The lease ended with the connection: the extension is told to release the group.
    await until(() => c.sent.some((m) => m.op === "release" && m.sessionUid === "s1"));
    expect(c.hub.ownership.holds({ daemonId: "dA", sessionUid: "s1" })).toBe(false);
  });

  test("the extension's handover event marks the tab handed-over and owned", async () => {
    const c = fakeChrome();
    await c.hub.start();
    c.reply({ event: "handover", sessionUid: "s1", tab: 7 });
    expect(c.hub.ownership.tabsOf("s1")).toEqual([7]);
    expect(c.hub.ownership.isHandedOver(7)).toBe(true);
  });

  test("a probe on a handed-over tab says so; an action spends it; close is ownership-checked (B5)", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = link("d1");
    const claim = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
    await claim;
    c.reply({ event: "handover", sessionUid: "s1", tab: 7 });
    await until(() => c.hub.ownership.isHandedOver(7));

    const probe = l.call({ op: "click", sessionUid: "s1", tab: 7, ref: "e1", probe: true });
    await until(() => c.sent.length === 2);
    c.reply({ id: c.sent[1]?.id, ok: true, result: { facts: { tag: "a" } } });
    expect(await probe).toEqual({ facts: { tag: "a" }, handedOver: true });
    expect(c.hub.ownership.isHandedOver(7)).toBe(true);

    const act = l.call({ op: "click", sessionUid: "s1", tab: 7, ref: "e1" });
    await until(() => c.sent.length === 3);
    c.reply({ id: c.sent[2]?.id, ok: true, result: { clicked: true } });
    await act;
    expect(c.hub.ownership.isHandedOver(7)).toBe(false);

    await expect(l.call({ op: "close", sessionUid: "s1", tab: 9 })).rejects.toThrow(
      /not one of this session's tabs/,
    );
    expect(c.sent.length).toBe(3);
  });

  test("tab_closed from Chrome drops ownership and reaches the daemons", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = link("d1");
    const events: unknown[] = [];
    l.onEvent((e) => events.push(e));
    const p = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
    await p;
    c.hub.ownership.addTab("s1", 5);
    c.reply({ event: "tab_closed", tab: 5 });
    await until(() => events.length === 1);
    expect(events[0]).toEqual({ event: "tab_closed", tab: 5 });
    await expect(l.call({ op: "read", sessionUid: "s1", tab: 5, mode: "text" })).rejects.toThrow(
      /not one of this session's tabs/,
    );
  });
});

describe("browser hub: failure modes", () => {
  test("Chrome quits mid-call: the pending op fails loudly, daemons are told, the socket is gone", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = link("d1");
    const events: unknown[] = [];
    l.onEvent((e) => events.push(e));
    const p = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    const failed = p.then(
      () => "ok",
      (e: Error) => e.message,
    );
    await c.hub.chromeClosed();
    expect(await failed).toBe(CHROME_CLOSED_MESSAGE);
    await until(() => events.length === 1);
    expect(events[0]).toEqual({ event: "chrome_closed" });
    // No hub any more: a fresh call says the extension is not there.
    const fresh = link("d2");
    await expect(fresh.call({ op: "tabs", sessionUid: "s1" })).rejects.toThrow(
      NO_EXTENSION_MESSAGE,
    );
  });

  test("an op the extension never answers fails after the timeout", async () => {
    const c = fakeChrome(dir, 50);
    await c.hub.start();
    await expect(link("d1").call({ op: "claim", sessionUid: "s1", title: "T" })).rejects.toThrow(
      /did not answer in time/,
    );
  });

  test("an op over Chrome's 1 MB limit is refused locally, not sent", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = link("d1");
    const p = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
    await p;
    c.hub.ownership.addTab("s1", 5);
    await expect(
      l.call({
        op: "read",
        sessionUid: "s1",
        tab: 5,
        mode: "html",
        selector: "a".repeat(1024 * 1024 + 10),
      }),
    ).rejects.toThrow(/over 1 MB/);
    expect(c.sent.length).toBe(1);
  });

  test("version skew: a hello with another version gets the install hint", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const reply = await new Promise<string>((resolve) => {
      const { createConnection } = require("node:net") as typeof import("node:net");
      const s = createConnection(hubSocketPath(dir));
      s.on("connect", () =>
        s.write(`${JSON.stringify({ version: BROWSER_LINK_VERSION + 1, daemonId: "x" })}\n`),
      );
      s.on("data", (d) => resolve(d.toString()));
    });
    expect(JSON.parse(reply)).toEqual({ ok: false, error: VERSION_MESSAGE });
  });

  test("no hub: the link says Chrome is not running with the extension, and re-dials later", async () => {
    const l = link("d1");
    await expect(l.call({ op: "tabs", sessionUid: "s1" })).rejects.toThrow(NO_EXTENSION_MESSAGE);
    expect(l.status()).toEqual({ state: "unavailable", reason: NO_EXTENSION_MESSAGE });
    const c = fakeChrome();
    await c.hub.start();
    const claim = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
    await claim;
    expect(l.status()).toEqual({ state: "connected" });
  });

  test("a dead listener that is not a hub (never answers) times the dial out", async () => {
    mkdirSync(browserDir(dir), { recursive: true });
    const silent = createServer(() => {});
    await new Promise<void>((r) => silent.listen(hubSocketPath(dir), () => r()));
    const l = createBrowserLink({
      configDir: dir,
      daemonId: "d1",
      connectTimeoutMs: 100,
      platform: POSIX_PLATFORM,
    });
    links.push(l);
    await expect(l.call({ op: "tabs", sessionUid: "s1" })).rejects.toThrow(NO_EXTENSION_MESSAGE);
    silent.close();
  });
});

describe("browser hub: the per-tab network ring (B4)", () => {
  async function claimed(c: ReturnType<typeof fakeChrome>, daemonId: string, sessionUid: string) {
    const l = link(daemonId);
    const before = c.sent.length;
    const p = l.call({ op: "claim", sessionUid, title: "T" });
    await until(() => c.sent.length === before + 1);
    c.reply({ id: c.sent[before]?.id, ok: true, result: {} });
    await p;
    return l;
  }

  test("a traced request reaches ONLY its owner, by pull: never broadcast to another daemon (D1)", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const mine = await claimed(c, "d1", "s1");
    const other = await claimed(c, "d2", "s2");
    // Another daemon's RAW bytes: what reaches its socket, not what its link parses.
    const raw = createConnection(hubSocketPath(dir));
    let bytes = "";
    raw.on("data", (d) => {
      bytes += d.toString();
    });
    raw.write(`${JSON.stringify({ version: BROWSER_LINK_VERSION, daemonId: "d3" })}\n`);
    await until(() => bytes.includes('"ok":true'));
    c.hub.ownership.addTab("s1", 5);
    const entry = { url: "https://a.test/x?token=SECRET", method: "GET", status: 200 };
    c.reply({ event: "net", tab: 5, tier: "headers", entry });
    // A later broadcast proves the stream was flushed past the net event.
    c.reply({ event: "tab_closed", tab: 99 });
    await until(() => bytes.includes("tab_closed"));
    raw.destroy();
    expect(bytes).not.toContain("SECRET");
    const page = (await mine.call({ op: "net", sessionUid: "s1", tab: 5, action: "list" })) as {
      entries: { seq: number; tier: string; entry: unknown }[];
      dropped: number;
    };
    expect(page.entries).toEqual([{ seq: 0, tier: "headers", entry }]);
    expect(page.dropped).toBe(0);
    expect(await mine.call({ op: "net", sessionUid: "s1", tab: 5, action: "get", seq: 0 })).toEqual(
      { seq: 0, tier: "headers", entry },
    );
    // Another session cannot pull it either: the tab check runs first.
    await expect(
      other.call({ op: "net", sessionUid: "s2", tab: 5, action: "list" }),
    ).rejects.toThrow(/belongs to another session/);
    // list/get are answered by the hub itself: no net op reached Chrome.
    expect(c.sent.filter((m) => m.op === "net")).toEqual([]);
  });

  test("a closed tab's ring is dropped; an evicted seq says so", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c, "d1", "s1");
    c.hub.ownership.addTab("s1", 5);
    c.reply({ event: "net", tab: 5, tier: "headers", entry: { url: "https://a.test/" } });
    await expect(
      l.call({ op: "net", sessionUid: "s1", tab: 5, action: "get", seq: 7 }),
    ).rejects.toThrow(/no network entry #7/);
    c.reply({ event: "tab_closed", tab: 5 });
    c.hub.ownership.addTab("s1", 5);
    const page = (await l.call({ op: "net", sessionUid: "s1", tab: 5, action: "list" })) as {
      entries: unknown[];
    };
    expect(page.entries).toEqual([]);
  });
});

describe("win32: the hub is a pipe behind a token (docs/feat/windows-local-ipc.md)", () => {
  const TOKEN = "ab".repeat(32);
  /** A tokenized endpoint on `name`: on POSIX the test's "pipe" is a real socket. */
  const mintAt =
    (name = "h1.sock", token = TOKEN) =>
    () => ({ kind: "pipe" as const, pipe: join(dir, name), token });

  function pipedHub(mint: () => { kind: "pipe"; pipe: string; token: string }) {
    const hub = createHub({ configDir: dir, platform: "win32", toChrome: () => {}, mint });
    hubs.push(hub);
    return hub;
  }

  test("start records the endpoint, and stop deletes only its own record", async () => {
    const hub = pipedHub(mintAt());
    expect(await hub.start()).toBe(true);
    expect(readHubRecord(dir)).toEqual({ kind: "pipe", pipe: join(dir, "h1.sock"), token: TOKEN });
    // The record is the win32 endpoint; POSIX stays the socket path.
    expect(hubEndpoint(dir, "win32")).toEqual(readHubRecord(dir));
    expect(hubEndpoint(dir, "darwin")).toEqual({
      kind: "socket",
      path: hubSocketPath(dir),
    });
    await hub.stop();
    expect(readHubRecord(dir)).toBeNull();
  });

  test("an unreadable or empty record is no hub, never a dial", () => {
    expect(readHubRecord(dir)).toBeNull();
    mkdirSync(browserDir(dir), { recursive: true });
    writeFileSync(join(browserDir(dir), "hub.json"), "{half a js");
    expect(readHubRecord(dir)).toBeNull();
    writeFileSync(
      join(browserDir(dir), "hub.json"),
      JSON.stringify({ schemaVersion: 1, pipe: join(dir, "h1.sock"), token: "" }),
    );
    expect(readHubRecord(dir)).toBeNull();
  });

  test("a second start with a live hub returns false", async () => {
    const first = pipedHub(mintAt());
    expect(await first.start()).toBe(true);
    const second = pipedHub(mintAt("h2.sock"));
    expect(await second.start()).toBe(false); // a live hub owns this browser
    expect(readHubRecord(dir)).toMatchObject({ pipe: join(dir, "h1.sock") });
  });

  test("two concurrent starts leave exactly one hub", async () => {
    // A stale record naming a dead pipe: both hosts probe it, find nothing, and
    // both mint. Their writes then interleave; only the re-read after `listen`
    // tells the earlier one it lost.
    mkdirSync(browserDir(dir), { recursive: true });
    writeFileSync(
      join(browserDir(dir), "hub.json"),
      JSON.stringify({ schemaVersion: 1, pipe: join(dir, "dead.sock"), token: TOKEN }),
    );
    const a = pipedHub(mintAt("a.sock", "aa".repeat(32)));
    const b = pipedHub(mintAt("b.sock", "bb".repeat(32)));
    const results = await Promise.all([a.start(), b.start()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = results[0] ? join(dir, "a.sock") : join(dir, "b.sock");
    const record = readHubRecord(dir);
    expect(record?.kind === "pipe" ? record.pipe : null).toBe(winner);
  });

  test("`browser status` finds the live piped hub (not `hub.sock`)", async () => {
    const env = { configDir: dir, home: dir, self: ["tentacle"], platform: "win32" as const };
    expect((await statusBrowser(env))[1]).toContain("not running");
    const hub = pipedHub(mintAt());
    expect(await hub.start()).toBe(true);
    expect((await statusBrowser(env))[1]).toBe("chrome link: connected (extension running)");
  });

  test("a client without the token never gets a frame; the link's own is served", async () => {
    const hub = pipedHub(mintAt());
    expect(await hub.start()).toBe(true);
    // No handshake: the hello is never read, the socket is dropped.
    const bare = createConnection(join(dir, "h1.sock"));
    bare.on("error", () => {});
    let answered = "";
    bare.on("data", (d) => {
      answered += String(d);
    });
    await new Promise<void>((r) => bare.once("connect", () => r()));
    bare.write(`${JSON.stringify({ version: BROWSER_LINK_VERSION, daemonId: "d1" })}\n`);
    await until(() => bare.destroyed);
    expect(answered).toBe("");
    // The daemon's link proves the record's token, then says hello as before.
    const l = createBrowserLink({ configDir: dir, daemonId: "d1", platform: "win32" });
    links.push(l);
    void l.call({ op: "claim", sessionUid: "s1", title: "t" }).catch(() => {});
    await until(() => l.status().state === "connected");
    // A record carrying the wrong token: the link cannot connect at all.
    writeFileSync(
      join(browserDir(dir), "hub.json"),
      JSON.stringify({ schemaVersion: 1, pipe: join(dir, "h1.sock"), token: "cd".repeat(32) }),
    );
    const bad = createBrowserLink({
      configDir: dir,
      daemonId: "d2",
      platform: "win32",
      connectTimeoutMs: 500,
    });
    links.push(bad);
    const refused = bad.call({ op: "claim", sessionUid: "s2", title: "t" }).catch(() => null);
    await until(() => bad.status().state === "unavailable");
    expect(await refused).toBeNull();
  });
});

// feat/never-capture-origins: a vault tab is never read, photographed or
// driven, and nobody is asked. The hub is the gate; its `check: true` frames
// carry the tab's live URL (the extension already answers `tabs` for ids).
describe("browser hub: never-capture origins", () => {
  const VAULT = "https://vault.bitwarden.com/#/vault";
  const ORDINARY = "https://a.test/";

  async function claimed(c: ReturnType<typeof fakeChrome>, sessionUid = "s1") {
    const l = link("d1");
    const before = c.sent.length;
    const claim = l.call({ op: "claim", sessionUid, title: "T" });
    await until(() => c.sent.length === before + 1);
    c.reply({ id: c.sent[before]?.id, ok: true, result: {} });
    await claim;
    return l;
  }

  async function opened(c: ReturnType<typeof fakeChrome>, l: ReturnType<typeof link>) {
    const before = c.sent.length;
    const open = l.call({ op: "open", sessionUid: "s1", url: ORDINARY });
    await until(() => c.sent.length === before + 1);
    c.reply({ id: c.sent[before]?.id, ok: true, result: { tab: 5, title: "A", url: ORDINARY } });
    await open;
    c.page(5, ORDINARY);
    return 5;
  }

  // T4. Mutation: gate in the tool only (drop the hub's pre-check) → a vault
  // read reaches Chrome → red.
  test("every gated op on a vault tab is refused, and only the check reaches Chrome", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    c.page(tab, VAULT);
    const sentBefore = c.sent.length;
    const ops = [
      { op: "read" as const, sessionUid: "s1", tab, mode: "text" as const },
      { op: "shot" as const, sessionUid: "s1", tab },
      { op: "click" as const, sessionUid: "s1", tab, ref: "e1" },
      { op: "type" as const, sessionUid: "s1", tab, ref: "e1", text: "x" },
      { op: "click" as const, sessionUid: "s1", tab, ref: "e1", probe: true },
      { op: "scroll" as const, sessionUid: "s1", tab },
      { op: "console" as const, sessionUid: "s1", tab },
      { op: "body" as const, sessionUid: "s1", tab, requestId: "r1" },
      { op: "net" as const, sessionUid: "s1", tab, action: "start" as const },
      { op: "net" as const, sessionUid: "s1", tab, action: "list" as const },
      { op: "net" as const, sessionUid: "s1", tab, action: "get" as const, seq: 0 },
    ];
    for (const op of ops) {
      await expect(l.call(op)).rejects.toThrow(NEVER_PAGE_MESSAGE);
    }
    expect(c.sent.length).toBe(sentBefore);
    expect(c.checks.length).toBe(ops.length);
    // `open` on a listed site sends no frame at all — not even a check.
    const checksBefore = c.checks.length;
    await expect(l.call({ op: "open", sessionUid: "s1", url: VAULT })).rejects.toThrow(
      NEVER_PAGE_MESSAGE,
    );
    expect(c.sent.length).toBe(sentBefore);
    expect(c.checks.length).toBe(checksBefore);
  });

  test("claim, release, retitle, tabs, close and net stop still pass", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    c.page(tab, VAULT);
    const tabs = l.call({ op: "tabs", sessionUid: "s1" });
    await until(() => c.sent.some((f) => f.op === "tabs"));
    const frame = c.sent.find((f) => f.op === "tabs");
    c.reply({
      id: frame?.id,
      ok: true,
      result: { tabs: [{ id: tab, title: "t", url: ORDINARY }] },
    });
    expect(await tabs).toMatchObject({ tabs: [{ id: tab }] });
    const stop = l.call({ op: "net", sessionUid: "s1", tab, action: "stop" });
    await until(() => c.sent.filter((f) => f.op === "net").length === 1);
    c.reply({ id: c.sent.find((f) => f.op === "net")?.id, ok: true, result: {} });
    expect(await stop).toEqual({});
    const close = l.call({ op: "close", sessionUid: "s1", tab });
    await until(() => c.sent.filter((f) => f.op === "close").length === 1);
    c.reply({ id: c.sent.find((f) => f.op === "close")?.id, ok: true, result: {} });
    expect(await close).toEqual({});
    const retitle = l.call({ op: "retitle", sessionUid: "s1", title: "T2" });
    await until(() => c.sent.filter((f) => f.op === "retitle").length === 1);
    c.reply({ id: c.sent.find((f) => f.op === "retitle")?.id, ok: true, result: {} });
    expect(await retitle).toEqual({});
    const release = l.call({ op: "release", sessionUid: "s1" });
    await until(() => c.sent.filter((f) => f.op === "release").length === 1);
    c.reply({ id: c.sent.find((f) => f.op === "release")?.id, ok: true, result: {} });
    expect(await release).toEqual({});
  });

  // T5. Mutation: drop the hub's post-check → the vault's bytes reach the link → red.
  test("a page that turns into a vault between the check and the reply is dropped", async () => {
    for (const op of [
      { op: "read" as const, sessionUid: "s1", tab: 5, mode: "text" as const },
      { op: "shot" as const, sessionUid: "s1", tab: 5 },
      { op: "console" as const, sessionUid: "s1", tab: 5 },
      { op: "body" as const, sessionUid: "s1", tab: 5, requestId: "r1" },
      { op: "click" as const, sessionUid: "s1", tab: 5, ref: "e1", probe: true },
    ]) {
      const c = fakeChrome();
      await c.hub.start();
      const l = await claimed(c);
      const tab = await opened(c, l);
      const before = c.sent.length;
      const call = l.call(op);
      await until(() => c.sent.length === before + 1);
      // The page navigates to the vault while the op is in flight.
      c.page(tab, VAULT);
      c.reply({ id: c.sent[before]?.id, ok: true, result: "SECRET" });
      await expect(call).rejects.toThrow(NEVER_PAGE_MESSAGE);
      await c.hub.stop();
      hubs = hubs.filter((h) => h !== c.hub);
    }
  });

  // T6. Mutation: forward on a failed check → an unchecked page is read → red.
  test("a check that times out or errors refuses; a closed tab keeps the extension's wording", async () => {
    const slow = fakeChrome(dir, 25);
    await slow.hub.start();
    const l = await claimed(slow);
    const tab = await opened(slow, l);
    slow.noAutoCheck();
    const before = slow.sent.length;
    await expect(l.call({ op: "read", sessionUid: "s1", tab, mode: "text" })).rejects.toThrow(
      /could not check which page this tab shows/,
    );
    expect(slow.sent.length).toBe(before);

    // A tab that closed: the check answers empty, so the extension's own
    // wording is the one the model sees.
    slow.yesAutoCheck();
    slow.page(tab, undefined);
    const closed = l.call({ op: "read", sessionUid: "s1", tab, mode: "text" });
    await until(() => slow.sent.length === before + 1);
    slow.reply({ id: slow.sent[before]?.id, ok: false, error: "the user closed this tab" });
    await expect(closed).rejects.toThrow(/the user closed this tab/);
  });

  test("a link that goes away during the check forwards nothing", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    c.noAutoCheck();
    const call = l.call({ op: "read", sessionUid: "s1", tab, mode: "text" });
    await until(() => c.checks.length === 1);
    l.dispose();
    await expect(call).rejects.toThrow(/browser link is closed/);
    // Poll the hub's OWN effect of the close (it releases the daemon's tabs to
    // Chrome) — no fixed sleep, and the claim is gone before the late answer.
    await until(() => c.sent.some((f) => f.op === "release"));
    // The late check answer settles nothing and no op frame follows it.
    c.reply({ id: c.checks[0]?.id, ok: true, result: { tabs: [{ id: tab, url: ORDINARY }] } });
    expect(c.sent.some((f) => f.op === "read")).toBe(false);
  });

  // T7. Mutation: settle the act's raw reply → the vault's URL and title leak → red.
  test("tabs, open and outcomes replies are redacted on a matching origin", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    c.page(tab, VAULT);
    const tabs = l.call({ op: "tabs", sessionUid: "s1" });
    await until(() => c.sent.some((f) => f.op === "tabs"));
    c.reply({
      id: c.sent.find((f) => f.op === "tabs")?.id,
      ok: true,
      result: { tabs: [{ id: tab, title: "Vaults | Bitwarden Web vault", url: VAULT }] },
    });
    expect(await tabs).toEqual({
      tabs: [{ id: tab, title: "(never captured)", url: "https://vault.bitwarden.com" }],
    });

    // A redirect at open lands on the vault: the reply is redacted, not refused.
    const before = c.sent.length;
    const open = l.call({ op: "open", sessionUid: "s1", url: ORDINARY });
    await until(() => c.sent.length === before + 1);
    c.reply({
      id: c.sent[before]?.id,
      ok: true,
      result: { tab: 6, title: "Vaults | Bitwarden Web vault", url: VAULT },
    });
    expect(await open).toEqual({
      tab: 6,
      title: "(never captured)",
      url: "https://vault.bitwarden.com",
    });

    // A click that lands on the vault: the act is reported, redacted.
    c.page(tab, ORDINARY);
    const n = c.sent.length;
    const click = l.call({ op: "click", sessionUid: "s1", tab, ref: "e1" });
    await until(() => c.sent.length === n + 1);
    c.reply({
      id: c.sent[n]?.id,
      ok: true,
      result: {
        outcomes: [{ kind: "navigated", url: VAULT, title: "Vaults | Bitwarden Web vault" }],
      },
    });
    expect(await click).toEqual({
      outcomes: [
        { kind: "navigated", url: "https://vault.bitwarden.com", title: "(never captured)" },
      ],
    });
  });

  // T8. Mutation: count only the URL-carrying entry → its ExtraInfo twin leaks → red.
  test("net list withholds a vault request and its earlier ExtraInfo; get and body are refused", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    const net = (entry: Record<string, unknown>) =>
      c.reply({ event: "net", tab, tier: "headers", entry });
    net({ method: "Network.responseReceivedExtraInfo", params: { requestId: "r9" } });
    net({
      method: "Network.requestWillBeSent",
      params: { requestId: "r9", request: { url: VAULT } },
    });
    net({
      method: "Network.requestWillBeSent",
      params: { requestId: "r1", request: { url: "https://a.test/x" } },
    });
    c.page(tab, ORDINARY);
    const listed = l.call({ op: "net", sessionUid: "s1", tab, action: "list", cursor: 0 });
    await until(() => c.checks.length === 1);
    const page = (await listed) as { entries: { seq: number }[]; withheld: number };
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]?.seq).toBe(2);
    expect(page.withheld).toBe(2);
    await expect(
      l.call({ op: "net", sessionUid: "s1", tab, action: "get", seq: 1 }),
    ).rejects.toThrow(NEVER_PAGE_MESSAGE);
    await expect(l.call({ op: "body", sessionUid: "s1", tab, requestId: "r9" })).rejects.toThrow(
      NEVER_PAGE_MESSAGE,
    );
  });

  // T9. Mutation: ignore the hello list → the person's own entry is not enforced → red.
  test("a hello's own entries are enforced for that connection; no field still gets the defaults", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = createBrowserLink({
      configDir: dir,
      daemonId: "d2",
      platform: POSIX_PLATFORM,
      connectTimeoutMs: 1000,
      neverCaptureOrigins: ["notes.example"],
    });
    links.push(l);
    const claim = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    await until(() => c.sent.length === 1);
    c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
    await claim;
    const open = l.call({ op: "open", sessionUid: "s1", url: ORDINARY });
    await until(() => c.sent.length === 2);
    c.reply({ id: c.sent[1]?.id, ok: true, result: { tab: 5, title: "A", url: ORDINARY } });
    await open;
    c.page(5, "https://notes.example/x");
    await expect(l.call({ op: "read", sessionUid: "s1", tab: 5, mode: "text" })).rejects.toThrow(
      NEVER_PAGE_MESSAGE,
    );
    // The defaults are still in force for the same connection.
    c.page(5, VAULT);
    await expect(l.call({ op: "read", sessionUid: "s1", tab: 5, mode: "text" })).rejects.toThrow(
      NEVER_PAGE_MESSAGE,
    );
  });

  // Review round 1, finding 2: `Network.webSocketCreated` names a `wss://` URL,
  // which an http(s)-only match never saw — and its frames carry no URL at all.
  test("vault WebSocket traffic is withheld: the created URL and its frames", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    const net = (entry: Record<string, unknown>) =>
      c.reply({ event: "net", tab, tier: "headers", entry });
    net({
      method: "Network.webSocketCreated",
      params: { requestId: "w1", url: "wss://vault.bitwarden.com/ws" },
    });
    net({
      method: "Network.webSocketFrameReceived",
      params: { requestId: "w1", response: { opcode: 1, payloadData: "SOCKET-SECRET" } },
    });
    net({
      method: "Network.webSocketCreated",
      params: { requestId: "w2", url: "wss://a.test/ws" },
    });
    c.page(tab, ORDINARY);
    const listed = l.call({ op: "net", sessionUid: "s1", tab, action: "list", cursor: 0 });
    await until(() => c.checks.length === 1);
    const page = (await listed) as {
      entries: { seq: number; entry: { method: string } }[];
      withheld: number;
    };
    expect(page.entries.map((e) => e.entry.method)).toEqual(["Network.webSocketCreated"]);
    expect(page.withheld).toBe(2);
    expect(JSON.stringify(page)).not.toContain("SOCKET-SECRET");
    await expect(
      l.call({ op: "net", sessionUid: "s1", tab, action: "get", seq: 0 }),
    ).rejects.toThrow(NEVER_PAGE_MESSAGE);
    await expect(l.call({ op: "body", sessionUid: "s1", tab, requestId: "w1" })).rejects.toThrow(
      NEVER_PAGE_MESSAGE,
    );
  });

  // Review round 1, finding 3: the id was recomputed from the LIVE ring, so
  // once the naming entry was evicted its later event (raw set-cookie) listed,
  // and `body` for that id was forwarded to Chrome.
  test("a vault requestId is remembered after its naming entry is evicted", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    const net = (entry: Record<string, unknown>) =>
      c.reply({ event: "net", tab, tier: "headers", entry });
    net({
      method: "Network.requestWillBeSent",
      params: { requestId: "r9", request: { url: VAULT } },
    });
    // The ring holds 2000 messages: these push the naming entry out.
    for (let i = 0; i < 2001; i++) {
      net({
        method: "Network.requestWillBeSent",
        params: { requestId: `o${i}`, request: { url: `${ORDINARY}${i}` } },
      });
    }
    net({ method: "Network.responseReceivedExtraInfo", params: { requestId: "r9" } });
    c.page(tab, ORDINARY);
    const listed = l.call({
      op: "net",
      sessionUid: "s1",
      tab,
      action: "list",
      cursor: 2000,
      limit: 10,
    });
    await until(() => c.checks.length === 1);
    const page = (await listed) as {
      entries: { seq: number; entry: { method: string } }[];
      withheld: number;
    };
    expect(page.entries.some((e) => e.entry.method === "Network.responseReceivedExtraInfo")).toBe(
      false,
    );
    expect(page.withheld).toBe(1);
    await expect(
      l.call({ op: "net", sessionUid: "s1", tab, action: "get", seq: 2002 }),
    ).rejects.toThrow(NEVER_PAGE_MESSAGE);
    await expect(l.call({ op: "body", sessionUid: "s1", tab, requestId: "r9" })).rejects.toThrow(
      NEVER_PAGE_MESSAGE,
    );
  });

  // Review round 2, finding 1: a LATER event of the same id (CDP's
  // `responseReceived` names only `response.url`; a redirect reuses the id)
  // replaced the remembered URLs, so the vault one was lost.
  test("a vault requestId survives a later event of the same id naming another URL", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    const net = (entry: Record<string, unknown>) =>
      c.reply({ event: "net", tab, tier: "headers", entry });
    // The vault is only in `documentURL`; the request itself goes to its API.
    net({
      method: "Network.requestWillBeSent",
      params: {
        requestId: "r9",
        documentURL: VAULT,
        request: { url: "https://api.hub.example/collect" },
      },
    });
    net({
      method: "Network.responseReceived",
      params: { requestId: "r9", response: { url: "https://api.hub.example/collect" } },
    });
    // The ring holds 2000 messages: these push both entries out.
    for (let i = 0; i < 2001; i++) {
      net({
        method: "Network.requestWillBeSent",
        params: { requestId: `o${i}`, request: { url: `${ORDINARY}${i}` } },
      });
    }
    net({ method: "Network.responseReceivedExtraInfo", params: { requestId: "r9" } });
    c.page(tab, ORDINARY);
    const listed = l.call({
      op: "net",
      sessionUid: "s1",
      tab,
      action: "list",
      cursor: 2000,
      limit: 10,
    });
    await until(() => c.checks.length === 1);
    const page = (await listed) as {
      entries: { seq: number; entry: { method: string } }[];
      withheld: number;
    };
    expect(page.entries.some((e) => e.entry.method === "Network.responseReceivedExtraInfo")).toBe(
      false,
    );
    expect(page.withheld).toBe(1);
    await expect(
      l.call({ op: "net", sessionUid: "s1", tab, action: "get", seq: 2003 }),
    ).rejects.toThrow(NEVER_PAGE_MESSAGE);
    await expect(l.call({ op: "body", sessionUid: "s1", tab, requestId: "r9" })).rejects.toThrow(
      NEVER_PAGE_MESSAGE,
    );
  });

  // Review round 3: the remembered id keeps the ORIGIN, not the URL — a huge
  // vault URL still withholds the id's later event once its entry is evicted.
  test("a vault requestId named by a huge URL is still withheld (origin kept)", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const l = await claimed(c);
    const tab = await opened(c, l);
    const net = (entry: Record<string, unknown>) =>
      c.reply({ event: "net", tab, tier: "headers", entry });
    net({
      method: "Network.requestWillBeSent",
      params: { requestId: "big1", request: { url: `${VAULT}/${"x".repeat(300_000)}` } },
    });
    net({
      method: "Network.requestWillBeSent",
      params: { requestId: "big2", request: { url: `data:text/plain,${"A".repeat(300_000)}` } },
    });
    for (let i = 0; i < 2001; i++) {
      net({
        method: "Network.requestWillBeSent",
        params: { requestId: `o${i}`, request: { url: `${ORDINARY}${i}` } },
      });
    }
    net({ method: "Network.responseReceivedExtraInfo", params: { requestId: "big1" } });
    net({ method: "Network.responseReceivedExtraInfo", params: { requestId: "big2" } });
    c.page(tab, ORDINARY);
    const listed = l.call({
      op: "net",
      sessionUid: "s1",
      tab,
      action: "list",
      cursor: 2000,
      limit: 10,
    });
    await until(() => c.checks.length === 1);
    const page = (await listed) as { entries: { entry: { params: { requestId: string } } }[] };
    const ids = page.entries.map((e) => e.entry.params.requestId);
    expect(ids).not.toContain("big1");
    expect(ids).toContain("big2");
  });

  // Review round 2, finding 2: `serve` and the worker hand the link the
  // RESOLVED list (the defaults + the person's own). 500 own entries made it
  // 520, the hello's cap (500) refused it — `bad hello`, every tool dead.
  test("a resolved list of the defaults plus 500 own entries still gets a hello", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const own = Array.from({ length: 500 }, (_, i) => `site${i}.example`);
    const l = createBrowserLink({
      configDir: dir,
      daemonId: "d3",
      platform: POSIX_PLATFORM,
      connectTimeoutMs: 1000,
      neverCaptureOrigins: [...BROWSER_NEVER_ORIGINS_DEFAULTS, ...own],
    });
    links.push(l);
    // The claim can only reach Chrome once the hello was accepted: on a
    // refused hello the call itself rejects with "bad hello".
    const claim = l.call({ op: "claim", sessionUid: "s1", title: "T" });
    const [claimed] = await Promise.all([
      claim,
      (async () => {
        await until(() => c.sent.length === 1);
        c.reply({ id: c.sent[0]?.id, ok: true, result: {} });
      })(),
    ]);
    expect(claimed).toEqual({});
    expect(c.sent.length).toBe(1);
    // The hub adds the defaults itself, so they are still in force.
    const open = l.call({ op: "open", sessionUid: "s1", url: VAULT });
    await expect(open).rejects.toThrow(NEVER_PAGE_MESSAGE);
    expect(c.sent.length).toBe(1);
  });
});

// docs/feat/browser-asks-simplify.md R2-1, R3-5: the extension's «Ferma» reaches
// every connected daemon, and the extension hears how it went — never lost silently.
describe("browser hub: «Ferma» (stop → stop_report → stop_result)", () => {
  /** A daemon linked to the hub (a first call dials it), its stop wired to `cancelled`. */
  async function linked(c: ReturnType<typeof fakeChrome>, daemonId: string, cancelled?: number) {
    const l = link(daemonId);
    const events: unknown[] = [];
    l.onEvent((e) => events.push(e));
    if (cancelled !== undefined) wireBrowserStop(l, { stop: () => cancelled });
    const before = c.sent.length;
    const p = l.call({ op: "claim", sessionUid: `s-${daemonId}`, title: "T" });
    await until(() => c.sent.length === before + 1);
    c.reply({ id: c.sent[before]?.id, ok: true, result: {} });
    await p;
    return { l, events };
  }
  const result = (c: ReturnType<typeof fakeChrome>) =>
    c.sent.filter((f) => f.event === "stop_result");

  test("one daemon cancels two turns: the extension hears «2 of 1 reported»", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const d = await linked(c, "d1", 2);
    c.reply({ event: "stop" });
    await until(() => result(c).length === 1);
    expect(d.events).toContainEqual({ event: "stop" });
    expect(result(c)[0]).toEqual({ event: "stop_result", cancelled: 2, daemons: 1, reported: 1 });
  });

  test("two daemons: the counts add up, and the result waits for both", async () => {
    const c = fakeChrome();
    await c.hub.start();
    await linked(c, "d1", 1);
    await linked(c, "d2", 0);
    c.reply({ event: "stop" });
    await until(() => result(c).length === 1);
    expect(result(c)[0]).toEqual({ event: "stop_result", cancelled: 1, daemons: 2, reported: 2 });
  });

  test("no daemon at all: «nothing was running», at once", async () => {
    const c = fakeChrome();
    await c.hub.start();
    c.reply({ event: "stop" });
    await until(() => result(c).length === 1);
    expect(result(c)[0]).toEqual({ event: "stop_result", cancelled: 0, daemons: 0, reported: 0 });
  });

  test("an older daemon that never reports: the result comes after the wait, short of one", async () => {
    const c = fakeChrome(dir, undefined, 30);
    await c.hub.start();
    await linked(c, "d1", 1);
    await linked(c, "old"); // no stop wired: it never sends `stop_report`
    c.reply({ event: "stop" });
    await until(() => result(c).length === 1);
    expect(result(c)[0]).toEqual({ event: "stop_result", cancelled: 1, daemons: 2, reported: 1 });
  });

  test("a `stop_report` with no «Ferma» in flight is answered and changes nothing", async () => {
    const c = fakeChrome();
    await c.hub.start();
    const d = await linked(c, "d1");
    await expect(d.l.call({ op: "stop_report", cancelled: 3 })).resolves.toEqual({});
    expect(result(c)).toEqual([]);
  });
});
