/**
 * docs/fix/mobile-hub-spinner-stall.md — the running-turn arc's loop belongs to the
 * arc view itself. This pins that STRUCTURE (the loop lives in `HubArc`,
 * mount-scoped). It is NOT a fix: the suspected cause (a loop started while the
 * arc was not mounted) did not reproduce on the simulator, and the reported stall
 * stays open pending an on-device repro. That the arc really turns is the
 * simulator flow 55's job (Bun cannot run React Native).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(join(import.meta.dir, "..", "src", "ui", "FloatingActivity.tsx"), "utf8");
const CODE = SRC.split("\n")
  .filter((line) => !/^\s*(\/?\*|\/\/)/.test(line))
  .join("\n");

const start = CODE.indexOf("function HubArc(");
// HubArc runs to the next top-level declaration.
const end = start < 0 ? -1 : CODE.indexOf("\nconst styles", start);
const ARC = start < 0 || end < 0 ? "" : CODE.slice(start, end);
const REST = ARC === "" ? CODE : CODE.slice(0, start) + CODE.slice(end);

describe("the hub arc owns its spin loop", () => {
  test("HubArc exists and holds the spin value and the loop", () => {
    expect(ARC).not.toBe("");
    expect(ARC).toContain("new Animated.Value(0)");
    expect(ARC).toContain("Animated.loop(");
    expect(ARC).toContain("loop.start()");
    expect(ARC).toContain("return () => loop.stop()");
    expect(ARC).toContain('testID="hub-arc"');
  });

  test("the loop starts on mount, not on the hub's turnRunning flip", () => {
    expect(ARC).toMatch(/\}, \[reduceMotion, spin\]\)/);
    expect(ARC).not.toContain("turnRunning");
  });

  test("no spin value or loop is left in the hub body", () => {
    expect(REST).not.toContain("Animated.loop(");
    expect(REST).not.toMatch(/\bspin\b/);
  });

  test("the hub mounts the arc only while a turn runs", () => {
    expect(REST).toMatch(
      /turnRunning \? <HubArc arc=\{arc\} palette=\{palette\} reduceMotion=\{reduceMotion\} \/> : null/,
    );
  });
});
