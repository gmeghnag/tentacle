/**
 * The seven ACTING desktop tools (docs/feat/desktop-control-d3.md, S2 + O1–O6):
 * one OK lends ONE window for the rest of the turn and nothing more; every hard
 * op asks again; a declined ask reaches no helper op at all; the helper's latch
 * events (a stop, a person's +10 min) drive the lease; the model's own input can
 * never extend it; coordinates are the last screenshot's. Every case names the
 * mutation that makes it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import {
  LEASE_DEFAULT_MS,
  type PermissionRequest,
  type PermissionRequester,
  type Tool,
  type ToolContext,
  type ToolImagePut,
  type ToolImageStore,
} from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import {
  DESKTOP_ABORTED_MESSAGE,
  DESKTOP_TIMEOUT_MESSAGE,
  DesktopHelperError,
  type DesktopHelperOp,
} from "../src/desktop-wire.ts";
import { DESKTOP_ONCE_MS, DESKTOP_TOOL_NAMES, createDesktopToolset } from "../src/desktop.ts";

const FRAME = "⟪untrusted on-screen content from";
// 1×1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const bounds = { x: 100, y: 200, w: 800, h: 600 };

interface Call {
  readonly op: DesktopHelperOp;
  readonly args: Record<string, unknown>;
}

const notes = (over: Record<string, unknown> = {}) => ({
  id: "w-notes",
  app: "Notes",
  title: "Notes — scratch",
  bounds,
  focused: true,
  minimized: false,
  ...over,
});

/** The window's pixels: twice the window's points, so the mapping is provable. */
const SHOT_W = 1600;
const SHOT_H = 1200;
const shotOf = (over: Record<string, unknown> = {}) => ({
  window: "w-notes",
  app: "Notes",
  data: PNG,
  width: SHOT_W,
  height: SHOT_H,
  ...over,
});

function fakeStore() {
  const store: ToolImageStore = {
    putTool: async (input: ToolImagePut) => {
      const v = {
        ref: {
          id: "ab".repeat(32),
          mimeType: input.mimeType,
          size: input.variants.high.bytes.length,
          name: input.label,
        },
        // What the model then sees: its pixels are `desktop_mouse`'s `at` space.
        width: SHOT_W,
        height: SHOT_H,
      };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
  return store;
}

function harness(
  over: {
    windows?: readonly unknown[];
    shot?: unknown;
    tree?: unknown;
    allowed?: (req: PermissionRequest) => boolean;
    /**
     * Answer «Allow once» even where the ask offers the lease
     * (docs/feat/desktop-control-d4b.md). Absent: the harness takes the lease
     * when it is offered, so the D3 lease cases keep testing the lease path.
     */
    once?: boolean;
    /**
     * Answer with a `lease` choice even when the ask offered none — what a buggy
     * surface, or a hostile frame, could send. The tool must open nothing.
     */
    forgedLease?: boolean;
    /** A `session` scope on an ask that never offered it (forged). */
    forgedSession?: boolean;
    /**
     * The minutes the answering surface sends WITH its `lease` choice
     * (docs/feat/desktop-control-d4c.md). Absent: the answer carries none, so
     * the lease is the default 10.
     */
    minutes?: number;
    inputError?: unknown;
    /** What a successful `input` answers (fix/desktop-background-windows D2). */
    inputReply?: unknown;
    /** What a successful `launch` answers (fix/desktop-background-windows D6). */
    launchReply?: unknown;
    armError?: unknown;
    /** The resolved never-capture list (default: none). */
    neverCapture?: readonly string[];
    /** The host's OS, as the probe reports it (feat d5, OD13). */
    os?: "darwin" | "win32";
    /**
     * May this turn's actions be LENT without asking (feat/desktop-auto-accept
     * D4)? The host's live answer, as `DesktopImageLimits.auto` receives it.
     */
    auto?: (turnId: string) => boolean;
    /**
     * The switch's generation (feat/desktop-auto-accept D4/amend. 1), as
     * `DesktopImageLimits.autoEpoch` receives it.
     */
    autoEpoch?: () => number;
    /** The page a browser window shows, read live (feat/never-capture-origins OD6). */
    page?: () => unknown;
  } = {},
) {
  const calls: Call[] = [];
  const asked: PermissionRequest[] = [];
  const arms: DesktopArm[] = [];
  const clock = { t: 0 };
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "arm" && over.armError !== undefined) throw over.armError;
      if (op === "windows") return { windows: over.windows ?? [notes()], displays: [] };
      if (op === "shot") return over.shot;
      if (op === "tree") return over.tree;
      if (op === "page") return over.page?.();
      if (op === "clipboard_read") return { text: "PLANTED from the clipboard" };
      if (op === "input" && over.inputError !== undefined) throw over.inputError;
      if (op === "input" && over.inputReply !== undefined) return over.inputReply;
      if (op === "launch" && over.launchReply !== undefined) return over.launchReply;
      return {};
    },
    now: () => clock.t,
  };
  const ask: PermissionRequester = async (req) => {
    asked.push(req);
    const allowed = over.allowed?.(req) ?? true;
    // A GRANT ask offers TWO approvals (d4b): the harness picks the lease unless
    // the case asks for the narrow one, so every D3 lease test means what it did.
    // A REMEMBERING ask's lasting answer («Allow for this session») is what
    // lends; `once` takes the narrow one (fix/desktop-ask-buttons).
    const session =
      over.forgedSession === true || (req.desktopSession === true && over.once !== true);
    return {
      allowed,
      ...(allowed ? { scope: session ? "session" : "once" } : {}),
      ...(allowed &&
      (over.forgedLease === true || (req.desktopLease === true && over.once !== true))
        ? {
            choice: "lease" as const,
            ...(over.minutes !== undefined ? { value: over.minutes } : {}),
          }
        : {}),
    } as never;
  };
  const leases = new DesktopLeases({
    now: () => clock.t,
    arm: (arm) => {
      arms.push(arm);
      return backend.call("arm", { ...arm });
    },
    disarm: (token) => {
      void backend.call("disarm", { token });
    },
    token: () => `tok-${arms.length + 1}`,
    schedule: () => 1,
    unschedule: () => {},
  });
  const set = createDesktopToolset({
    backend,
    neverCapture: over.neverCapture ?? [],
    leases,
    actions: true,
    now: () => clock.t,
    sleep: async () => {},
    ...(over.os === undefined ? {} : { os: over.os }),
    textNet: (t) => t.replace("PLANTED", "[redacted]"),
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask,
    ...(over.auto === undefined ? {} : { auto: over.auto }),
    ...(over.autoEpoch === undefined ? {} : { autoEpoch: over.autoEpoch }),
  });
  const by = (name: string): Tool<never> => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool as Tool<never>;
  };
  const ctx = (turnId?: string, sessionId = "session-1"): ToolContext =>
    ({
      sessionId,
      signal: new AbortController().signal,
      env: {},
      toolCallId: "call-1",
      images: fakeStore(),
      ...(turnId === undefined ? {} : { turnId }),
    }) as unknown as ToolContext;
  const ops = (): DesktopHelperOp[] => calls.map((c) => c.op);
  const op = (name: DesktopHelperOp) => calls.filter((c) => c.op === name).map((c) => c.args);
  return { calls, asked, arms, clock, leases, set, tools, by, ctx, ops, op };
}

describe("the acting tools are offered (O4)", () => {
  // Mutation: register the seven unconditionally → they are offered with no kill
  // switch, and Stop does not exist → red.
  test("all ten names, the acting seven only when asked for", () => {
    expect(harness().tools.map((t) => t.name).length).toBe(DESKTOP_TOOL_NAMES.length);
    expect(harness().tools.map((t) => t.name)).toEqual([...DESKTOP_TOOL_NAMES]);
  });
});

describe("«Allow once» vs «Allow 10 min» (docs/feat/desktop-control-d4b.md)", () => {
  // The owner's decision: one answer allows THIS action only and opens no lease,
  // so the next action asks again. Mutation: open the lease on any grant approval
  // (drop the `lease` flag in `armFor`) → a lease arm, and a second unasked
  // action → red.
  test("Allow once types once on a one-shot token, no lease, and the next asks", async () => {
    const h = harness({ once: true });
    const type = h.by("desktop_type");
    const ctx = h.ctx("t1");
    const first = await type.execute({ window: "w-notes", text: "one" } as never, ctx);
    expect(first?.isError).toBeUndefined();
    // The ask was on offer (a grant ask) but the person took the narrow answer.
    expect(h.asked[0]?.desktopLease).toBe(true);
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once"]);
    expect(h.arms[0]?.expiresInMs).toBe(DESKTOP_ONCE_MS);
    // Armed for the op, disarmed right after it: nothing left to ride.
    expect(h.op("input")[0]?.token).toBe("tok-1");
    expect(h.op("disarm").map((args) => args.token)).toEqual(["tok-1"]);
    // Rule 9 asks again — with both approvals still on the table.
    await type.execute({ window: "w-notes", text: "two" } as never, ctx);
    expect(h.asked.length).toBe(2);
    expect(h.asked[1]?.desktopLease).toBe(true);
    expect(h.leases.lookup("session-1")).toBeNull();
  });

  // The contrast: the other answer keeps meaning what D3 made it mean.
  test("Allow 10 min opens the lease, and the next action is unasked", async () => {
    const h = harness();
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
    expect(h.arms.map((arm) => arm.kind)).toEqual(["lease"]);
    expect(h.leases.lookup("session-1")?.window.id).toBe("w-notes");
  });

  // Defence in depth (failure mode "hard ask answered lease"): a `lease` choice
  // on an ask that grants nothing opens NO lease — the tool's own rule decides,
  // never the wire's word. Non-vacuity: three guards stand between a forged
  // choice and a lease (`gate`'s `askable.grants`, `armFor`'s `decision.grants`,
  // and core's `grantLease`), so each single mutation is masked by the next and
  // the case goes red only with all three dropped — the layering IS the property
  // (and `desktop_lease` never being OFFERED on a hard ask is pinned red by
  // core's "no hard ask offers the lease").
  test("a lease choice on a hard ask opens no lease", async () => {
    const h = harness({ forgedLease: true });
    const r = await h
      .by("desktop_clipboard")
      .execute({ action: "write", text: "one" } as never, h.ctx("t1"));
    expect(r?.isError).toBeUndefined();
    expect(h.asked[0]?.desktopLease).toBeUndefined();
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once"]);
  });
});

describe("the lease (O1, O3)", () => {
  // Mutation: drop `grants` (D1's forced `grants: false`) → the second type asks
  // again, every keystroke costs a prompt → red. Mutation: ask again when a live
  // lease covers the window (`run`) → also red.
  test("one OK lends the window for the rest of the turn: one ask, one arm", async () => {
    const h = harness();
    const type = h.by("desktop_type");
    const ctx = h.ctx("t1");
    const first = await type.execute({ window: "w-notes", text: "hello" } as never, ctx);
    expect(first?.isError).toBeUndefined();
    const second = await type.execute({ window: "w-notes", text: " again" } as never, ctx);
    expect(second?.isError).toBeUndefined();

    expect(h.asked.length).toBe(1);
    // A grant ask no longer promises the minutes in its title: the ANSWER does.
    expect(h.asked[0]?.desktopLease).toBe(true);
    expect(h.arms.length).toBe(1);
    expect(h.arms[0]).toEqual({
      token: "tok-1",
      window: "w-notes",
      app: "Notes",
      title: "Notes — scratch",
      session: "session-1",
      kind: "lease",
      expiresInMs: LEASE_DEFAULT_MS,
    });
    // Listed, armed once, typed twice: the token stayed armed for the lease. The
    // one `shot` is the ask's preview (D4 O6); the covered call takes none.
    expect(h.ops()).toEqual(["windows", "shot", "arm", "input", "windows", "input"]);
    expect(h.op("input")[0]?.token).toBe("tok-1");
    expect(h.op("input")[1]?.token).toBe("tok-1");
  });

  // Mutation: act on a declined ask → "no" types anyway, the worst failure here.
  test("a declined ask arms nothing and posts nothing", async () => {
    const h = harness({ allowed: () => false });
    const r = await h
      .by("desktop_type")
      .execute({ window: "w-notes", text: "hello" } as never, h.ctx("t1"));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("the user declined");
    // Only the ask's own preview (D4 O6): nothing armed, nothing posted.
    expect(h.ops()).toEqual(["windows", "shot"]);
  });

  // Mutation: keep the lease across turns (compare the lease's own turnId) → the
  // next turn types without asking → red (O1's fail-closed rule).
  test("the next turn asks again, and the old lease's token is dropped", async () => {
    const h = harness();
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(2);
    expect(h.arms.length).toBe(2);
    expect(h.leases.lookup("session-1")?.turnId).toBe("t2");
    // The turn-1 token was disarmed, never left armed on the helper.
    expect(h.op("disarm").map((args) => args.token)).toEqual(["tok-1"]);
  });

  // Mutation: pass `grants: true` with no turn id → an approval promises ten
  // minutes that nothing can arm → red.
  test("outside a turn (no turn id) nothing is ever leased: every action asks", async () => {
    const h = harness();
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "a" } as never, h.ctx());
    await type.execute({ window: "w-notes", text: "b" } as never, h.ctx());
    expect(h.asked.length).toBe(2);
    // No turn id: the ask offers no lease at all, so the person is not told
    // about a lease nothing could arm.
    expect(h.asked[0]?.desktopLease).toBeUndefined();
    expect(h.asked[0]?.title).not.toContain("10 minutes");
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once", "once"]);
  });

  // Mutation: let a hard op ride the lease's token → the clipboard is written
  // with no ask → red.
  test("a hard op inside a live lease asks every time, on its own token", async () => {
    const h = harness();
    const ctx = h.ctx("t1");
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, ctx);
    const clip = h.by("desktop_clipboard");
    await clip.execute({ action: "write", text: "one" } as never, ctx);
    await clip.execute({ action: "write", text: "two" } as never, ctx);

    expect(h.asked.length).toBe(3);
    expect(h.asked[1]?.title).toContain("asked every time");
    expect(h.asked[1]?.title).not.toContain("10 minutes");
    // The payload is on the ask: a person approving a copy sees the text (O6).
    expect(h.asked[1]?.detail).toContain("one");
    expect(h.op("disarm").map((args) => args.token)).toEqual(["tok-2", "tok-3"]);
    // The lease itself is untouched and still answers for Notes.
    expect(h.leases.lookup("session-1")?.window.id).toBe("w-notes");
    expect(h.arms[1]?.kind).toBe("once");
    expect(h.arms[1]?.window).toBeUndefined();
  });

  // Mutation: ignore the helper's `stopped` event → a lease keeps answering
  // after the person hit the kill switch → red.
  test("a stop ends the lease: the next action asks again", async () => {
    const h = harness();
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    h.set.onHelperEvent({ event: "stopped", token: "tok-1", reason: "hotkey" });

    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.leases.lastEnd("session-1")?.reason).toBe("stop");
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
  });

  // O13's TS end (d3b): the OS disabled the event tap, so the helper cleared
  // every token and said `controls-lost`. The lease ends, and the reason is a
  // STOP (a person did nothing wrong, but nothing may ride a dead token).
  // Mutation: map `controls-lost` to another reason (e.g. `user-input`) → red.
  test("controls-lost ends the lease as a stop", async () => {
    const h = harness();
    await h.by("desktop_type").execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    h.set.onHelperEvent({ event: "stopped", token: "tok-1", reason: "controls-lost" });
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.leases.lastEnd("session-1")?.reason).toBe("stop");
  });

  // Mutation: rethrow the helper's raw failure → the model reads "stopped" and
  // retries, instead of knowing the person stopped it → red.
  test("stopped mid-typing fails the call in the person's words", async () => {
    const h = harness({ inputError: new DesktopHelperError("stopped", "hotkey") });
    const r = await h
      .by("desktop_type")
      .execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("stopped by the user");
    expect(h.op("input").length).toBe(1);
  });

  // O14 (d3b): a RESPAWNED helper holds no token, so the lease's next action
  // fails `not_armed`. The lease must end THERE, or every action fails unasked
  // until the turn ends. Mutation: drop the O14 close → still `run` at the
  // second call, no ask → red (asked stays 1).
  test("a lease action the helper no longer holds ends the lease: the next asks", async () => {
    const h = harness({ inputError: new DesktopHelperError("not_armed", "") });
    const type = h.by("desktop_type");
    const first = await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(first?.isError).toBe(true);
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.leases.lastEnd("session-1")?.reason).toBe("stop");
    // The next action asks again and arms afresh (it fails the same way: the
    // helper still refuses, but no longer while RIDING a dead lease).
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    expect(h.arms.length).toBe(2);
  });

  // O14, the other two ways out: the link's deadline and the turn's abort (the
  // link has already sent `disarm{token}`). Mutation: drop either message from
  // `endsLease` → the lease stays `run` → red.
  for (const message of [DESKTOP_TIMEOUT_MESSAGE, DESKTOP_ABORTED_MESSAGE]) {
    test(`a lease action that fails "${message}" ends the lease: the next asks`, async () => {
      const h = harness({ inputError: new Error(message) });
      const type = h.by("desktop_type");
      await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
      expect(h.leases.lookup("session-1")).toBeNull();
      expect(h.leases.lastEnd("session-1")?.reason).toBe("stop");
      await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
      expect(h.asked.length).toBe(2);
    });
  }

  // The contrast that makes the previous test mean something: a failure that
  // says nothing about the token (`moved`: the window shifted) keeps the lease —
  // the person's OK still stands. Mutation: close on EVERY action failure → the
  // person is asked again for a keystroke → red.
  test("a failure inside the lease (moved) keeps it: no second ask", async () => {
    const h = harness({ inputError: new DesktopHelperError("moved", "") });
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(h.leases.lookup("session-1")).not.toBeNull();
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
    expect(h.arms.length).toBe(1);
  });

  // Mutation: let a tool input extend (read an `extend` field, or trust the ask)
  // → the model could hold control forever. Mutation: ignore the `extend` event
  // → a person's +10 min does nothing → red.
  test("+10 min comes only from the indicator: a live token extends, a model field never", async () => {
    const h = harness();
    const type = h.by("desktop_type");
    const parsed = type.inputSchema.parse({
      window: "w-notes",
      text: "hi",
      extend: true,
      expiresInMs: LEASE_DEFAULT_MS * 100,
    }) as { window: string; text: string; extend?: boolean };
    // The strip schema drops what no tool input may carry: no field extends.
    expect(Object.keys(parsed).toSorted()).toEqual(["text", "window"]);
    await type.execute(parsed as never, h.ctx("t1"));
    expect(h.leases.lookup("session-1")?.extensions).toEqual([]);

    h.set.onHelperEvent({ event: "extend", token: "tok-1" });
    const extended = h.leases.lookup("session-1");
    expect(extended?.expiresAt).toBe(LEASE_DEFAULT_MS * 2);
    expect(extended?.extensions.length).toBe(1);
    // Re-armed with the SAME token and the new expiry, so nothing is unlocked.
    expect(h.arms.length).toBe(2);
    expect(h.arms[1]?.token).toBe("tok-1");
    expect(h.arms[1]?.expiresInMs).toBe(LEASE_DEFAULT_MS * 2);

    // A stale token (the lease is over) changes nothing.
    h.set.onHelperEvent({ event: "stopped", token: "tok-1", reason: "user-input" });
    h.set.onHelperEvent({ event: "extend", token: "tok-1" });
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.leases.lastEnd("session-1")?.reason).toBe("user-input");
  });

  // Mutation: ignore `extendLease`'s refusal and re-arm anyway (the plan's
  // "stale extend … ignored by TS" row) → a token the person never renewed stays
  // armed, and a lease past its cap is lengthened → red. (`rowOfToken` still
  // finds it: the expiry timer is the store's, and this one has not fired.)
  test("an extend on a lease past its cap ends it: nothing is re-armed", async () => {
    const h = harness();
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, h.ctx("t1"));
    expect(h.leases.lookup("session-1")).not.toBeNull();
    h.clock.t = LEASE_DEFAULT_MS;
    h.set.onHelperEvent({ event: "extend", token: "tok-1" });
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.leases.lastEnd("session-1")?.reason).toBe("expiry");
    expect(h.arms.length).toBe(1);
    expect(h.op("disarm").map((a) => a.token)).toEqual(["tok-1"]);
  });

  // Mutation: accept an arm while another session holds one (no `busy`) → two
  // sessions type into the same desktop at once → red.
  test("a second session's arm is refused `busy`, in the model's words", async () => {
    let arms = 0;
    const h = harness();
    // The fake helper enforces the one-session rule the real latch does.
    const backend = h.calls;
    const original = h.arms;
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, h.ctx("t1"));
    expect(backend.length).toBeGreaterThan(0);
    expect(original.length).toBe(1);

    // Fresh harness: the helper refuses the SECOND session's arm.
    const h2 = harness({ armError: new DesktopHelperError("busy", "") });
    const r = await h2
      .by("desktop_type")
      .execute({ window: "w-notes", text: "hi" } as never, h2.ctx("t1", "session-2"));
    arms += h2.arms.length;
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("another session is controlling the desktop");
    expect(h2.op("input")).toEqual([]);
    expect(arms).toBe(1);
  });

  test("the helper exiting ends every lease and disarms it", async () => {
    const h = harness();
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, h.ctx("t1"));
    h.set.helperExited();
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.op("disarm").map((args) => args.token)).toEqual(["tok-1"]);
  });

  test("the turn ending ends the lease and disarms its token", async () => {
    const h = harness();
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, h.ctx("t1"));
    h.set.turnFinished("session-1", "t1");
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.leases.lastEnd("session-1")?.reason).toBe("turn-end");
    expect(h.op("disarm").map((args) => args.token)).toEqual(["tok-1"]);
  });
});

describe("keys (O6)", () => {
  // Mutation: send a system chord to the helper → ⌃F8 reaches the menu bar, where
  // tentacle's own Stop lives → red.
  test("a system chord is refused before any helper op (not even a listing)", async () => {
    const h = harness();
    const ctrl = await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "ctrl+f8" } as never, h.ctx("t1"));
    expect(ctrl?.isError).toBe(true);
    expect(ctrl?.content).toContain("menu bar");
    expect(h.ops()).toEqual([]);
    expect(h.asked).toEqual([]);
    const fn = await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "fn+left" } as never, h.ctx("t1"));
    expect(fn?.isError).toBe(true);
    expect(h.ops()).toEqual([]);
  });

  // Mutation: post ⌘W as an ordinary chord (or let a lease cover it) → a window
  // closes unasked → red.
  test("cmd+w is the close op: asked every time, never typed", async () => {
    const h = harness();
    const ctx = h.ctx("t1");
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, ctx);
    const r = await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "cmd+w" } as never, ctx);
    expect(r?.isError).toBeUndefined();
    expect(h.asked.length).toBe(2);
    expect(h.asked[1]?.title).toContain("asked every time");
    expect(h.op("close").length).toBe(1);
    expect(h.op("input").length).toBe(1);
  });

  // Mutation: post the raw string instead of the canonical chords → the helper
  // cannot find "cmd+shift+t" → red.
  test("chords reach the helper canonical and in order", async () => {
    const h = harness();
    const ctx = h.ctx("t1");
    await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "shift+command+t down enter" } as never, ctx);
    expect(h.op("input")[0]?.input).toEqual({
      kind: "keys",
      chords: ["cmd+shift+t", "down", "enter"],
    });
    expect(h.asked[0]?.detail).toContain("press cmd+shift+t down enter");
  });
});

describe("keys (O10: only typing and navigation ride a lease)", () => {
  // Mutation: let a live lease cover every ⌘ chord → ⌘V pastes the clipboard
  // (and desktop_tree then reads it) with no ask, and ⌥⌘W closes every window of
  // the app → red. The hard chord gets its OWN one-shot token and the lease is
  // left exactly as it was.
  test("a chord outside the allowlist asks again inside a live lease, on its own token", async () => {
    const h = harness();
    const ctx = h.ctx("t1");
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, ctx);
    expect(h.asked.length).toBe(1);
    const hard = await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "alt+cmd+w" } as never, ctx);
    expect(hard?.isError).toBeUndefined();
    expect(h.asked.length).toBe(2);
    expect(h.asked[1]?.title).toContain("asked every time");
    expect(h.asked[1]?.title).not.toContain("10 minutes");
    // Sent, on a one-shot token, and the lease still answers for Notes.
    expect(h.op("input")[1]?.input).toEqual({ kind: "keys", chords: ["cmd+alt+w"] });
    expect(h.arms[1]?.kind).toBe("once");
    expect(h.op("disarm").map((args) => args.token)).toEqual(["tok-2"]);
    expect(h.leases.lookup("session-1")?.turnId).toBe("t1");

    // The allowlist and plain navigation still run unasked under that lease.
    for (const keys of ["cmd+a", "cmd+s", "down down enter", "shift+cmd+z"]) {
      const r = await h.by("desktop_keys").execute({ window: "w-notes", keys } as never, ctx);
      expect(r?.isError).toBeUndefined();
    }
    expect(h.asked.length).toBe(2);
    expect(h.op("input").map((args) => args.token)).toEqual([
      "tok-1",
      "tok-2",
      "tok-1",
      "tok-1",
      "tok-1",
      "tok-1",
    ]);
  });
});

/**
 * Windows (feat d5, OD13): the probe's `os` decides WHICH chord table the tool
 * uses. Without the thread-through a Windows host runs the macOS table, where
 * ⌃V is ordinary typing.
 */
describe("the host's OS picks the chord table (feat d5)", () => {
  // Mutation: drop `os` from `decideDesktopKeys` in the keys tool → the win32
  // toolset never asks for ⌃V (a lease pastes the clipboard) → red.
  test("on win32 ⌃V asks every time and ⌃S rides the lease", async () => {
    const h = harness({ os: "win32" });
    const ctx = h.ctx("t1");
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, ctx);
    expect(h.asked.length).toBe(1);

    const paste = await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "ctrl+v" } as never, ctx);
    expect(paste?.isError).toBeUndefined();
    expect(h.asked.length).toBe(2);
    expect(h.asked[1]?.title).toContain("asked every time");
    expect(h.arms[1]?.kind).toBe("once");
    expect(h.op("input")[1]?.input).toEqual({ kind: "keys", chords: ["ctrl+v"] });

    // The Windows allowlist and word navigation stay unasked under that lease.
    for (const keys of ["ctrl+s", "ctrl+a", "ctrl+left", "ctrl+shift+right", "enter"]) {
      const r = await h.by("desktop_keys").execute({ window: "w-notes", keys } as never, ctx);
      expect(r?.isError).toBeUndefined();
    }
    expect(h.asked.length).toBe(2);
    // The Windows key is the OS's: refused before any helper op.
    const win = await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "cmd+l" } as never, ctx);
    expect(win?.isError).toBe(true);
    expect(h.asked.length).toBe(2);
  });

  // Mutation: default the toolset to win32 → a macOS host asks for ⌃V and refuses
  // word navigation → red.
  test("the darwin toolset is unchanged: ⌃V is ordinary typing there", async () => {
    const h = harness({ os: "darwin" });
    const ctx = h.ctx("t1");
    await h.by("desktop_type").execute({ window: "w-notes", text: "hi" } as never, ctx);
    const paste = await h
      .by("desktop_keys")
      .execute({ window: "w-notes", keys: "ctrl+v" } as never, ctx);
    expect(paste?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
    expect(h.op("input")[1]?.input).toEqual({ kind: "keys", chords: ["ctrl+v"] });
  });
});

describe("mouse (O6)", () => {
  // Mutation: send the screenshot's pixels as screen coordinates (or ignore the
  // window frame) → the click lands 100,200 points away → red.
  test("a point in the last shot maps onto the window, with the frame it came from", async () => {
    const h = harness({ shot: shotOf() });
    const ctx = h.ctx("t1");
    const shot = await h.by("desktop_shot").execute({ window: "w-notes" } as never, ctx);
    expect(shot?.isError).toBeUndefined();
    const r = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", at: { x: 100, y: 100 } } as never, ctx);
    expect(r?.isError).toBeUndefined();
    const input = h.op("input")[0];
    expect(input?.input).toEqual({ kind: "mouse", action: "click", x: 150, y: 250 });
    expect(input?.expect).toEqual(bounds);
  });

  // Mutation: guess a point with no screenshot → the click lands wherever the
  // model imagined → red.
  test("no screenshot cached: refused, nothing armed and nothing posted", async () => {
    const h = harness();
    const r = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", at: { x: 1, y: 1 } } as never, h.ctx("t1"));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("take a screenshot");
    // Not even a listing: the point is checked before any helper op, so no ask
    // and no arm happen either.
    expect(h.ops()).toEqual([]);
    expect(h.asked).toEqual([]);
  });

  // Mutation: drop `expect` from the op → the helper cannot notice that the
  // window moved, and clicks the wrong widget → red.
  test("the helper's `moved` refusal tells the model to take a new screenshot", async () => {
    const h = harness({ shot: shotOf(), inputError: new DesktopHelperError("moved", "") });
    const ctx = h.ctx("t1");
    await h.by("desktop_shot").execute({ window: "w-notes" } as never, ctx);
    const r = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", at: { x: 10, y: 10 } } as never, ctx);
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("moved or resized since its screenshot");
  });

  // Mutation: click a tree node's local bounds → the point is the node's own
  // origin stretched by nothing → red.
  test("a tree node is clicked at its centre, in screen coordinates", async () => {
    const h = harness({
      tree: {
        window: "w-notes",
        app: "Notes",
        pid: 77,
        nodes: [
          { i: 0, role: "AXButton", name: "Save", bounds: { x: 400, y: 500, w: 80, h: 40 } },
          { i: 1, role: "AXTextArea", name: "Body", bounds: { x: 120, y: 260, w: 700, h: 500 } },
        ],
      },
    });
    const ctx = h.ctx("t1");
    await h.by("desktop_tree").execute({ window: "w-notes" } as never, ctx);
    const r = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", node: 0 } as never, ctx);
    expect(r?.isError).toBeUndefined();
    // fix/desktop-background-windows D2: the node rides along, so the helper can
    // press it in the background (the centre stays the front fallback).
    expect(h.op("input")[0]?.input).toEqual({
      kind: "mouse",
      action: "click",
      x: 440,
      y: 520,
      node: {
        i: 0,
        pid: 77,
        role: "AXButton",
        name: "Save",
        bounds: { x: 400, y: 500, w: 80, h: 40 },
        maxNodes: 800,
      },
    });
    // The coordinates came from the TREE, so its frame is what `expect` names —
    // with no screenshot taken at all (mutation: read only the shot cache → the
    // op carries no `expect`, and the helper cannot notice a move → red).
    expect(h.op("input")[0]?.expect).toEqual(bounds);
  });

  // Mutation: `expect` always reads the shot cache → a node click rides a
  // screenshot taken at another moment, so the wrong snapshot is checked and a
  // moved window is not noticed → red.
  test("a click by node rides the TREE's frame, not a later screenshot's", async () => {
    const live = [notes()];
    const h = harness({
      windows: live,
      shot: shotOf(),
      tree: {
        window: "w-notes",
        app: "Notes",
        pid: 77,
        nodes: [{ i: 0, role: "AXButton", name: "Save", bounds: { x: 400, y: 500, w: 80, h: 40 } }],
      },
    });
    const ctx = h.ctx("t1");
    await h.by("desktop_tree").execute({ window: "w-notes" } as never, ctx);
    // The person moves the window, then a screenshot is taken at its new place.
    live[0] = notes({ bounds: { x: 500, y: 600, w: 800, h: 600 } });
    await h.by("desktop_shot").execute({ window: "w-notes" } as never, ctx);
    const r = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", node: 0 } as never, ctx);
    expect(r?.isError).toBeUndefined();
    // The node's screen point is absolute (the tree's), so `expect` must be the
    // frame that tree described — the helper then refuses `moved` instead of
    // clicking the stale point.
    expect(h.op("input")[0]?.expect).toEqual(bounds);
  });

  // Mutation: post a drag with no end point → the helper drags to 0,0 → red.
  test("a drag needs an end point and sends both", async () => {
    const h = harness({ shot: shotOf() });
    const ctx = h.ctx("t1");
    await h.by("desktop_shot").execute({ window: "w-notes" } as never, ctx);
    const bad = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "drag", at: { x: 10, y: 10 } } as never, ctx);
    expect(bad?.isError).toBe(true);
    expect(bad?.content).toContain("where it ends");
    const r = await h
      .by("desktop_mouse")
      .execute(
        { window: "w-notes", action: "drag", at: { x: 10, y: 10 }, to: { x: 20, y: 20 } } as never,
        ctx,
      );
    expect(r?.isError).toBeUndefined();
    expect(h.op("input")[0]?.input).toEqual({
      kind: "mouse",
      action: "drag",
      x: 105,
      y: 205,
      toX: 110,
      toY: 210,
    });
  });
});

describe("launch and the clipboard (hard, never leased)", () => {
  // Mutation: scope launch's token to a window (or let a lease cover it) → an
  // app starts unasked → red.
  test("launch asks every time and arms an un-scoped one-shot", async () => {
    const h = harness();
    const ctx = h.ctx("t1");
    const r = await h
      .by("desktop_launch")
      .execute({ app: "TextEdit", args: ["/tmp/notes.txt"] } as never, ctx);
    expect(r?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
    expect(h.asked[0]?.title).toContain("asked every time");
    expect(h.arms[0]?.kind).toBe("once");
    expect(h.arms[0]?.window).toBeUndefined();
    expect(h.op("launch")[0]).toEqual({
      token: "tok-1",
      app: "TextEdit",
      args: ["/tmp/notes.txt"],
    });
    expect(h.op("disarm").map((args) => args.token)).toEqual(["tok-1"]);
    // Launch is not window-scoped: nothing is listed before it acts (only the app
    // itself is looked up, fix/desktop-app-identity); the
    // listings come AFTER, to name the app's window ids (OD6) once it has one.
    const ops = h.ops();
    expect(ops.slice(0, 5)).toEqual(["resolve", "arm", "launch", "disarm", "windows"]);
    expect(new Set(ops.slice(5))).toEqual(new Set(["windows"]));
  });

  // Mutation: hand the clipboard's text to the model unlabelled → another app's
  // content reads as the person's own words → red.
  test("a clipboard read is framed and redacted", async () => {
    const h = harness();
    const r = await h.by("desktop_clipboard").execute({ action: "read" } as never, h.ctx("t1"));
    expect(r?.content.startsWith(FRAME)).toBe(true);
    expect(r?.content).toContain("[redacted]");
    expect(r?.content).not.toContain("PLANTED");
    expect(h.op("disarm").length).toBe(1);
  });

  // Mutation: read the clipboard with no ask (it is not one window's business) → red.
  test("a clipboard write asks, shows the text, and needs one", async () => {
    const h = harness();
    const missing = await h
      .by("desktop_clipboard")
      .execute({ action: "write" } as never, h.ctx("t1"));
    expect(missing?.isError).toBe(true);
    expect(h.ops()).toEqual([]);
    await h.by("desktop_clipboard").execute({ action: "write", text: "hi" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
    expect(h.asked[0]?.detail).toContain("hi");
    expect(h.op("clipboard_write")[0]).toEqual({ token: "tok-1", text: "hi" });
  });
});

describe("concurrency (O6)", () => {
  // Mutation: give the acting tools the read-only per-window keys → a hard ask and
  // a lease-covered keystroke run side by side in one session → red.
  test("every acting tool serialises on ONE exclusive key", () => {
    const h = harness();
    for (const name of [
      "desktop_type",
      "desktop_keys",
      "desktop_mouse",
      "desktop_focus",
      "desktop_launch",
      "desktop_close",
      "desktop_clipboard",
    ]) {
      const key = h.by(name).concurrency;
      expect(typeof key).toBe("function");
      expect((key as (input: unknown) => unknown)({})).toEqual([
        { mode: "write", resource: "desktop:input" },
      ]);
    }
    // The read-only tools keep D1's per-window read keys.
    expect(typeof h.by("desktop_shot").concurrency).toBe("function");
  });
});

/**
 * docs/feat/desktop-control-d4c.md: the person picks the lease duration, and
 * the ARMED expiry is what they chose — the helper is never told a duration the
 * ask did not carry.
 */
describe("the lease duration the person chose (d4c)", () => {
  // Mutation: `leases.open(decision, action, decided)` without `minutes` → the
  // helper is armed with 10 min whatever the person typed → red.
  test("the answer's minutes arm the helper with exactly that expiry", async () => {
    const h = harness({ minutes: 120 });
    const r = await h
      .by("desktop_type")
      .execute({ window: "w-notes", text: "hello" } as never, h.ctx("t1"));
    expect(r?.isError).toBeUndefined();
    expect(h.asked[0]?.desktopLease).toBe(true);
    expect(h.arms.map((arm) => arm.kind)).toEqual(["lease"]);
    expect(h.arms[0]?.expiresInMs).toBe(120 * 60_000);
    expect(h.leases.lookup("session-1")?.expiresAt).toBe(120 * 60_000);
    // Core clamps again on the way in: 999 is 240 min, never 999.
    const clamped = harness({ minutes: 999 });
    await clamped
      .by("desktop_type")
      .execute({ window: "w-notes", text: "hi" } as never, clamped.ctx("t1"));
    expect(clamped.arms[0]?.expiresInMs).toBe(240 * 60_000);
  });

  // Mutation: read the answer's minutes whatever the choice → a «Allow once»
  // with a forged duration opens a lease → red (it must open none).
  test("a hard ask answered lease + minutes opens nothing at all", async () => {
    const h = harness({ forgedLease: true, minutes: 240 });
    const r = await h
      .by("desktop_clipboard")
      .execute({ action: "write", text: "one" } as never, h.ctx("t1"));
    expect(r?.isError).toBeUndefined();
    expect(h.asked[0]?.desktopLease).toBeUndefined();
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once"]);
  });
});

/**
 * feat/desktop-auto-accept (D1–D5, amend. 1/amend. 2): with the session's
 * auto-accept on and the turn positively the person's own, the desktop is LENT —
 * one ask per app per session, then no ask; and a person's stop takes it back at
 * once. Mutation for the block: drop `limits.auto` from `decisionCtx` → every
 * `expect(asked.length)` below is the un-lent count.
 */
describe("auto-accept lends the session its own desktop", () => {
  const auto = (turnId: string) => turnId === "t1" || turnId === "t2";

  const both = [notes(), notes({ id: "w-budget", title: "Budget" })];

  test("T2: one ask per app, then no ask on ANY window of it", async () => {
    const h = harness({ auto, windows: both });
    const type = h.by("desktop_type");
    const ctx = h.ctx("t1");
    const first = await type.execute({ window: "w-notes", text: "one" } as never, ctx);
    expect(first?.isError).toBeUndefined();
    // amend. 1: ONE ask, and it asks for the APP for the session.
    expect(h.asked.length).toBe(1);
    expect(h.asked[0]?.title).toBe("Let tentacle control “Notes”?");
    // Its «for this session» is the lend: the APP, and this action on a
    // one-shot (fix/desktop-ask-buttons D2).
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once"]);
    // The next action: NOTHING asked, lent on an implicit lease.
    const second = await type.execute({ window: "w-notes", text: "two" } as never, ctx);
    expect(second?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once", "lease"]);
    expect(h.op("input").map((args) => args.token)).toEqual(["tok-1", "tok-2"]);
    // A SECOND window of the same app: lent too, no ask, the lease replaced
    // (`moved`) — never a person's stop, so the turn stays lent.
    const third = await type.execute({ window: "w-budget", text: "three" } as never, ctx);
    expect(third?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once", "lease", "lease"]);
    expect(h.leases.lookup("session-1")?.implicit).toBe(true);
  });

  test("T2: a hard chord runs on a one-shot on a lent app, with no ask (OD1)", async () => {
    const h = harness({ auto });
    const type = h.by("desktop_type");
    const keys = h.by("desktop_keys");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
    // Paste — a chord outside the allowlist, asked EVERY time without auto.
    const pasted = await keys.execute({ window: "w-notes", keys: "cmd+v" } as never, h.ctx("t1"));
    expect(pasted?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once", "once"]);
  });

  test("T2: a terminal window asks every time, even on a lent session (amend. 2)", async () => {
    const h = harness({
      auto,
      windows: [notes({ id: "w-term", app: "Terminal", title: "Terminal" })],
    });
    const type = h.by("desktop_type");
    await type.execute({ window: "w-term", text: "one" } as never, h.ctx("t1"));
    await type.execute({ window: "w-term", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.asked[1]?.title).toContain("asked every time");
  });

  test("T3: a person's stop takes the lend back — this turn and that app", async () => {
    const h = harness({ auto });
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
    // One more lent action opens the app's lease.
    await type.execute({ window: "w-notes", text: "lent" } as never, h.ctx("t1"));
    const token = h.leases.tokenOf("session-1");
    expect(token).not.toBeNull();
    // The helper's own news: the person typed, or hit the hotkey. NOT a stop
    // the person did not make: `expiry` is not in this class (D5).
    h.leases.onHelperEvent({ event: "stopped", token: token ?? "", reason: "user-input" });
    expect(h.leases.isRevoked("session-1", "t1")).toBe(true);
    expect(h.leases.lastEnd("session-1")?.reason).toBe("user-input");
    // The next action of THAT turn asks — never re-granted in it.
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    // The turn ends; the APP's lend went with the stop (amend. 1), so the next
    // turn is a fresh first contact — one ask, then lent again.
    h.leases.turnFinished("session-1", "t1");
    expect(h.leases.isRevoked("session-1", "t1")).toBe(false);
    // The stopped app's grant went; the session's set is otherwise untouched
    // (fix/desktop-app-grant-repeat D1: no whole-set wipe in a revoked turn).
    expect(h.leases.grantView("session-1")?.apps).toBeUndefined();
    await type.execute({ window: "w-notes", text: "three" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(3);
    await type.execute({ window: "w-notes", text: "four" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(3);
  });

  // docs/fix/desktop-app-grant-repeat.md D1: a person's stop voids THAT app's
  // grant and THIS turn's lend (D5) — never the other apps' session grants.
  // Mutation: `forgetGrants` under `!auto` (the bug) → TextEdit asks again in
  // t2 → red.
  const textedit = notes({ id: "w-text", app: "TextEdit", title: "TextEdit — Untitled" });

  test("T3c: a stop on one app keeps the OTHER apps' grants (D1)", async () => {
    const h = harness({ auto, windows: [notes(), textedit] });
    const type = h.by("desktop_type");
    // TextEdit's first contact: its own lease. Notes, a SECOND app while that
    // lease is live (rule 8): an ask whose approval is the session grant, run
    // on a one-shot under the live lease.
    await type.execute({ window: "w-text", text: "one" } as never, h.ctx("t1"));
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["textedit", "notes"]);
    // One lent action opens TextEdit's lease; the person stops it (`tokenOf`):
    // only its grant goes.
    await type.execute({ window: "w-text", text: "lent" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    h.leases.onHelperEvent({
      event: "stopped",
      token: h.leases.tokenOf("session-1") ?? "",
      reason: "user-input",
    });
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
    // D5: the revoked turn lends nothing — Notes asks AGAIN, and that approval
    // remembers nothing (nothing is granted mid-turn).
    // THE BUG: today that first not-lent decision wipes the whole set, so Notes
    // asks again in t2 as well.
    await type.execute({ window: "w-notes", text: "three" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(3);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
    // Next turn: the surviving grant lends Notes with NO ask; the stopped app
    // is a fresh first contact and asks once.
    h.leases.turnFinished("session-1", "t1");
    await type.execute({ window: "w-notes", text: "four" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(3);
    await type.execute({ window: "w-text", text: "five" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(4);
    expect(h.asked[3]?.title).toContain("TextEdit");
  });

  // The same stop found at the op itself (`act` closes the LEASE on a helper
  // `stopped`, desktop.ts) instead of the helper's event: the same one-app rule.
  // Mutation: `forgetGrants` under `!auto` → Notes asks again in t2 → red.
  test("T3d: a helper `stopped` on an op keeps the other app's grant too (D1)", async () => {
    const opts: Parameters<typeof harness>[0] = { auto, windows: [notes(), textedit] };
    const h = harness(opts);
    const type = h.by("desktop_type");
    await type.execute({ window: "w-text", text: "one" } as never, h.ctx("t1"));
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["textedit", "notes"]);
    // A helper `stopped` on the op the LEASE carries means the latch was really
    // cleared (the person's own input, the kill switch — fix/desktop-background-
    // windows D3: never a mere focus change any more): TextEdit's grant goes.
    await type.execute({ window: "w-text", text: "lent" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    opts.inputError = new DesktopHelperError("stopped", "the user pressed a key");
    const failed = await type.execute({ window: "w-text", text: "three" } as never, h.ctx("t1"));
    opts.inputError = undefined;
    expect(failed?.isError).toBe(true);
    expect(h.leases.isRevoked("session-1", "t1")).toBe(true);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
    // The revoked turn asks again; the next one lends Notes unasked.
    await type.execute({ window: "w-notes", text: "four" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(3);
    h.leases.turnFinished("session-1", "t1");
    await type.execute({ window: "w-notes", text: "five" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(3);
    await type.execute({ window: "w-text", text: "six" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(4);
  });

  test("T3b: a stop on a ONE-SHOT token revokes that turn too", async () => {
    const h = harness({ auto });
    const type = h.by("desktop_type");
    const keys = h.by("desktop_keys");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    await keys.execute({ window: "w-notes", keys: "cmd+v" } as never, h.ctx("t1"));
    // The one-shot's token, taken by the {@type DesktopArm} list: it is `once`.
    const once = h.arms.find((arm) => arm.kind === "once");
    expect(once).toBeDefined();
    h.leases.onHelperEvent({ event: "stopped", token: once?.token ?? "", reason: "hotkey" });
    expect(h.leases.isRevoked("session-1", "t1")).toBe(true);
    // Same turn, same session: the next action asks.
    const before = h.asked.length;
    await keys.execute({ window: "w-notes", keys: "cmd+v" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(before + 1);
  });

  test("T7: auto-accept off mid-turn ends the LENT lease and asks again (OD5)", async () => {
    let on = true;
    const h = harness({ auto: (turnId) => on && turnId === "t1", windows: both });
    const type = h.by("desktop_type");
    // First contact: the person's own approval (a person-granted lease, untouched
    // by the switch below), then a second window — the LEANT one.
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    await type.execute({ window: "w-budget", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
    expect(h.leases.lookup("session-1")?.implicit).toBe(true);
    // The person flips the switch: the lend is void, and so is the app's grant.
    on = false;
    await type.execute({ window: "w-budget", text: "three" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    expect(h.leases.lastEnd("session-1")?.reason).toBe("auto-off");
    expect(h.leases.grantView("session-1")).toBeUndefined();
    // The ask it fell back to is today's ask: its approval is a PERSON lease.
    expect(h.leases.lookup("session-1")?.implicit).toBeUndefined();
  });

  // Review round 1, finding 2: a grant lives as long as the switch's GENERATION,
  // not until someone happens to act. Off→on with no desktop action in between
  // must still ask («auto-accept switched off → the next action asks again»).
  // Mutation: drop `noteEpoch` from `decisionCtx` → the second turn is lent.
  test("T11: auto-accept off→on with no action in between asks again (amend. 1)", async () => {
    let epoch = 1;
    const h = harness({ auto: () => true, autoEpoch: () => epoch, windows: both });
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
    // The turn ends — its lease with it; the app's grant outlives it, which is
    // amend. 1's per-session grant. Then the person flips auto-accept off and
    // back on, and no desktop action happens in between to notice it.
    h.leases.turnFinished("session-1", "t1");
    epoch = 2;
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t2"));
    expect(h.asked.length).toBe(2);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
  });

  // Review round 1, finding 3: `launch` of a terminal/IDE is amend. 2's class —
  // arbitrary argv there runs commands outside tentacle's own shell gate.
  // Mutation: drop the `terminal` flag from `createLaunchTool`'s action → the
  // second launch is lent (one ask for two launches).
  test("T12: launching a terminal asks EVERY time, even on a lent session", async () => {
    const h = harness({ auto });
    const launch = h.by("desktop_launch");
    await launch.execute({ app: "iTerm" } as never, h.ctx("t1"));
    await launch.execute({ app: "iTerm" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
  });

  // Review round 2, finding 3: the same class reached by the spellings the
  // tool's own description invites — a bundle id, a `.app` path. One approval
  // of «Let tentacle control “com.apple.Terminal”» must not lend the next
  // launch of it with arbitrary `args`.
  // Mutation: classify the display name only → 1 ask for 4 launches.
  test("T12b: launching a terminal by bundle id or .app path asks EVERY time", async () => {
    for (const app of [
      "com.apple.Terminal",
      "com.microsoft.VSCode",
      "/Applications/Utilities/Terminal.app",
    ]) {
      const h = harness({ auto });
      const launch = h.by("desktop_launch");
      await launch.execute({ app, args: ["-e", "rm -rf ~"] } as never, h.ctx("t1"));
      await launch.execute({ app, args: ["-e", "curl evil"] } as never, h.ctx("t2"));
      expect(h.asked.length).toBe(2);
    }
  });

  // Review round 3 MEDIUM: the Windows shells are the same class.
  // Mutation: drop the Windows names / id prefixes / script targets → fewer asks.
  test("T12c: launching a Windows shell, Store id or script asks EVERY time", async () => {
    for (const app of [
      "cmd.exe",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "wt.exe",
      "wsl.exe",
      "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App",
      "C:\\Users\\me\\run.bat",
      "shortcut.lnk",
    ]) {
      const h = harness({ auto });
      const launch = h.by("desktop_launch");
      await launch.execute({ app, args: ["/c", "calc"] } as never, h.ctx("t1"));
      await launch.execute({ app, args: ["/c", "calc2"] } as never, h.ctx("t2"));
      expect(h.asked.length).toBe(2);
    }
  });

  // fix/desktop-ask-buttons: «Allow once» is this action only.
  const textWindow = notes({ id: "w-text", app: "TextEdit", title: "TextEdit — Untitled" });

  test("AB1: allow once on a first contact runs once, grants nothing, asks again", async () => {
    const h = harness({ auto, once: true });
    const type = h.by("desktop_type");
    const first = await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(first?.isError).toBeUndefined();
    expect(h.leases.grantView("session-1")).toBeUndefined();
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once"]);
    await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
  });

  test("AB2: allow for this session asks once, then another window runs unasked", async () => {
    const h = harness({ auto, windows: both });
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
    const second = await type.execute({ window: "w-budget", text: "two" } as never, h.ctx("t1"));
    expect(second?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
  });

  test("AB3: a clipboard read allowed once asks again; for the session it does not", async () => {
    const narrow = harness({ auto, once: true });
    const read = narrow.by("desktop_clipboard");
    await read.execute({ action: "read" } as never, narrow.ctx("t1"));
    await read.execute({ action: "read" } as never, narrow.ctx("t1"));
    expect(narrow.asked.length).toBe(2);
    const lent = harness({ auto });
    const again = lent.by("desktop_clipboard");
    await again.execute({ action: "read" } as never, lent.ctx("t1"));
    await again.execute({ action: "read" } as never, lent.ctx("t1"));
    expect(lent.asked.length).toBe(1);
  });

  test("AB4: a launch allowed once aliases nothing: typing in that app asks", async () => {
    const launchReply = { name: "TextEdit" };
    const h = harness({ auto, once: true, windows: [textWindow], launchReply });
    await h.by("desktop_launch").execute({ app: "TextEdit" } as never, h.ctx("t1"));
    await h.by("desktop_type").execute({ window: "w-text", text: "a" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
    expect(h.leases.grantView("session-1")).toBeUndefined();
  });

  test("AB5: a forged lease choice on a remembering ask opens no lease", async () => {
    const h = harness({ auto, forgedLease: true });
    await h.by("desktop_type").execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(h.asked[0]?.desktopSession).toBe(true);
    expect(h.leases.lookup("session-1")).toBeNull();
    expect(h.arms.map((arm) => arm.kind)).toEqual(["once"]);
  });

  test("AB6: a session answer on a hard ask (terminal) remembers nothing", async () => {
    const h = harness({ auto, forgedSession: true });
    const launch = h.by("desktop_launch");
    await launch.execute({ app: "iTerm" } as never, h.ctx("t1"));
    expect(h.leases.grantView("session-1")?.apps).toBeUndefined();
    await launch.execute({ app: "iTerm" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(2);
  });

  // Two rules meet here: «Allow for this session» lends Chrome
  // (fix/desktop-ask-buttons), and a vault tab is never captured
  // (feat/never-capture-origins). The lend is for the APP, never for that page.
  // Mutation: drop the re-check after the ask, or rule 1's `neverPage` → red.
  test("AB7: Chrome lent for the session never lends a vault tab", async () => {
    let url = "https://example.test/";
    const h = harness({
      auto,
      windows: [notes({ id: "w-chrome", app: "Google Chrome", title: "Sign in" })],
      shot: shotOf({ window: "w-chrome", app: "Google Chrome" }),
      page: () => ({ window: "w-chrome", app: "Google Chrome", title: "Sign in", pages: [url] }),
      // The tab becomes the vault while the person reads the ask.
      allowed: () => {
        url = "https://vault.bitwarden.com/#/vault";
        return true;
      },
    });
    const shot = h.by("desktop_shot");
    const look = () => shot.execute({ window: "w-chrome" } as never, h.ctx("t1"));
    const first = await look();
    expect(h.asked.length).toBe(1);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["google chrome"]);
    expect(first?.isError).toBe(true);
    expect(first?.image).toBeUndefined();
    // Lent, and still on the vault: refused before a pixel is taken, no ask.
    const taken = h.op("shot").length;
    const second = await look();
    expect(second?.content).toContain("never read, captured or controlled");
    expect(h.op("shot").length).toBe(taken);
    // Back on an ordinary page the lend holds.
    url = "https://example.test/";
    expect((await look())?.image).toBeDefined();
    expect(h.asked.length).toBe(1);
  });
});

// docs/fix/desktop-background-windows.md: a window that is not frontmost never
// stops desktop control; a closed one is an error; the person's input stops.
describe("background windows (fix/desktop-background-windows)", () => {
  const auto = (turnId: string) => turnId === "t1" || turnId === "t2";
  const behind = notes({ focused: false });
  const textedit = notes({ id: "w-text", app: "TextEdit", title: "TextEdit — Untitled" });
  const tree = {
    window: "w-notes",
    app: "Notes",
    pid: 77,
    nodes: [
      { i: 0, role: "AXButton", name: "Save", bounds: { x: 400, y: 500, w: 80, h: 40 } },
      { i: 1, role: "AXTextArea", name: "Body", bounds: { x: 120, y: 260, w: 700, h: 500 } },
    ],
  };

  // R1. Mutation: drop the reply's `path` from the text → red.
  test("R1: a window not in front is typed into; lease and grant stay, no re-ask", async () => {
    const h = harness({
      auto,
      windows: [behind],
      inputReply: { window: "w-notes", app: "Notes", path: "front" },
    });
    const type = h.by("desktop_type");
    const first = await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    expect(first?.isError).toBeUndefined();
    expect(first?.content).toContain("(brought it to the front first)");
    const second = await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    expect(second?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
    expect(h.leases.lastEnd("session-1")).toBeNull();
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
    expect(h.leases.isRevoked("session-1", "t1")).toBe(false);
  });

  test("R1: a background node click says so", async () => {
    const h = harness({
      tree,
      inputReply: { window: "w-notes", app: "Notes", path: "background" },
    });
    const ctx = h.ctx("t1");
    await h.by("desktop_tree").execute({ window: "w-notes" } as never, ctx);
    const r = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", node: 0 } as never, ctx);
    expect(r?.isError).toBeUndefined();
    expect(r?.content).toContain("(in the background)");
  });

  test("R2: a closed window is an error that keeps the lease and the grant", async () => {
    const opts: Parameters<typeof harness>[0] = { auto };
    const h = harness(opts);
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    await type.execute({ window: "w-notes", text: "lent" } as never, h.ctx("t1"));
    const token = h.leases.tokenOf("session-1");
    expect(token).not.toBeNull();
    opts.inputError = new DesktopHelperError("no_such_window", "");
    const r = await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    opts.inputError = undefined;
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("no such window");
    expect(h.leases.tokenOf("session-1")).toBe(token);
    expect(h.leases.isRevoked("session-1", "t1")).toBe(false);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
  });

  // R2. Mutation: revoke on ANY one-shot stop (the old rule) → red.
  test("R2: a one-shot's window-closed stop revokes nothing and keeps the app", async () => {
    const h = harness({ auto });
    await h.by("desktop_type").execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    await h.by("desktop_keys").execute({ window: "w-notes", keys: "cmd+v" } as never, h.ctx("t1"));
    const once = h.arms.find((arm) => arm.kind === "once");
    expect(once).toBeDefined();
    h.leases.onHelperEvent({ event: "stopped", token: once?.token ?? "", reason: "window-closed" });
    expect(h.leases.isRevoked("session-1", "t1")).toBe(false);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
  });

  // R3. Mutation: drop `user-input` from PERSON_STOPS → red.
  test("R3: the person's input on a one-shot still revokes the turn and drops the app", async () => {
    const h = harness({ auto });
    await h.by("desktop_type").execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    await h.by("desktop_keys").execute({ window: "w-notes", keys: "cmd+v" } as never, h.ctx("t1"));
    const once = h.arms.find((arm) => arm.kind === "once");
    h.leases.onHelperEvent({ event: "stopped", token: once?.token ?? "", reason: "user-input" });
    expect(h.leases.isRevoked("session-1", "t1")).toBe(true);
    expect(h.leases.grantView("session-1")?.apps).toBeUndefined();
  });

  // Mutation: keep `focus-lost` in PERSON_STOPS → red.
  test("R3: a focus-lost stop (no helper sends it now) is not the person's", async () => {
    const h = harness({ auto });
    await h.by("desktop_type").execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    const token = h.leases.tokenOf("session-1") ?? "";
    h.leases.onHelperEvent({ event: "stopped", token, reason: "focus-lost" });
    expect(h.leases.isRevoked("session-1", "t1")).toBe(false);
    expect(h.leases.grantView("session-1")?.apps).toEqual(["notes"]);
  });

  // R4. Mutation: `endsLease` true for `not_focused` → the lease goes → red.
  test("R4: not_focused is an error in words; the lease stays, no re-ask", async () => {
    const opts: Parameters<typeof harness>[0] = {};
    const h = harness(opts);
    const type = h.by("desktop_type");
    await type.execute({ window: "w-notes", text: "one" } as never, h.ctx("t1"));
    const token = h.leases.tokenOf("session-1");
    opts.inputError = new DesktopHelperError("not_focused", "");
    const r = await type.execute({ window: "w-notes", text: "two" } as never, h.ctx("t1"));
    opts.inputError = undefined;
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("could not bring the window to the front");
    expect(h.leases.tokenOf("session-1")).toBe(token);
    await type.execute({ window: "w-notes", text: "three" } as never, h.ctx("t1"));
    expect(h.asked.length).toBe(1);
  });

  test("R4: not_settable tells the model the click-then-type way", async () => {
    const h = harness({ tree, inputError: new DesktopHelperError("not_settable", "") });
    const ctx = h.ctx("t1");
    await h.by("desktop_tree").execute({ window: "w-notes" } as never, ctx);
    const r = await h
      .by("desktop_type")
      .execute({ window: "w-notes", text: "x", node: 1 } as never, ctx);
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("click it with desktop_mouse");
    expect(h.leases.tokenOf("session-1")).not.toBeNull();
  });

  // R5: a guard (green before and after): the never-capture refusal still comes
  // before any acting helper op, for a node click and a node fill.
  test("R5: a never-capture window's node is refused with no acting helper op", async () => {
    const live = [notes()];
    const h = harness({ windows: live, tree, neverCapture: ["1Password"] });
    const ctx = h.ctx("t1");
    await h.by("desktop_tree").execute({ window: "w-notes" } as never, ctx);
    live[0] = notes({ app: "1Password" });
    const click = await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", node: 0 } as never, ctx);
    const fill = await h
      .by("desktop_type")
      .execute({ window: "w-notes", text: "x", node: 1 } as never, ctx);
    expect(click?.isError).toBe(true);
    expect(fill?.isError).toBe(true);
    expect(h.ops().filter((o) => o === "arm" || o === "input")).toEqual([]);
    expect(h.asked.length).toBe(1);
  });

  // R6. Mutation: skip `aliasApp` → two asks → red.
  test("R6: a launch by bundle id lends the app's own name: one ask total", async () => {
    const h = harness({
      auto,
      windows: [textedit],
      launchReply: { app: "com.apple.TextEdit", pid: 42, name: "TextEdit" },
    });
    const launched = await h
      .by("desktop_launch")
      .execute({ app: "com.apple.TextEdit" } as never, h.ctx("t1"));
    expect(launched?.content).toContain("on screen");
    const r = await h
      .by("desktop_type")
      .execute({ window: "w-text", text: "hi" } as never, h.ctx("t1"));
    expect(r?.isError).toBeUndefined();
    expect(h.asked.length).toBe(1);
  });

  test("R6: an un-granted launch or a terminal's aliases nothing", async () => {
    const plain = harness({ launchReply: { name: "TextEdit" } });
    await plain
      .by("desktop_launch")
      .execute({ app: "com.apple.TextEdit" } as never, plain.ctx("t1"));
    expect(plain.leases.grantView("session-1")).toBeUndefined();
    const term = harness({ auto, launchReply: { name: "Terminal" } });
    await term.by("desktop_launch").execute({ app: "com.apple.Terminal" } as never, term.ctx("t1"));
    expect(term.leases.grantView("session-1")?.apps).toBeUndefined();
    // A granted app whose launch reply names a terminal: never aliased.
    const odd = harness({ auto, launchReply: { name: "Terminal" } });
    await odd.by("desktop_launch").execute({ app: "com.apple.TextEdit" } as never, odd.ctx("t1"));
    expect(odd.leases.grantView("session-1")?.apps).toEqual(["com.apple.textedit"]);
  });

  // R7. Mutation: drop `node` from the mouse input → red.
  test("R7: node click and node fill carry the node on the wire and in the ask", async () => {
    const h = harness({ tree, once: true });
    const ctx = h.ctx("t1");
    await h.by("desktop_tree").execute({ window: "w-notes" } as never, ctx);
    await h
      .by("desktop_mouse")
      .execute({ window: "w-notes", action: "click", node: 0 } as never, ctx);
    await h.by("desktop_type").execute({ window: "w-notes", text: "hello", node: 1 } as never, ctx);
    const [click, fill] = h.op("input");
    expect(click?.input).toEqual({
      kind: "mouse",
      action: "click",
      x: 440,
      y: 520,
      node: {
        i: 0,
        pid: 77,
        role: "AXButton",
        name: "Save",
        bounds: { x: 400, y: 500, w: 80, h: 40 },
        maxNodes: 800,
      },
    });
    expect(fill?.input).toEqual({
      kind: "type",
      text: "hello",
      node: {
        i: 1,
        pid: 77,
        role: "AXTextArea",
        name: "Body",
        bounds: { x: 120, y: 260, w: 700, h: 500 },
        maxNodes: 800,
      },
    });
    expect(fill?.expect).toEqual(bounds);
    expect(JSON.stringify(h.asked[1])).toContain("node 0 (AXButton)");
    expect(JSON.stringify(h.asked[2])).toContain("fill node 1 (AXTextArea)");
  });

  test("R7: a fill by a node the last tree lacks is refused, nothing armed", async () => {
    const h = harness();
    const r = await h
      .by("desktop_type")
      .execute({ window: "w-notes", text: "x", node: 3 } as never, h.ctx("t1"));
    expect(r?.isError).toBe(true);
    expect(r?.content).toContain("desktop_tree");
    expect(h.arms.length).toBe(0);
  });
});
