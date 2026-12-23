/**
 * docs/feat/decision-guard.md S5 (D11, R3.2, R4.2): in `guarded` the desktop
 * puts every lend that exists only because the switch is on to the decision
 * guard first, at each site that acts by itself (#1 window acts / `desktop_do`,
 * #3 `desktop_windows`, #5 `desktop_launch`, #6 the clipboard; #2, the dialog's
 * button, is in `desktop-dialog-choice.test.ts`). An allow lends as `on` does;
 * a block is the site's ordinary ask with «Guardrail: <reason>»; the switch and
 * the lease are read again after the guard answers (D2). Each test names the
 * mutation that turns it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import {
  type GuardActionSpec,
  type GuardResult,
  type PermissionRequest,
  type Tool,
  type ToolContext,
  TurnTaints,
  guardReason,
} from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { type DesktopLend, createDesktopToolset } from "../src/desktop.ts";

const bounds = { x: 100, y: 200, w: 800, h: 600 };
const WINDOW = {
  id: "w-edit",
  app: "TextEdit",
  title: "Secret plans.rtf",
  bounds,
  focused: true,
  minimized: false,
};
const node = (i: number, role: string, name = "") => ({
  i,
  depth: 1,
  role,
  name,
  bounds: { x: 120 + i * 10, y: 220, w: 100, h: 30 },
  enabled: true,
  focused: false,
});
const TREE = {
  window: "w-edit",
  app: "TextEdit",
  pid: 7,
  nodes: [
    node(0, "AXWindow", "Secret plans.rtf"),
    node(1, "AXButton", "OK"),
    node(2, "AXTextArea"),
  ],
  truncated: false,
};
const STEPS = [
  { do: "click", node: 1 },
  { do: "type", node: 2, text: "hello" },
  { do: "keys", keys: "enter" },
];

/** No node: needs no tree read first. */
const PLAIN_STEPS = [
  { do: "type", text: "hello" },
  { do: "keys", keys: "enter" },
];

const ALLOW: GuardResult = { verdict: "allow", cause: "model", reason: "", latencyMs: 1 };
const BLOCK: GuardResult = {
  verdict: "block",
  cause: "timeout",
  reason: guardReason("timeout"),
  latencyMs: 2000,
};

interface Over {
  /** What the guard answers (default allow). */
  verdict?: GuardResult;
  /** The guard waits until `release()`. */
  hold?: boolean;
  /** The person's answer to an ask (default yes). */
  allowed?: boolean;
  /** Called on each `input` the helper gets (the args object it was sent). */
  onInput?: (args: Record<string, unknown>, n: number) => void;
  /** The turn's web-read record (turn-taint D3). */
  taint?: TurnTaints;
}

function harness(over: Over = {}) {
  const state = { lend: "guard" as DesktopLend };
  const asked: PermissionRequest[] = [];
  const guarded: GuardActionSpec[] = [];
  const arms: DesktopArm[] = [];
  const inputs: Record<string, unknown>[] = [];
  const plain: string[] = [];
  let release: () => void = () => {};
  const gate = over.hold
    ? new Promise<void>((r) => {
        release = r;
      })
    : Promise.resolve();
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      if (op === "windows") return { windows: [WINDOW], displays: [] };
      if (op === "tree") return TREE;
      if (op === "presence") return { onConsole: true, screenLocked: false, hidIdleMs: 1 };
      if (op === "input") {
        over.onInput?.(args, inputs.length);
        inputs.push(args);
        return { path: "background" };
      }
      if (op === "clipboard_read") {
        plain.push(op);
        return { text: "copied" };
      }
      if (op === "clipboard_write" || op === "launch") {
        plain.push(op);
        return op === "launch" ? { name: "Notes" } : {};
      }
      return {};
    },
  };
  const leases = new DesktopLeases({
    now: () => 0,
    arm: (arm) => {
      arms.push(arm);
      return backend.call("arm", { ...arm });
    },
    disarm: () => {},
    token: () => `tok-${arms.length + 1}`,
    schedule: () => 1,
    unschedule: () => {},
  });
  const set = createDesktopToolset({
    backend,
    neverCapture: [],
    leases,
    actions: true,
    // Under auto-accept, the person's own turn: ordinary apps, the screen and the
    // clipboard go alone (P4 c) — so every act here is a lend only the switch makes.
    autoAllowApps: true,
    now: () => 0,
    sleep: async () => {},
    ...(over.taint !== undefined ? { taint: over.taint } : {}),
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req) => {
      asked.push(req);
      const allowed = over.allowed ?? true;
      return { allowed, ...(allowed ? { scope: "once" } : {}) } as never;
    },
    auto: () => true,
    own: () => true,
    local: () => true,
    lend: () => state.lend,
    guard: async (action) => {
      guarded.push(action);
      await gate;
      return over.verdict ?? ALLOW;
    },
  });
  const run = (name: string, input: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name) as Tool<never> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(
      input as never,
      {
        sessionId: "s1",
        turnId: "t1",
        toolCallId: "c1",
        signal: new AbortController().signal,
        env: {},
      } as unknown as ToolContext,
    );
  };
  return {
    state,
    asked,
    guarded,
    arms,
    inputs,
    plain,
    set,
    run,
    release: () => release(),
  };
}

const guardLine = `Guardrail: ${guardReason("timeout")}`;

describe("S5 site #1: a window act / `desktop_do` in `guarded`", () => {
  test("allow → lent with no ask; the guard saw every step, the app and never a title (R4.2)", async () => {
    // Mutation: `decideGuarded` returning `live` before the guard → no guard call (red).
    const h = harness();
    await h.run("desktop_tree", { window: "w-edit" });
    const r = await h.run("desktop_do", { window: "w-edit", steps: STEPS, look: "none" });
    expect(r.isError).toBeUndefined();
    expect(h.asked).toEqual([]);
    expect(h.inputs).toHaveLength(3);
    // The tree read is a lend too: its guard call comes first, then the batch's.
    const batch = h.guarded.at(-1);
    expect(batch?.kind).toBe("desktop_action");
    expect(batch?.facts).toMatchObject({ app: "TextEdit", allApps: true });
    const steps = (batch?.args as { steps: { input: { kind: string; text?: string } }[] }).steps;
    expect(steps.map((s) => s.input.kind)).toEqual(["mouse", "type", "keys"]);
    expect(steps[1]?.input.text).toBe("hello");
    expect(JSON.stringify(h.guarded)).not.toContain("Secret plans");
  });

  test("block → the ordinary window ask with «Guardrail: <reason>»; nothing sent before the yes", async () => {
    // Mutation: drop the `guard` reason on the held ask → no Guardrail line (red).
    const h = harness({ verdict: BLOCK, allowed: false });
    const r = await h.run("desktop_do", { window: "w-edit", steps: PLAIN_STEPS, look: "none" });
    expect(r.isError).toBe(true);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]?.detail ?? "").toContain(guardLine);
    expect(h.inputs).toEqual([]);
    expect(h.arms).toEqual([]);
  });

  test("an allow covers only the steps it saw: changed steps stop the batch (R4.2)", async () => {
    // Mutation: drop the hash check before step k > 0 → all 3 steps run (red).
    const h = harness({
      onInput: (args, n) => {
        if (n === 0) (args.input as Record<string, unknown>).kind = "changed";
      },
    });
    await h.run("desktop_tree", { window: "w-edit" });
    const r = await h.run("desktop_do", { window: "w-edit", steps: STEPS, look: "none" });
    expect(h.inputs).toHaveLength(1);
    expect(r.content).toContain("the steps changed after the guardrail's check");
  });

  test("D2: the switch goes off during the await → an allow is not used, the person is asked", async () => {
    // Mutation: neither the context nor the mode read again after the guard → lent unasked (red).
    const h = harness({ hold: true, allowed: false });
    const pending = h.run("desktop_do", { window: "w-edit", steps: PLAIN_STEPS, look: "none" });
    for (let i = 0; i < 50 && h.guarded.length === 0; i += 1) await Bun.sleep(1);
    expect(h.guarded).toHaveLength(1);
    h.state.lend = "unavailable";
    h.release();
    const r = await pending;
    expect(r.isError).toBe(true);
    expect(h.asked).toHaveLength(1);
    // The switch is off: no guard line, the plain ask.
    expect(h.asked[0]?.detail ?? "").not.toContain("Guardrail");
    expect(h.inputs).toEqual([]);
  });

  test("D2: the switch goes to plain `on` during the await → a block is not used, lent as `on`", async () => {
    // Mutation: the mode not read again after the guard (`now` = the first) → asked (red).
    const h = harness({ hold: true, verdict: BLOCK });
    const pending = h.run("desktop_clipboard", { action: "write", text: "hi" });
    for (let i = 0; i < 50 && h.guarded.length === 0; i += 1) await Bun.sleep(1);
    expect(h.guarded).toHaveLength(1);
    h.state.lend = "auto";
    h.release();
    const r = await pending;
    expect(r.isError).toBeUndefined();
    expect(h.asked).toEqual([]);
    expect(h.plain).toEqual(["clipboard_write"]);
  });

  test("D2: the decision itself is made again after the await (the turn read the web meanwhile)", async () => {
    // Mutation: reuse the FIRST read after the guard (`again = first`) → the allow
    // writes the clipboard unasked though the turn is tainted now (red).
    const taint = new TurnTaints();
    const h = harness({ hold: true, allowed: false, taint });
    const pending = h.run("desktop_clipboard", { action: "write", text: "hi" });
    for (let i = 0; i < 50 && h.guarded.length === 0; i += 1) await Bun.sleep(1);
    expect(h.guarded).toHaveLength(1);
    taint.mark("s1", "t1", "evil.example");
    h.release();
    const r = await pending;
    expect(r.isError).toBe(true);
    expect(h.plain).toEqual([]);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]?.detail ?? "").not.toContain("Guardrail");
  });

  test("a Stop during the await → nothing is armed, nothing sent", async () => {
    const h = harness({ hold: true });
    const pending = h.run("desktop_do", { window: "w-edit", steps: PLAIN_STEPS, look: "none" });
    for (let i = 0; i < 50 && h.guarded.length === 0; i += 1) await Bun.sleep(1);
    h.set.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" });
    h.release();
    const r = await pending;
    expect(r.isError).toBe(true);
    expect(h.arms).toEqual([]);
    expect(h.inputs).toEqual([]);
  });

  test("plain `on` (`lend: auto`) never asks the guard; `unavailable` lends nothing", async () => {
    const on = harness();
    on.state.lend = "auto";
    await on.run("desktop_do", { window: "w-edit", steps: PLAIN_STEPS, look: "none" });
    expect(on.guarded).toEqual([]);
    expect(on.asked).toEqual([]);
    expect(on.inputs).toHaveLength(2);

    const none = harness({ allowed: false });
    none.state.lend = "unavailable";
    await none.run("desktop_do", { window: "w-edit", steps: PLAIN_STEPS, look: "none" });
    expect(none.guarded).toEqual([]);
    expect(none.asked).toHaveLength(1);
    expect(none.inputs).toEqual([]);
  });
});

describe("S5 sites #3, #5, #6: each one's ordinary ask on a block", () => {
  const SITES: readonly (readonly [string, string, Record<string, unknown>, string])[] = [
    ["#3 desktop_windows", "desktop_windows", {}, "list_windows"],
    ["#5 desktop_launch", "desktop_launch", { app: "Notes" }, "launch"],
    ["#6 clipboard read", "desktop_clipboard", { action: "read" }, "clipboard_read"],
    ["#6 clipboard write", "desktop_clipboard", { action: "write", text: "hi" }, "clipboard_write"],
  ];
  for (const [label, tool, input, op] of SITES) {
    test(`${label}: allow → done unasked; block → the ask with its Guardrail line, nothing done`, async () => {
      // Mutation: the site decides with a bare `decisionCtx` + `decideDesktopAction`
      // (no `decideGuarded`) → no guard call, done unasked on a block (red).
      const yes = harness();
      const done = await yes.run(tool, input);
      expect(done.isError).toBeUndefined();
      expect(yes.asked).toEqual([]);
      expect(yes.guarded.map((g) => g.tool)).toEqual([op]);

      const no = harness({ verdict: BLOCK, allowed: false });
      const held = await no.run(tool, input);
      expect(held.isError).toBe(true);
      expect(no.asked).toHaveLength(1);
      expect(no.asked[0]?.detail ?? "").toContain(guardLine);
      expect(no.plain).toEqual([]);
      expect(no.arms).toEqual([]);
    });
  }

  test("#6 write: the guard sees the text to copy", async () => {
    const h = harness();
    await h.run("desktop_clipboard", { action: "write", text: "send to x@y" });
    expect(h.guarded[0]?.args).toEqual({ text: "send to x@y" });
  });
});
