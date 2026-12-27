/**
 * The sensor shell (`sensor-shell.ts`): the target, its re-resolution, and
 * `AppState` → the recorder. Review — S5 (second reviewer), findings 2, 6, 8.
 *
 * Mutations, each applied once and seen red (Execution — S5 second-review
 * round 2):
 * - an unreadable list read as `[]` (the round-1 shell's `.catch(() => [])`)
 *   → "a locked Keychain keeps the target unknown, then resolves";
 * - `refreshTarget` never called at start → "start resolves the target";
 * - `AppState` background ignored → "AppState reaches the recorder";
 * - the sequence check dropped → "the latest resolve wins".
 */
import { describe, expect, test } from "bun:test";
import { until } from "../../../packages/client/test/support/fakes.ts";
import type { ComputerEntry } from "../src/computers.ts";
import type { SensorRecorder } from "../src/sensor-recorder.ts";
import { bindSensorShell } from "../src/sensor-shell.ts";
import type { SensorTargetRead } from "../src/sensor-target-store.ts";

const entry = (id: string): ComputerEntry => ({ id, state: "paired" }) as unknown as ComputerEntry;

function fakeRecorder() {
  const calls: string[] = [];
  let target: string | null = null;
  const recorder = {
    start: async () => {
      calls.push("start");
    },
    setTarget: (id: string | null) => {
      target = id;
      calls.push(`target ${id}`);
    },
    setActive: (on: boolean) => {
      calls.push(`active ${on}`);
    },
    state: () => ({ uploader: { target } }),
    dispose: async () => {
      calls.push("dispose");
    },
  } as unknown as SensorRecorder;
  return { recorder, calls, target: () => target };
}

function shell(opts: {
  list: () => Promise<readonly ComputerEntry[]>;
  read?: () => Promise<SensorTargetRead>;
}) {
  const r = fakeRecorder();
  let appState: ((s: string) => void) | null = null;
  const events: string[] = [];
  const s = bindSensorShell({
    recorder: r.recorder,
    source: { list: opts.list },
    targets: { read: opts.read ?? (async () => ({ chosen: null, writable: true })) },
    onAppState: (l) => {
      appState = l;
      return {
        remove: () => {
          appState = null;
        },
      };
    },
    log: (e, f) => events.push(`${e} ${JSON.stringify(f ?? {})}`),
    retryMs: 5,
  });
  return { ...r, shell: s, events, emit: (st: string) => appState?.(st) };
}

describe("sensor shell", () => {
  test("start resolves the target (the only paired computer)", async () => {
    const h = shell({ list: async () => [entry("a")] });
    await until(() => h.target() === "a");
    expect(h.calls.slice(0, 2)).toEqual(["start", "target a"]);
    await h.shell.dispose();
  });

  test("a locked Keychain keeps the target unknown, then resolves without the app being opened", async () => {
    let locked = true;
    const h = shell({
      list: async () => {
        if (locked) throw new Error("errSecInteractionNotAllowed");
        return [entry("a")];
      },
    });
    await until(() => h.events.some((e) => e.includes("unreadable")));
    expect(h.calls.filter((c) => c.startsWith("target"))).toEqual([]); // never "none"
    locked = false; // the first unlock
    await until(() => h.target() === "a");
    expect(h.events.filter((e) => e.startsWith("target"))).toHaveLength(2); // once each
    await h.shell.dispose();
  });

  test("an unreadable target record is unknown too (not 'none chosen')", async () => {
    let locked = true;
    const h = shell({
      list: async () => [entry("a"), entry("b")],
      read: async () =>
        locked
          ? { chosen: null, writable: false, unreadable: true }
          : { chosen: "b", writable: true },
    });
    await until(() => h.events.some((e) => e.includes("unreadable")));
    expect(h.calls.filter((c) => c.startsWith("target"))).toEqual([]);
    locked = false;
    await until(() => h.target() === "b");
    await h.shell.dispose();
  });

  test("AppState reaches the recorder: background ⇒ inactive, active ⇒ active", async () => {
    const h = shell({ list: async () => [entry("a")] });
    await until(() => h.target() === "a");
    h.emit("background");
    h.emit("active");
    expect(h.calls.filter((c) => c.startsWith("active"))).toEqual(["active false", "active true"]);
    await h.shell.dispose();
  });

  test("removing the target with another paired ⇒ the remaining one, after the delete (finding 6)", async () => {
    let list = [entry("a"), entry("b")];
    const h = shell({
      list: async () => list,
      read: async () => ({ chosen: "a", writable: true }),
    });
    await until(() => h.target() === "a");
    // The order `removeComputer` now keeps: forget, delete, then storeChanged.
    h.shell.forgetComputer("a");
    expect(h.target()).toBeNull();
    list = [entry("b")];
    h.shell.storeChanged();
    await until(() => h.target() === "b");
    expect(h.calls.filter((c) => c === "target a")).toHaveLength(1);
    await h.shell.dispose();
  });

  test("the latest resolve wins: an older read that lands late is dropped", async () => {
    const answers: ((e: readonly ComputerEntry[]) => void)[] = [];
    const h = shell({ list: () => new Promise((r) => answers.push(r)) });
    await until(() => answers.length === 1);
    void h.shell.refreshTarget();
    await until(() => answers.length === 2);
    answers[1]?.([entry("b")]);
    await until(() => h.target() === "b");
    answers[0]?.([entry("a")]); // the stale one, from before the change
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(h.target()).toBe("b");
    await h.shell.dispose();
  });
});
