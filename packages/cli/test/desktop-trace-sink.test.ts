import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopTracePath, desktopTraceSinkOf } from "../src/desktop-trace-sink.ts";

const dir = () => mkdtempSync(join(tmpdir(), "dtrace-"));

describe("desktopTraceSinkOf", () => {
  test("off unless TENTACLE_DESKTOP_TRACE=1: no sink, no file", () => {
    const d = dir();
    expect(desktopTraceSinkOf({}, d)).toBeUndefined();
    expect(desktopTraceSinkOf({ TENTACLE_DESKTOP_TRACE: "0" }, d)).toBeUndefined();
    expect(existsSync(desktopTracePath(d))).toBe(false);
  });

  test("on: one JSON line per span, only t/phase/ms/bytes/ok", () => {
    const d = dir();
    const sink = desktopTraceSinkOf({ TENTACLE_DESKTOP_TRACE: "1" }, d, () => 42);
    expect(sink).toBeDefined();
    sink?.({ phase: "helper:shot", ms: 12, bytes: 99, ok: true, note: "Secret Window Title" });
    sink?.({ phase: "model:ttft", ms: 3, ok: false });
    const lines = readFileSync(desktopTracePath(d), "utf8").trim().split("\n");
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { t: 42, phase: "helper:shot", ms: 12, bytes: 99, ok: true },
      { t: 42, phase: "model:ttft", ms: 3, ok: false },
    ]);
    expect(lines.join("")).not.toContain("Secret");
  });
});
