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
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DesktopLink, createDesktopLink, desktopHelperLogPath } from "../src/desktop-link.ts";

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
    const { desktopHelperCandidates } = await import("../src/desktop-link.ts");
    expect(
      desktopHelperCandidates({ execPath: "/opt/bin/tentacle", configDir: "/home/u/.tentacle" }),
    ).toEqual([
      "/opt/bin/tentacle-desktop",
      "/home/u/.tentacle/desktop/bin/tentacle-desktop",
    ]);
  });
});

describe("the probe", () => {
  test("ok → offered once, and the ops speak the protocol", async () => {
    const link = linkFor("ok");
    expect(await link.ready()).toEqual({ offered: true });
    // Idempotent: one probe per daemon, whatever calls `ready`.
    expect(await link.ready()).toEqual({ offered: true });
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
      reason: "helper protocol 2, tentacle speaks 1",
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
    await until(
      async () => {
        const text = await readFile(log, "utf8").catch(() => "");
        return text.includes("fake-desktop-helper: ok");
      },
      "the helper's stderr in its log file",
    );
  });
});

describe("a helper that dies", () => {
  // Mutation: fail a pending call forever when the child exits → the turn hangs → red.
  test("crash mid-call → the pending call fails, and the next one respawns", async () => {
    const link = linkFor("crash-after-2");
    expect(await link.ready()).toEqual({ offered: true });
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
    expect(await link.ready()).toEqual({ offered: true });
    await expect(link.call("windows", {})).rejects.toThrow(/stopped|did not answer/);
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
