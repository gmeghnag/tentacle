import { describe, expect, test } from "bun:test";
import {
  STILL_ACTIVE,
  type WinProcApi,
  fileTimeToEpochMs,
  winProc,
  winProcStat,
} from "../src/win-proc.ts";

/** 2026-12-06T10:00:00Z as a FILETIME: (epoch ms + 11644473600000) × 10 000. */
const EPOCH_MS = Date.UTC(2026, 11, 6, 10, 0, 0);
const FILETIME = (BigInt(EPOCH_MS) + 11_644_473_600_000n) * 10_000n;

function fake(over: Partial<WinProcApi> = {}): WinProcApi & { closed: unknown[] } {
  const closed: unknown[] = [];
  return {
    closed,
    open: () => "h",
    exitCode: () => STILL_ACTIVE,
    creationFileTime: () => FILETIME,
    close: (h) => {
      closed.push(h);
    },
    ...over,
  };
}

describe("fileTimeToEpochMs", () => {
  test("decodes a FILETIME to epoch ms; the Unix epoch is 0", () => {
    expect(fileTimeToEpochMs(FILETIME)).toBe(EPOCH_MS);
    expect(fileTimeToEpochMs(116_444_736_000_000_000n)).toBe(0);
  });
});

describe("winProcStat", () => {
  test("a live pid is alive with a stable start; the handle is closed", () => {
    const api = fake();
    const first = winProcStat(10, api, () => false);
    expect(first).toEqual({ state: "R", start: String(EPOCH_MS) });
    expect(winProcStat(10, api, () => false)).toEqual(first as never);
    expect(api.closed).toEqual(["h", "h"]);
  });

  test("a reused pid reads a DIFFERENT start (the stranger proof)", () => {
    const a = winProcStat(10, fake(), () => false);
    const b = winProcStat(
      10,
      fake({ creationFileTime: () => FILETIME + 50_000_000n }),
      () => false,
    );
    expect(a?.start).toBeDefined();
    expect(b?.start).toBeDefined();
    expect(a?.start).not.toBe(b?.start);
  });

  test("an exited process whose handle is still held is gone", () => {
    const api = fake({ exitCode: () => 0 });
    expect(winProcStat(10, api, () => true)).toBeUndefined();
    expect(api.closed).toEqual(["h"]);
  });

  test("no such pid is gone; access denied EXISTS (alive, start unknown), never gone", () => {
    const none = fake({ open: () => undefined });
    expect(winProcStat(10, none, () => false)).toBeUndefined();
    expect(winProcStat(10, none, () => true)).toEqual({ state: "R", start: undefined });
  });

  test("a failed GetExitCodeProcess / GetProcessTimes keeps it alive with an unknown start", () => {
    const api = fake({ exitCode: () => undefined, creationFileTime: () => undefined });
    expect(winProcStat(10, api, () => true)).toEqual({ state: "R", start: undefined });
    expect(api.closed).toEqual(["h"]);
  });
});

describe("winProc (real)", () => {
  test("this process is alive and a gone pid is not; win32 reads a stable start, elsewhere it is unknown", () => {
    const first = winProc(process.pid);
    expect(first?.state).toBe("R");
    expect(winProc(2 ** 22 + 12_345)).toBeUndefined();
    // Off win32 there is no binding: kill(pid, 0) liveness, start unknown.
    expect(first?.start === undefined ? "unknown" : "known").toBe(
      process.platform === "win32" ? "known" : "unknown",
    );
    expect(winProc(process.pid)).toEqual(first as never);
  });
});
