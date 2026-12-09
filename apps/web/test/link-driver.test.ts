/**
 * docs/feat/web-app-chat.md failure modes: unsupported before any socket; the
 * mailbox leg drops while the QR shows → a fresh code on a fresh leg; the leg
 * never opens → expired → Start again. Fake socket, injected detection.
 */
import { describe, expect, test } from "bun:test";
import type { WebMailboxMessage } from "@tentacle/protocol";
import type { WebPq } from "@tentacle/transport/pq-webcrypto";
import { untilAsync } from "../../../packages/client/test/support/fakes.ts";
import { type DriverDeps, createPageDriver } from "../src/link-driver.ts";
import type { StartInput } from "../src/web-session.ts";
import { card, granted, identity, random, sealFor } from "./support/link.ts";

class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  closed = false;
  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.fire("close", 1000);
  }
  fire(type: "open" | "close", code = 1000): void {
    const e = new Event(type) as Event & { code: number };
    e.code = code;
    this.dispatchEvent(e);
  }
  message(data: string): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

const pq = { generateIdentity: async () => identity() } as unknown as WebPq;

function deps(over: Partial<DriverDeps> = {}): DriverDeps {
  FakeSocket.all = [];
  return {
    detect: async () => ({ ok: true, pq }),
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    random,
    now: () => 0,
    origin: "https://web.tentacle.so",
    userAgent: "Chrome/131 Mac OS X",
    version: "0",
    every: () => () => {},
    ...over,
  };
}

describe("page driver", () => {
  test("a refused detection → unsupported, and no socket is ever opened", async () => {
    const d = createPageDriver(
      deps({ detect: async () => ({ ok: false, native: "no-ml-kem", wasm: "no-wasm" }) }),
    );
    await untilAsync(async () => d.state().kind === "unsupported");
    expect(d.state()).toEqual({
      kind: "unsupported",
      reason: { native: "no-ml-kem", wasm: "no-wasm" },
    });
    expect(FakeSocket.all).toEqual([]);
  });

  test("the QR shows only once the leg opens; a dropped leg → a fresh code on a fresh leg", async () => {
    const d = createPageDriver(deps());
    await untilAsync(async () => FakeSocket.all.length === 1);
    const first = FakeSocket.all[0];
    expect(first?.url).toMatch(/^wss:\/\/relay\.tentacle\.so\/w\//);
    expect(d.state().kind === "linking" && d.state()).toMatchObject({ link: { kind: "starting" } });
    first?.fire("open");
    expect(d.state()).toMatchObject({ kind: "linking", link: { kind: "showing" } });
    first?.fire("close", 1006);
    await untilAsync(async () => FakeSocket.all.length === 2);
    expect(FakeSocket.all[1]?.url).not.toBe(first?.url);
    expect(d.state()).toMatchObject({ kind: "linking", link: { kind: "starting" } });
    d.dispose();
  });

  // docs/feat/web-attachments.md review round 1: the grant's scope is the one
  // fact that turns the paperclip on, and only the driver hands it to the session.
  for (const scope of ["chat", "read"] as const) {
    test(`a granted ${scope} link dials the session with scope ${scope}`, async () => {
      const started: StartInput[] = [];
      const d = createPageDriver(
        deps({
          start: async (input) => {
            started.push(input);
            return null;
          },
        }),
      );
      await untilAsync(async () => FakeSocket.all.length === 1);
      const leg = FakeSocket.all[0];
      leg?.fire("open");
      const s = d.state();
      const c = s.kind === "linking" && "code" in s.link ? s.link.code : undefined;
      if (c === undefined || leg === undefined) throw new Error("no code shown");
      leg.message(sealFor(c, card()));
      leg.message(sealFor(c, { ...granted(), scope } as WebMailboxMessage));
      await untilAsync(async () => started.length === 1);
      expect(started[0]?.scope).toBe(scope);
      expect(started[0]?.sessionId).toBe("S");
      d.dispose();
    });
  }

  test("a leg that never opens → expired; Start again opens a new leg", async () => {
    const d = createPageDriver(deps());
    await untilAsync(async () => FakeSocket.all.length === 1);
    FakeSocket.all[0]?.fire("close", 1006);
    expect(d.state()).toEqual({ kind: "linking", link: { kind: "expired" } });
    d.startAgain();
    await untilAsync(async () => FakeSocket.all.length === 2);
    d.dispose();
  });
});
