/** The viewer's physics run with the real Rapier build (docs/feat/scene3d-physics.md OD6). */
import { beforeAll, describe, expect, test } from "bun:test";
import {
  PHYSICS_AUTOPAUSE_S,
  PHYSICS_DT,
  PhysicsRun,
  type PoseTarget,
  type Rapier,
  applyPose,
  loadRapier,
} from "../scene3d-viewer/physics.ts";
import { physicsWorldDesc, validateScene, visibleIds } from "../src/scene3d/index.ts";

let R: Rapier;
beforeAll(async () => {
  R = await loadRapier();
});

const run = (raw: unknown): PhysicsRun => {
  const r = validateScene(raw, { mode: "client" });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  const desc = physicsWorldDesc(r.spec, visibleIds(r.spec));
  if (desc === null) throw new Error("no physics");
  return new PhysicsRun(R, desc);
};
const steps = (p: PhysicsRun, n: number): void => {
  for (let i = 0; i < n; i++) p.advance(PHYSICS_DT);
};
const ballScene = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  title: "t",
  objects: [
    { type: "plane", size: [6, 6] },
    { id: "ball", type: "sphere", radius: 0.2, at: [0, 1, 0] },
  ],
  physics: { v: 1, bodies: [{ id: "ball", bounce: 0 }] },
  ...extra,
});

describe("PhysicsRun", () => {
  test("idle until started: advance does nothing", () => {
    const p = run(ballScene());
    expect(p.state).toBe("idle");
    expect(p.advance(1)).toBe(0);
    expect(p.poses()[0]?.position[1]).toBe(1);
  });

  test("a ball dropped on a floor rests at y ≈ radius", () => {
    const p = run(ballScene());
    expect(p.act("start")).toBe(true);
    steps(p, 300);
    const y = p.poses()[0]?.position[1] ?? Number.NaN;
    expect(Math.abs(y - 0.2)).toBeLessThan(0.01);
  });

  test("restart replays bit for bit (two restarts × 600 steps)", () => {
    const scene = {
      v: 1,
      title: "t",
      objects: [
        { type: "plane", size: [6, 6] },
        ...Array.from({ length: 12 }, (_, i) => ({
          id: `b${i}`,
          type: i % 2 ? "sphere" : "box",
          radius: 0.1,
          size: i % 2 ? undefined : [0.2, 0.2, 0.2],
          at: [(i % 4) * 0.25 - 0.4, 0.5 + i * 0.3, (i % 3) * 0.1],
        })).map((o) =>
          o.size === undefined
            ? { id: o.id, type: o.type, radius: o.radius, at: o.at }
            : { id: o.id, type: o.type, size: o.size, at: o.at },
        ),
      ],
      physics: {
        v: 1,
        bodies: Array.from({ length: 12 }, (_, i) => ({
          id: `b${i}`,
          bounce: 0.5,
          velocity: [0.3 * (i % 2), 0, 0],
        })),
      },
    };
    const p = run(scene);
    const once = (): string => {
      p.act("restart");
      p.act("start");
      steps(p, 600);
      return JSON.stringify(p.poses());
    };
    const a = once();
    const b = once();
    expect(b).toBe(a);
    expect(a).not.toBe(JSON.stringify(run(scene).poses())); // something moved
  });

  test("a 1 s frame gap → at most 4 steps, the excess dropped", () => {
    const p = run(ballScene());
    p.act("start");
    expect(p.advance(1)).toBe(4);
    expect(p.simTime).toBeCloseTo(4 * PHYSICS_DT, 10);
    expect(p.advance(PHYSICS_DT / 2)).toBe(0); // no backlog carried
  });

  test("auto-pause after 30 s of simulated time; start resumes", () => {
    const p = run(ballScene());
    p.act("start");
    let n = 0;
    while (p.state === "running" && n < 5000) {
      p.advance(PHYSICS_DT);
      n++;
    }
    expect(p.state).toBe("paused");
    expect(n).toBe(Math.round(PHYSICS_AUTOPAUSE_S / PHYSICS_DT));
    expect(p.act("start")).toBe(true);
    expect(p.advance(PHYSICS_DT)).toBe(1);
  });

  test("pause / restart transitions; restart rebuilds at t = 0", () => {
    const p = run(ballScene());
    p.act("start");
    steps(p, 30);
    expect(p.act("pause")).toBe(true);
    expect(p.advance(1)).toBe(0);
    p.act("restart");
    expect(p.state).toBe("idle");
    expect(p.simTime).toBe(0);
    expect(p.poses()[0]?.position).toEqual([0, 1, 0]);
  });

  test("a body that falls 50 m below the scene is no longer simulated", () => {
    const p = run({
      v: 1,
      title: "t",
      objects: [
        { type: "box", size: [1, 0.1, 1] },
        { id: "away", type: "sphere", radius: 0.1, at: [5, 0, 0] },
      ],
      physics: { v: 1, bodies: [{ id: "away" }] },
    });
    p.act("start");
    steps(p, 60 * 5);
    const pose = p.poses()[0];
    expect(pose?.gone).toBe(true);
    expect(pose?.position[1]).toBeGreaterThan(-60);
  });

  test("a fallen body is hidden, and ↻ restart draws it again (with its own visibility)", () => {
    const p = run({
      v: 1,
      title: "t",
      objects: [
        { type: "box", size: [1, 0.1, 1] },
        { id: "away", type: "sphere", radius: 0.1, at: [5, 0, 0] },
      ],
      physics: { v: 1, bodies: [{ id: "away" }] },
    });
    const at: number[] = [];
    const node: PoseTarget = {
      position: { set: (x, y, z) => at.splice(0, 3, x, y, z) },
      quaternion: { set: () => undefined },
      visible: true,
      userData: {},
    };
    const sync = (): void => {
      for (const pose of p.poses()) applyPose(node, pose);
    };
    p.act("start");
    steps(p, 60 * 5);
    sync();
    expect(node.visible).toBe(false);
    p.act("restart");
    sync();
    expect(at).toEqual([5, 0, 0]);
    expect(node.visible).toBe(true);
    // A node that was hidden for another reason (a cutaway wall) stays hidden.
    const hidden: PoseTarget = { ...node, visible: false, userData: {} };
    applyPose(hidden, { index: 1, position: [0, -99, 0], quaternion: [0, 0, 0, 1], gone: true });
    applyPose(hidden, { index: 1, position: [5, 0, 0], quaternion: [0, 0, 0, 1], gone: false });
    expect(hidden.visible).toBe(false);
  });

  test("200 bodies stay bounded (no NaN, nothing below the floor)", () => {
    const objects: Record<string, unknown>[] = [{ type: "plane", size: [20, 20] }];
    for (let i = 0; i < 200; i++) {
      objects.push({
        id: `c${i}`,
        type: "box",
        size: [0.2, 0.2, 0.2],
        at: [(i % 10) * 0.5 - 2.5, 0.2 + Math.floor(i / 10) * 0.3, (i % 7) * 0.1],
      });
    }
    const p = run({
      v: 1,
      title: "t",
      objects,
      physics: { v: 1, bodies: objects.slice(1).map((o) => ({ id: o.id })) },
    });
    p.act("start");
    const t0 = performance.now();
    steps(p, 120);
    const ms = performance.now() - t0;
    for (const pose of p.poses()) {
      expect(pose.position.every(Number.isFinite)).toBe(true);
      expect(pose.position[1]).toBeGreaterThan(0);
    }
    expect(ms).toBeLessThan(10_000);
  });

  test("a hinge respects its limits", () => {
    const p = run({
      v: 1,
      title: "t",
      objects: [{ id: "door", type: "box", size: [1, 2, 0.05], at: [0.5, 1.5, 0] }],
      physics: {
        v: 1,
        gravity: [0, 0, 0],
        bodies: [{ id: "door", spin: [0, 360, 0] }],
        joints: [
          { type: "hinge", a: "door", anchor: [0, 1.5, 0], axis: [0, 1, 0], limits: [-30, 30] },
        ],
      },
    });
    p.act("start");
    let max = 0;
    for (let i = 0; i < 120; i++) {
      p.advance(PHYSICS_DT);
      const q = p.poses()[0]?.quaternion ?? [0, 0, 0, 1];
      max = Math.max(max, Math.abs(2 * Math.asin(Math.min(1, Math.abs(q[1])))) * (180 / Math.PI));
    }
    expect(max).toBeGreaterThan(20);
    expect(max).toBeLessThan(33);
  });
});
