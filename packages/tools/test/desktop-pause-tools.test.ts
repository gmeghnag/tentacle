/**
 * feat/desktop-person-pause T3: the tools under a pause. An op cut by the
 * person's input waits for their answer whichever of the op's reply and the
 * helper's `stopped` event comes first; a resume never re-runs the op; a call
 * started while paused waits, and an acting one never acts after the resume.
 */
import { describe, expect, test } from "bun:test";
import type { PermissionRequester, Tool, ToolContext } from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import { DesktopHelperError, type DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const PHONE = { kind: "device", deviceId: "dev-1" } as const;
const notes = {
  id: "w-notes",
  app: "Notes",
  title: "Notes — scratch",
  bounds: { x: 100, y: 200, w: 800, h: 600 },
  focused: true,
  minimized: false,
};

/** Poll the very condition the next step reads; throw on timeout (AGENTS §9). */
async function until(cond: () => boolean, ms = 2_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("until: timed out");
    await Bun.sleep(1);
  }
}

function harness() {
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const arms: DesktopArm[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const io: { onInput?: (args: Record<string, unknown>) => Promise<unknown> } = {};
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "windows") return { windows: [notes], displays: [] };
      if (op === "input" && io.onInput !== undefined) return io.onInput(args);
      return {};
    },
  };
  const leases = new DesktopLeases({
    now: () => 0,
    arm: (arm) => {
      arms.push(arm);
      return backend.call("arm", { ...arm });
    },
    disarm: (token) => {
      void backend.call("disarm", { token });
    },
    token: () => `tok-${arms.length + 1}`,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return timer;
    },
    unschedule: (handle) => {
      (handle as { live: boolean }).live = false;
    },
    pause: { show: () => {}, clear: () => {} },
  });
  const set = createDesktopToolset({
    backend,
    neverCapture: [],
    leases,
    actions: true,
    now: () => 0,
  });
  const ask: PermissionRequester = async (req) =>
    ({ allowed: true, ...(req.desktopLease === true ? { choice: "lease" } : {}) }) as never;
  const tools = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
  const by = (name: string): Tool<never> => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool as Tool<never>;
  };
  const ctx = (): ToolContext =>
    ({
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
      env: {},
      toolCallId: "call-1",
    }) as unknown as ToolContext;
  const inputs = () => calls.filter((c) => c.op === "input");
  const personInput = (token: string) =>
    set.onHelperEvent({ event: "stopped", token, reason: "user-input", input: "pointer" });
  const resume = () => {
    const view = leases.pauseView("s1");
    if (view === null) throw new Error("not paused");
    return set.answerPause("s1", view.pauseId, "resume", PHONE);
  };
  /** One action that opens the lease (asked once). Returns its token. */
  const opened = async (): Promise<string> => {
    await by("desktop_type").execute({ window: "w-notes", text: "one" } as never, ctx());
    const token = leases.tokenOf("s1");
    if (token === null) throw new Error("no lease");
    return token;
  };
  return { calls, timers, io, leases, set, by, ctx, inputs, personInput, resume, opened };
}

const type = (h: ReturnType<typeof harness>, text: string) =>
  h.by("desktop_type").execute({ window: "w-notes", text } as never, h.ctx());

describe("an op cut by the person's input (T3)", () => {
  test("event AFTER the reply: the call waits, a device resume → re-observe, no re-run", async () => {
    const h = harness();
    const token = await h.opened();
    h.io.onInput = async () => {
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.inputs().length === 2);
    h.personInput(token);
    await until(() => h.leases.pauseView("s1") !== null);
    expect(h.leases.isRevoked("s1", "t1")).toBe(false);
    expect((await h.resume()).ok).toBe(true);
    const result = await pending;
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("interrupted, may be partial");
    expect(result.content).toContain("(pointer)");
    expect(result.content).toContain("desktop_shot");
    expect(h.inputs().length).toBe(2);
    // The lease is re-armed with a NEW token: the next action runs unasked.
    expect(h.leases.tokenOf("s1")).not.toBe(token);
  });

  test("event BEFORE the reply: the same", async () => {
    const h = harness();
    const token = await h.opened();
    h.io.onInput = async () => {
      h.personInput(token);
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.leases.pauseView("s1") !== null);
    await h.resume();
    const result = await pending;
    expect(result.content).toContain("interrupted, may be partial");
    expect(h.inputs().length).toBe(2);
  });

  test("no event within the deadline → today's stopped error (lease closed, turn revoked)", async () => {
    const h = harness();
    await h.opened();
    h.io.onInput = async () => {
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.timers.some((t) => t.live && t.ms === 2_000));
    for (const t of h.timers.filter((x) => x.live && x.ms === 2_000)) t.run();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content).toContain("stopped by the user");
    expect(h.leases.pauseView("s1")).toBeNull();
    expect(h.leases.isRevoked("s1", "t1")).toBe(true);
  });

  test("a Stop answer → the waiting call gets today's stopped error", async () => {
    const h = harness();
    const token = await h.opened();
    h.io.onInput = async () => {
      h.personInput(token);
      throw new DesktopHelperError("stopped", "");
    };
    const pending = type(h, "two");
    await until(() => h.leases.pauseView("s1") !== null);
    const view = h.leases.pauseView("s1");
    await h.set.answerPause("s1", view?.pauseId ?? "", "stop", null);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(h.leases.isRevoked("s1", "t1")).toBe(true);
  });
});

// Decision 10, pinned at the tool wiring (`armFor`), not only at the store:
// a hard ask's one-shot is never pausable, so the person's input stops it as
// today. Mutation: pass `lent: true` to the hard ask's `armOnce` → red.
describe("a hard ask's one-shot (decision 10)", () => {
  test("the person's input → today's stopped error, no pause", async () => {
    const h = harness();
    h.io.onInput = async (args) => {
      h.personInput(String(args.token));
      throw new DesktopHelperError("stopped", "");
    };
    // ⌘V is outside the lease allowlist: a hard ask, approved once.
    const pending = h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "cmd+v" } as never, h.ctx());
    await until(() => h.inputs().length === 1);
    expect(h.leases.pauseView("s1")).toBeNull();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content).toContain("stopped by the user");
    expect(h.leases.isRevoked("s1", "t1")).toBe(true);
  });
});

describe("a call started while paused (T3)", () => {
  test("a read tool waits, then runs", async () => {
    const h = harness();
    h.personInput(await h.opened());
    const before = h.calls.filter((c) => c.op === "windows").length;
    const pending = h.by("desktop_windows").execute({} as never, h.ctx());
    await Promise.resolve();
    expect(h.calls.filter((c) => c.op === "windows").length).toBe(before);
    await h.resume();
    const result = await pending;
    expect(result.isError).toBeUndefined();
    expect(h.calls.filter((c) => c.op === "windows").length).toBeGreaterThan(before);
  });

  // Mutation: let an acting tool run after `resumed` → a third `input` op → red.
  test("an acting tool does not act after the resume", async () => {
    const h = harness();
    h.personInput(await h.opened());
    const pending = type(h, "two");
    await h.resume();
    const result = await pending;
    expect(result.content).toContain("This action was not performed");
    expect(h.inputs().length).toBe(1);
    // The NEXT action runs on the re-armed lease, unasked.
    const next = await type(h, "three");
    expect(next.isError).toBeUndefined();
    expect(h.inputs().length).toBe(2);
  });
});
