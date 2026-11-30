/**
 * The `serve` signal logic, with a fake process (docs/fix/daemon-records-stale.md).
 */
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  type ServeStopSignal,
  type SignalHost,
  awaitServeShutdown,
  serveStopSignals,
  shutdownStep,
} from "../src/serve-signals.ts";

function fakeHost() {
  const emitter = new EventEmitter();
  const exits: number[] = [];
  const host = {
    on: (signal: string, listener: () => void) => emitter.on(signal, listener),
    off: (signal: string, listener: () => void) => emitter.off(signal, listener),
    exit: (code: number) => {
      exits.push(code);
    },
  } as unknown as SignalHost;
  return { emitter, exits, host };
}

describe("shutdownStep", () => {
  const cases: [boolean, ServeStopSignal, ReturnType<typeof shutdownStep>][] = [
    [false, "SIGINT", { kind: "stop" }],
    [false, "SIGTERM", { kind: "stop" }],
    [false, "SIGHUP", { kind: "stop" }],
    [false, "SIGBREAK", { kind: "stop" }],
    [true, "SIGHUP", { kind: "exit", code: 129 }],
    [true, "SIGINT", { kind: "exit", code: 130 }],
    [true, "SIGTERM", { kind: "exit", code: 143 }],
    // Windows' SIGBREAK is 21, so 128 + 21.
    [true, "SIGBREAK", { kind: "exit", code: 149 }],
  ];
  for (const [stopping, signal, step] of cases) {
    test(`stopping=${stopping} ${signal} -> ${step.kind}`, () => {
      expect(shutdownStep({ stopping }, signal)).toEqual(step);
    });
  }
});

describe("serveStopSignals", () => {
  test("POSIX keeps INT/TERM/HUP — the table it always had", () => {
    expect(serveStopSignals("linux")).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
    expect(serveStopSignals("darwin")).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
  });

  test("win32 listens to Ctrl+Break too, and not to a SIGTERM nobody raises", () => {
    // Mutation: leave SIGBREAK out → Ctrl+Break kills the daemon with no graceful
    // stop: the record is left behind and the store lock is never released
    // (docs/feat/windows-signals.md defect 3).
    expect(serveStopSignals("win32")).toEqual(["SIGINT", "SIGHUP", "SIGBREAK"]);
  });
});

describe("awaitServeShutdown", () => {
  // Every case below pins the POSIX row explicitly: the default is the host's,
  // so on win32 a `SIGTERM` case would wait on a `done` no listener resolves.
  const POSIX = "linux";
  for (const signal of serveStopSignals(POSIX)) {
    test(`a first ${signal} stops once and resolves done`, async () => {
      const { emitter, exits, host } = fakeHost();
      let stops = 0;
      const shutdown = awaitServeShutdown(
        host,
        async () => {
          stops++;
        },
        POSIX,
      );
      expect(stops).toBe(0);
      emitter.emit(signal);
      await shutdown.done;
      expect(stops).toBe(1);
      expect(exits).toEqual([]);
    });
  }

  test("a second signal during a hung stop exits 128+n, without stopping again", () => {
    const { emitter, exits, host } = fakeHost();
    let stops = 0;
    awaitServeShutdown(
      host,
      () => {
        stops++;
        return new Promise<void>(() => {});
      },
      POSIX,
    );
    emitter.emit("SIGINT");
    emitter.emit("SIGINT");
    expect(exits).toEqual([130]);
    expect(stops).toBe(1);
  });

  test("the second signal's number wins, whichever came first", () => {
    const { emitter, exits, host } = fakeHost();
    awaitServeShutdown(host, () => new Promise<void>(() => {}), POSIX);
    emitter.emit("SIGHUP");
    emitter.emit("SIGTERM");
    expect(exits).toEqual([143]);
  });

  test("win32: a first SIGBREAK (Ctrl+Break) stops cleanly, a second exits 149", () => {
    // Red on main: no SIGBREAK listener at all → `emit` reaches nothing, `stop`
    // never runs and the daemon dies by the OS instead of cleaning up.
    const { emitter, exits, host } = fakeHost();
    let stops = 0;
    const shutdown = awaitServeShutdown(
      host,
      () => {
        stops++;
        return new Promise<void>(() => {});
      },
      "win32",
    );
    emitter.emit("SIGBREAK");
    expect({ stops, exits }).toEqual({ stops: 1, exits: [] });
    emitter.emit("SIGBREAK");
    expect(exits).toEqual([149]);
    // A win32 host never installs a SIGTERM listener (nothing raises it).
    expect(emitter.listenerCount("SIGTERM")).toBe(0);
    expect(emitter.listenerCount("SIGHUP")).toBe(1);
    expect(emitter.listenerCount("SIGINT")).toBe(1);
    shutdown.dispose();
  });

  test("a rejecting stop still resolves done", async () => {
    const { emitter, host } = fakeHost();
    const shutdown = awaitServeShutdown(host, () => Promise.reject(new Error("disk")), POSIX);
    emitter.emit("SIGTERM");
    await expect(shutdown.done).resolves.toBeUndefined();
  });

  test("dispose removes its own listeners and no one else's", () => {
    const { emitter, host } = fakeHost();
    const foreign = (): void => {};
    emitter.on("SIGINT", foreign);
    const shutdown = awaitServeShutdown(host, async () => {}, POSIX);
    for (const signal of serveStopSignals(POSIX)) {
      expect(emitter.listenerCount(signal)).toBe(signal === "SIGINT" ? 2 : 1);
    }
    shutdown.dispose();
    expect(emitter.listeners("SIGINT")).toEqual([foreign]);
    expect(emitter.listenerCount("SIGTERM")).toBe(0);
    expect(emitter.listenerCount("SIGHUP")).toBe(0);
  });
});
