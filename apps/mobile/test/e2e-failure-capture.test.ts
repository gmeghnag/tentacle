/**
 * The evidence of a red e2e attempt (docs/fix/e2e-flaky-flows.md Step 0): a
 * fake runner pins what is captured, where, and that a capture that fails or
 * hangs is recorded, never thrown.
 */
import { describe, expect, test } from "bun:test";
import {
  APP_LOG_TAIL_LINES,
  CAPTURE_TIMEOUT_MS,
  type CaptureRun,
  FAILURE_FILES,
  captureFailure,
} from "../e2e/failure-capture.ts";

const UDID = "SIM-1";
const OUT = "/out/08-permission";

interface Fake {
  readonly calls: { argv: readonly string[]; stdoutPath: string; timeoutMs: number }[];
  readonly files: Map<string, string>;
  readonly run: CaptureRun;
}

function fake(
  result: (argv: readonly string[]) => { code: number | null; timedOut: boolean } | Error = () => ({
    code: 0,
    timedOut: false,
  }),
): Fake {
  const calls: Fake["calls"] = [];
  const files = new Map<string, string>();
  const run: CaptureRun = async (argv, opts) => {
    calls.push({ argv, stdoutPath: opts.stdoutPath, timeoutMs: opts.timeoutMs });
    const r = result(argv);
    if (r instanceof Error) {
      throw r;
    }
    return r;
  };
  return { calls, files, run };
}

const write = (files: Map<string, string>) => async (path: string, text: string) => {
  files.set(path, text);
};

describe("captureFailure", () => {
  test("a red attempt keeps the screen, the hierarchy and the app log in its dir", async () => {
    const f = fake();
    const errors = await captureFailure(UDID, OUT, {
      run: f.run,
      appLog: async () => "a\nb\nsession open\n",
      write: write(f.files),
    });
    expect(errors).toEqual([]);
    const screen = f.calls.find((c) => c.argv.includes("screenshot"));
    expect(screen?.argv).toEqual([
      "xcrun",
      "simctl",
      "io",
      UDID,
      "screenshot",
      `${OUT}/${FAILURE_FILES.screen}`,
    ]);
    const hierarchy = f.calls.find((c) => c.argv.includes("hierarchy"));
    expect(hierarchy?.argv).toEqual(["maestro", "--device", UDID, "hierarchy"]);
    expect(hierarchy?.stdoutPath).toBe(`${OUT}/${FAILURE_FILES.hierarchy}`);
    expect(f.files.get(`${OUT}/${FAILURE_FILES.appLog}`)).toBe("a\nb\nsession open\n");
    expect(f.files.has(`${OUT}/${FAILURE_FILES.error}`)).toBe(false);
    // Every child is bounded.
    expect(f.calls.every((c) => c.timeoutMs === CAPTURE_TIMEOUT_MS)).toBe(true);
  });

  test("the app log is kept as its tail", async () => {
    const f = fake();
    const lines = Array.from({ length: APP_LOG_TAIL_LINES + 50 }, (_, i) => `line ${i}`);
    await captureFailure(UDID, OUT, {
      run: f.run,
      appLog: async () => lines.join("\n"),
      write: write(f.files),
    });
    const kept = f.files.get(`${OUT}/${FAILURE_FILES.appLog}`)?.split("\n") ?? [];
    expect(kept.length).toBe(APP_LOG_TAIL_LINES);
    expect(kept[kept.length - 1]).toBe(`line ${APP_LOG_TAIL_LINES + 49}`);
  });

  test("a capture that throws, hangs or exits non-zero is recorded, never thrown", async () => {
    const f = fake((argv) =>
      argv.includes("screenshot")
        ? new Error("spawn xcrun ENOENT")
        : { code: null, timedOut: true },
    );
    const errors = await captureFailure(UDID, OUT, {
      run: f.run,
      appLog: async () => {
        throw new Error("no container");
      },
      write: write(f.files),
    });
    expect(errors).toEqual([
      "screen: spawn xcrun ENOENT",
      `hierarchy: killed after ${CAPTURE_TIMEOUT_MS / 1000} s`,
      "app log: no container",
    ]);
    expect(f.files.get(`${OUT}/${FAILURE_FILES.error}`)).toBe(`${errors.join("\n")}\n`);
    expect(f.files.has(`${OUT}/${FAILURE_FILES.appLog}`)).toBe(false);
  });

  test("a non-zero exit and an empty app log are recorded", async () => {
    const f = fake(() => ({ code: 1, timedOut: false }));
    const errors = await captureFailure(UDID, OUT, {
      run: f.run,
      appLog: async () => "",
      write: write(f.files),
    });
    expect(errors).toEqual(["screen: exit 1", "hierarchy: exit 1", "app log: empty or unreadable"]);
  });

  test("a failing error-file write still never throws", async () => {
    const f = fake(() => ({ code: 1, timedOut: false }));
    const errors = await captureFailure(UDID, OUT, {
      run: f.run,
      appLog: async () => "",
      write: async () => {
        throw new Error("EROFS");
      },
    });
    expect(errors.length).toBe(3);
  });
});

describe("the harness wiring (run.ts)", () => {
  // The attempt loop is not unit-drivable (it needs a simulator), so its one
  // call site is pinned by its text: only a red attempt captures.
  test("captureFailure runs only for an attempt that did not pass", async () => {
    const src = await Bun.file(new URL("../e2e/run.ts", import.meta.url)).text();
    const calls = src.split("await captureFailure(").length - 1;
    expect(calls).toBe(1);
    expect(src).toMatch(/if \(outcome !== "pass"\) \{\s*await captureFailure\(device, outDir,/);
  });
});
