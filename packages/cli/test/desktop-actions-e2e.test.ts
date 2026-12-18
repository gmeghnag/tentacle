/**
 * The desktop lease END TO END (docs/feat/desktop-control-d3b.md, S3): the REAL
 * link over the fake helper child, the REAL lease store `desktopToolsetOf`
 * builds, and the REAL acting tools — nothing is faked in between, so this file
 * is where the chain "the person's OK → one armed token → an action nobody
 * re-asks" is proved, and where a stop / a +10 min / a turn end / another
 * session takes the token away again.
 *
 * The helper's own op log (`FAKE_DESKTOP_LOG`) is the evidence: it says what the
 * helper was actually ASKED, not what TS believes it asked.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest, Tool, ToolContext, ToolImageStore } from "@tentacle/core";
import { type DesktopLink, createDesktopLink, desktopToolsetOf } from "../src/desktop-link.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-desktop-helper.ts");
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "desktop-e2e-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const opened: DesktopLink[] = [];
let logCount = 0;
afterEach(() => {
  for (const link of opened.splice(0)) link.dispose();
});

/** Poll the condition the next assertion reads, throwing (never a fixed sleep). */
async function until(check: () => Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const images: ToolImageStore = {
  putTool: async () => {
    throw new Error("no image in this test");
  },
  resolve: () => ({ kind: "none" }),
  holds: () => true,
  read: async () => null,
};

const ctx = (sessionId: string): ToolContext =>
  ({
    sessionId,
    // O1: the AGENT's turn id (minted per turn in `Agent.runMessages`) — a grant
    // opens a lease only inside a turn, so the fake turn is named here.
    turnId: "turn-1",
    signal: new AbortController().signal,
    env: {},
    toolCallId: "c1",
    images,
  }) as unknown as ToolContext;

async function harness(mode: string, allowed = true) {
  // A log per HARNESS: two tests in the same mode must not read each other's ops.
  logCount += 1;
  const log = join(dir, `${mode}-${logCount}.log`);
  const link = createDesktopLink({
    configDir: join(dir, mode),
    execPath: "/nonexistent/bin/tentacle",
    candidates: () => [FIXTURE],
    cmdFor: () => [process.execPath, FIXTURE],
    env: { FAKE_DESKTOP: mode, FAKE_DESKTOP_LOG: log },
    probeTimeoutMs: 1500,
  });
  opened.push(link);
  const offer = await link.ready();
  // One store per LINK (one helper), as the daemon builds it.
  const toolset = desktopToolsetOf(link, [], {
    actions: true,
    cwd: "/work/notes-project",
    os: "darwin",
  });
  const asked: PermissionRequest[] = [];
  const tools = toolset.tools({
    maxEdge: 768,
    maxImageBytes: 1024 * 1024,
    ask: async (req) => {
      asked.push(req);
      // d4b: a GRANT ask now offers TWO approvals («Allow once» / «Allow 10
      // min»). These cases are about the window being LENT for the rest of the
      // turn, so the harness takes the lease whenever it is on offer — exactly
      // as `tools/test/desktop-actions.test.ts` does. A decline is unaffected.
      return {
        allowed,
        ...(allowed && req.desktopLease === true ? { choice: "lease" as const } : {}),
      } as never;
    },
  });
  const by = (name: string): Tool<never> => tools.find((tool) => tool.name === name) as Tool<never>;
  const ops = async (): Promise<readonly string[]> =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  const typeInto = (sessionId: string, text: string) =>
    by("desktop_type").execute({ window: "w-notes", text } as never, ctx(sessionId));
  return { link, toolset, asked, by, ops, offer, typeInto };
}

describe("one OK lends one window for the rest of the turn", () => {
  // Mutation: arm on every action instead of once → the person is re-asked for
  // every keystroke → red (and the helper logs one arm per type).
  test("the second type is unasked, and the helper was armed exactly once", async () => {
    const h = await harness("ok");
    expect(h.offer).toEqual({ offered: true, actions: true, os: "darwin", page: true });
    expect((await h.typeInto("s1", "one"))?.isError).toBeFalsy();
    expect((await h.typeInto("s1", "two"))?.isError).toBeFalsy();
    expect(h.asked.length).toBe(1);
    const ops = await h.ops();
    expect(ops.filter((line) => line.startsWith("arm")).length).toBe(1);
    expect(ops.filter((line) => line.startsWith("input")).length).toBe(2);
  });

  // The decline side of the same chain: nothing is armed, nothing is typed.
  test("a declined ask arms nothing and types nothing", async () => {
    const h = await harness("ok", false);
    expect((await h.typeInto("s1", "one"))?.isError).toBe(true);
    expect(h.asked.length).toBe(1);
    const ops = await h.ops();
    expect(ops.filter((line) => line.startsWith("arm"))).toEqual([]);
    expect(ops.filter((line) => line.startsWith("input"))).toEqual([]);
  });

  // Mutation: never subscribe `link.onEvent → toolset.onHelperEvent` → the lease
  // outlives the person's own stop, and the next action fails unasked → red.
  test("a person's stop ends the lease: the next action asks again", async () => {
    const h = await harness("stop-after-arm");
    expect((await h.typeInto("s1", "one"))?.isError).toBe(true);
    expect((await h.typeInto("s1", "two"))?.isError).toBe(true);
    // Asked again — a fresh grant, a fresh arm — instead of riding a dead lease.
    expect(h.asked.length).toBe(2);
    expect((await h.ops()).filter((line) => line.startsWith("arm")).length).toBe(2);
  });

  // Mutation: ignore the `extend` event → the lease keeps its first expiry, and
  // the person's +10 minutes does nothing → red.
  test("a person's +10 minutes re-arms the SAME token and keeps the window", async () => {
    const h = await harness("extend-after-arm");
    expect((await h.typeInto("s1", "one"))?.isError).toBeFalsy();
    // The extend event reaches the store on the helper's own thread, so the
    // re-arm is a second round trip: poll the very line the assertion reads
    // (never a fixed sleep, AGENTS §9).
    await until(
      async () => (await h.ops()).filter((line) => line.startsWith("arm")).length >= 2,
      "the +10 min re-arm on the helper",
    );
    const arms = (await h.ops()).filter((line) => line.startsWith("arm"));
    // Two arms, the SAME token: the store re-armed, it did not mint a new lease.
    expect(arms.length).toBe(2);
    expect(new Set(arms.map((line) => line.split(" ")[1])).size).toBe(1);
    // And the window is still lent: the next type is unasked.
    expect((await h.typeInto("s1", "two"))?.isError).toBeFalsy();
    expect(h.asked.length).toBe(1);
  });

  // Mutation: drop `onTurnFinished` → the token stays armed on the helper after
  // the turn, for up to the helper's own 10-minute backstop → red.
  test("the turn's end disarms the token on the helper", async () => {
    const h = await harness("ok");
    expect((await h.typeInto("s1", "one"))?.isError).toBeFalsy();
    h.toolset.turnFinished("s1", "turn-1");
    await until(
      async () => (await h.ops()).some((line) => line.startsWith("disarm")),
      "the turn-end disarm on the helper",
    );
  });

  // The helper's `busy`: one token at a time. Here the PURE rule refuses the
  // second session first (its reason is the one the model sees) and nothing is
  // armed; the helper's own `busy` is the second net (Swift unit test).
  test("another session is refused, stores nothing, and the first keeps its window", async () => {
    const h = await harness("ok");
    expect((await h.typeInto("s1", "one"))?.isError).toBeFalsy();
    const other = await h.typeInto("s2", "two");
    expect(other?.isError).toBe(true);
    expect(other?.content).toContain("another session is controlling the desktop");
    // The ask happens (an honest, fresh ask) and stops there: s2 is never armed,
    // so nothing it asks for ever reaches the helper.
    expect((await h.typeInto("s2", "three"))?.isError).toBe(true);
    expect(h.asked.length).toBe(3);
    const ops = await h.ops();
    expect(ops.filter((line) => line.startsWith("arm")).length).toBe(1);
    expect(ops.filter((line) => line.startsWith("input")).length).toBe(1);
    // s1's window is untouched — and it is still unasked.
    expect((await h.typeInto("s1", "four"))?.isError).toBeFalsy();
    expect(h.asked.length).toBe(3);
  });

  // Mutation: drop the fd/token check in the fake (or in the helper) → an op
  // with no token still acts → red.
  test("the helper refuses an action with no token (`not_armed`)", async () => {
    const h = await harness("ok");
    await expect(
      h.link.call("input", {
        token: "tok-unknown",
        window: "w-notes",
        input: { kind: "type", text: "x" },
      }),
    ).rejects.toThrow(/not_armed|kill switch/);
    // Nothing reached the helper as an accepted input.
    expect((await h.ops()).filter((line) => line.startsWith("input"))).toEqual([]);
  });
});
