/**
 * docs/fix/guard-unavailable-notice.md (review finding 2): the notifier wiring the
 * PERSON runs, pinned where it is built — `main`'s local TUI path. The journey tests
 * build their own wiring; these drive the REAL `main` and read what it hands to its
 * `startWorkerRuntime` and `startTui` seams.
 *
 * Mutations (each red, then reverted — see Execution):
 *  - `laptopGuard(config, undefined, guardReport)` → `laptopGuard(config)` in the TUI
 *    block: the first test finds no notice after a 404.
 *  - `{ voice: say, guardReport }` → `{ voice: say }` at the worker start: the first
 *    test finds no `guardReport` handed to the worker runtime.
 *  - the pod block's `podReport.current = …` or its `boxedReport(podReport)` removed,
 *    or the hop's `guardReport,` removed: the grep-guard below is red.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUARD_CHOICES, type Notice } from "@tentacle/core";
import type { GuardReport } from "../src/guard-failure.ts";
import { main } from "../src/index.ts";

const unsubscribe = (): void => {};
const stubRuntime = {
  createSession: () => ({ sessionId: null }),
  jobs: { onStart: () => unsubscribe, onExit: () => unsubscribe, onUpdate: () => unsubscribe },
  link: { onLinkStatus: unsubscribe },
  mcpStatus: async () => [],
  dispose: async () => {},
  release: async () => {},
  attachTo: async () => false,
  unflushedExits: () => 0,
  announce: () => {},
};

const savedEnv: Record<string, string | undefined> = {};
let dir = "";
let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(async () => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  server?.stop(true);
  server = undefined;
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

const Q = { question: "q?", context: {}, choices: [...GUARD_CHOICES] };

describe("the local TUI's guard reports through ONE notifier (review finding 2)", () => {
  test("a failing check, and the worker's report, reach the TUI's notices — once per failure", async () => {
    dir = await mkdtemp(join(tmpdir(), "tentacle-guard-wiring-"));
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("model not found", { status: 404 }),
    });
    const cfg = join(dir, "cfg");
    const home = join(dir, "home");
    await mkdir(cfg, { recursive: true });
    await mkdir(home, { recursive: true });
    await writeFile(
      join(cfg, "config.jsonc"),
      JSON.stringify({ decision: { url: `http://127.0.0.1:${server.port}/decide` } }),
    );
    for (const key of ["TENTACLE_CONFIG_DIR", "HOME"]) savedEnv[key] = process.env[key];
    process.env.TENTACLE_CONFIG_DIR = cfg;
    process.env.HOME = home;
    let workerReport: GuardReport | undefined;
    let options: Record<string, unknown> | undefined;
    const err: string[] = [];
    const code = await main(["bun", "cli"], {
      out: () => {},
      err: (t) => err.push(t),
      terminal: { stdin: true, stdout: true },
      startWorkerRuntime: (async (
        _config: unknown,
        _deps: unknown,
        _log: unknown,
        opts?: { guardReport?: GuardReport },
      ) => {
        workerReport = opts?.guardReport;
        return stubRuntime as never;
      }) as never,
      startTui: (async (_agent: unknown, o: Record<string, unknown>) => {
        const feed = o.notices as { onNotice(l: (n: Notice) => void): () => void };
        const seen: Notice[] = [];
        feed.onNotice((n) => seen.push(n));
        const guard = (o.guard as () => { check(q: typeof Q): Promise<unknown> } | undefined)();
        // The person's own guard: a 404 → ONE notice through the TUI's notices, however
        // many checks fail (before the worker's report says anything).
        await guard?.check(Q);
        await guard?.check(Q);
        const afterChecks = seen.length;
        // The worker's report is the SAME notifier: the same failure adds nothing,
        // another one speaks.
        workerReport?.failed({ cause: "unavailable", status: 404 });
        const afterSame = seen.length;
        workerReport?.failed({ cause: "timeout" });
        options = { seen, counts: [afterChecks, afterSame, seen.length] };
      }) as never,
    });
    if (code !== 0) throw new Error(`main exited ${code}: ${err.join("")}`);
    expect(workerReport).toBeDefined();
    const seen = (options?.seen ?? []) as Notice[];
    expect(seen.length).toBe(2);
    expect(seen[0]?.text).toContain("Guardrail unavailable");
    expect(seen[0]?.text).toContain("404");
    expect(seen[0]?.text).not.toContain("model not found");
    expect(seen[1]?.text).toContain("did not answer");
    // Two failing checks: one notice. The worker's SAME failure: none more. Its timeout: one.
    expect(options?.counts).toEqual([1, 1, 2]);
  });
});

describe("the pod runtime and the hopped worker report too (grep-guard, where they are built)", () => {
  test("`main.ts` builds the pod's guard with a boxed report, sets it with the hub, and gives the hop the notifier", async () => {
    const main = await Bun.file(`${import.meta.dir}/../src/main.ts`).text();
    expect(main).toMatch(/laptopGuard\(config, undefined, boxedReport\(podReport\)\)/);
    // Set inside `runEngineTui`, from the session's own notices, before Ink mounts.
    const run = main.slice(main.indexOf("const runEngineTui = async ("));
    expect(run.slice(0, run.indexOf("await runSessionTui(sessions"))).toMatch(
      /podReport\.current = createFailureNotifier\(\s*\(notice\) => sessions\.notices\.notify\(notice\),\s*failureWordsOf\(config\),\s*\)/,
    );
    // The hopped worker and the hop's builder share the TUI's one notifier.
    expect(main).toMatch(
      /const hopDeps: Omit<HopTargetDeps, "shared"> = \{\s*config,\s*guardReport,/,
    );
  });
});
