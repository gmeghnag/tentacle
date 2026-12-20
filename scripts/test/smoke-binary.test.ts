import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MARKER_PREFIX, MARKER_SUFFIX } from "../../packages/cli/src/version.ts";
import {
  type HostileRun,
  PERSON_REQUEST,
  type RunResult,
  type SmokeResults,
  checkHostile,
  checkSmoke,
  nativeTarget,
} from "../smoke-binary.ts";
import { posixOnly } from "./support/posix-only.ts";

// The release smoke asserts what the binary PRINTS, not only its exit code
// (docs/fix/windows-binary-runs.md): the v0.11.0 Windows exe exited 0 with no
// byte on any stream, and an exit-code-only smoke shipped it.

const EXPECTED = "0.11.0";
const ok = (stdout: string): RunResult => ({ exitCode: 0, stdout });
const results = (
  version: RunResult,
  help: RunResult = ok("usage: tentacle …\n"),
): SmokeResults => ({
  version,
  help,
});

describe("checkSmoke", () => {
  // Mutation: look only at the exit code → this case goes green-on-broken → red.
  test("empty stdout with exit 0 is an error (the v0.11.0 Windows case)", () => {
    expect(checkSmoke(results(ok("")), EXPECTED)).toBe(
      '--version printed "" (exit 0), expected "tentacle 0.11.0"',
    );
  });

  test("a wrong version is an error", () => {
    expect(checkSmoke(results(ok("tentacle 0.10.0\n")), EXPECTED)).toBe(
      '--version printed "tentacle 0.10.0\\n" (exit 0), expected "tentacle 0.11.0"',
    );
  });

  test("a dev build expects its +<id>", () => {
    expect(checkSmoke(results(ok("tentacle 0.11.0\n")), "0.11.0+abc123")).toBeDefined();
    expect(checkSmoke(results(ok("tentacle 0.11.0+abc123\n")), "0.11.0+abc123")).toBeUndefined();
  });

  test("a Windows \\r\\n line ending is accepted", () => {
    expect(checkSmoke(results(ok("tentacle 0.11.0\r\n")), EXPECTED)).toBeUndefined();
  });

  test("a non-zero exit is an error, even with the right output", () => {
    expect(
      checkSmoke(results({ exitCode: 1, stdout: "tentacle 0.11.0\n" }), EXPECTED),
    ).toBeDefined();
    expect(
      checkSmoke(results(ok("tentacle 0.11.0\n"), { exitCode: 2, stdout: "usage\n" }), EXPECTED),
    ).toBeDefined();
  });

  test("an empty --help is an error", () => {
    expect(checkSmoke(results(ok("tentacle 0.11.0\n"), ok("")), EXPECTED)).toBe(
      '--help printed "" (exit 0), expected a non-empty help text',
    );
  });

  test("a timeout is an error", () => {
    expect(
      checkSmoke(
        results(ok("tentacle 0.11.0\n"), { exitCode: null, stdout: "", timedOut: true }),
        EXPECTED,
      ),
    ).toBe("--help did not exit within 10 s");
  });

  test("an exact match is ok", () => {
    expect(checkSmoke(results(ok("tentacle 0.11.0\n")), EXPECTED)).toBeUndefined();
  });
});

// `bun run compile` smokes only what the host can execute.
describe("nativeTarget", () => {
  test("no TARGET is a native build", () => {
    expect(nativeTarget(undefined, "linux", "arm64")).toBe(true);
    expect(nativeTarget("", "darwin", "arm64")).toBe(true);
  });

  test("the host's own os-arch runs (win32 is bun's `windows`)", () => {
    expect(nativeTarget("bun-windows-x64", "win32", "x64")).toBe(true);
    expect(nativeTarget("bun-darwin-arm64", "darwin", "arm64")).toBe(true);
    expect(nativeTarget("bun-linux-x64", "linux", "x64")).toBe(true);
  });

  test("a cross-build or a variant is not run", () => {
    expect(nativeTarget("bun-windows-arm64", "win32", "x64")).toBe(false);
    expect(nativeTarget("bun-linux-arm64", "linux", "x64")).toBe(false);
    expect(nativeTarget("bun-windows-x64", "darwin", "arm64")).toBe(false);
    expect(nativeTarget("bun-linux-x64-musl", "linux", "x64")).toBe(false);
  });
});

// What a hostile folder got out of a start (docs/fix/compiled-autoload.md). The
// real binary is started by `packages/cli/test/standalone-compile.test.ts`.
describe("checkHostile", () => {
  const clean: HostileRun = {
    name: "one-shot",
    ran: "",
    requests: [PERSON_REQUEST],
    hookEnv: "",
  };

  test("the person's configuration and nothing of the folder's is ok", () => {
    expect(checkHostile([{ name: "--version", ran: "", requests: [] }, clean])).toBeUndefined();
  });

  test("code of the folder that ran, a foreign request, a leaked variable: each is an error", () => {
    expect(checkHostile([clean, { ...clean, name: "TUI worker", ran: "bunfig preload\n" }])).toBe(
      "in a hostile folder, TUI worker ran the folder's own code: bunfig preload",
    );
    expect(checkHostile([{ ...clean, requests: [PERSON_REQUEST, "/folder/v1 m"] }])).toBe(
      "in a hostile folder, one-shot took its configuration from the folder: /folder/v1 m",
    );
    expect(checkHostile([{ ...clean, hookEnv: "dotenv" }])).toBe(
      "in a hostile folder, one-shot had the folder's .env in its environment: dotenv",
    );
  });

  test("a start that did not work proves nothing, so it is an error too", () => {
    expect(checkHostile([{ ...clean, requests: [], broken: "it made no model request" }])).toBe(
      "in a hostile folder, one-shot: it made no model request",
    );
  });
});

describe("the script, as build.yml's Smoke step calls it", () => {
  // It passes `./dist/tentacle-…`, and the hostile starts run in ANOTHER folder:
  // v0.15.2's release stopped there with ENOENT on every host. The stand-in answers
  // --version and --help only, so the first complaint must be the one-shot's.
  posixOnly("bin")(
    "a path relative to the caller's folder works in the hostile folder too",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "tentacle-smoke-"));
      try {
        await writeFile(
          join(dir, "tentacle"),
          `#!/bin/sh\n# ${MARKER_PREFIX}${EXPECTED}${MARKER_SUFFIX}\necho "tentacle ${EXPECTED}"\n`,
          { mode: 0o755 },
        );
        const script = join(import.meta.dir, "..", "smoke-binary.ts");
        const child = Bun.spawn([process.execPath, script, "./tentacle"], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(await new Response(child.stderr).text()).toContain(
          "in a hostile folder, one-shot: it made no model request",
        );
        expect(await child.exited).toBe(1);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
