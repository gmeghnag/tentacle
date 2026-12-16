import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CliDeps, main } from "../desktop-bench/cli.ts";

const HOME = mkdtempSync(join(tmpdir(), "bench-cli-"));
afterAll(() => rmSync(HOME, { recursive: true, force: true }));

function deps(over: Partial<CliDeps> = {}): { deps: CliDeps; opened: string[]; logs: string[] } {
  const opened: string[] = [];
  const logs: string[] = [];
  const d: CliDeps = {
    home: HOME,
    env: { TENTACLE_BENCH_HOST: "1" },
    exists: (p) => p === join(HOME, "tentacle-bench", ".bench-host"),
    exec: async () => ({ code: 0, out: "" }),
    now: () => 1,
    sleep: async () => {},
    log: (l) => logs.push(l),
    prices: {},
    openDriver: (model) => async () => {
      opened.push(model);
      throw new Error("no runtime in the gate");
    },
    startSendServer: async () => {
      throw new Error("no server");
    },
    write: () => {},
    ...over,
  };
  return { deps: d, opened, logs };
}
const ARGS = ["--models", "m", "--tasks", "textedit-note"];

describe("desktop:bench entry", () => {
  test("no marker → exit 2, and no runtime is opened", async () => {
    const t = deps({ exists: () => false });
    expect(await main(ARGS, t.deps)).toBe(2);
    expect(t.opened).toEqual([]);
  });
  test("marker but no env var → exit 2", async () => {
    const t = deps({ env: {} });
    expect(await main(ARGS, t.deps)).toBe(2);
    expect(t.opened).toEqual([]);
  });
  test("a vm-only task without --vm → exit 2", async () => {
    const t = deps();
    expect(await main(["--models", "m", "--tasks", "accent-red"], t.deps)).toBe(2);
    expect(t.opened).toEqual([]);
  });
  test("all present → proceeds to open the runtime (the spy sees it)", async () => {
    const t = deps();
    const rows: string[] = [];
    const code = await main(ARGS, { ...t.deps, write: (_p, text) => rows.push(text) });
    expect(t.opened).toEqual(["m"]);
    expect(code).toBe(0);
    expect(rows.some((r) => r.includes('"outcome":"error"'))).toBe(true);
  });
  test("an unknown task or empty selection → exit 2", async () => {
    expect(await main(["--models", "m", "--tasks", "nope"], deps().deps)).toBe(2);
    expect(await main([], deps().deps)).toBe(2);
  });
});
