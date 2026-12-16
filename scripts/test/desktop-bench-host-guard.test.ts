import { describe, expect, test } from "bun:test";
import { hostGuard } from "../desktop-bench/host-guard.ts";
import { TASKS } from "../desktop-bench/tasks/index.ts";

const m1 = TASKS.filter((t) => t.needs === "m1");
const root = "/bench-root";
const marker = `${root}/.bench-host`;
const ok = {
  root,
  env: { TENTACLE_BENCH_HOST: "1" },
  exists: (p: string) => p === marker,
  tasks: m1,
  vm: false,
};

describe("hostGuard", () => {
  test("no marker → refused (the owner's own Mac)", () => {
    expect(hostGuard({ ...ok, exists: () => false }).ok).toBe(false);
  });
  test("marker without the env var → refused", () => {
    expect(hostGuard({ ...ok, env: {} }).ok).toBe(false);
  });
  test("a vm task without --vm → refused, naming it", () => {
    const r = hostGuard({ ...ok, tasks: TASKS });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("accent-red");
  });
  test("a vm task with --vm, and an M1 set on a marked host → proceeds", () => {
    expect(hostGuard({ ...ok, tasks: TASKS, vm: true }).ok).toBe(true);
    expect(hostGuard(ok).ok).toBe(true);
  });
});
