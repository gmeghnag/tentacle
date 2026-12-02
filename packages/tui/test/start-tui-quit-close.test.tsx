/**
 * `startTui` FORWARDS a runtime's `closeOnQuit` to `App` (docs/feat/session-verbs.md
 * D3; review round 2 MEDIUM, mutation M1).
 *
 * The App-level pin (`app-quit-clear-layer.test.tsx`) proves the App CALLS it and
 * `connect.test.ts` proves the runtime builds it — between them sat the seam in
 * `run.tsx`, unpinned: deleting the prop there closes nothing on `/quit` (the
 * round-1 HIGH 2 bug) and every other test stayed green.
 *
 * So the REAL `startTui` is mounted here, on a fake terminal. Ink's own streams
 * are `process.stdin`/`process.stdout`, so this file swaps them for its duration
 * (one process per test file under the parallel gate, AGENTS §6) and types
 * `/quit` at them, exactly as a person would.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PermissionBroker } from "@tentacle/core";
import { until } from "../../client/test/support/fakes.ts";
import type { SessionController } from "../src/App.tsx";
import { startTui } from "../src/run.tsx";
import { inertSession } from "./session-stub.ts";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (text: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
  text.replace(/\x1b\[[0-9;]*m/g, "");

/** The terminal Ink is handed: no TTY (no alt-screen), frames collected. */
class FakeStdout extends EventEmitter {
  isTTY = false;
  columns = 100;
  rows = 40;
  readonly frames: string[] = [];
  write = (frame: string): boolean => {
    this.frames.push(frame);
    return true;
  };
}

/** Keystrokes, as Ink's `useInput` reads them (`data` events). */
class FakeStdin extends EventEmitter {
  isTTY = true;
  private data: string | null = null;
  setEncoding(): void {}
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
  read = (): string | null => {
    const data = this.data;
    this.data = null;
    return data;
  };

  type(text: string): void {
    this.data = text;
    this.emit("readable");
    this.emit("data", text);
  }
}

const descriptors = new Map<string, PropertyDescriptor | undefined>();
let saved: { stdin: FakeStdin; stdout: FakeStdout } | null = null;

function installFakeTerminal(): { stdin: FakeStdin; stdout: FakeStdout } {
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  for (const [key, value] of [
    ["stdin", stdin],
    ["stdout", stdout],
  ] as const) {
    if (!descriptors.has(key)) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(process, key));
    }
    Object.defineProperty(process, key, { value, configurable: true, writable: true });
  }
  saved = { stdin, stdout };
  return saved;
}

afterEach(() => {
  for (const key of ["stdin", "stdout"]) {
    const original = descriptors.get(key);
    if (original === undefined) {
      // Computed: a property is removed with its own key, never a literal.
      const own = key;
      Object.defineProperty(process, own, { value: undefined, configurable: true });
    } else {
      Object.defineProperty(process, key, original);
    }
  }
  saved = null;
});

async function type(text: string): Promise<void> {
  const terminal = saved;
  if (terminal === null) {
    throw new Error("no fake terminal");
  }
  terminal.stdin.type(text);
  await delay(20);
}

/** `startTui`, with a throwing timeout so a missed exit fails instead of hanging. */
async function untilExit(running: Promise<void>): Promise<void> {
  await Promise.race([
    running,
    delay(5_000).then(() => {
      throw new Error("startTui never returned: the TUI did not exit");
    }),
  ]);
}

describe("D3: `/quit` reaches the runtime through the REAL `startTui`", () => {
  test("a typed `/quit` calls `closeOnQuit` and leaves (M1: the prop is forwarded)", async () => {
    // Mutation: drop `closeOnQuit` from `run.tsx`'s `<App …>` (the round-1 HIGH 2
    // wiring bug) → `closed` stays empty and nothing is ever closed.
    const closed: boolean[] = [];
    const terminal = installFakeTerminal();
    const running = startTui(null, {
      model: "m",
      cwd: "/work",
      theme: "light",
      permissions: new PermissionBroker(),
      createSession: () => inertSession() as unknown as SessionController,
      closeOnQuit: (forAll) => closed.push(forAll),
    });
    // Mounted AND reading input, which is what the keystrokes need. Polled, not
    // slept on (AGENTS §9), and NOT on a frame: under `CI` a non-debug Ink
    // writes no dynamic frame while mounted (`ink.js` `onRender`: the `isInCi`
    // branch only stores `lastOutput`), so on the runner the frame count stayed
    // 0 and the poll timed out (fix round 1, Review round 1 HIGH). Ink subscribes
    // stdin when the App's `useInput` turns raw mode on (`components/App.js`
    // `handleSetRawMode` → `addListener("readable")`) — the exact condition a
    // keystroke needs, and the same in CI and out. 3 s, not 5: Bun's default
    // per-test timeout is 5000 ms, so a longer poll could never report its own
    // timeout here.
    await until(() => terminal.stdin.listenerCount("readable") > 0, 3_000);
    await type("/quit");
    await type("\r");
    await untilExit(running);
    expect(closed).toEqual([false]);
    // It DID paint, and the keystroke reached the composer. Under `CI` that
    // frame is written at unmount (`ink.js` `unmount` → `write(lastOutput)`),
    // elsewhere while mounted, so every frame is read, after the exit.
    expect(strip(terminal.stdout.frames.join(""))).toContain("❯ /quit");
  });
});
