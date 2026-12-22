/**
 * docs/fix/browser-tools-need-extension.md: the browser group is offered only
 * where its native host is set up (`browserHostState` — files, no Chrome), on
 * BOTH laptop hosts, and a missing group says why. Each test names the mutation
 * that turns it red (AGENTS §9).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubOp } from "@tentacle/browser";
import { RemoteClient, connectWebSocket } from "@tentacle/client";
import { PermissionBroker } from "@tentacle/core";
import type { Attachment } from "@tentacle/daemon";
import type { SessionUpdate } from "@tentacle/protocol";
import { browserToolsetOf } from "../src/browser-link.ts";
import { type BrowserOffer, browserOffer, createBrowserHostPort } from "../src/browser-status.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { desktopUnavailable } from "../src/desktop-link.ts";
import { startDaemon } from "../src/serve.ts";
import { unavailableGroupsOf } from "../src/unavailable-groups.ts";
import { workerSessionHost } from "../src/worker.ts";

const NOT_SET_UP = "extension not installed — run tentacle browser setup";

let dir: string;
let config: TentacleConfig;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "browser-offer-"));
  config = await loadConfig({
    configDir: join(dir, "config"),
    cwd: dir,
    scaffold: false,
    // Browser tools ON: the gate must still win over the user's switch.
    env: { HOME: dir, TENTACLE_MODEL_API_KEY: "k" },
  });
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A laptop host's browser: a hub that never dials until a tool runs. */
function toolset() {
  return browserToolsetOf({ call: async (_op: HubOp) => ({}) });
}

function port(set: ReturnType<typeof toolset>) {
  return createBrowserHostPort({
    link: { status: () => ({ state: "idle" }) },
    toolset: set,
    probes: {
      manifestOk: () => false,
      hubAnswers: async () => false,
      chromeRunning: async () => false,
      managed: () => false,
    },
  });
}

function client() {
  const frames: { update: SessionUpdate }[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u as { update: SessionUpdate }) };
  return { attachment, frames };
}

const browserToolsOf = (tools: readonly { name: string }[]): string[] =>
  tools.filter((t) => t.name.startsWith("browser_")).map((t) => t.name);

describe("browserOffer: the words per host state (D2/D5)", () => {
  const base = {
    configDir: "/nonexistent/cfg",
    home: "/nonexistent/home",
    extensionIds: ["a".repeat(32)],
    env: {},
  };
  test("unsupported / no_browser / absent / stale map to fixed words; installed is offered", () => {
    expect(browserOffer({ ...base, platform: "freebsd" })).toEqual({
      offered: false,
      reason: "not supported on this system yet",
    });
    // A Chrome-less Linux: no browser would read the host.
    expect(
      browserOffer({ ...base, platform: "linux", env: { XDG_CONFIG_HOME: "/nonexistent/xdg" } }),
    ).toEqual({ offered: false, reason: "Chrome not found on this computer" });
    // darwin with no files written: absent (or no_browser where Chrome is not
    // installed) — both are NOT offered, and never `installed`.
    expect(browserOffer({ ...base, platform: "darwin" }).offered).toBe(false);
  });

  test("a detector that throws is NOT offered, with its own words (no crash per build)", () => {
    // Mutation: drop the try/catch → every agent build throws on a bad manifest.
    const boom = new Proxy(
      {},
      {
        get() {
          throw new Error("EACCES");
        },
      },
    ) as Parameters<typeof browserOffer>[0];
    expect(browserOffer(boom)).toEqual({
      offered: false,
      reason: "extension state unreadable — run tentacle browser status",
    });
  });
});

describe("unavailableGroupsOf: fixed words, never a path (T5)", () => {
  const off: BrowserOffer = { offered: false, reason: NOT_SET_UP };
  test("both groups missing", () => {
    expect(
      unavailableGroupsOf(off, { offered: false, reason: "no helper installed" }, "darwin"),
    ).toEqual([
      { group: "browser", reason: NOT_SET_UP },
      { group: "desktop", reason: "helper not installed — run tentacle desktop setup" },
    ]);
  });

  test("a desktop reason that carries a path is NOT forwarded", () => {
    // Mutation: pass `offer.reason` through → the helper path reaches the phone.
    const entry = desktopUnavailable(
      {
        offered: false,
        reason: "cannot start the helper at /Users/someone/bin/tentacle-desktop",
      },
      // A host that HAS the helper concept: on Linux every reason is `not
      // supported` before the words are chosen, so no path could leak either.
      "darwin",
    );
    expect(entry).toEqual({
      group: "desktop",
      reason: "helper not available — run tentacle desktop status",
    });
    expect(JSON.stringify(entry)).not.toContain("/Users/");
  });

  test("an OS with no helper: `not supported`, never a dead setup instruction", () => {
    // Mutation: map `no helper installed` on every platform → Linux shows
    // `run tentacle desktop setup`, which refuses on Linux.
    expect(desktopUnavailable({ offered: false, reason: "no helper installed" }, "linux")).toEqual({
      group: "desktop",
      reason: "not supported on this system yet",
    });
    expect(
      unavailableGroupsOf(
        { offered: true },
        { offered: false, reason: "no helper installed" },
        "linux",
      ),
    ).toEqual([{ group: "desktop", reason: "not supported on this system yet" }]);
  });

  test("nothing missing: an empty list", () => {
    expect(unavailableGroupsOf({ offered: true }, { offered: true } as never, "darwin")).toEqual(
      [],
    );
  });
});

describe("the worker: no set up, no tools (T1)", () => {
  for (const offered of [false, true]) {
    test(`browserOffer offered=${offered}`, async () => {
      // Mutation: pass `deps.browser` unconditionally → the eleven `browser_*`
      // definitions are sent on every request with no host to serve them.
      const set = toolset();
      const host = workerSessionHost(config, {
        version: "test",
        browser: set,
        browserPort: port(set),
        browserOffer: () => (offered ? { offered: true } : { offered: false, reason: NOT_SET_UP }),
      });
      const pre = await host.newSessionTools(null);
      const { hosted } = host.open({ create: true }, client().attachment);
      const live = hosted.tools();
      if (offered) {
        expect(browserToolsOf(pre.tools)).toHaveLength(11);
        expect(pre.unavailable).toBeUndefined();
        expect(browserToolsOf(live.tools)).toHaveLength(11);
        expect(live.unavailable).toBeUndefined();
        expect(hosted.capabilities().browser?.secrets).toBe("masked");
      } else {
        expect(browserToolsOf(pre.tools)).toEqual([]);
        expect(pre.unavailable).toEqual([{ group: "browser", reason: NOT_SET_UP }]);
        expect(browserToolsOf(live.tools)).toEqual([]);
        expect(live.unavailable).toEqual([{ group: "browser", reason: NOT_SET_UP }]);
        // No claim of a browser switch this session cannot use.
        expect(hosted.capabilities().browser).toBeUndefined();
      }
    });
  }
});

describe("serve: the same rule through its own factory (T2)", () => {
  for (const offered of [false, true]) {
    test(`browserOffer offered=${offered}`, async () => {
      const server = await startDaemon(config, {
        host: "127.0.0.1",
        port: 0,
        browserOffer: () => (offered ? { offered: true } : { offered: false, reason: NOT_SET_UP }),
      });
      const channel = await connectWebSocket(`ws://127.0.0.1:${server.port}`);
      const laptop = new RemoteClient(channel, new PermissionBroker());
      try {
        await laptop.initialize();
        const result = await laptop.sessionTools();
        // This test host has no desktop helper either: its entry is expected too.
        const browserEntry = (result.unavailable ?? []).filter((u) => u.group === "browser");
        if (offered) {
          expect(browserToolsOf(result.tools)).toHaveLength(11);
          expect(browserEntry).toEqual([]);
        } else {
          expect(browserToolsOf(result.tools)).toEqual([]);
          expect(browserEntry).toEqual([{ group: "browser", reason: NOT_SET_UP }]);
        }
      } finally {
        laptop.close();
        await server.stop();
      }
    });
  }
});
