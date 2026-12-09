/** docs/feat/web-app-chat.md §1/§9: the page machine, pure. */
import { describe, expect, test } from "bun:test";
import { ChannelError } from "@tentacle/client";
import { DomainErrorCode } from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import {
  type PageEvent,
  type PageState,
  type PageStep,
  endedWhy,
  pageStart,
  pageStep,
} from "../src/page.ts";
import { OFFICIAL, SELF_HOSTED, card, code, granted, sealFor } from "./support/link.ts";

function run(state: PageState, ...events: PageEvent[]): PageStep {
  let step: PageStep = { state, effects: [] };
  for (const event of events) step = pageStep(step.state, event);
  return step;
}

/** detecting → linking → showing → comparing → (granted) */
function toGranted(relays: readonly string[] = [OFFICIAL], expiresAt = 10_000_000): PageStep {
  const c = code();
  const linking = pageStep(pageStart().state, { kind: "detected" });
  return run(
    linking.state,
    { kind: "link", event: { kind: "code-ready", code: c } },
    { kind: "link", event: { kind: "opened", rv: c.rv, now: 0 } },
    { kind: "link", event: { kind: "message", text: sealFor(c, card()) } },
    { kind: "link", event: { kind: "message", text: sealFor(c, granted(relays, expiresAt)) } },
  );
}

describe("page machine", () => {
  test("starts by detecting; a refusal → unsupported before any code or socket", () => {
    expect(pageStart()).toEqual({ state: { kind: "detecting" }, effects: [{ kind: "detect" }] });
    const refusal = { native: "no-ml-dsa", wasm: "wasm-blocked" } as const;
    const step = pageStep({ kind: "detecting" }, { kind: "detected", refusal });
    expect(step).toEqual({ state: { kind: "unsupported", reason: refusal }, effects: [] });
  });

  test("detection ok → linking, asking S4's machine for a code", () => {
    const step = pageStep({ kind: "detecting" }, { kind: "detected" });
    expect(step.state.kind).toBe("linking");
    expect(step.effects).toEqual([{ kind: "new-code" }]);
  });

  test("S4 linked → connecting, the mailbox closed and ONE dial over the official relay", () => {
    const step = toGranted([SELF_HOSTED, OFFICIAL]);
    expect(step.state.kind).toBe("connecting");
    expect(step.effects.map((e) => e.kind)).toEqual(["close-mailbox", "dial"]);
    const dial = step.effects[1];
    expect(dial?.kind === "dial" ? dial.relays : null).toEqual([OFFICIAL]);
  });

  test("a granted with no address on the official relay → ended{relay-unreachable}, no dial", () => {
    const step = toGranted([SELF_HOSTED]);
    expect(step.state).toEqual({ kind: "ended", why: "relay-unreachable" });
    expect(step.effects.map((e) => e.kind)).toEqual(["close-mailbox"]);
  });

  test("attached → session; the local clock past expiresAt → ended + close", () => {
    const connecting = toGranted([OFFICIAL], 5000).state;
    const session = pageStep(connecting, { kind: "attached" });
    expect(session.state.kind).toBe("session");
    expect(pageStep(session.state, { kind: "tick", now: 4999 }).effects).toEqual([]);
    const ended = pageStep(session.state, { kind: "tick", now: 5000 });
    expect(ended).toEqual({
      state: { kind: "ended", why: "expired-or-revoked" },
      effects: [{ kind: "close-session" }],
    });
    // While still connecting, too.
    expect(pageStep(connecting, { kind: "tick", now: 6000 }).state.kind).toBe("ended");
  });

  test("an ended link (revoked, gone) → ended{why} + close; no retry from ended", () => {
    const session = pageStep(toGranted().state, { kind: "attached" }).state;
    const ended = pageStep(session, { kind: "ended", why: "session-gone" });
    expect(ended).toEqual({
      state: { kind: "ended", why: "session-gone" },
      effects: [{ kind: "close-session" }],
    });
    expect(pageStep(ended.state, { kind: "tick", now: 1 })).toEqual({
      state: ended.state,
      effects: [],
    });
    expect(pageStep(ended.state, { kind: "attached" })).toEqual({
      state: ended.state,
      effects: [],
    });
  });

  test("Start again → linking with a fresh new-code (from ended, expired and refused)", () => {
    for (const from of [
      { kind: "ended", why: "expired-or-revoked" },
      { kind: "linking", link: { kind: "expired" } },
      { kind: "linking", link: { kind: "refused", reason: "cancelled" } },
    ] as PageState[]) {
      const step = pageStep(from, { kind: "start-again" });
      expect(step).toEqual({
        state: { kind: "linking", link: { kind: "starting" } },
        effects: [{ kind: "new-code" }],
      });
    }
    // Not from a live session.
    const session = pageStep(toGranted().state, { kind: "attached" }).state;
    expect(pageStep(session, { kind: "start-again" }).state).toBe(session);
  });

  test("«Disconnect this browser» → ended{left} + close-session (also while connecting); Start again → linking", () => {
    const connecting = toGranted().state;
    const session = pageStep(connecting, { kind: "attached" }).state;
    for (const from of [session, connecting]) {
      expect(pageStep(from, { kind: "disconnect" })).toEqual({
        state: { kind: "ended", why: "left" },
        effects: [{ kind: "close-session" }],
      });
    }
    const left = pageStep(session, { kind: "disconnect" }).state;
    expect(pageStep(left, { kind: "disconnect" })).toEqual({ state: left, effects: [] });
    expect(pageStep(left, { kind: "start-again" })).toEqual({
      state: { kind: "linking", link: { kind: "starting" } },
      effects: [{ kind: "new-code" }],
    });
    // Not a live-session event elsewhere: a linking page ignores it.
    const linking = pageStep({ kind: "detecting" }, { kind: "detected" }).state;
    expect(pageStep(linking, { kind: "disconnect" }).state).toBe(linking);
  });

  test("endedWhy classifies the client's terminal errors", () => {
    expect(endedWhy(new ChannelError("unauthorized", "denied"))).toBe("expired-or-revoked");
    expect(endedWhy(new ChannelError("gone", "x"))).toBe("session-gone");
    for (const code of [
      DomainErrorCode.UnknownSession,
      DomainErrorCode.SessionArchived,
      DomainErrorCode.Unauthorized,
    ]) {
      expect(endedWhy(new RpcError(code, "no"))).toBe("session-gone");
    }
    expect(endedWhy(new RpcError(DomainErrorCode.VersionMismatch, "old"))).toBe("version-mismatch");
    expect(endedWhy(undefined, "the daemon rejected the credentials: denied")).toBe(
      "expired-or-revoked",
    );
    expect(endedWhy(undefined, "incompatible daemon: v1")).toBe("version-mismatch");
    expect(endedWhy(undefined, "the connection target is gone: x")).toBe("session-gone");
    expect(endedWhy(new Error("boom"), "whatever")).toBe("disconnected");
    // `RemoteClient.failSession`'s report of a refused re-attach (the recreate path).
    expect(endedWhy(new Error("session S: recovery failed: not allowed"))).toBe("session-gone");
    expect(endedWhy(new Error("a session S: recovery failed: x"))).toBe("disconnected");
  });
});
