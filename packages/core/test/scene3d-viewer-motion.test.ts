/** The viewer's motion run + the shared motion controls (docs/eval/scene3d-motion.md). */
import { describe, expect, test } from "bun:test";
import { MOTION_AUTOPAUSE_S, MotionRun, motionRestPoses } from "../scene3d-viewer/motion.ts";
import {
  MOTION_EXAMPLE,
  type SceneSpec,
  motionCaption,
  motionControls,
  motionFirstSpeed,
  motionNextSpeed,
  motionPoses,
  motionSpeedScale,
  validateScene,
  visibleIds,
} from "../src/scene3d/index.ts";

const spec = (raw: unknown): SceneSpec => {
  const r = validateScene(raw, { mode: "client" });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const example = spec(MOTION_EXAMPLE); // crank 600 rpm → k = 1/5
const fast = spec({
  ...MOTION_EXAMPLE,
  motion: {
    v: 1,
    parts: [{ id: "crank", spin: { pivot: [0, 0, 0], axis: [0, 0, 1], rpm: 3000 } }],
  },
});

describe("MotionRun", () => {
  test("idle until started; restart → the t = 0 poses, bitwise", () => {
    const run = new MotionRun(example, visibleIds(example));
    const at0 = run.poses();
    run.advance(1);
    expect(run.poses()).toEqual(at0); // idle never moves (never auto-start)
    run.act("start");
    run.advance(0.3);
    expect(run.poses()).not.toEqual(at0);
    run.act("restart");
    expect(run.state).toBe("idle");
    expect(run.t).toBe(0);
    expect(run.poses()).toEqual(at0);
  });

  test("a 1 s frame gap advances the mechanism by k·1 s (per speed)", () => {
    const run = new MotionRun(fast, visibleIds(fast));
    expect(run.k).toBe(1 / 25);
    run.act("start");
    run.advance(1);
    expect(run.t).toBeCloseTo(1 / 25, 12);
    run.speed = "slow";
    run.advance(1);
    expect(run.t).toBeCloseTo(1 / 25 + 1 / 100, 12);
    run.speed = "fast";
    run.advance(1);
    expect(run.t).toBeCloseTo(1 / 25 + 1 / 100 + 4 / 25, 12);
  });

  test("auto-pause after 60 s of wall time since the last start", () => {
    // Mutation: MOTION_AUTOPAUSE_S = Infinity → still running.
    const run = new MotionRun(example, visibleIds(example));
    run.act("start");
    for (let i = 0; i < 59; i++) run.advance(1);
    expect(run.state).toBe("running");
    run.advance(1);
    expect(MOTION_AUTOPAUSE_S).toBe(60);
    expect(run.state).toBe("paused");
    run.act("start"); // a new start re-arms the 60 s
    run.advance(30);
    expect(run.state).toBe("running");
  });

  test("the poster pose is the t = 0 pose (pistons and rods on the crank)", () => {
    expect(motionRestPoses(example)).toEqual(new MotionRun(example, visibleIds(example)).poses());
    expect(
      motionRestPoses(example)
        .map((p) => p.index)
        .sort(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("a part the view does not draw stays at t = 0", () => {
    const visible = visibleIds(example);
    visible.delete("crank");
    const run = new MotionRun(example, visible);
    run.act("start");
    run.advance(0.4);
    const crankIdx = 1;
    const p1 = 2;
    const at0 = motionPoses(example, 0);
    const pick = (i: number): unknown => run.poses().find((p) => p.index === i)?.position ?? null;
    const rest = (i: number): unknown => at0.find((p) => p.index === i)?.position ?? null;
    expect(rest(crankIdx)).not.toBeNull();
    expect(pick(crankIdx)).toEqual(rest(crankIdx));
    expect(pick(p1)).toEqual(rest(p1));
  });
});

describe("motionControls (phone, web, standalone)", () => {
  test("speed scales: ¼k, k, 4k capped at real time", () => {
    expect(motionSpeedScale(1 / 25, "slow")).toBe(1 / 100);
    expect(motionSpeedScale(1 / 25, "normal")).toBe(1 / 25);
    expect(motionSpeedScale(1 / 25, "fast")).toBe(4 / 25);
    expect(motionSpeedScale(1, "fast")).toBe(1);
    expect(motionSpeedScale(1 / 2, "fast")).toBe(1);
  });

  test("Reduce Motion starts at «Lento»; the TUI button cycles", () => {
    expect(motionFirstSpeed(true)).toBe("slow");
    expect(motionFirstSpeed(false)).toBe("normal");
    expect(motionNextSpeed("slow")).toBe("normal");
    expect(motionNextSpeed("normal")).toBe("fast");
    expect(motionNextSpeed("fast")).toBe("slow");
  });

  test("buttons per state + chips with one lit + the caption (it/en)", () => {
    const it = motionControls(fast, "idle", "normal", "it");
    expect(it.buttons.map((b) => b.action)).toEqual(["start"]);
    expect(it.speeds.map((c) => `${c.lit ? "✓" : ""}${c.label}`)).toEqual([
      "Lento",
      "✓Normale",
      "Veloce",
    ]);
    expect(it.caption).toBe("al rallentatore 1/25 · 3000 giri/min reali");
    const en = motionControls(fast, "running", "slow", "en");
    expect(en.buttons.map((b) => b.action)).toEqual(["pause", "restart"]);
    expect(en.speeds.find((c) => c.lit)?.label).toBe("Slow");
    expect(en.caption).toBe("slowed 1/100 · 3000 rpm real");
  });

  test("real time → no caption; no reply yet or a dropped block → no chips", () => {
    const fan = spec({
      ...MOTION_EXAMPLE,
      motion: {
        v: 1,
        parts: [{ id: "crank", spin: { pivot: [0, 0, 0], axis: [0, 0, 1], rpm: 60 } }],
      },
    });
    expect(motionControls(fan, "idle", "normal", "it").caption).toBeNull();
    expect(motionControls(fan, "idle", "slow", "it").caption).toBe(
      "al rallentatore 1/4 · 60 giri/min reali",
    );
    expect(motionControls(fan, null, "normal", "it").speeds).toEqual([]);
    const dropped = motionControls(fan, "idle", "normal", "it", "newer");
    expect(dropped).toEqual({ buttons: [], notice: "newer", speeds: [], caption: null });
    expect(motionCaption(1 / 4, 0, "en")).toBe("slowed 1/4");
  });
});
