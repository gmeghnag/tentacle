/**
 * docs/fix/test-real-home: every route a test's code can take to "the home"
 * must answer the guard's per-file scratch (`process.env.HOME`), never the
 * developer's real one. The guard (`scripts/test-home-guard.ts`, applied by
 * `scripts/test-preload.ts`) patches `node:os` in-process and gives a
 * default-env child the guarded env; these tests assert the PROPERTY at the
 * boundary product code sees — the API calls, not the mechanism.
 *
 * Files: `bun test ./scripts/test/test-home-guard.test.ts`
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import * as osNs from "node:os";
import osDefault from "node:os";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { manifestPath } from "../../packages/cli/src/browser-install.ts";
import type { SpawnHost, SpawnOptions, WorkerOptions } from "../test-home-guard.ts";
import { WORKER_SCRATCH_ENV, applyHomeGuard, applyRealmGuard } from "../test-home-guard.ts";
import { posixOnly } from "./support/posix-only.ts";

const scratch = (): string => process.env.HOME ?? "";

// The rows whose child is `sh` are the shared helper's marked tests
// (`posixOnly("bin")`), never a platform `if` of this file's own —
// `scripts/test/posix-only.test.ts` refuses those (D7).

describe("in-process: every import route answers the scratch", () => {
  test("homedir() via named, namespace, default, require and dynamic import", async () => {
    const require = createRequire(import.meta.url);
    const routes = {
      named: homedir(),
      namespace: osNs.homedir(),
      default: osDefault.homedir(),
      require: (require("node:os") as typeof osNs).homedir(),
      dynamic: (await import("node:os")).homedir(),
    };
    expect(routes).toEqual({
      named: scratch(),
      namespace: scratch(),
      default: scratch(),
      require: scratch(),
      dynamic: scratch(),
    });
  });

  test("userInfo().homedir is the scratch too (the path; identity stays real)", () => {
    expect(userInfo().homedir).toBe(scratch());
    expect(osNs.userInfo().homedir).toBe(scratch());
  });
});

describe("children: a default-env spawn gets the guarded env", () => {
  posixOnly("bin")("Bun.spawnSync / Bun.spawn / sh ~ answer the scratch", async () => {
    const sync = Bun.spawnSync(["sh", "-c", "printf %s ~"]);
    expect(sync.stdout.toString()).toBe(scratch());
    const spawned = Bun.spawn(["sh", "-c", "printf %s $HOME"], { stdout: "pipe" });
    expect(await new Response(spawned.stdout).text()).toBe(scratch());
    expect((await spawned.exited).toString()).toBe("0");
  });

  // The child's home env (HOME/USERPROFILE) is the OS's mapping, not ours.
  posixOnly("os")("a child bun answers the scratch from both APIs", () => {
    const code =
      "const o=require('node:os');process.stdout.write(o.homedir()+'|'+o.userInfo().homedir)";
    const child = Bun.spawnSync([process.execPath, "-e", code]);
    expect(child.stdout.toString()).toBe(`${scratch()}|${scratch()}`);
  });

  posixOnly("bin")("object-form Bun.spawn / Bun.spawnSync get the guarded env", async () => {
    const sync = Bun.spawnSync({ cmd: ["sh", "-c", "printf %s ~"] });
    expect(sync.stdout.toString()).toBe(scratch());
    const spawned = Bun.spawn({ cmd: ["sh", "-c", "printf %s $HOME"], stdout: "pipe" });
    expect(await new Response(spawned.stdout).text()).toBe(scratch());
    expect((await spawned.exited).toString()).toBe("0");
  });

  posixOnly("bin")("node:child_process spawnSync answers the scratch", () => {
    const child = spawnSync("sh", ["-c", "printf %s $HOME"]);
    expect(child.stdout.toString()).toBe(scratch());
  });
});

// A Worker is a FRESH realm: its default env comes from the OS and the
// parent's `node:os` mock does not reach it (measured: every route below
// answered the developer's home), so the guard must give it the guarded env
// and preload its patch — and a worker it starts must be guarded too.
describe("workers: a fresh realm gets the guard too", () => {
  const fixture = new URL("./fixtures/home-guard/worker.fixture.ts", import.meta.url).href;

  const startWorker = (options?: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const worker = new Worker(fixture, options as never);
      worker.onmessage = (event: MessageEvent) => {
        resolve(event.data as Record<string, unknown>);
        worker.terminate();
      };
      worker.onerror = (event: ErrorEvent) => {
        resolve({ error: String(event.message) });
        worker.terminate();
      };
    });

  const expectSnapshot = (seen: Record<string, unknown>): void => {
    expect(seen.env).toBe(scratch());
    expect(seen.homedir).toBe(scratch());
    expect(seen.userInfo).toBe(scratch());
    expect(seen.cjs).toBe(scratch());
  };

  test("default-env Worker: every route, and a nested Worker too", async () => {
    const seen = await startWorker();
    expectSnapshot(seen);
    expectSnapshot(seen.nested as Record<string, unknown>);
  }, 30_000);

  // The two child routes need `sh` (POSIX by design), so they are their own
  // marked test: the rest of each snapshot still asserts on every platform.
  posixOnly("bin")(
    "a Worker's child processes answer the scratch, a nested Worker's too",
    async () => {
      const seen = await startWorker();
      expect(seen.sh).toBe(scratch());
      expect(seen.bunSpawn).toBe(scratch());
      const nested = seen.nested as Record<string, unknown>;
      expect(nested.sh).toBe(scratch());
      expect(nested.bunSpawn).toBe(scratch());
    },
    30_000,
  );

  test('`type: "module"` Worker: same routes', async () => {
    expectSnapshot(await startWorker({ type: "module" }));
  }, 30_000);

  // The scratch marker, not a test's later `HOME` mutation, is what the worker's
  // path APIs answer (the in-process guard is pinned the same way).
  test("a Worker keeps the file's scratch when a test mutates HOME", async () => {
    const scratchHome = scratch();
    const saved = process.env.HOME;
    process.env.HOME = "/mutated-by-a-test";
    try {
      const seen = await startWorker();
      expect(seen.homedir).toBe(scratchHome);
      expect(seen.userInfo).toBe(scratchHome);
      expect(seen.cjs).toBe(scratchHome);
    } finally {
      process.env.HOME = saved;
    }
  }, 30_000);
});

describe("children: an explicit env is honoured, never replaced", () => {
  posixOnly("bin")("env carries the caller's values", () => {
    const child = Bun.spawnSync(["sh", "-c", 'printf %s "$HOME|$GUARD_PROBE"'], {
      env: { HOME: "/explicit-home", GUARD_PROBE: "yes" },
    });
    expect(child.stdout.toString()).toBe("/explicit-home|yes");
  });

  posixOnly("bin")("object-form env carries the caller's values", () => {
    const child = Bun.spawnSync({
      cmd: ["sh", "-c", 'printf %s "$HOME|$GUARD_PROBE"'],
      env: { HOME: "/explicit-home", GUARD_PROBE: "yes" },
    });
    expect(child.stdout.toString()).toBe("/explicit-home|yes");
  });

  posixOnly("bin")("env: {} stays empty", () => {
    const child = Bun.spawnSync(["sh", "-c", 'printf %s "[$HOME]"'], { env: {} });
    expect(child.stdout.toString()).toBe("[]");
  });
});

// The incident: production code asked `os.homedir()` and wrote a REAL browser
// host manifest. Path-only — nothing here runs `installBrowser`.
describe("the incident's path is inside the scratch", () => {
  test("manifestPath(homedir()) starts with the scratch", () => {
    const path = manifestPath(homedir());
    expect(path.startsWith(`${scratch()}/`)).toBe(true);
    expect(path).toContain("NativeMessagingHosts");
  });

  // The path-only check above passes on the host's `darwin` branch; the
  // per-browser Linux/Windows targets are the same `home` argument.
  test("scratch path is absolute and exists", () => {
    expect(scratch().startsWith("/")).toBe(true);
    expect(() => mkdirSync(join(scratch(), "probe"), { recursive: true })).not.toThrow();
    rmSync(join(scratch(), "probe"), { recursive: true, force: true });
  });
});

// A later use of `userInfo(` in product code is the hole the mock cannot close
// (a child's own getpwuid) — today there is none (docs/fix/test-real-home).
describe("no product source reads userInfo", () => {
  test("no `userInfo(` under packages/*/src and apps/*/src", async () => {
    const pattern = /\buserInfo\s*\(/;
    const comment = /^\s*(\/\/|\/\*|\*)/;
    const offenders: string[] = [];
    for (const root of ["packages", "apps"]) {
      for await (const pkg of new Bun.Glob(`${root}/*/src`).scan({ onlyFiles: false })) {
        const glob = new Bun.Glob(`${pkg}/**/*.{ts,tsx}`);
        for await (const file of glob.scan()) {
          for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
            if (pattern.test(line) && !comment.test(line)) offenders.push(`${file}:${index + 1}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  // The preload's `node:os` mock is the LAST writer wins: a file that mocks it
  // itself takes over its own process. Today no test does (the plan's
  // precondition) — keep it that way, or the scratch stops being answered there.
  test("no test mocks node:os (the preload's patch would be replaced)", async () => {
    const pattern = /mock\.module\(\s*["'](node:)?os["']/;
    const offenders: string[] = [];
    const roots: readonly [string, string][] = [
      ["packages", "*/test/**/*.{ts,tsx}"],
      ["apps", "*/test/**/*.{ts,tsx}"],
      ["scripts", "test/**/*.{ts,tsx}"],
    ];
    for (const [root, files] of roots) {
      for await (const file of new Bun.Glob(files).scan({ cwd: root })) {
        if (pattern.test(readFileSync(`${root}/${file}`, "utf8")))
          offenders.push(`${root}/${file}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000);
});

// A fresh process (serial AND --parallel) whose driver set HOME itself: the
// preload still owns the scratch, and userInfo() (which honours only a start-time
// HOME) answers it too.
describe("a process started with HOME preset", () => {
  for (const parallel of [false, true]) {
    const label = parallel ? "--parallel" : "serial";
    // The fixture's last route is `sh ~` (POSIX by design).
    posixOnly("bin")(
      `${label}: every route is this run's scratch`,
      async () => {
        const preset = mkdtempSync(join(tmpdir(), "tentacle-preset-home-"));
        try {
          const args = [
            "test",
            ...(parallel ? ["--parallel"] : []),
            "./scripts/test/fixtures/home-guard/home.fixture.ts",
          ];
          const proc = Bun.spawn([process.execPath, ...args], {
            cwd: join(import.meta.dir, "..", ".."),
            env: { ...process.env, HOME: preset, USERPROFILE: preset },
            stdout: "pipe",
            stderr: "pipe",
          });
          const [out, err] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
          ]);
          const code = await proc.exited;
          if (code !== 0) throw new Error(`child ${label} failed:\n${out}\n${err}`);
          const line = `${out}\n${err}`.split("\n").find((l) => l.includes("HOME-SEEN "));
          const seen = JSON.parse((line ?? "").slice((line ?? "").indexOf("{"))) as {
            env: string;
            homedir: string;
            userInfo: string;
            sh: string;
          };
          expect(seen.homedir).toBe(seen.env);
          expect(seen.userInfo).toBe(seen.env);
          expect(seen.sh).toBe(seen.env);
          expect(seen.env).toContain("tentacle-test-home-");
          expect(seen.env).not.toBe(preset);
        } finally {
          rmSync(preset, { recursive: true, force: true });
        }
      },
      120_000,
    );
  }
});

describe("applyHomeGuard with fake seams", () => {
  const fakeOs = {
    homedir: () => "/real-home",
    userInfo: () => ({ homedir: "/real-home", username: "real", uid: 501 }),
    tmpdir: () => "/real-tmp",
  } as unknown as typeof osNs;

  test("the live-docker opt-in patches nothing", () => {
    const mocks: string[] = [];
    const exports = { homedir: () => "/real-home", userInfo: () => ({ homedir: "/real-home" }) };
    const spawns: unknown[] = [];
    applyHomeGuard("/scratch", {
      liveDocker: true,
      osModule: fakeOs,
      mockModule: (specifier) => mocks.push(specifier),
      requireOs: () => exports,
      spawnHost: {
        spawn: (_c, o) => spawns.push(o),
        spawnSync: (_c, o) => spawns.push(o),
      },
    });
    expect(mocks).toEqual([]);
    expect(exports.homedir()).toBe("/real-home");
    expect(spawns).toEqual([]);
  });

  test("the patch installs exactly homedir/userInfo, and the spawn wrapper", () => {
    const factories: (() => Record<string, unknown>)[] = [];
    const exports = {
      homedir: () => "/real-home",
      userInfo: () => ({ homedir: "/real-home" }),
      default: { homedir: () => "/real-home", userInfo: () => ({ homedir: "/real-home" }) },
    };
    const seen: (SpawnOptions | undefined)[] = [];
    const spawnHost: SpawnHost = {
      spawn: (_c, o) => {
        seen.push(o);
        return o;
      },
      spawnSync: (_c, o) => {
        seen.push(o);
        return o;
      },
    };
    applyHomeGuard("/scratch", {
      liveDocker: false,
      osModule: fakeOs,
      mockModule: (_specifier, factory) => factories.push(factory),
      requireOs: () => exports,
      spawnHost,
    });

    expect(factories.length).toBe(1);
    const patched = factories[0]?.() as Record<string, unknown>;
    expect(Object.keys(patched).sort()).toEqual(Object.keys(fakeOs).sort());
    expect((patched.homedir as () => string)()).toBe("/scratch");
    const info = (patched.userInfo as () => Record<string, unknown>)();
    expect(info.homedir).toBe("/scratch");
    expect(info.username).toBe("real");
    expect((patched.tmpdir as () => string)()).toBe("/real-tmp");

    expect(exports.homedir()).toBe("/scratch");
    expect(exports.default.homedir()).toBe("/scratch");
    expect(exports.default.userInfo().homedir).toBe("/scratch");

    spawnHost.spawn(["x"]);
    spawnHost.spawnSync(["y"], {});
    spawnHost.spawn(["z"], { env: { A: "1" } });
    spawnHost.spawnSync(["w"], { env: {} });
    expect(seen).toEqual([
      { env: { ...process.env } },
      { env: { ...process.env } },
      { env: { A: "1" } },
      { env: {} },
    ]);
  });

  test("the Worker wrapper gives the guarded env and prepends the guard preload", () => {
    const made: { script: string | URL; options?: WorkerOptions }[] = [];
    class FakeWorker {
      constructor(script: string | URL, options?: WorkerOptions) {
        made.push({ script, options });
      }
    }
    const workerHost = { Worker: FakeWorker };
    applyRealmGuard("/scratch", {
      osModule: fakeOs,
      mockModule: () => undefined,
      requireOs: () => ({ homedir: () => "/real-home", userInfo: () => ({ homedir: "/real" }) }),
      spawnHost: { spawn: () => undefined, spawnSync: () => undefined },
      workerHost,
      preloadPath: "/guard-worker.ts",
    });

    new workerHost.Worker("a.ts");
    new workerHost.Worker("b.ts", { env: { A: "1" }, preload: ["own.ts"] });
    expect(made).toEqual([
      {
        script: "a.ts",
        options: {
          env: { ...process.env, [WORKER_SCRATCH_ENV]: "/scratch" },
          preload: ["/guard-worker.ts"],
        },
      },
      {
        script: "b.ts",
        options: { env: { A: "1" }, preload: ["/guard-worker.ts", "own.ts"] },
      },
    ]);
    expect(new workerHost.Worker("c.ts")).toBeInstanceOf(FakeWorker);
  });

  test("the object-form spawn gets env on the command; an explicit env is kept", () => {
    class FakeWorker {}
    const calls: unknown[][] = [];
    const host: SpawnHost = {
      spawn: (command, options) => calls.push([command, options]),
      spawnSync: (command, options) => calls.push([command, options]),
    };
    applyRealmGuard("/scratch", {
      osModule: fakeOs,
      mockModule: () => undefined,
      requireOs: () => ({ homedir: () => "/real-home", userInfo: () => ({ homedir: "/real" }) }),
      spawnHost: host,
      workerHost: { Worker: FakeWorker },
      preloadPath: "/guard-worker.ts",
    });

    host.spawn({ cmd: ["x"] });
    host.spawnSync({ cmd: ["y"], env: {} });
    // Bun ignores the second argument on the object form: that dead `env` is
    // NOT the child's, so the command still gets the guarded one.
    host.spawn({ cmd: ["z"] }, { env: { A: "1" } });
    expect(calls).toEqual([
      [{ cmd: ["x"], env: { ...process.env } }, undefined],
      [{ cmd: ["y"], env: {} }, undefined],
      [{ cmd: ["z"], env: { ...process.env } }, { env: { A: "1" } }],
    ]);
  });

  test("the scratch is returned exactly as given (no normalization)", () => {
    const factories: (() => Record<string, unknown>)[] = [];
    applyHomeGuard("/scratch/", {
      liveDocker: false,
      osModule: fakeOs,
      mockModule: (_specifier, factory) => factories.push(factory),
      requireOs: () => ({ homedir: () => "/real-home", userInfo: () => ({ homedir: "/real" }) }),
      spawnHost: { spawn: () => undefined, spawnSync: () => undefined },
    });
    const patched = factories[0]?.() as Record<string, unknown>;
    expect((patched.homedir as () => string)()).toBe("/scratch/");
    expect((patched.userInfo as () => Record<string, unknown>)().homedir).toBe("/scratch/");
  });
});
