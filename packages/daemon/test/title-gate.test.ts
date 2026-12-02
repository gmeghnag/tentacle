import { describe, expect, test } from "bun:test";
import { TitleGate, type TitleGateMember } from "../src/title-gate.ts";

// The daemon-wide title arbiter (docs/feat/auto-title-default.md, OD1/OD3): one
// title call at a time per daemon, aborted by a turn in ANY session, restarted
// at the next quiet moment. Pure (no I/O), so the whole rule is provable here —
// a real session cannot force an overlap deterministically (T4).

/** A member with no session behind it: the gate only reads these five things. */
class FakeMember implements TitleGateMember {
  running = false;
  titling = false;
  titleWanted = false;
  aborts = 0;
  starts = 0;
  /** Declines instead of starting: `HostedSession.startTitle` drops the wish (a cap, a closed session, no model). */
  declines = false;
  constructor(readonly name: string) {}
  abortTitle(): void {
    this.aborts++;
    this.titling = false;
  }
  /** What `HostedSession.startTitle` does: take the slot. The wish survives a start — it is cleared when the call SETTLES (or a rename, a clear). */
  startTitle(): void {
    this.starts++;
    if (this.declines) {
      this.titleWanted = false;
      return;
    }
    this.titling = true;
  }
}

const macrotask = (): Promise<void> => new Promise((r) => setTimeout(r, 1));

function pair(): { gate: TitleGate; a: FakeMember; b: FakeMember } {
  const gate = new TitleGate();
  const a = new FakeMember("a");
  const b = new FakeMember("b");
  gate.join(a);
  gate.join(b);
  return { gate, a, b };
}

describe("TitleGate (docs/feat/auto-title-default.md)", () => {
  // T1's half that does not need a session: a turn in ONE session aborts EVERY
  // member's call, synchronously (OD1).
  test("takeSlot aborts every member's call, synchronously, and keeps them wanted", () => {
    const { gate, a, b } = pair();
    a.titleWanted = true;
    a.titling = true;
    b.titling = true;
    gate.takeSlot();
    // Synchronously: no await crossed.
    expect(a.aborts).toBe(1);
    expect(b.aborts).toBe(1);
    expect(a.titling).toBe(false);
    // An abort by the slot is not a settle: the wish survives (retried later).
    expect(a.titleWanted).toBe(true);
  });

  test("free: false while any member runs a turn or has a call in flight", () => {
    const { gate, a, b } = pair();
    expect(gate.free()).toBe(true);
    a.running = true;
    expect(gate.free()).toBe(false);
    a.running = false;
    b.titling = true;
    expect(gate.free()).toBe(false);
    b.titling = false;
    expect(gate.free()).toBe(true);
  });

  // T4, with the mutation the plan names: `free()` ignoring `titling` lets the
  // second session start while the first is still generating.
  test("wake starts ONE waiting member, in join order, and never a second while it runs", async () => {
    const { gate, a, b } = pair();
    a.titleWanted = true;
    b.titleWanted = true;
    gate.wake();
    await macrotask();
    expect(a.starts).toBe(1);
    expect(b.starts).toBe(0);
    // A `wake` while A's call is in flight: still nothing for B.
    gate.wake();
    await macrotask();
    expect(b.starts).toBe(0);
    // A's call settled on its own: its wish is gone (a success or a failure
    // always settles it), and B's turn comes.
    a.titling = false;
    a.titleWanted = false;
    gate.wake();
    await macrotask();
    expect(b.starts).toBe(1);
  });

  test("a turn in any session holds the queue: nothing starts until it ends", async () => {
    const { gate, a, b } = pair();
    b.titleWanted = true;
    b.running = true;
    gate.wake();
    await macrotask();
    expect(b.starts).toBe(0);
    b.running = false;
    gate.wake();
    await macrotask();
    expect(b.starts).toBe(1);
  });

  // The steering-window rule (D2): the kick must never run inside the
  // synchronous stretch that ends a turn — only on a later macrotask.
  test("wake never starts a call in the caller's synchronous stretch", () => {
    const { gate, a } = pair();
    a.titleWanted = true;
    gate.wake();
    expect(a.starts).toBe(0);
  });

  test("two wakes in one stretch are one timer, one start", async () => {
    const { gate, a } = pair();
    a.titleWanted = true;
    gate.wake();
    gate.wake();
    await macrotask();
    await macrotask();
    expect(a.starts).toBe(1);
  });

  // Review round 1, F1: a member that DECLINES (a failure cap, no model, a
  // closed session) drops its wish and the queue moves on in the same
  // macrotask — a decline must never strand the ones behind it.
  test("a member that declines passes the run to the next waiting one", async () => {
    const { gate, a, b } = pair();
    a.titleWanted = true;
    b.titleWanted = true;
    a.declines = true;
    gate.wake();
    await macrotask();
    expect(a.starts).toBe(1);
    expect(a.titleWanted).toBe(false);
    expect(b.starts).toBe(1);
  });

  // T6's half: a session that ends leaves the gate, and the next one goes.
  test("leave drops the member, and a waiting one is no longer blocked by it", async () => {
    const gate = new TitleGate();
    const a = new FakeMember("a");
    const b = new FakeMember("b");
    const leaveA = gate.join(a);
    gate.join(b);
    a.running = true;
    a.titleWanted = true;
    b.titleWanted = true;
    gate.wake();
    await macrotask();
    expect(b.starts).toBe(0);
    leaveA();
    gate.wake();
    await macrotask();
    expect(b.starts).toBe(1);
    // A left member is never touched again.
    gate.takeSlot();
    expect(a.aborts).toBe(0);
  });
});
