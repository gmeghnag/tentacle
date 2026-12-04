import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectPosixMode, posixOnly } from "../../../scripts/test/support/posix-only.ts";
import {
  CONTROL_MAX_BYTES,
  type ControlConn,
  type ControlRequest,
  controlSocketPath,
  controlTokenPath,
  dialControl,
  parseControl,
  parseReply,
  readControlToken,
  serveControl,
  stopDetachedRun,
  writeControlToken,
} from "../src/control-socket.ts";
import { type OwnerRecord, RUN_STATE_VERSION, writeOwner } from "../src/run-state.ts";

const V = { schemaVersion: 1 };
const UID = "11111111-1111-4111-8111-111111111111";

describe("H24 parseControl: newline JSON, 4 KiB, strict (docs/feat/detached-handover.md)", () => {
  test("the two ops, and nothing else", () => {
    expect(parseControl(JSON.stringify({ ...V, op: "prepare", sessionId: UID }))).toEqual({
      ok: true,
      request: { op: "prepare", sessionId: UID },
    });
    expect(parseControl(JSON.stringify({ ...V, op: "commit" }))).toEqual({
      ok: true,
      request: { op: "commit" },
    });
    for (const bad of [
      "{not json",
      "[]",
      JSON.stringify({ ...V, op: "prepare" }),
      JSON.stringify({ ...V, op: "prepare", sessionId: "" }),
      JSON.stringify({ op: "commit" }),
    ]) {
      expect(parseControl(bad)).toEqual({ ok: false, reason: "invalid" });
    }
    // win32's graceful stop (docs/feat/windows-local-ipc.md D4): additive, no bump.
    expect(parseControl(JSON.stringify({ ...V, op: "stop" }))).toEqual({
      ok: true,
      request: { op: "stop" },
    });
    expect(parseControl(JSON.stringify({ schemaVersion: 2, op: "commit" }))).toEqual({
      ok: false,
      reason: "version",
    });
    const big = JSON.stringify({ ...V, op: "prepare", sessionId: "x".repeat(CONTROL_MAX_BYTES) });
    expect(parseControl(big)).toEqual({ ok: false, reason: "invalid" });
  });

  test("replies: strict too; D24 an `autoAccept` in a reply is dropped (the bit is owner.json's only, B1)", () => {
    expect(
      parseReply(JSON.stringify({ ...V, ok: true, appVersion: "1", autoAccept: true })),
    ).toEqual({ ok: true, appVersion: "1" });
    expect(parseReply(JSON.stringify({ ...V, ok: false, reason: "busy" }))).toEqual({
      ok: false,
      reason: "busy",
    });
    expect(parseReply(JSON.stringify({ ...V, ok: false, reason: "pwned" }))).toBeNull();
    expect(parseReply(JSON.stringify({ schemaVersion: 9, ok: true }))).toBeNull();
  });

  test("replies: the hand-over's `turnId` and `wakePending` kept when well-typed, else dropped", () => {
    expect(parseReply(JSON.stringify({ ...V, ok: true, turnId: "t", wakePending: true }))).toEqual({
      ok: true,
      turnId: "t",
      wakePending: true,
    });
    expect(parseReply(JSON.stringify({ ...V, ok: true, turnId: 7, wakePending: "yes" }))).toEqual({
      ok: true,
    });
    expect(parseReply(JSON.stringify({ ...V, ok: true }))).toEqual({ ok: true });
  });
});

describe("H24 controlSocketPath", () => {
  // The run-dir half is a PATH decision, not a mode one: it runs everywhere with
  // the POSIX vocabulary pinned (the win32 branch is the pipe name, H24's other
  // axis, and `join` keeps the expected value in this host's separators).
  test("in the run dir when it fits", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ctl-"));
    const short = join(tmp, "r");
    expect(controlSocketPath(short, "abc", { tmp, uid: 501, platform: "linux" })).toBe(
      join(short, "control.sock"),
    );
  });

  // The fallback is guarded by a 0700 dir and a uid nobody else has: NTFS has
  // neither (W6 brings the ACL check), so the guard's own property is POSIX-only.
  posixOnly("mode")("past 103 bytes, the private fallback", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ctl-"));
    const long = join(tmp, "x".repeat(120));
    const fallback = controlSocketPath(long, "0123456789abcdef", {
      tmp,
      uid: process.getuid?.() ?? 0,
      platform: "linux",
    });
    expect(fallback).toBe(
      join(tmp, `tentacle-${process.getuid?.() ?? 0}`, "0123456789abcdef.sock"),
    );
    const fallbackDir = join(tmp, `tentacle-${process.getuid?.() ?? 0}`);
    expect(statSync(fallbackDir).mode & 0o777).toBe(0o700);
  });

  posixOnly("mode")("a fallback dir of the wrong mode, or not ours: no socket", () => {
    // Mutation: skip the mode check → a socket in a dir others can enter.
    const tmp = mkdtempSync(join(tmpdir(), "ctl-"));
    const uid = process.getuid?.() ?? 0;
    const shared = join(tmp, `tentacle-${uid}`);
    mkdirSync(shared, { mode: 0o755 });
    chmodSync(shared, 0o755);
    const long = join(tmp, "x".repeat(120));
    expect(controlSocketPath(long, "0123456789abcdef", { tmp, uid })).toBeNull();
    const other = mkdtempSync(join(tmpdir(), "ctl-"));
    mkdirSync(join(other, `tentacle-${uid + 1}`), { mode: 0o700 });
    expect(controlSocketPath(long, "0123456789abcdef", { tmp: other, uid: uid + 1 })).toBeNull();
  });
});

describe("control socket, served and dialled", () => {
  test("a request gets its reply; the server sees the peer close; the file is 0600 and goes with close", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ctl-"));
    const path = join(dir, "control.sock");
    const seen: ControlRequest[] = [];
    let closed = 0;
    const server = await serveControl(path, {
      onRequest: async (request) => {
        seen.push(request);
        return request.op === "prepare"
          ? { ok: true, appVersion: "9" }
          : { ok: false, reason: "busy" };
      },
      onClose: () => {
        closed += 1;
      },
    });
    // NTFS cannot `stat` a bound socket file (EACCES): read it only where a
    // mode exists, and the rest of the row still runs.
    expectPosixMode(() => statSync(path).mode, 0o600);
    const conn = await dialControl(path);
    if (!conn) throw new Error("no conn");
    expect(await conn.send({ op: "prepare", sessionId: UID })).toEqual({
      ok: true,
      appVersion: "9",
    });
    expect(await conn.send({ op: "commit" })).toEqual({ ok: false, reason: "busy" });
    conn.close();
    for (let i = 0; i < 100 && closed === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(closed).toBe(1);
    expect(seen.map((r) => r.op)).toEqual(["prepare", "commit"]);
    server.close();
    expect(existsSync(path)).toBe(false);
    expect(await dialControl(path)).toBeNull(); // ENOENT
  });

  test("an unreadable frame is answered `invalid`/`version`, never handled", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ctl-"));
    const path = join(dir, "control.sock");
    let handled = 0;
    const server = await serveControl(path, {
      onRequest: async () => {
        handled += 1;
        return { ok: true };
      },
      onClose: () => {},
    });
    const lines = await new Promise<string>((resolve) => {
      const { createConnection } = require("node:net") as typeof import("node:net");
      const socket = createConnection(path, () => {
        socket.write(`${JSON.stringify({ schemaVersion: 2, op: "commit" })}\n{bad\n`);
      });
      let text = "";
      socket.on("data", (d) => {
        text += String(d);
        if (text.split("\n").length > 2) {
          socket.end();
          resolve(text);
        }
      });
    });
    expect(
      lines
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    ).toEqual([
      { ...V, ok: false, reason: "version" },
      { ...V, ok: false, reason: "invalid" },
    ]);
    expect(handled).toBe(0);
    server.close();
  });
});

describe("win32: a pipe name instead of a mode, and a token on the wire (docs/feat/windows-local-ipc.md)", () => {
  test("controlSocketPath on win32 is a fresh pipe name; POSIX is unchanged", () => {
    const env = { tmp: "/tmp", uid: 1000 };
    const a = controlSocketPath("/runs/x", "stem", { ...env, platform: "win32" });
    const b = controlSocketPath("/runs/x", "stem", { ...env, platform: "win32" });
    expect(a).toMatch(/^\\\\\.\\pipe\\tentacle-control-[0-9a-f]{32}$/);
    expect(b).not.toBe(a); // random, never hash(dir): no pre-squat
    expect(controlSocketPath("/runs/x", "stem", { ...env, platform: "darwin" })).toBe(
      join("/runs/x", "control.sock"),
    );
  });

  test("with a token only the peer that proves it is served", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ctl-auth-"));
    const path = join(dir, "control.sock");
    const token = "ab".repeat(32);
    let handled = 0;
    const server = await serveControl(
      path,
      {
        onRequest: async () => {
          handled += 1;
          return { ok: true, appVersion: "7.0.0" };
        },
        onClose: () => {},
      },
      { token },
    );
    const good = await dialControl(path, { token });
    if (good === null) throw new Error("the authenticated dial was refused");
    expect(await good.send({ op: "commit" })).toEqual({ ok: true, appVersion: "7.0.0" });
    good.close();
    // A wrong token never reaches `onRequest`; it reads as "nothing listens".
    expect(await dialControl(path, { token: "cd".repeat(32) })).toBeNull();
    // And a dialler with no token is never served: the server destroys it
    // before a frame is parsed, so its request cannot be answered.
    const bare = await dialControl(path);
    if (bare !== null) {
      await expect(bare.send({ op: "commit" })).rejects.toThrow();
      bare.close();
    }
    expect(handled).toBe(1);
    server.close();
  });

  test("the token file is the relay's, and goes with the server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ctl-token-"));
    const path = join(dir, "control.sock");
    const token = "ef".repeat(32);
    writeControlToken(dir, token);
    expect(readControlToken(dir)).toBe(token);
    expect(controlTokenPath(dir)).toBe(join(dir, "control.token"));
    const server = await serveControl(
      path,
      { onRequest: async () => ({ ok: true }), onClose: () => {} },
      { token, tokenFile: controlTokenPath(dir) },
    );
    server.close();
    expect(readControlToken(dir)).toBeUndefined();
  });
});

describe("stopDetachedRun: the graceful stop first, the kill only past the grace", () => {
  const relayRecord = (pid: number, control: string): OwnerRecord => ({
    schemaVersion: RUN_STATE_VERSION,
    kind: "relay" as const,
    pid,
    appVersion: "0.10.0",
    sessionId: UID,
    state: "idle" as const,
    lastActivityAt: 1,
    autoAccept: false,
    control,
  });

  /** The run's lock, held by a live process that is not us (the win32 tests inject `kill`). */
  const holdLock = (dir: string): number => {
    writeFileSync(join(dir, ".lock.1"), `${process.ppid}`);
    return process.ppid;
  };

  test("win32: a draining relay (owner.json is the TUI's) is still asked, then killed", async () => {
    // After a hand-over the TUI owns the record; the relay keeps the lock.
    const dir = mkdtempSync(join(tmpdir(), "stop-drain-"));
    const pipe = "\\\\.\\pipe\\tentacle-control-d4a1";
    writeOwner(dir, { ...relayRecord(1111, pipe), kind: "tui" as const, state: "attached" });
    writeControlToken(dir, "ab".repeat(32));
    const holder = holdLock(dir);
    const dialled: string[] = [];
    const sent: ControlRequest[] = [];
    const killed: number[] = [];
    const watched: number[] = [];
    expect(
      await stopDetachedRun(dir, 5, () => undefined, "win32", {
        dial: async (path) => {
          dialled.push(path);
          return {
            closed: Promise.resolve(),
            close: () => {},
            send: async (request) => {
              sent.push(request);
              return { ok: true };
            },
          };
        },
        alive: (pid) => {
          watched.push(pid);
          return true;
        },
        kill: (pid) => {
          killed.push(pid);
        },
        sleep: async () => {},
      }),
    ).toBe(true);
    expect(dialled).toEqual([pipe]);
    expect(sent).toEqual([{ op: "stop" }]);
    expect(killed).toEqual([holder]); // the lock's holder, never the record's TUI
    expect(new Set(watched)).toEqual(new Set([holder]));
  });

  test("POSIX is residentStop, unchanged", async () => {
    const called: string[] = [];
    const stopped = await stopDetachedRun("/runs/x", 10, () => undefined, "linux", {
      graceful: async (runDir) => {
        called.push(runDir);
        return true;
      },
    });
    expect(called).toEqual(["/runs/x"]);
    expect(stopped).toBe(true);
  });

  test("win32: `stop` over the authenticated pipe, and no kill once it leaves", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stop-ok-"));
    const pipe = "\\\\.\\pipe\\tentacle-control-deadbeef";
    writeOwner(dir, relayRecord(4242, pipe));
    holdLock(dir);
    writeControlToken(dir, "ab".repeat(32));
    const dialled: (string | undefined)[] = [];
    const sent: ControlRequest[] = [];
    const killed: number[] = [];
    let alive = true;
    const stopped = await stopDetachedRun(dir, 5000, () => undefined, "win32", {
      dial: async (path, options) => {
        dialled.push(options?.token);
        void path;
        return {
          closed: Promise.resolve(),
          close: () => {},
          send: async (request) => {
            sent.push(request);
            alive = false;
            return { ok: true };
          },
        };
      },
      alive: () => alive,
      kill: (pid) => {
        killed.push(pid);
      },
      sleep: async () => {},
    });
    expect(stopped).toBe(true);
    expect(sent).toEqual([{ op: "stop" }]);
    expect(dialled).toEqual(["ab".repeat(32)]); // the token file's, never a bare dial
    expect(killed).toEqual([]);
  });

  test("win32: a relay that ignores `stop` is killed past the grace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stop-kill-"));
    writeOwner(dir, relayRecord(4242, "\\\\.\\pipe\\tentacle-control-cafe"));
    writeControlToken(dir, "ab".repeat(32));
    const holder = holdLock(dir);
    const killed: number[] = [];
    expect(
      await stopDetachedRun(dir, 5, () => undefined, "win32", {
        dial: async () => ({
          closed: Promise.resolve(),
          close: () => {},
          send: async () => ({ ok: true }),
        }),
        alive: () => true,
        kill: (pid) => {
          killed.push(pid);
        },
        sleep: async () => {},
      }),
    ).toBe(true);
    expect(killed).toEqual([holder]);
  });

  test("win32: nothing to stop is never signalled; no token never dials", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stop-none-"));
    let dialled = 0;
    const killed: number[] = [];
    const deps = {
      dial: async () => {
        dialled += 1;
        return null;
      },
      alive: () => true,
      kill: (pid: number) => {
        killed.push(pid);
      },
      sleep: async () => {},
    };
    writeOwner(dir, { ...relayRecord(4242, "\\\\.\\pipe\\x"), kind: "tui" as const });
    expect(await stopDetachedRun(dir, 5, () => undefined, "win32", deps)).toBe(false);
    expect(dialled).toBe(0); // nobody holds the lock: nothing to stop
    expect(killed).toEqual([]);
    // A relay record but no token file: the graceful ask is impossible, so
    // nothing is dialled unauthenticated — the grace and then the kill remain.
    writeOwner(dir, relayRecord(4242, "\\\\.\\pipe\\x"));
    const holder = holdLock(dir);
    expect(await stopDetachedRun(dir, 5, () => undefined, "win32", deps)).toBe(true);
    expect(dialled).toBe(0);
    expect(killed).toEqual([holder]);
  });
});
