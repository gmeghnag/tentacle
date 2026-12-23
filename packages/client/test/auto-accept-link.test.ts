import { describe, expect, test } from "bun:test";
/**
 * The pure rules of the shared auto-accept link (docs/feat/session-auto-accept.md
 * D4). No socket, no renderer: each test names the mutation that turns it red.
 */
import type { AutoAcceptMode } from "@tentacle/core";
import { createAutoAcceptHandle } from "../src/auto-accept-link.ts";

/** A link with a scripted `send`. */
function rig(shared = true) {
  const sent: AutoAcceptMode[] = [];
  const answers: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  const handle = createAutoAcceptHandle({
    shared,
    initial: "off",
    send: (on) => {
      sent.push(on);
      return new Promise<{ mode: AutoAcceptMode }>((resolve, reject) => {
        answers.push({
          resolve: () => resolve({ mode: on }),
          reject,
        });
      });
    },
  });
  return { handle, sent, answers, link: handle.link };
}

describe("the auto-accept link", () => {
  test("set applies LOCALLY at once, then sends (OFF must bite before the round trip)", async () => {
    const r = rig();
    r.handle.sync("off");
    const pending = r.link.set("on");
    expect(r.link.current()).toBe("on");
    expect(r.sent).toEqual(["on"]);
    r.answers[0]?.resolve();
    await pending;
  });

  test("not shared: no method is ever sent and set returns nothing", () => {
    // Mutation: send anyway → `sent` is non-empty.
    const r = rig(false);
    expect(r.link.set("on")).toBeUndefined();
    expect(r.link.current()).toBe("on");
    expect(r.sent).toEqual([]);
    // And a daemon's snapshot never confirms it on its own (`shared()` false).
    r.handle.sync("on");
    expect(r.link.shared()).toBe(false);
  });

  test("a snapshot without the bit never confirms sharing (a pod)", () => {
    const r = rig(false);
    r.handle.sync("on");
    expect(r.link.shared()).toBe(false);
    expect(r.link.current()).toBe("on");
  });

  test("an unconfirmed link sends nothing even with the bit on (an older daemon)", () => {
    // Mutation: `shared: () => options.shared` (the bit alone) → a set is sent
    // to a daemon that never said it shares it.
    const r = rig(true);
    expect(r.link.shared()).toBe(false);
    expect(r.link.set("on")).toBeUndefined();
    expect(r.sent).toEqual([]);
  });

  test("updates apply in arrival order, own echoes included", () => {
    const r = rig();
    r.handle.sync("off");
    const seen: AutoAcceptMode[] = [];
    r.link.onChange((on) => seen.push(on));
    r.handle.receive("on", "laptop");
    r.handle.receive("off", "phone");
    r.handle.receive("on", "laptop");
    expect(r.link.current()).toBe("on");
    expect(seen).toEqual(["on", "off", "on"]);
    expect(r.handle.lastBy()).toBe("laptop");
  });

  test("an OFFLINE OFF is never undone by the daemon's older ON (pendingSet wins)", async () => {
    // Mutation: drop `pendingSet` → the re-attach snapshot's ON is adopted.
    const r = rig();
    r.handle.sync("on");
    const pending = r.link.set("off");
    // The drop happens before the daemon acknowledged it.
    r.handle.dropped();
    r.handle.sync("on"); // the daemon still says ON
    expect(r.link.current()).toBe("off");
    // It went out again (the first frame was lost with the socket).
    expect(r.sent).toEqual(["off", "off"]);
    r.answers[1]?.resolve();
    r.answers[0]?.reject(new Error("socket closed"));
    await pending?.catch(() => {});
  });

  test("an ACKNOWLEDGED set adopts the daemon's snapshot on re-attach (its copy wins)", async () => {
    const r = rig();
    r.handle.sync("on");
    const pending = r.link.set("on");
    r.handle.receive("on");
    r.answers[0]?.resolve();
    // Away and back: the daemon's copy is the truth now (someone else turned it off).
    r.handle.sync("off");
    expect(r.link.current()).toBe("off");
    await pending?.catch(() => {});
  });

  test("a set that failed is still re-sent after a drop (the decision is not lost)", async () => {
    const r = rig();
    r.handle.sync("on");
    const pending = r.link.set("on");
    r.answers[0]?.reject(new Error("boom"));
    await pending?.catch(() => {});
    r.handle.dropped();
    r.handle.recovered();
    expect(r.sent).toEqual(["on", "on"]);
    r.answers[1]?.resolve();
  });

  test("a flip made BEFORE the daemon confirmed sharing survives the snapshot", () => {
    // The bug the real `connect` stack found (connect-functest-a): a Shift+Tab
    // pressed before the session's first open answered was undone by the
    // snapshot, so the TUI went on deciding OFF. Mutation: return without
    // recording `pendingSet` → the snapshot's `false` wins.
    const r = rig(true);
    expect(r.link.shared()).toBe(false);
    expect(r.link.set("on")).toBeUndefined();
    expect(r.link.current()).toBe("on");
    expect(r.sent).toEqual([]);
    // The open answers: it shares, and its value is the OLD one.
    r.handle.sync("off");
    expect(r.link.current()).toBe("on");
    expect(r.link.shared()).toBe(true);
    expect(r.sent).toEqual(["on"]);
    r.answers[0]?.resolve();
  });

  test("confirming a session this link already agrees on STILL tells its consumers", () => {
    // A consumer that read this link BEFORE the daemon confirmed sharing (the
    // TUI's routing feed, bound at an unconfirmed `/sessions` attach) holds ITS
    // OWN value; an OFF session equals this link's initial `false`, so an
    // "only on change" notify would leave that consumer on the laptop's ON
    // (session-auto-accept.md Review round 1, HIGH 1). Mutation: notify only
    // from `apply` → `seen` is empty and the feed keeps `true`.
    const r = rig(true);
    const seen: AutoAcceptMode[] = [];
    r.link.onChange((on) => seen.push(on));
    r.handle.sync("off");
    expect(seen).toEqual(["off"]);
    expect(r.link.shared()).toBe(true);
    expect(r.link.current()).toBe("off");
  });

  test("a RE-attach is silent when nothing moved (the confirmation is one event)", () => {
    const r = rig(true);
    r.handle.sync("off");
    const seen: AutoAcceptMode[] = [];
    r.link.onChange((on) => seen.push(on));
    r.handle.sync("off");
    r.handle.sync("off");
    expect(seen).toEqual([]);
  });

  test("no change, no listener: an update to the value it already has is silent", () => {
    const r = rig();
    r.handle.sync("off");
    let calls = 0;
    r.link.onChange(() => {
      calls++;
    });
    r.handle.receive("off");
    expect(calls).toBe(0);
  });
});
