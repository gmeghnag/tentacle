/**
 * The CORE USER JOURNEY of docs/fix/auto-accept-news-device.md (AGENTS §8/§9):
 * a phone flips the session's auto-accept → the terminal says «Auto-accept on ·
 * from iPhone», and when the terminal flips it the phone says «… from MacBook»
 * (the COMPUTER's authenticated name). Switching it off says nothing anywhere.
 *
 * Real principals at their real boundaries: a real `DeviceAuthority` over a
 * scratch config dir (identity «MacBook», a registry device «iPhone»), the
 * phone's principal built by the real `principalOf(authority.authorize(…))`,
 * the terminal a token `Connection` vouched as this computer (`peerName`), and
 * both clients real `RemoteClient`s with the `sharedAutoAccept` trust bit.
 * The phone's notice is `autoAcceptNotice` behind its own rule (that module
 * lives in `apps/mobile`, which this workspace does not install); the terminal's
 * is the REAL `routingAutoAccept` feed behind `autoAcceptNotice`.
 * Cross-cutting rules crossed: auto-accept sharing (own echo, snapshot),
 * permission routing untouched (`by` decides nothing), forward-compat
 * (`auto_accept` stays display-class).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  PermissionBroker,
  type StreamEvent,
  autoAcceptNotice,
} from "@tentacle/core";
import { PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { routingAutoAccept } from "../../cli/src/session-auto-accept.ts";
import type { AutoAcceptLink } from "../../client/src/auto-accept-link.ts";
import { RemoteClient } from "../../client/src/remote-client.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { principalOf } from "../src/device-accept.ts";
import { DeviceAuthority } from "../src/device-authority.ts";
import { addDevice, loadOrCreateIdentity } from "../src/device-store.ts";
import { SessionHost } from "../src/session-host.ts";

const PROJECT = { key: "proj-aajourney012", cwd: "/u/proj" };
const SESSION = "S";
const key = (fill: number) => new Uint8Array(32).fill(fill);
const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await tick();
  }
}
const drain = async (events: AsyncIterable<unknown>): Promise<void> => {
  for await (const _event of events) {
    // drain
  }
};

const quiet = {
  id: "quiet",
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "done" };
  },
};

function host(): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/auto-accept-news-device-journey",
    sharedAutoAccept: true,
    createAgent: () => {
      const permissions = new PermissionBroker();
      const agent = new Agent({
        model: quiet,
        tools: new ToolRegistry(),
        env: {} as ExecutionEnvironment,
        requestPermission: (r, o) => permissions.request(r, o),
      });
      return { agent, permissions };
    },
  });
}

/** One client over a real `Connection` built with `options`, re-dialable. */
function link(server: SessionHost, options: ConnectionOptions) {
  const factory = async (): Promise<DuplexChannel> => {
    const [daemonSide, clientSide] = createChannelPair();
    new Connection(daemonSide, server, undefined, options);
    return clientSide;
  };
  return factory;
}

type ConnectionOptions = {
  readonly principal?: ConnectionPrincipal;
  readonly peerName?: string;
};

/**
 * `apps/mobile/src/auto-accept-news.ts`, copied in RULE (that workspace is not
 * installed in this one, so its module cannot be imported): the phone's own
 * flip and a snapshot are not news, and switching OFF is not news either.
 */
function phoneNews(link: AutoAcceptLink, say: (text: string) => void) {
  let seen = link.current();
  link.onChange((on, source) => {
    const was = seen;
    seen = on;
    if (source !== "update" || on === was) return;
    const notice = autoAcceptNotice(on, link.lastBy());
    if (notice !== undefined) say(notice.text);
  });
  return {
    own(on: boolean): void {
      seen = on;
    },
  };
}

describe("journey: auto-accept news names the device that switched it on", () => {
  test("the phone flips → the terminal names the phone; the terminal flips → the phone names the computer; OFF is silent", async () => {
    const server = host();
    const scratch = join(import.meta.dir, "../../../.tentacle/tmp/auto-accept-news-device");
    mkdirSync(scratch, { recursive: true });
    const configDir = mkdtempSync(join(scratch, "journey-"));
    let authority: DeviceAuthority | undefined;
    let tui: RemoteClient | undefined;
    let phone: RemoteClient | undefined;
    try {
      const created = loadOrCreateIdentity(configDir, {
        name: "MacBook",
        now: 1_000,
        random: () => key(1),
      });
      if (!created.ok) throw new Error(created.reason);
      const added = addDevice(configDir, {
        project: PROJECT,
        publicKey: key(2),
        pqId: key(3),
        name: "iPhone",
        now: 2_000,
      });
      if (!added.ok) throw new Error(added.reason);
      authority = new DeviceAuthority({ project: PROJECT, configDir });
      const verdict = authority.authorize(key(2), key(3));
      if (verdict === false) throw new Error("the phone's key was refused");
      const phonePrincipal = principalOf(verdict);
      if (phonePrincipal === undefined) throw new Error("no device principal");
      const computer = authority.computerName();
      if (computer === undefined) throw new Error("no computer name");

      const phoneFactory = link(server, { principal: phonePrincipal });
      const tuiFactory = link(server, { peerName: computer });
      phone = new RemoteClient(await phoneFactory(), new PermissionBroker(), undefined, {
        channelFactory: phoneFactory,
        random: () => 0,
        sharedAutoAccept: true,
        hostLabel: () => "MacBook",
        clientInfo: { name: "tentacle-mobile", version: "1.0.0" },
      });
      tui = new RemoteClient(await tuiFactory(), new PermissionBroker(), undefined, {
        channelFactory: tuiFactory,
        random: () => 0,
        sharedAutoAccept: true,
        hostLabel: () => "mac-hostname",
        clientInfo: { name: "tentacle", version: "1.0.0" },
      });
      await phone.initialize();
      await tui.initialize();

      // The terminal's own cover of the session, then the phone attaches.
      const tuiSession = tui.newSession(undefined, SESSION);
      await drain(tuiSession.send("hi"));
      const phoneSession = phone.newSession(undefined, SESSION, undefined, { attach: {} });
      await phoneSession.open();
      await until(() => tuiSession.autoAccept.shared() && phoneSession.autoAccept.shared());

      // What each surface would SAY: the phone's rule is its own module's
      // (source-based, own flips and snapshots are not news); the terminal's is
      // the real routing feed plus `autoAcceptNotice`.
      const phoneSaid: string[] = [];
      const news = phoneNews(phoneSession.autoAccept, (text) => phoneSaid.push(text));
      const feed = routingAutoAccept(tuiSession.autoAccept.current());
      feed.use(tuiSession.autoAccept);
      const tuiSaid: string[] = [];
      feed.onChange((on) => {
        if (!feed.remote()) return;
        const notice = autoAcceptNotice(on, feed.lastBy());
        if (notice !== undefined) tuiSaid.push(notice.text);
      });

      // J1: the phone switches it ON. The terminal says whose it was — the
      // phone's REGISTRY name, not the «MacBook» it declares (mutation:
      // `setterNameOf` returning the declared host → «from MacBook»).
      news.own(true);
      await phoneSession.autoAccept.set(true);
      await until(() => tuiSession.autoAccept.current());
      await tick();
      expect(tuiSaid).toEqual(["Auto-accept on · from iPhone"]);
      expect(phoneSaid).toEqual([]);

      // J2: the terminal flips it OFF (silent) and ON again: the phone names
      // THIS computer, vouched by the transport.
      feed.set(false);
      await until(() => !phoneSession.autoAccept.current());
      feed.set(true);
      await until(() => phoneSession.autoAccept.current());
      await tick();
      expect(phoneSaid).toEqual(["Auto-accept on · from MacBook"]);
      expect(tuiSaid).toEqual(["Auto-accept on · from iPhone"]);

      // J3: the phone switches it OFF: no notice anywhere, both follow the state.
      news.own(false);
      await phoneSession.autoAccept.set(false);
      await until(() => !tuiSession.autoAccept.current());
      await tick();
      expect(tuiSaid).toEqual(["Auto-accept on · from iPhone"]);
      expect(phoneSaid).toEqual(["Auto-accept on · from MacBook"]);
      expect(tuiSession.autoAccept.current()).toBe(false);
      expect(phoneSession.autoAccept.current()).toBe(false);
    } finally {
      phone?.close();
      tui?.close();
      authority?.stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
