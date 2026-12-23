import { describe, expect, test } from "bun:test";
import { createAutoAcceptHandle } from "@tentacle/client";
/**
 * The routing auto-accept feed (docs/feat/session-auto-accept.md D5). Pure: no
 * Ink, no socket. Each test names the mutation that turns it red.
 */
import type { AutoAcceptMode } from "@tentacle/core";
import { routingAutoAccept } from "../src/session-auto-accept.ts";

/** A session's link, shared (a trusted daemon) or not. */
function session(shared: boolean, initial: AutoAcceptMode = "off") {
  const sent: AutoAcceptMode[] = [];
  const handle = createAutoAcceptHandle({
    shared,
    initial,
    send: (on) => {
      sent.push(on);
      return Promise.resolve({ mode: on });
    },
  });
  if (shared) handle.sync(initial);
  return { link: handle.link, handle, sent };
}

/**
 * A session's link as it is at the moment an attach BEGINS: the bit is on, the
 * daemon has not answered its open yet, so nothing is confirmed (`shared()` is
 * false and the snapshot is still to come).
 */
function attaching() {
  const sent: AutoAcceptMode[] = [];
  const handle = createAutoAcceptHandle({
    shared: true,
    initial: "off",
    send: (on) => {
      sent.push(on);
      return Promise.resolve({ mode: on });
    },
  });
  return { link: handle.link, handle, sent };
}

describe("the routing auto-accept feed", () => {
  test("a pod session (not shared): the feed is this laptop's memory, carrying the value over", () => {
    // Mutation: bind a non-shared link anyway → `set` sends to a pod.
    const feed = routingAutoAccept("on");
    const pod = session(false);
    feed.use(pod.link);
    expect(feed.current()).toBe("on");
    expect(feed.bound()).toBe(false);
    feed.set("off");
    expect(feed.current()).toBe("off");
    expect(pod.sent).toEqual([]);
    // A later pod session keeps the value a person set.
    feed.use(session(false).link);
    expect(feed.current()).toBe("off");
  });

  test("a shared session: the feed follows its value and its flips reach every device", () => {
    const feed = routingAutoAccept();
    const s = session(true, "on");
    feed.use(s.link);
    expect(feed.bound()).toBe(true);
    expect(feed.current()).toBe("on");
    feed.set("off");
    expect(s.sent).toEqual(["off"]);
    expect(s.link.current()).toBe("off");
  });

  test("a flip from ANOTHER device arrives through the feed (one listener, no echo loop)", () => {
    const feed = routingAutoAccept();
    const s = session(true, "off");
    const seen: AutoAcceptMode[] = [];
    feed.onChange((on) => seen.push(on));
    feed.use(s.link);
    s.handle.receive("on", "phone");
    expect(feed.current()).toBe("on");
    expect(seen).toEqual(["on"]);
  });

  test("after this TUI's own set, another device's flip back to the same value is still remote", () => {
    // Mutation: count only `update` (not `own`) as the echo of our set → the
    // pending echo lingers and the other device's ON reads as our own flip.
    const feed = routingAutoAccept();
    const s = session(true, "off");
    feed.use(s.link);
    feed.set("on");
    s.handle.receive("on", "me");
    s.handle.receive("off", "phone");
    s.handle.receive("on", "phone");
    expect(feed.current()).toBe("on");
    expect(feed.remote()).toBe(true);
  });

  test("switching sessions re-binds: the new session's value wins, the old listener is dropped", () => {
    // Mutation: keep the old `offLink` (drop `unbind()` in `use`) → the flip on
    // the abandoned session moves the feed back to `true`.
    const feed = routingAutoAccept();
    const first = session(true, "off");
    feed.use(first.link);
    expect(feed.current()).toBe("off");
    const second = session(true, "off");
    feed.use(second.link);
    expect(feed.current()).toBe("off");
    const seen: AutoAcceptMode[] = [];
    feed.onChange((on) => seen.push(on));
    first.handle.receive("on", "phone");
    expect(feed.current()).toBe("off");
    expect(seen).toEqual([]);
    second.handle.receive("on", "phone");
    expect(feed.current()).toBe("on");
  });

  test("a session that CONFIRMS sharing at an attach the feed was already bound on: the session's value wins", () => {
    // `/sessions` → an existing session whose daemon value is OFF, while the
    // feed carries this laptop's ON. The attach is unconfirmed when `use` runs,
    // so the feed cannot adopt yet; the open's snapshot is the event that tells
    // it. Mutation: ignore the `snapshot` source (or notify only on change, in
    // the link) → the feed keeps `true` and this TUI auto-answers while every
    // other device says OFF (session-auto-accept.md Review round 1, HIGH 1).
    const feed = routingAutoAccept("on");
    const s = attaching();
    feed.use(s.link);
    // Unconfirmed: still this laptop's own value (a pod's attach looks the same).
    expect(feed.bound()).toBe(false);
    expect(feed.current()).toBe("on");
    // The attach's open answered: it shares, and the session is OFF.
    s.handle.sync("off");
    expect(feed.bound()).toBe(true);
    expect(feed.current()).toBe("off");
  });

  test("a snapshot is not news: a daemon confirming is never announced as a remote flip", () => {
    // Mutation: report `remote()` for a snapshot → an attach appends
    // "auto-accept turned off from …" for an event nobody caused.
    const feed = routingAutoAccept("on");
    const s = attaching();
    const seen: AutoAcceptMode[] = [];
    feed.onChange((on) => seen.push(on));
    feed.use(s.link);
    s.handle.sync("off");
    expect(seen).toEqual(["off"]);
    expect(feed.remote()).toBe(false);
    // A real flip from another device IS news, and says who.
    s.handle.receive("on", "phone");
    expect(seen).toEqual(["off", "on"]);
    expect(feed.remote()).toBe(true);
    expect(feed.lastBy()).toBe("phone");
  });

  test("worker → pod → worker: the value carries into memory and back into a created session", () => {
    const feed = routingAutoAccept();
    feed.use(session(true, "off").link);
    feed.set("on");
    // A hop to a pod: memory, no method, the value kept.
    const pod = session(false);
    feed.use(pod.link);
    expect(feed.current()).toBe("on");
    feed.set("off");
    expect(pod.sent).toEqual([]);
    // Back on a worker session: the created session was seeded with `false`
    // through `OpenParams.autoAccept`, so its snapshot is what the feed adopts.
    feed.use(session(true, "off").link);
    expect(feed.current()).toBe("off");
  });

  test("an unbound feed (no session yet) still behaves like today's local feed", () => {
    const feed = routingAutoAccept();
    expect(feed.current()).toBe("off");
    feed.set("on");
    expect(feed.current()).toBe("on");
  });
});
