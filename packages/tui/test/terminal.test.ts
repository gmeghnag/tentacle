import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { until } from "../../client/test/support/fakes.ts";
import { pickSession } from "../src/session-picker-run.tsx";
import {
  LEAVE_FULLSCREEN,
  type ProcessLike,
  hangUpInput,
  installTerminalRestore,
  restoreTerminalOnExit,
} from "../src/terminal.ts";

/** A fake `process`: records listeners and lets a test emit an event. */
function fakeProc() {
  const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
  const exitCodes: Array<number | undefined> = [];
  const proc: ProcessLike = {
    on(event, listener) {
      (listeners.get(event) ?? listeners.set(event, new Set()).get(event))?.add(listener);
      return proc;
    },
    off(event, listener) {
      listeners.get(event)?.delete(listener);
      return proc;
    },
    exit(code) {
      exitCodes.push(code);
    },
  };
  const emit = (event: string): void => {
    for (const l of listeners.get(event) ?? []) {
      l();
    }
  };
  const count = (event: string): number => listeners.get(event)?.size ?? 0;
  return { proc, emit, exitCodes, count };
}

describe("installTerminalRestore", () => {
  test("restores on a normal exit", () => {
    const { proc, emit } = fakeProc();
    let restores = 0;
    installTerminalRestore(proc, () => restores++);
    emit("exit");
    expect(restores).toBe(1);
  });

  test("restores on SIGINT/SIGTERM and re-exits with 128+signum", () => {
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const) {
      const { proc, emit, exitCodes } = fakeProc();
      let restores = 0;
      installTerminalRestore(proc, () => restores++, "linux");
      emit(signal);
      expect(restores).toBe(1);
      expect(exitCodes).toEqual([code]);
    }
  });

  test("a terminal hang-up (SIGHUP) also restores and exits 129 — on POSIX too", () => {
    // §7 promises a `--rm` TUI deletes after a hang-up (attach-run.ts:462), and
    // the delete is an `exit` handler: without this listener the net never runs.
    // Mutation: drop SIGHUP from the POSIX row → 0 restores, no exit call.
    for (const platform of ["linux", "darwin", "win32"]) {
      const { proc, emit, exitCodes } = fakeProc();
      let restores = 0;
      installTerminalRestore(proc, () => restores++, platform);
      emit("SIGHUP");
      expect({ platform, restores, exitCodes }).toEqual({
        platform,
        restores: 1,
        exitCodes: [129],
      });
    }
  });

  test("win32: Ctrl+Break (SIGBREAK) restores and exits 149; no SIGTERM listener", () => {
    // SIGTERM is listenable but never raised on win32 (dead code), and SIGBREAK
    // is what a Ctrl+Break raises — unhandled, the process dies without running
    // any `exit` net at all.
    const { proc, emit, exitCodes, count } = fakeProc();
    let restores = 0;
    installTerminalRestore(proc, () => restores++, "win32");
    expect(count("SIGTERM")).toBe(0);
    emit("SIGBREAK");
    expect(restores).toBe(1);
    expect(exitCodes).toEqual([149]);
  });

  test("POSIX never listens to SIGBREAK (no such signal)", () => {
    const { proc, count } = fakeProc();
    installTerminalRestore(proc, () => {}, "linux");
    expect(count("SIGBREAK")).toBe(0);
    expect(count("SIGHUP")).toBe(1);
  });

  test("restores at most once across multiple teardown events", () => {
    const { proc, emit } = fakeProc();
    let restores = 0;
    installTerminalRestore(proc, () => restores++);
    emit("SIGINT");
    emit("exit");
    emit("SIGTERM");
    expect(restores).toBe(1);
  });

  test("the teardown removes every listener it installed", () => {
    for (const [platform, breaking] of [
      ["linux", 0],
      ["win32", 1],
    ] as const) {
      const { proc, count } = fakeProc();
      const uninstall = installTerminalRestore(proc, () => {}, platform);
      // `exit` + that platform's three stop signals, and nothing else.
      expect(count("exit") + count("SIGINT") + count("SIGTERM") + count("SIGHUP")).toBe(
        4 - breaking,
      );
      expect(count("SIGBREAK")).toBe(breaking);
      uninstall();
      for (const event of ["exit", "SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
        expect({ platform, event, left: count(event) }).toEqual({ platform, event, left: 0 });
      }
    }
  });
});

describe("installTerminalRestore with a bounded `beforeExit` (apps go offline)", () => {
  /** Everything that happens, in order. */
  function rig(work: () => Promise<void>, waitMs = 10_000) {
    const fake = fakeProc();
    const order: string[] = [];
    const proc: ProcessLike = {
      ...fake.proc,
      exit: (code) => order.push(`exit ${code}`),
    };
    installTerminalRestore(
      proc,
      () => order.push("restore"),
      "linux",
      () => {
        order.push("before");
        return work();
      },
      { waitMs },
    );
    return { ...fake, order };
  }
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  test("SIGHUP / SIGTERM / SIGINT: the work first, the terminal kept, then restore and exit", async () => {
    for (const [signal, code] of [
      ["SIGHUP", 129],
      ["SIGTERM", 143],
      ["SIGINT", 130],
    ] as const) {
      let finish: () => void = () => {};
      const { emit, order } = rig(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      emit(signal);
      await flush();
      // Started at once; nothing restored or exited while it runs.
      expect(order).toEqual(["before"]);
      finish();
      await flush();
      expect(order).toEqual(["before", "restore", `exit ${code}`]);
    }
  });

  test("work that never settles: restore and exit at the bound", async () => {
    const { emit, order } = rig(() => new Promise<never>(() => {}), 30);
    emit("SIGTERM");
    expect(order).toEqual(["before"]);
    const deadline = Date.now() + 5000;
    while (order.length < 3) {
      if (Date.now() > deadline) throw new Error(`never left: ${order.join()}`);
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(order).toEqual(["before", "restore", "exit 143"]);
  });

  test("a second signal restores and exits at once, and nothing exits twice", async () => {
    let finish: () => void = () => {};
    const { emit, order } = rig(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    emit("SIGHUP");
    emit("SIGINT");
    expect(order).toEqual(["before", "restore", "exit 130"]);
    finish();
    await flush();
    expect(order).toEqual(["before", "restore", "exit 130"]);
  });

  test("work that rejects or throws still leaves", async () => {
    for (const work of [
      () => Promise.reject(new Error("no host")),
      () => {
        throw new Error("sync");
      },
    ]) {
      const { emit, order } = rig(work);
      emit("SIGHUP");
      await flush();
      expect(order).toEqual(["before", "restore", "exit 129"]);
    }
  });

  test("a failing terminal is a hang-up; its own SIGHUP is not a second signal", async () => {
    const fake = fakeProc();
    const order: string[] = [];
    const errors = new Set<(error: Error) => void>();
    let finish: () => void = () => {};
    const uninstall = installTerminalRestore(
      { ...fake.proc, exit: (code) => order.push(`exit ${code}`) },
      () => order.push("restore"),
      "linux",
      () => {
        order.push("before");
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      {
        terminal: [
          {
            on: (_event, listener) => errors.add(listener),
            off: (_event, listener) => errors.delete(listener),
          },
        ],
      },
    );
    const fail = () => {
      for (const listener of errors) listener(new Error("EIO"));
    };
    fail();
    // The work started with the error alone.
    expect(order).toEqual(["before"]);
    fail();
    fake.emit("SIGHUP");
    expect(order).toEqual(["before"]);
    finish();
    await flush();
    expect(order).toEqual(["before", "restore", "exit 129"]);
    uninstall();
    expect(errors.size).toBe(0);
  });

  test("a plain exit runs no work: only the restore", () => {
    const { emit, order } = rig(async () => {});
    emit("exit");
    expect(order).toEqual(["restore"]);
  });
});

describe("restoreTerminalOnExit (the probe's raw tty, Review LOW 5)", () => {
  /** A fake terminal: what was written, and every raw-mode call. */
  function fakeTerminal() {
    const written: string[] = [];
    const raw: boolean[] = [];
    const base = {
      write: (text: string) => written.push(text),
      setRawMode: (on: boolean) => raw.push(on),
    };
    return { base, written, raw };
  }

  test("fullscreen + a timed-out probe: leave the alt screen and cook the tty", () => {
    // The failure row's promise. Mutation: drop the `setRawMode(false)` call → a
    // mount that throws leaves the terminal raw for the rest of the session.
    const t = fakeTerminal();
    restoreTerminalOnExit(t.base, { fullscreen: true, probeWasLate: true });
    expect(t.written).toEqual([LEAVE_FULLSCREEN]);
    expect(t.raw).toEqual([false]);
  });

  test("a settled probe: no raw-mode call at all (Ink never went raw)", () => {
    // Mutation: always call `setRawMode(false)` → the tty is cooked while Ink
    // still owns it, and the app stops receiving keys.
    const t = fakeTerminal();
    restoreTerminalOnExit(t.base, { fullscreen: true, probeWasLate: false });
    expect(t.written).toEqual([LEAVE_FULLSCREEN]);
    expect(t.raw).toEqual([]);
  });

  test("not fullscreen: nothing is written, the raw fix still happens", () => {
    const t = fakeTerminal();
    restoreTerminalOnExit(t.base, { fullscreen: false, probeWasLate: true });
    expect(t.written).toEqual([]);
    expect(t.raw).toEqual([false]);
  });

  test("a stream with no `setRawMode`, or one that throws, does not break the exit", () => {
    // Mutation: call it unguarded → the throw escapes `finally` and the exit code
    // becomes an unhandled rejection instead of a clean exit.
    const written: string[] = [];
    expect(() =>
      restoreTerminalOnExit(
        { write: (t) => written.push(t) },
        { fullscreen: false, probeWasLate: true },
      ),
    ).not.toThrow();
    expect(() =>
      restoreTerminalOnExit(
        {
          write: () => {},
          setRawMode: () => {
            throw new Error("closed pty");
          },
        },
        { fullscreen: false, probeWasLate: true },
      ),
    ).not.toThrow();
  });
});

describe("a hang-up with no SIGHUP: the TTY stdin's end/close (fix/tui-orphan-spin)", () => {
  /** A stream that only records listeners: stdin (`end`/`close`) or stdout (`error`). */
  function fakeStream() {
    const stream = new EventEmitter();
    const counts = () => ({
      end: stream.listenerCount("end"),
      close: stream.listenerCount("close"),
      error: stream.listenerCount("error"),
    });
    return { stream, counts };
  }
  /** Everything that happens, in order; `beforeExit` only when `work` is given. */
  function rig(work?: () => Promise<void>, restore: () => void = () => {}) {
    const fake = fakeProc();
    const order: string[] = [];
    const input = fakeStream();
    const output = fakeStream();
    const uninstall = installTerminalRestore(
      { ...fake.proc, exit: (code) => order.push(`exit ${code}`) },
      () => {
        order.push("restore");
        restore();
      },
      "linux",
      work === undefined
        ? undefined
        : () => {
            order.push("before");
            return work();
          },
      { terminal: [output.stream], input: input.stream },
    );
    return { ...fake, order, input, output, uninstall };
  }
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  test("stdin `end`, no `beforeExit`: restore once, then exit 129", () => {
    const { input, order } = rig();
    input.stream.emit("end");
    expect(order).toEqual(["restore", "exit 129"]);
  });

  test("stdin `close` alone is the same hang-up", () => {
    const { input, order } = rig();
    input.stream.emit("close");
    expect(order).toEqual(["restore", "exit 129"]);
  });

  test("with `beforeExit`: the EOF starts the work, a SIGHUP mid-work does not cut it short", async () => {
    let finish: () => void = () => {};
    const { input, emit, order } = rig(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    input.stream.emit("end");
    expect(order).toEqual(["before"]);
    emit("SIGHUP");
    input.stream.emit("close");
    expect(order).toEqual(["before"]);
    finish();
    await flush();
    expect(order).toEqual(["before", "restore", "exit 129"]);
  });

  test("a stdout `error` with no `beforeExit` is a hang-up too (D2)", () => {
    const { output, order } = rig();
    output.stream.emit("error", new Error("EIO"));
    expect(order).toEqual(["restore", "exit 129"]);
  });

  test("EOF + close + SIGHUP: exactly one exit", () => {
    const { input, emit, order } = rig();
    input.stream.emit("end");
    input.stream.emit("close");
    emit("SIGHUP");
    expect(order).toEqual(["restore", "exit 129"]);
  });

  test("a restore that throws on the revoked terminal still exits 129", () => {
    const { input, order } = rig(undefined, () => {
      throw new Error("EIO");
    });
    expect(() => input.stream.emit("end")).toThrow("EIO");
    expect(order).toEqual(["restore", "exit 129"]);
  });

  test("the teardown leaves the streams' listener counts at their baseline", () => {
    const { input, output, uninstall } = rig();
    expect(input.counts()).toEqual({ end: 1, close: 1, error: 0 });
    expect(output.counts()).toEqual({ end: 0, close: 0, error: 1 });
    uninstall();
    expect(input.counts()).toEqual({ end: 0, close: 0, error: 0 });
    expect(output.counts()).toEqual({ end: 0, close: 0, error: 0 });
  });
});

describe("the `--resume` picker on a hang-up (D3)", () => {
  test("a TTY stdin's `end` resolves the picker as cancelled (null)", async () => {
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      setEncoding() {},
      setRawMode() {},
      resume() {},
      pause() {},
      ref() {},
      unref() {},
      read: () => null,
    });
    const stdout = Object.assign(new EventEmitter(), {
      isTTY: false,
      columns: 80,
      rows: 24,
      write: () => true,
    });
    let answer: string | null | undefined;
    void pickSession([], {
      stdin: stdin as never,
      stdout: stdout as never,
      theme: "dark",
      now: 0,
    }).then((id) => {
      answer = id;
    });
    // Mounted and waiting: nothing answered it yet.
    await until(() => stdin.listenerCount("readable") > 0, 5000);
    expect(answer).toBeUndefined();
    stdin.emit("end");
    await until(() => answer !== undefined, 5000);
    expect(answer).toBeNull();
  }, 15_000);
});

describe("hangUpInput (the D1 gate)", () => {
  test("only a TTY stdin's EOF is a hang-up; a pipe's is not", () => {
    const tty = { isTTY: true };
    expect(hangUpInput(tty)).toBe(tty);
    expect(hangUpInput({ isTTY: false })).toBeUndefined();
    expect(hangUpInput({})).toBeUndefined();
  });
});
