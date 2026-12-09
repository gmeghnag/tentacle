/**
 * docs/feat/web-app-chat.md Tests §5: the dial. Only the official relay is
 * dialled; the browser's client carries NO trust bit; a `denied` handshake
 * (`ChannelError("unauthorized")`) ends the page `expired-or-revoked` with no
 * further dial, at the first dial or at a redial. (The refused recreate →
 * `session-gone` lives in `web-session.test.ts`, over the real daemon.)
 */
import { describe, expect, test } from "bun:test";
import { ChannelError, RemoteClient, type RemoteClientOptions } from "@tentacle/client";
import { until } from "../../../packages/client/test/support/fakes.ts";
import type { EndedWhy } from "../src/page.ts";
import { dialableRelays } from "../src/relays.ts";
import { startWebSession, webClientOptions } from "../src/web-session.ts";
import { newSpy, phoneOn, serveHost, webDialer } from "./support/daemon.ts";
import { OFFICIAL, SELF_HOSTED } from "./support/link.ts";

const TRUST_BITS = ["sharedAutoAccept", "daemonWakes", "hostDesktop", "hostLabel", "hooksTrust"];

describe("dial", () => {
  test("dialableRelays keeps only wss addresses on the official relay, in order", () => {
    const other = `wss://relay.tentacle.so/d/${"K".repeat(22)}/e2e`;
    expect(
      dialableRelays([
        SELF_HOSTED,
        OFFICIAL,
        "ws://relay.tentacle.so/d/x/e2e",
        "wss://relay.tentacle.so.evil.example/d/x/e2e",
        "not a url",
        other,
      ]),
    ).toEqual([OFFICIAL, other]);
    expect(dialableRelays([SELF_HOSTED])).toEqual([]);
    expect(dialableRelays([])).toEqual([]);
  });

  test("the client options are who it is, how it redials, where errors go — no trust bit", async () => {
    const factory = async () => {
      throw new Error("unused");
    };
    const options = webClientOptions({
      version: "1.2.3",
      channelFactory: factory,
      onError: () => {},
    });
    expect(Object.keys(options).sort()).toEqual([
      "channelFactory",
      "clientInfo",
      "onError",
      "sha256Bytes",
    ]);
    expect(options.clientInfo).toEqual({ name: "tentacle-web", version: "1.2.3" });
    // The upload hasher (web-attachments OD8): a real sha-256, not Bun's.
    expect(options.sha256Bytes?.(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    // …and the session really builds its client with exactly those.
    const { host } = serveHost([]);
    phoneOn(host);
    const seen: RemoteClientOptions[] = [];
    const web = await startWebSession({
      channelFactory: webDialer(() => host, newSpy()),
      sessionId: "S",
      version: "1.2.3",
      onEnded: () => {},
      makeClient: (channel, broker, o) => {
        seen.push(o);
        return new RemoteClient(channel, broker, undefined, o);
      },
    });
    expect(seen).toHaveLength(1);
    const built = seen[0] ?? {};
    expect(Object.keys(built).sort()).toEqual([
      "channelFactory",
      "clientInfo",
      "onError",
      "sha256Bytes",
    ]);
    for (const bit of TRUST_BITS) expect(bit in built).toBe(false);
    web?.close();
  });

  test("a denied first handshake → ended{expired-or-revoked}, dialled once, no session", async () => {
    let dials = 0;
    const ended: EndedWhy[] = [];
    const web = await startWebSession({
      channelFactory: async () => {
        dials++;
        throw new ChannelError("unauthorized", "denied");
      },
      sessionId: "S",
      version: "0",
      onEnded: (why) => ended.push(why),
    });
    expect(web).toBeNull();
    expect(ended).toEqual(["expired-or-revoked"]);
    expect(dials).toBe(1);
  });

  test("a denied REDIAL (revoked while away) → ended{expired-or-revoked}, then no further dial", async () => {
    const { host } = serveHost([]);
    phoneOn(host);
    const spy = newSpy();
    const real = webDialer(() => host, spy);
    let dials = 0;
    let revoked = false;
    const ended: EndedWhy[] = [];
    const web = await startWebSession({
      channelFactory: async () => {
        dials++;
        if (revoked) throw new ChannelError("unauthorized", "denied");
        return real();
      },
      sessionId: "S",
      version: "0",
      onEnded: (why) => ended.push(why),
    });
    if (web === null) throw new Error("did not open");
    revoked = true;
    spy.channels[0]?.close();
    await until(() => ended.length > 0, 5000);
    expect(ended).toEqual(["expired-or-revoked"]);
    expect(web.view().link.state).toBe("stopped");
    const after = dials;
    await expect(until(() => dials > after, 300)).rejects.toThrow();
    web.close();
  });
});
