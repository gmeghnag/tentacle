/**
 * The desktop helper link (docs/feat/desktop-control-d1.md B), tested against a
 * REAL child process — `fixtures/fake-desktop-helper.ts`, run by `bun`, its
 * behaviour picked by an env var. The link is the only place a child, a pipe or
 * a deadline lives, so every failure mode in the plan's table is exercised here:
 * no helper, a hang, a protocol mismatch, garbage, an oversize line, a crash
 * mid-call, a crash before a call, an abort, and stderr that must land in the
 * log file and nowhere else.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PermissionRequest } from "@tentacle/core";
import { DESKTOP_HELPER_PROTOCOL, dialogChoiceOf } from "@tentacle/tools";
import { browserToolsetOf } from "../src/browser-link.ts";
import {
  type DesktopLink,
  createDesktopLink,
  desktopHelperLogPath,
  desktopToolsetOf,
  helperLogRotation,
} from "../src/desktop-link.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "desktop-link-"));
});

const opened: DesktopLink[] = [];
afterEach(() => {
  for (const link of opened.splice(0)) link.dispose();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function linkFor(mode: string, over: Partial<Parameters<typeof createDesktopLink>[0]> = {}) {
  const link = createDesktopLink({
    configDir: join(dir, mode),
    execPath: "/nonexistent/bin/tentacle",
    candidates: () => [FIXTURE],
    cmdFor: () => [process.execPath, FIXTURE],
    env: { FAKE_DESKTOP: mode },
    probeTimeoutMs: 1500,
    ...over,
  });
  opened.push(link);
  return link;
}

/** Poll the condition the next assertion reads, throwing (never a fixed sleep). */
async function until(check: () => Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("where the helper is found, and the cost of not finding it", () => {
  test("no candidate → not offered, at once, with NO spawn", async () => {
    let spawned = 0;
    const link = linkFor("ok", {
      candidates: () => ["/nonexistent/tentacle-desktop"],
      spawn: () => {
        spawned += 1;
        throw new Error("must not spawn");
      },
    });
    expect(await link.ready()).toEqual({ offered: false, reason: "no helper installed" });
    expect(spawned).toBe(0);
    expect(link.offer()).toEqual({ offered: false, reason: "no helper installed" });
  });

  test("the candidate order is the voice helper's rule: sibling first, then the config dir", async () => {
    const { desktopHelperBinaryName, desktopHelperCandidates } = await import(
      "../src/desktop-link.ts"
    );
    // Host paths: the source builds them with `resolve` (drive + `\` on win32),
    // and the name carries this host's suffix (`.exe` there).
    const name = desktopHelperBinaryName(process.platform);
    expect(
      desktopHelperCandidates({ execPath: "/opt/bin/tentacle", configDir: "/home/u/.tentacle" }),
    ).toEqual([resolve("/opt/bin", name), resolve("/home/u/.tentacle/desktop/bin", name)]);
  });
});

describe("the host's OS (feat d5, OD15)", () => {
  // Mutation: keep the D1 name → a Windows daemon never finds the helper (Bun
  // does not add `.exe`) → red.
  test("the helper binary is the platform's: .exe on win32, bare elsewhere", async () => {
    const { desktopHelperBinaryName, desktopHelperCandidates } = await import(
      "../src/desktop-link.ts"
    );
    expect(desktopHelperBinaryName("win32")).toBe("tentacle-desktop.exe");
    expect(desktopHelperBinaryName("darwin")).toBe("tentacle-desktop");
    expect(desktopHelperBinaryName("linux")).toBe("tentacle-desktop");
    for (const platform of ["win32", "darwin"]) {
      const candidates = desktopHelperCandidates({
        execPath: "/opt/bin/tentacle",
        configDir: "/home/u/.tentacle",
        platform,
      });
      const suffix = platform === "win32" ? "tentacle-desktop.exe" : "tentacle-desktop";
      expect(candidates.map((one) => one.endsWith(suffix))).toEqual([true, true]);
    }
  });

  // Mutation: hardcode `os` in serve/worker (or leave it off the offer) → a
  // Windows daemon runs the macOS chord table, where ⌃V is plain typing → red.
  test("the probe's os reaches the offer, and so the keys tool's table", async () => {
    const win = linkFor("ok", { env: { FAKE_DESKTOP: "ok", FAKE_DESKTOP_OS: "win32" } });
    const offer = await win.ready();
    expect(offer).toEqual({ offered: true, actions: true, os: "win32" });
    if (!offer.offered) return;
    const limits = { maxEdge: 768, maxImageBytes: 1_000_000 };
    // The toolset's own `os` type: the wire's OS, narrowed to a chord table there.
    const keysOf = (os: Parameters<typeof desktopToolsetOf>[2]["os"]) =>
      desktopToolsetOf(win, [], { actions: true, cwd: "/work/notes", os })
        .tools(limits)
        .find((tool) => tool.name === "desktop_keys")?.description ?? "";
    expect(keysOf(offer.os)).toContain("ctrl+V");
    expect(keysOf("darwin")).not.toContain("ctrl+V");
    // A linux helper (none ships) takes the ⌃ table too: the darwin one would
    // cover ⌃V through a lease. Mutation: map linux → darwin → red.
    expect(keysOf("linux")).toContain("ctrl+V");
  });
});

// docs/fix/live-video-diagnostics.md
describe("the helper's log", () => {
  test("rotates only over 4 MiB", () => {
    expect(helperLogRotation(0)).toBe("keep");
    expect(helperLogRotation(4 * 1024 * 1024)).toBe("keep");
    expect(helperLogRotation(4 * 1024 * 1024 + 1)).toBe("rotate");
  });

  test("a 5 MiB helper.log is moved to helper.log.1 at spawn, replacing the old one", async () => {
    const configDir = join(dir, "rotate-big");
    const path = desktopHelperLogPath(configDir);
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, "a".repeat(5 * 1024 * 1024));
    await writeFile(`${path}.1`, "older");
    expect((await linkFor("ok", { configDir }).ready()).offered).toBe(true);
    expect((await stat(`${path}.1`)).size).toBe(5 * 1024 * 1024);
    expect((await stat(path)).size).toBeLessThan(1024 * 1024);
  });

  test("a small helper.log is appended to", async () => {
    const configDir = join(dir, "rotate-small");
    const path = desktopHelperLogPath(configDir);
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, "earlier line\n");
    expect((await linkFor("ok", { configDir }).ready()).offered).toBe(true);
    expect((await readFile(path, "utf8")).startsWith("earlier line\n")).toBe(true);
    await expect(stat(`${path}.1`)).rejects.toThrow();
  });

  test("the toolset's live lines go to the given log", async () => {
    const lines: string[] = [];
    const link = { call: async () => ({}), onEvent: () => () => {}, onExit: () => () => {} };
    const set = desktopToolsetOf(link, [], {
      actions: false,
      cwd: "/work/notes",
      os: "darwin",
      log: (line) => lines.push(line),
    });
    await set.liveStart("s1", "L1", "v=0", "A");
    expect(lines).toEqual(["live start session=s1 quality=auto result=refused reason=disabled"]);
  });

  test("feat/browser-person-pause T5: a browser act is watched ONLY with `pause && watch`; ⌃⌥⎋ reaches it always", async () => {
    // Mutations: the store's `watch` option on `watch` alone → the watch-only case sends one;
    // no port for a helper that cannot watch → the keys do not reach the browser.
    const calls: { op: string; args: unknown }[] = [];
    const link = {
      call: async (op: string, args: unknown) => {
        calls.push({ op, args });
        return {};
      },
      onEvent: () => () => {},
      onExit: () => () => {},
    };
    const setOf = (flags: { pause?: boolean; watch?: boolean }) =>
      desktopToolsetOf(link as never, [], {
        actions: true,
        cwd: "/work/notes",
        os: "darwin",
        ...flags,
      });
    for (const flags of [{}, { pause: true }, { watch: true }]) {
      const set = setOf(flags);
      const older = set.browserPause();
      older?.browse("session-1234", "turn-1");
      expect(await older?.watch("session-1234", "turn-1", { app: "Chrome", title: "" })).toBeNull();
      set.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" });
      expect(older?.stoppedBy("session-1234", "read")).toBe("kill-switch");
    }
    expect(calls).toEqual([]);
    const port = setOf({ pause: true, watch: true }).browserPause();
    if (port === undefined) throw new Error("no port");
    const id = await port.watch("session-1234", "turn-1", { app: "Chrome", title: "https://a" });
    if (id === null) throw new Error("no watch");
    port.unwatch(id);
    expect(calls).toEqual([
      { op: "watch", args: { watch: id, session: "notes · session-", expiresInMs: 60_000 } },
      { op: "unwatch", args: { watch: id } },
    ]);
  });

  test("feat/browser-person-pause T5: `browserToolsetOf` hands the pause to the browser tools", async () => {
    const ops: string[] = [];
    const tools = browserToolsetOf(
      {
        call: async (op) => {
          ops.push(op.op);
          return {};
        },
      },
      undefined,
      undefined,
      () => ({
        watch: async () => null,
        unwatch: () => {},
        awaitPause: async () => "resumed" as const,
        pauseView: () => null,
        pauses: () => 0,
        pauseResult: () => undefined,
        isRevoked: () => false,
        browse: () => {},
        onKill: () => () => {},
        stoppedBy: () => undefined,
        answered: () => {},
        killedText: () => "",
      }),
    ).tools({ maxEdge: 1568, maxImageBytes: 1_000_000 });
    const scroll = tools.find((t) => t.name === "browser_scroll");
    if (scroll === undefined) throw new Error("no browser_scroll");
    const out = await scroll.execute({ tab: 1 }, {
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
      env: {},
    } as never);
    expect(out.content).toStartWith("not done: the person took control");
    expect(ops).toEqual([]);
  });
});

// docs/feat/desktop-whole-pc.md: while no helper lives nobody hears ⌃⌥⎋, so its end counts as
// the keys for the browser too. A REAL child that dies, with the REAL browser tools.
describe("the browser while the helper is gone", () => {
  function tentacle(over: Partial<Parameters<typeof createDesktopLink>[0]> = {}) {
    const children: { kill(): void }[] = [];
    const modes = ["ok"];
    const link = linkFor("ok", {
      spawn: (cmd, options) => {
        const env = { ...options.env, FAKE_DESKTOP: modes[children.length] ?? modes.at(-1) };
        const child = Bun.spawn(cmd as string[], { ...options, env } as never);
        children.push(child);
        return child as never;
      },
      ...over,
    });
    const asks: PermissionRequest[] = [];
    const state = { allowed: false, at: undefined as undefined | (() => Promise<void>) };
    /** As `serve` and the worker wire it: the store comes only with an offered helper. */
    const start = async () => {
      const offer = await link.ready();
      const set = offer.offered
        ? desktopToolsetOf(link, [], {
            actions: true,
            cwd: "/work/notes",
            os: offer.os,
            pause: true,
            watch: true,
          })
        : undefined;
      const tools = browserToolsetOf(
        {
          call: async (op) => {
            const { at } = state;
            state.at = undefined;
            if (op.op !== "claim") await at?.();
            return op.op === "tabs" ? { tabs: [] } : { y: 1, maxY: 2, moved: 1 };
          },
        },
        undefined,
        undefined,
        () => set?.browserPause(),
      ).tools({
        maxEdge: 1568,
        maxImageBytes: 1_000_000,
        autoApprove: "navigation+forms",
        ask: async (req) => {
          asks.push(req);
          return state.allowed ? { allowed: true, scope: "once" } : { allowed: false };
        },
      });
      const call = (name: string, args: unknown, sessionId = "s1") => {
        const tool = tools.find((t) => t.name === name);
        if (tool === undefined) throw new Error(`no ${name}`);
        const ctx = { sessionId, turnId: "t1", signal: new AbortController().signal, env: {} };
        return tool.execute(args as never, ctx as never);
      };
      return { set, call };
    };
    return { link, children, modes, asks, state, start };
  }
  const TABS = ["browser_tabs", {}] as const;
  const SCROLL = ["browser_scroll", { tab: 5 }] as const;

  // Mutation: no `wake` → the second child never comes, and the keys stay unheard → red.
  test("its end asks, in a session that used only the browser; the next call starts it again", async () => {
    const t = tentacle();
    const { set, call } = await t.start();
    expect((await call(...TABS)).isError).toBeUndefined();
    expect((await call(...SCROLL)).isError).toBeUndefined();
    expect(t.asks).toEqual([]);
    let gone = false;
    t.link.onExit(() => {
      gone = true;
    });
    t.children[0]?.kill();
    await until(async () => gone, "the helper's end");
    expect((await call(...SCROLL)).isError).toBe(true);
    expect((await call(...TABS)).isError).toBe(true);
    expect(t.asks.length).toBe(2);
    expect(t.asks[0]?.detail).toContain("what lets you stop tentacle by hand went away");
    expect(t.asks[0]).not.toHaveProperty("browserConfigAuto");
    expect(t.children.length).toBe(2);
    // Another session, opened once it hears the keys again, starts as usual.
    let n = 1;
    await until(async () => {
      n += 1;
      set?.sessionOpened(`s${n}`);
      return (await call(...TABS, `s${n}`)).isError === undefined;
    }, "a helper that lives");
    t.state.allowed = true;
    expect((await call(...SCROLL)).isError).toBeUndefined();
    const asked = t.asks.length;
    expect((await call(...TABS)).isError).toBeUndefined();
    expect(t.asks.length).toBe(asked);
    expect(t.children.length).toBe(2);
  });

  // A locked screen: each start ends at its probe. Mutation: that end told as a helper's → every
  // call is cut and the yes is lost → red.
  test("one that cannot start again cuts no call, and a person's yes holds", async () => {
    const t = tentacle();
    const { call } = await t.start();
    await call(...TABS);
    t.modes.push("locked");
    let ends = 0;
    t.link.onExit(() => {
      ends += 1;
    });
    t.children[0]?.kill();
    await until(async () => ends === 1, "the helper's end");
    t.state.allowed = true;
    // The call stays in the browser until the new child has come and gone.
    t.state.at = () => until(async () => t.link.offer()?.offered === false, "the failed start");
    expect((await call(...SCROLL)).isError).toBeUndefined();
    expect((await call(...TABS)).isError).toBeUndefined();
    expect(t.asks.length).toBe(1);
    expect(ends).toBe(1);
  });

  // The reviewer's case: before the fix 0 reads of 6, 6 questions, 13 children.
  test("one that answers its probe and dies each time: the browser goes on after a few", async () => {
    const t = tentacle();
    const { call } = await t.start();
    await call(...TABS);
    t.modes.push("crash-after-1");
    let ends = 0;
    t.link.onExit(() => {
      ends += 1;
    });
    t.children[0]?.kill();
    await until(async () => ends === 1, "the helper's end");
    t.state.allowed = true;
    const read: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      // Each page takes longer than such a helper lives, if one is started at all.
      const was = ends;
      t.state.at = () => (i < 2 ? until(async () => ends > was, "its next end") : Bun.sleep(200));
      read.push((await call(...TABS)).isError !== true);
    }
    expect(read).toEqual([false, false, true, true, true, true]);
    expect(t.asks.length).toBe(3);
    expect(t.children.length).toBe(3);
    // An act is watched by the helper: that starts none either. Mutation: watch it → red.
    t.state.at = undefined;
    const acted = [];
    for (let i = 0; i < 3; i++) acted.push((await call(...SCROLL)).isError !== true);
    expect(acted).toEqual([true, true, true]);
    expect(t.children.length).toBe(3);
  });

  // Mutation: no look at `disposed` → an orphan helper after the daemon's end → red.
  test("a call that ends after the link was closed starts no helper", async () => {
    const t = tentacle();
    await t.start();
    const before = t.children.length;
    t.link.dispose();
    t.link.revive();
    await Bun.sleep(50);
    expect(t.children.length).toBe(before);
  });

  test("with no helper installed the browser works, and asks nothing new", async () => {
    const t = tentacle({ candidates: () => ["/nonexistent/tentacle-desktop"] });
    const { set, call } = await t.start();
    expect(set).toBeUndefined();
    for (const [name, args] of [TABS, SCROLL]) {
      expect((await call(name, args)).isError).toBeUndefined();
    }
    expect(t.asks).toEqual([]);
    expect(t.children).toEqual([]);
  });
});

describe("the probe", () => {
  test("ok → offered once, and the ops speak the protocol", async () => {
    const link = linkFor("ok");
    expect(await link.ready()).toEqual({ offered: true, actions: true, os: "darwin" });
    // Idempotent: one probe per daemon, whatever calls `ready`.
    expect(await link.ready()).toEqual({ offered: true, actions: true, os: "darwin" });
    const windows = (await link.call("windows", {})) as { windows: readonly { id: string }[] };
    expect(windows.windows.map((w) => w.id)).toEqual(["w-notes", "w-chrome"]);
    const tree = (await link.call("tree", { window: "w-notes", maxNodes: 800 })) as {
      nodes: readonly { role: string }[];
    };
    expect(tree.nodes[0]?.role).toBe("window");
    const shot = (await link.call("shot", { window: "w-notes", maxEdge: 768 })) as {
      width: number;
    };
    expect(shot.width).toBe(1);
  });

  test("a locked screen → not offered, and the reason says so", async () => {
    expect(await linkFor("locked").ready()).toEqual({
      offered: false,
      reason: "screen locked",
    });
  });

  test("another protocol → not offered, both numbers named", async () => {
    expect(await linkFor("mismatch").ready()).toEqual({
      offered: false,
      reason: `helper protocol ${DESKTOP_HELPER_PROTOCOL + 1}, tentacle speaks ${DESKTOP_HELPER_PROTOCOL}`,
    });
  });

  // Mutation: wait forever for the probe → host start hangs → red.
  test("a silent helper → not offered within the bound, child killed", async () => {
    const link = linkFor("hang", { probeTimeoutMs: 300 });
    const started = Date.now();
    expect(await link.ready()).toEqual({ offered: false, reason: "helper did not answer" });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  // Mutation: keep reading a stream that sent junk → a desynced id map → red.
  test("garbage → not offered, and every later call fails the same way", async () => {
    const link = linkFor("garbage");
    expect(await link.ready()).toEqual({
      offered: false,
      reason: "helper error: the desktop helper sent a malformed reply",
    });
    await expect(link.call("windows", {})).rejects.toThrow(/malformed reply/);
  });

  // Mutation: buffer an oversize line instead of killing the child → an
  // unbounded read → red.
  test("an oversize line → not offered, the child killed", async () => {
    const link = linkFor("oversize", { maxLineBytes: 512 });
    expect(await link.ready()).toEqual({
      offered: false,
      reason: "helper error: the desktop helper sent an oversized reply",
    });
  });

  // Mutation: never route stderr → the helper paints the alt-screen (AGENTS §7)
  // → red. The marker is the fixture's own startup line.
  test("the helper's stderr goes to the log file, never to the parent's stdio", async () => {
    const link = linkFor("ok");
    await link.ready();
    const log = desktopHelperLogPath(join(dir, "ok"));
    await until(async () => {
      const text = await readFile(log, "utf8").catch(() => "");
      return text.includes("fake-desktop-helper: ok");
    }, "the helper's stderr in its log file");
  });
});

describe("a helper that dies", () => {
  // Mutation: fail a pending call forever when the child exits → the turn hangs → red.
  test("crash mid-call → the pending call fails, and the next one respawns", async () => {
    const link = linkFor("crash-after-2");
    expect(await link.ready()).toEqual({ offered: true, actions: true, os: "darwin" });
    // Answer #2, then the child exits: this call succeeds.
    const first = (await link.call("windows", {})) as { windows: unknown[] };
    expect(first.windows.length).toBe(2);
    // The child is gone: the next call respawns it ONCE and re-probes.
    const second = (await link.call("windows", {})) as { windows: unknown[] };
    expect(second.windows.length).toBe(2);
  });

  // Mutation: reuse a dead child's stdin silently → every call times out → red.
  test("a dead child fails what waited on it, never hangs", async () => {
    const link = linkFor("crash-after-1");
    expect(await link.ready()).toEqual({ offered: true, actions: true, os: "darwin" });
    await expect(link.call("windows", {})).rejects.toThrow(/stopped|did not answer/);
  });

  // A FileSink reports a dead pipe as a REJECTED PROMISE from `write`/`flush`
  // (`EPIPE` on win32), not as a throw: unhandled, that aborts the process or
  // the running test. Mutation: drop `swallow` in `send` → the rejection is
  // unhandled → this list is not empty → red.
  test("a write to a dead pipe that rejects later is never an unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const dead: Parameters<typeof createDesktopLink>[0]["spawn"] = () => {
        let exit: (code: number) => void = () => {};
        return {
          stdin: {
            write: () => Promise.reject(new Error("EPIPE: broken pipe, write")),
            flush: () => Promise.reject(new Error("EPIPE: broken pipe, flush")),
          },
          stdout: new ReadableStream<Uint8Array>(),
          exited: new Promise<number>((resolveExit) => {
            exit = resolveExit;
          }),
          kill: () => exit(1),
        };
      };
      const link = linkFor("ok", { spawn: dead, probeTimeoutMs: 100, drainGraceMs: 10 });
      expect((await link.ready()).offered).toBe(false);
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  // A child that died while a request was written to it can leave its stdout
  // stream open for good on win32 (measured on the Windows test PC: `exited`
  // fires, the stream never ends). Mutation: wait for the drain without a
  // grace → the pending call hangs to its deadline → this race times out → red.
  test("a stdout that never ends does not hold the exit's failure hostage", async () => {
    const hung: Parameters<typeof createDesktopLink>[0]["spawn"] = (cmd, spawnOptions) => {
      const real = Bun.spawn([...cmd], spawnOptions);
      const forwarded = new ReadableStream<Uint8Array>({
        async start(controller) {
          const reader = real.stdout.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break; // the real end is swallowed: the stream stays open
            controller.enqueue(value);
          }
        },
      });
      return {
        stdin: real.stdin,
        stdout: forwarded,
        exited: real.exited,
        kill: (signal) => real.kill(signal),
      };
    };
    const link = linkFor("crash-after-1", { spawn: hung, drainGraceMs: 50 });
    expect(await link.ready()).toEqual({ offered: true, actions: true, os: "darwin" });
    const outcome = await Promise.race([
      link.call("windows", {}).then(
        () => "resolved",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
      new Promise<string>((resolveWait) => setTimeout(() => resolveWait("hung"), 3000)),
    ]);
    expect(outcome).toMatch(/stopped|did not answer/);
  });
});

describe("the helper's own news and its death (d3b)", () => {
  const logOf = (mode: string): string => join(dir, `${mode}-ops.log`);
  const ops = async (path: string): Promise<readonly string[]> =>
    (await readFile(path, "utf8").catch(() => ""))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");

  /** arm the one token these tests act with. */
  const arm = (link: DesktopLink, token = "tok-1", session = "s1"): Promise<unknown> =>
    link.call("arm", {
      token,
      window: "w-notes",
      app: "Notes",
      title: "Notes — scratch",
      session,
      kind: "lease",
      expiresInMs: 600_000,
    });

  // Mutation: keep the reply-only reader → a `stopped` line does not parse as a
  // reply, so the child is KILLED and the indicator dies when it matters → red.
  test("an event line reaches a listener and the child lives on", async () => {
    const link = linkFor("stop-after-arm");
    await link.ready();
    const events: unknown[] = [];
    link.onEvent((event) => events.push(event));
    await arm(link);
    // The person's act lands on the request that follows the arm (the fake
    // delivers it there: the indicator only exists once a token is armed).
    const windows = (await link.call("windows", {})) as { windows: unknown[] };
    expect(events).toEqual([{ event: "stopped", token: "tok-1", reason: "hotkey" }]);
    // The child answered both and is still serving.
    expect(windows.windows.length).toBe(2);
    // And the same path carries a person's +10 minutes.
    const extended: unknown[] = [];
    const other = linkFor("extend-after-arm");
    await other.ready();
    other.onEvent((event) => extended.push(event));
    await arm(other);
    await other.call("windows", {});
    expect(extended).toEqual([{ event: "extend", token: "tok-1" }]);
  });

  // Mutation: build the error from code and message only → the tool never learns
  // which button would be pressed → red (fix/desktop-sheet-dialog D3).
  test("a refused dialog button reaches the tool with its choice", async () => {
    const link = linkFor("dialog");
    await link.ready();
    await arm(link);
    const refused = await link
      .call("input", { token: "tok-1", window: "w-notes", input: { kind: "keys", chords: ["a"] } })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(dialogChoiceOf(refused)).toEqual({
      dialog: "save-panel",
      buttons: 3,
      presses: [{ label: "Delete", id: "DontSaveButton", default: false, cancel: false }],
      text: "Keep this document?",
      done: 1,
    });
  });

  // Mutation: build the error without `typed` → the model is not told how much of its
  // text went in → red (feat/desktop-whole-pc).
  test("a text cut short reaches the tool with how much went in", async () => {
    const link = linkFor("typed-short");
    await link.ready();
    await arm(link);
    const cut = await link
      .call("input", { token: "tok-1", window: "w-notes", input: { kind: "type", text: "a" } })
      .catch((error: unknown) => error);
    expect(cut).toMatchObject({ code: "stopped", typed: 23 });
  });

  // Mutation: build the error without `returnLeft` → the model is not told that the name
  // is in and Return was not pressed → red (feat/desktop-whole-pc).
  test("a Stop between a name and its Return reaches the tool as that", async () => {
    const link = linkFor("return-left");
    await link.ready();
    await arm(link);
    const cut = await link
      .call("input", { token: "tok-1", window: "w-notes", input: { kind: "type", text: "name\n" } })
      .catch((error: unknown) => error);
    expect(cut).toMatchObject({ code: "stopped", typed: 4, returnLeft: true });
  });

  // Mutation: retry an acting op like a read-only one (the d1 behaviour) → a
  // second `input` types into whatever is in front by then → red.
  test("an `input` is NEVER retried after a crash — a `windows` still is", async () => {
    const path = logOf("crash-on-input");
    const link = linkFor("crash-on-input", {
      env: { FAKE_DESKTOP: "crash-on-input", FAKE_DESKTOP_LOG: path },
    });
    await link.ready();
    await arm(link);
    await expect(
      link.call("input", {
        token: "tok-1",
        window: "w-notes",
        input: { kind: "type", text: "hi" },
      }),
    ).rejects.toThrow(/stopped|did not answer/);
    // One attempt, never two: the fixture logged each one it ACCEPTED.
    const inputs = (await ops(path)).filter((line) => line.startsWith("input"));
    expect(inputs.length).toBe(1);
    // The read-only path still respawns and retries (its d1 behaviour).
    const windows = (await link.call("windows", {})) as { windows: unknown[] };
    expect(windows.windows.length).toBe(2);
  });

  // Mutation: drop `disownToken` → a token stays armed on the helper after the
  // turn moved on, and nothing in TS knows it exists → red.
  test("an aborted or timed-out `input` disarms its token on the helper", async () => {
    const aborting = logOf("abort");
    const link = linkFor("hang-input", {
      env: { FAKE_DESKTOP: "hang-input", FAKE_DESKTOP_LOG: aborting },
    });
    await link.ready();
    await arm(link);
    const controller = new AbortController();
    const inflight = link.call(
      "input",
      { token: "tok-1", window: "w-notes", input: { kind: "type", text: "hi" } },
      controller.signal,
    );
    // The op must be ON THE WIRE before the abort, else there is nothing to
    // revoke (the store closes a token that was never armed).
    await until(
      async () => (await ops(aborting)).some((line) => line.startsWith("input")),
      "the input on the wire",
    );
    controller.abort();
    await expect(inflight).rejects.toThrow(/aborted/);
    await until(
      async () => (await ops(aborting)).includes("disarm tok-1"),
      "the abort's disarm on the helper",
    );

    const deadline = logOf("timeout");
    const slow = linkFor("hang-input", {
      env: { FAKE_DESKTOP: "hang-input", FAKE_DESKTOP_LOG: deadline },
      actionTimeoutMs: 200,
    });
    await slow.ready();
    await arm(slow);
    await expect(
      slow.call("input", {
        token: "tok-1",
        window: "w-notes",
        input: { kind: "type", text: "hi" },
      }),
    ).rejects.toThrow(/did not answer in time/);
    await until(
      async () => (await ops(deadline)).includes("disarm tok-1"),
      "the deadline's disarm on the helper",
    );
  });

  // OD-C2 (docs/feat/live-lv1c.md): a slow sidecar must never end the person's
  // lease. Mutation: disown `stream_start` like any actor op → `disarm` → red.
  test("a timed-out or aborted `stream_start` sends `stream_stop`, never `disarm`", async () => {
    const deadline = logOf("stream-timeout");
    const slow = linkFor("hang-stream", {
      env: { FAKE_DESKTOP: "hang-stream", FAKE_DESKTOP_LOG: deadline },
      actionTimeoutMs: 200,
    });
    await slow.ready();
    await arm(slow);
    await expect(slow.call("stream_start", { token: "tok-1", offer: "v=0" })).rejects.toThrow(
      /did not answer in time/,
    );
    await until(
      async () => (await ops(deadline)).includes("stream_stop tok-1"),
      "the deadline's stream_stop on the helper",
    );

    const aborting = logOf("stream-abort");
    const link = linkFor("hang-stream", {
      env: { FAKE_DESKTOP: "hang-stream", FAKE_DESKTOP_LOG: aborting },
    });
    await link.ready();
    await arm(link);
    const controller = new AbortController();
    const inflight = link.call("stream_start", { token: "tok-1", offer: "v=0" }, controller.signal);
    await until(
      async () => (await ops(aborting)).some((line) => line.startsWith("stream_start")),
      "the stream_start on the wire",
    );
    controller.abort();
    await expect(inflight).rejects.toThrow(/aborted/);
    await until(
      async () => (await ops(aborting)).includes("stream_stop tok-1"),
      "the abort's stream_stop on the helper",
    );
    // A `stream_stop` disowns nothing: the lease's token stays armed.
    await slow.call("stream_stop", { token: "tok-1" });
    for (const log of [deadline, aborting]) {
      expect((await ops(log)).some((line) => line.startsWith("disarm"))).toBe(false);
    }
  });

  // Mutation: announce the death only on the next call → a lease outlives its
  // helper and every action fails unasked → red.
  test("onExit fires on a crash and on a kill", async () => {
    let crashed = 0;
    const dying = linkFor("crash-after-1");
    dying.onExit(() => {
      crashed += 1;
    });
    await dying.ready();
    await until(async () => crashed > 0, "the crash's exit");

    let killed = 0;
    const killedLink = linkFor("ok");
    killedLink.onExit(() => {
      killed += 1;
    });
    await killedLink.ready();
    killedLink.dispose();
    expect(killed).toBe(1);
  });

  // docs/fix/live-video-encoder.md, 19/12: the replacement of a helper whose capture is broken.
  // Mutation: kill without the pending check → the hung call rejects at once → red.
  test("replaceWhenIdle waits for what is in flight, then the next call runs on a fresh child", async () => {
    const log = logOf("replace");
    const link = linkFor("hang-input", {
      env: { FAKE_DESKTOP: "hang-input", FAKE_DESKTOP_LOG: log },
      actionTimeoutMs: 300,
    });
    let exits = 0;
    link.onExit(() => {
      exits += 1;
    });
    await link.ready();
    await arm(link);
    const inflight = link.call("input", {
      token: "tok-1",
      window: "w-notes",
      input: { kind: "type", text: "hi" },
    });
    await until(async () => (await ops(log)).some((l) => l.startsWith("input")), "the input");
    link.replaceWhenIdle(() => true);
    expect(exits).toBe(0);
    // Its own deadline ends it, never the replacement.
    await expect(inflight).rejects.toThrow(/did not answer in time/);
    await until(async () => exits === 1, "the replacement");
    expect(((await link.call("windows", {})) as { windows: unknown[] }).windows.length).toBe(2);
  });

  // Mutation: drop the last `idle()` check → the child (and the token) dies → red.
  test("replaceWhenIdle: something armed meanwhile → the child stays", async () => {
    const link = linkFor("ok");
    let exits = 0;
    link.onExit(() => {
      exits += 1;
    });
    await link.ready();
    const asked: boolean[] = [];
    link.replaceWhenIdle(() => {
      asked.push(true);
      return false;
    });
    await until(async () => asked.length > 0, "the question");
    await link.call("windows", {});
    expect(asked.length).toBe(1);
    expect(exits).toBe(0);
  });
});

describe("abort and dispose", () => {
  // Mutation: ignore the turn's signal → a cancelled call keeps a pending entry → red.
  test("an aborted turn rejects at once, and the link still works after", async () => {
    const link = linkFor("ok");
    await link.ready();
    const controller = new AbortController();
    controller.abort();
    await expect(link.call("windows", {}, controller.signal)).rejects.toThrow(/aborted/);
    const after = (await link.call("windows", {})) as { windows: unknown[] };
    expect(after.windows.length).toBe(2);
  });

  // Mutation: leave the child running on dispose → an orphan process per daemon → red.
  test("dispose fails what is pending and refuses a later call", async () => {
    const link = linkFor("hang", { probeTimeoutMs: 100 });
    await link.ready();
    const inflight = link.call("windows", {});
    link.dispose();
    await expect(inflight).rejects.toThrow(/closed|stopped|did not answer/);
    await expect(link.call("windows", {})).rejects.toThrow(/closed/);
  });
});
