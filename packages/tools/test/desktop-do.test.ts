/**
 * `desktop_do` (docs/feat/desktop-act-observe.md): batched steps on ONE window, ONE
 * decision, stop on failure or an unexpected change, the tree DIFF in the same
 * result. Every case names the mutation that makes it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import {
  type PermissionRequest,
  type PermissionRequester,
  type Tool,
  type ToolContext,
  type ToolImagePut,
  type ToolImageStore,
  encodePng,
} from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import { DesktopHelperError, type DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const bounds = { x: 100, y: 200, w: 800, h: 600 };
const win = (over: Record<string, unknown> = {}) => ({
  id: "w-edit",
  app: "TextEdit",
  title: "Untitled",
  bounds,
  focused: true,
  minimized: false,
  ...over,
});
const node = (i: number, role: string, name = "", extra: Record<string, unknown> = {}) => ({
  i,
  depth: 1,
  role,
  name,
  bounds: { x: 120 + i * 10, y: 220, w: 100, h: 30 },
  enabled: true,
  focused: false,
  ...extra,
});
const TREE_PID = 4242;
const treeOf = (nodes: unknown[], app = "TextEdit") => ({
  window: "w-edit",
  app,
  pid: TREE_PID,
  nodes,
  truncated: false,
});
const BASE = [
  node(0, "AXWindow", "Untitled"),
  node(1, "AXButton", "OK"),
  node(2, "AXTextArea", "body"),
];
const AFTER = [
  node(0, "AXWindow", "Untitled"),
  node(1, "AXButton", "OK"),
  node(2, "AXTextArea", "body", { value: "hello", focused: true }),
];

const PIXELS = new Uint8Array(800 * 600 * 3).map((_, i) => i % 251);
const PNG_BYTES = encodePng(800, 600, PIXELS, "rgb", (raw) => new Uint8Array(deflateSync(raw)));
const PNG_B64 = Buffer.from(PNG_BYTES).toString("base64");

interface Opts {
  windows?: (n: number) => unknown[];
  trees?: unknown[];
  input?: (args: Record<string, unknown>, n: number) => unknown;
  once?: boolean;
  allowed?: (req: PermissionRequest) => boolean;
  neverCapture?: string[];
  signal?: AbortSignal;
}

function harness(over: Opts = {}) {
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const asked: PermissionRequest[] = [];
  const arms: DesktopArm[] = [];
  const disarmed: string[] = [];
  const puts: ToolImagePut[] = [];
  /** Each wait, with how many arms existed when it began. */
  const sleeps: { ms: number; arms: number }[] = [];
  let windowsN = 0;
  let treeN = 0;
  let inputN = 0;
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "windows") return { windows: over.windows?.(windowsN++) ?? [win()], displays: [] };
      if (op === "tree") {
        const trees = over.trees ?? [treeOf(BASE)];
        return trees[Math.min(treeN++, trees.length - 1)];
      }
      if (op === "shot") {
        return { window: "w-edit", app: "TextEdit", data: PNG_B64, width: 800, height: 600 };
      }
      if (op === "input") return over.input?.(args, inputN++) ?? { path: "background" };
      return {};
    },
  };
  const ask: PermissionRequester = async (req) => {
    asked.push(req);
    const allowed = over.allowed?.(req) ?? true;
    return {
      allowed,
      ...(allowed && req.desktopLease === true && over.once !== true
        ? { choice: "lease" as const }
        : {}),
    } as never;
  };
  const leases = new DesktopLeases({
    now: () => 0,
    arm: (arm) => {
      arms.push(arm);
      return backend.call("arm", { ...arm });
    },
    disarm: (token) => {
      disarmed.push(token);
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
    now: () => 0,
    sleep: async (ms) => {
      sleeps.push({ ms, arms: arms.length });
    },
  });
  const tools = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
  const by = (name: string): Tool<never> => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool as Tool<never>;
  };
  const store: ToolImageStore = {
    putTool: async (input: ToolImagePut) => {
      puts.push(input);
      const v = {
        ref: { id: "cd".repeat(32), mimeType: input.mimeType, size: 1, name: input.label },
        width: input.variants.high.width,
        height: input.variants.high.height,
      };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
  const ctx = (): ToolContext =>
    ({
      sessionId: "session-1",
      signal: over.signal ?? new AbortController().signal,
      env: {},
      toolCallId: "call-1",
      images: store,
      turnId: "turn-1",
    }) as unknown as ToolContext;
  const ops = () => calls.map((c) => c.op);
  const op = (name: DesktopHelperOp) => calls.filter((c) => c.op === name).map((c) => c.args);
  return { calls, asked, arms, disarmed, puts, sleeps, leases, by, ctx, ops, op };
}

type H = ReturnType<typeof harness>;
const run = (h: H, name: string, input: unknown) => h.by(name).execute(input as never, h.ctx());
const look = (h: H) => run(h, "desktop_tree", { window: "w-edit" });
const doIt = (h: H, input: Record<string, unknown>) =>
  run(h, "desktop_do", { window: "w-edit", ...input });
const STEPS3 = [
  { do: "click", node: 1 },
  { do: "type", node: 2, text: "hello" },
  { do: "keys", keys: "enter" },
];
const text = (r: { content: string }): string => r.content;

describe("desktop_do", () => {
  // Mutation: the tool is not registered → red (Red on main: it does not exist).
  test("one ask, three input ops in order with node/expect, then one tree read and the diff", async () => {
    const h = harness({ once: true, trees: [treeOf(BASE), treeOf(AFTER)] });
    await look(h);
    const before = h.asked.length;
    const r = await doIt(h, { steps: STEPS3 });
    expect(h.asked.length - before).toBe(1);
    expect(h.asked.at(-1)?.detail ?? "").toContain("do 3 steps: 1) click node 1");
    const inputs = h.op("input");
    expect(inputs.map((a) => (a.input as { kind: string }).kind)).toEqual([
      "mouse",
      "type",
      "keys",
    ]);
    expect((inputs[0]?.input as { node?: { i: number } }).node?.i).toBe(1);
    expect((inputs[1]?.input as { node?: { i: number } }).node?.i).toBe(2);
    expect(inputs[0]?.expect).toEqual(bounds);
    expect(h.op("tree").length).toBe(2);
    expect(r.isError).toBeUndefined();
    const out = text(r);
    expect(out).toContain("did 3 of 3 steps in TextEdit");
    expect(out).toContain("1 ✓ click node 1");
    expect(out).toContain('~ 2 · AXTextArea "body" = "hello" · focused (was = "", not focused)');
    expect(out).toContain('focus: 2 · AXTextArea "body"');
  });

  // Mutation: arm ONCE for the whole one-shot batch → the 2nd/3rd step reuse a
  // consumed (Windows) token → red.
  test("one-shot: a DIFFERENT armed token per step, each disarmed; a lease: one token for all", async () => {
    const once = harness({ once: true });
    await look(once);
    await doIt(once, { steps: STEPS3, look: "none" });
    const tokens = once.op("input").map((a) => a.token);
    expect(new Set(tokens).size).toBe(3);
    for (const t of tokens) expect(once.disarmed).toContain(t as string);

    const lease = harness();
    await look(lease);
    // An ordinary acting ask opens the lease; the batch then runs on it, unasked.
    await run(lease, "desktop_keys", { window: "w-edit", keys: "enter" });
    const askedBefore = lease.asked.length;
    await doIt(lease, { steps: STEPS3, look: "none" });
    expect(lease.asked.length).toBe(askedBefore);
    expect(new Set(lease.op("input").map((a) => a.token)).size).toBe(1);
    expect(lease.arms.map((a) => a.kind)).toEqual(["lease"]);
  });

  // Mutation: arm step k AFTER its wait (the old order) → the wait runs with no
  // token armed for that step → red.
  test("one-shot: step k's token is armed BEFORE its wait, and given back when the batch stops", async () => {
    const h = harness({ once: true });
    await look(h);
    await doIt(h, {
      steps: [
        { do: "click", node: 1 },
        { do: "keys", keys: "enter", wait: 500 },
      ],
      look: "none",
    });
    // Step 1's token + step 2's token are both armed when step 2's wait begins.
    expect(h.sleeps).toEqual([{ ms: 500, arms: 2 }]);

    // A stop found after the wait (a new window): the pre-armed token is disarmed.
    const gone = harness({
      once: true,
      windows: (n) => (n >= 2 ? [win(), win({ id: "w-save", title: "Save" })] : [win()]),
    });
    await look(gone);
    await doIt(gone, { steps: STEPS3, look: "none" });
    expect(gone.op("input").length).toBe(1);
    expect(gone.arms.length).toBe(2);
    for (const a of gone.arms) expect(gone.disarmed).toContain(a.token);
  });

  // Mutation: `tokenOf(...) !== first.token` → `false` → the person's stop is ignored → red.
  test("the person's stop under a lease between steps ends the batch", async () => {
    let stopAfterInput = false;
    const h: H = harness({
      input: () => {
        if (stopAfterInput) h.leases.close("session-1", "user-input");
        return { path: "background" };
      },
    });
    await look(h);
    await run(h, "desktop_keys", { window: "w-edit", keys: "enter" });
    const before = h.op("input").length;
    stopAfterInput = true;
    const r = await doIt(h, { steps: STEPS3, look: "none" });
    expect(h.op("input").length - before).toBe(1);
    expect(text(r)).toContain("2 ✗ stopped: stopped by the user");
  });

  test("step 2 refused `moved` → step 3 never sent, observation returned, lease kept", async () => {
    const h = harness({
      input: (_a, n) => {
        if (n === 1) throw new DesktopHelperError("moved", "moved");
        return { path: "background" };
      },
      trees: [treeOf(BASE), treeOf(AFTER)],
    });
    await look(h);
    const r = await doIt(h, { steps: STEPS3 });
    expect(h.op("input").length).toBe(2);
    const out = text(r);
    expect(out).toContain("did 1 of 3 steps");
    expect(out).toContain("2 ✗");
    expect(out).toContain("changes (");
    expect(r.isError).toBeUndefined();
    expect(h.leases.tokenOf("session-1")).not.toBeNull();
  });

  // feat/desktop-target-recheck journey. The fake helper keeps a CURRENT tree and
  // applies the helper's rule: same pid, role, name, frame (±1) or `target_changed`.
  // Mutation: `nodeRefOf` omits `name` → (a) is not refused and (b)'s node has no name.
  const recheckHelper = (current: ReturnType<typeof node>[]) => (args: Record<string, unknown>) => {
    const ref = (args.input as { node?: Record<string, unknown> }).node;
    if (ref === undefined) return { path: "background" };
    const now = current.find((n) => n.i === ref.i);
    const differs: string[] = [];
    if (now === undefined) differs.push("gone");
    else {
      if (ref?.pid !== TREE_PID) differs.push("pid");
      if (ref?.role !== now.role) differs.push("role");
      if (ref?.name !== now.name) differs.push("name");
      const b = ref?.bounds as typeof now.bounds | undefined;
      if (
        b === undefined ||
        Math.abs(b.x - now.bounds.x) > 1 ||
        Math.abs(b.y - now.bounds.y) > 1 ||
        Math.abs(b.w - now.bounds.w) > 1 ||
        Math.abs(b.h - now.bounds.h) > 1
      ) {
        differs.push("frame");
      }
    }
    if (differs.length > 0) throw new DesktopHelperError("target_changed", differs.join(", "));
    return { path: "background" };
  };

  test("recheck (a): a changed target is refused `target_changed`, step 2 never sent, lease kept", async () => {
    const current = [node(0, "AXWindow", "Untitled"), node(1, "AXButton", "Cancel")];
    const h = harness({ input: recheckHelper(current), trees: [treeOf(BASE), treeOf(AFTER)] });
    await look(h);
    const r = await doIt(h, {
      steps: [
        { do: "keys", keys: "tab" },
        { do: "click", node: 1 },
        { do: "keys", keys: "enter" },
      ],
    });
    // Step 3 is never sent; step 2 is the refused one.
    expect(h.op("input").length).toBe(2);
    expect(text(r)).toContain("2 ✗");
    expect(text(r)).toContain("that node changed since its desktop_tree (name)");
    expect(text(r)).not.toContain("Cancel");
    expect(r.isError).toBeUndefined();
    expect(h.leases.tokenOf("session-1")).not.toBeNull();
  });

  test("recheck (b): an unchanged target is pressed, with name and pid on the wire", async () => {
    const h = harness({ input: recheckHelper(BASE), trees: [treeOf(BASE), treeOf(AFTER)] });
    await look(h);
    const r = await doIt(h, { steps: [{ do: "click", node: 1 }] });
    expect(text(r)).toContain("1 ✓ click node 1");
    const ref = (h.op("input")[0]?.input as { node?: Record<string, unknown> }).node;
    expect(ref).toMatchObject({ i: 1, role: "AXButton", name: "OK", pid: TREE_PID });
  });

  // Mutation: do not do the recheck on a double click (no node check) → not refused.
  test("recheck (c): a drifted frame (off by > 1) is refused (frame)", async () => {
    const drifted = BASE.map((n) =>
      n.i === 1 ? { ...n, bounds: { ...n.bounds, x: n.bounds.x + 2 } } : n,
    );
    const h = harness({ input: recheckHelper(drifted), trees: [treeOf(BASE), treeOf(AFTER)] });
    await look(h);
    const r = await doIt(h, { steps: [{ do: "click", node: 1 }] });
    expect(text(r)).toContain("(frame)");
  });

  // Mutation: do not close the lease on a dead token → the lease outlives the stop.
  test("step 1 `stopped` → lease closed, no further op, no tree read, isError", async () => {
    const h = harness({
      input: () => {
        throw new DesktopHelperError("stopped", "stopped");
      },
    });
    await look(h);
    const r = await doIt(h, { steps: STEPS3 });
    expect(h.op("input").length).toBe(1);
    expect(h.op("tree").length).toBe(1);
    expect(r.isError).toBe(true);
    expect(h.leases.tokenOf("session-1")).toBeNull();
  });

  // Mutation: drop the `windows` check between steps → 5/6 stop being stops.
  test("a new window of the SAME app stops the batch and is named; another app's does not", async () => {
    const same = harness({
      windows: (n) => (n >= 2 ? [win(), win({ id: "w-save", title: "Save" })] : [win()]),
    });
    await look(same);
    const r = await doIt(same, { steps: STEPS3 });
    expect(same.op("input").length).toBe(1);
    expect(text(r)).toContain("2 ✗ stopped: a new window of TextEdit appeared: window w-save");

    const other = harness({
      windows: (n) => (n >= 2 ? [win(), win({ id: "w-x", app: "Safari", title: "x" })] : [win()]),
    });
    await look(other);
    const r2 = await doIt(other, { steps: STEPS3 });
    expect(other.op("input").length).toBe(3);
    expect(text(r2)).not.toContain("w-x");
  });

  test("bounds change → stop; window gone → stop, no tree read", async () => {
    const moved = harness({
      windows: (n) => (n >= 2 ? [win({ bounds: { ...bounds, x: 400 } })] : [win()]),
    });
    await look(moved);
    const r = await doIt(moved, { steps: STEPS3 });
    expect(moved.op("input").length).toBe(1);
    expect(text(r)).toContain("stopped: the window moved or resized");
    expect(moved.op("tree").length).toBe(2);

    const gone = harness({ windows: (n) => (n >= 2 ? [] : [win()]) });
    await look(gone);
    const r2 = await doIt(gone, { steps: STEPS3 });
    expect(gone.op("input").length).toBe(1);
    expect(text(r2)).toContain("stopped: window closed");
    expect(gone.op("tree").length).toBe(1);
  });

  test("refused with ZERO input/arm calls and zero asks: hard, closing and system chords, terminal, browser, never-capture", async () => {
    const cases: { name: string; steps: unknown[]; windows?: unknown[]; never?: string[] }[] = [
      { name: "hard chord", steps: [{ do: "keys", keys: "cmd+v" }] },
      { name: "closing chord", steps: [{ do: "keys", keys: "cmd+w" }] },
      { name: "system chord", steps: [{ do: "keys", keys: "cmd+tab" }] },
      {
        name: "terminal",
        steps: [{ do: "keys", keys: "enter" }],
        windows: [win({ app: "Terminal" })],
      },
      {
        name: "browser",
        steps: [{ do: "keys", keys: "enter" }],
        windows: [win({ app: "Safari" })],
      },
      { name: "never-capture", steps: [{ do: "keys", keys: "enter" }], never: ["TextEdit"] },
    ];
    for (const c of cases) {
      const h = harness({
        ...(c.windows !== undefined ? { windows: () => c.windows as unknown[] } : {}),
        ...(c.never !== undefined ? { neverCapture: c.never } : {}),
      });
      const r = await doIt(h, { steps: c.steps });
      expect(r.isError, c.name).toBe(true);
      expect(text(r), c.name).toContain("not done");
      expect(h.op("input").length, c.name).toBe(0);
      expect(h.arms.length, c.name).toBe(0);
      expect(h.asked.length, c.name).toBe(0);
    }
  });

  test("a bad step is refused before anything: unknown node, node and at together, at without a shot", async () => {
    const h = harness();
    await look(h);
    const base = h.asked.length;
    for (const steps of [
      [{ do: "click", node: 99 }],
      [{ do: "click", node: 1, at: { x: 1, y: 1 } }],
      [{ do: "click", at: { x: 1, y: 1 } }],
      [{ do: "type", text: "" }],
    ]) {
      const r = await doIt(h, { steps });
      expect(r.isError).toBe(true);
    }
    expect(h.op("input").length).toBe(0);
    expect(h.asked.length).toBe(base);
  });

  // Mutation: the old wording ("wait" listed after the steps) → a model sends {"do":"wait"} → red.
  test('"wait" is a field of a step, not a step: the description says so and the schema refuses it', () => {
    const tool = harness().by("desktop_do");
    expect(tool.description).toContain('there is no "wait" step');
    const parse = (step: unknown) =>
      tool.inputSchema.safeParse({ window: "w-edit", steps: [step] }).success;
    expect(parse({ do: "wait", wait: 500 })).toBe(false);
    expect(parse({ do: "wait" })).toBe(false);
    expect(parse({ do: "keys", keys: "enter", wait: 500 })).toBe(true);
  });

  test("look none → no tree op; no cached tree → the full tree; crop → a shot op and a transient image", async () => {
    const none = harness();
    await look(none);
    await doIt(none, { steps: [{ do: "click", node: 1 }], look: "none" });
    expect(none.op("tree").length).toBe(1);

    const cold = harness();
    // No cached tree: a keys step needs none.
    const r = await doIt(cold, { steps: [{ do: "keys", keys: "enter" }] });
    expect(cold.op("tree").length).toBe(1);
    expect(text(r)).toContain("the window's elements now:");

    const crop = harness();
    await look(crop);
    await run(crop, "desktop_keys", { window: "w-edit", keys: "enter" });
    const shotsBefore = crop.op("shot").length;
    const rc = await doIt(crop, { steps: [{ do: "click", node: 1 }], crop: true });
    expect(crop.op("shot").length - shotsBefore).toBe(1);
    expect(rc.image).toBeDefined();
    expect(crop.puts.length).toBe(1);
    expect(crop.puts[0]?.transient).toBe(true);
    expect(crop.puts[0]?.label).toBe("desktop crop TextEdit");
  });

  // Mutation: do not check the signal between steps → red.
  test("abort between steps → no further op; one-shot disarmed", async () => {
    const abort = new AbortController();
    const h = harness({
      once: true,
      signal: abort.signal,
      input: () => {
        abort.abort();
        return { path: "background" };
      },
    });
    await look(h);
    const r = await doIt(h, { steps: STEPS3 });
    expect(h.op("input").length).toBe(1);
    expect(text(r)).toContain("2 ✗ stopped: aborted");
    for (const a of h.op("input")) expect(h.disarmed).toContain(a.token as string);
  });

  test("a failed tree read after acting still returns the steps, never a thrown error", async () => {
    const h = harness({ trees: [treeOf(BASE), { not: "a tree" }] });
    await look(h);
    const r = await doIt(h, { steps: [{ do: "click", node: 1 }] });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain("1 ✓ click node 1");
    expect(text(r)).toContain("could not read the window's elements");
  });

  test("the model never sees a password field's value, old or new", async () => {
    const pw = (v: string) =>
      treeOf([
        node(0, "AXWindow", "Untitled"),
        node(1, "AXSecureTextField", "pw", { value: v, password: true, focused: v !== "a" }),
      ]);
    const h = harness({ trees: [pw("a"), pw("hunter2")] });
    await look(h);
    const r = await doIt(h, { steps: [{ do: "click", node: 1 }] });
    expect(text(r)).not.toContain("hunter2");
  });

  // Mutation: drop `transient` from desktop_shot's put → a screenshot is written to disk (owner Q6).
  test("desktop_shot's frame is put transient (never on disk)", async () => {
    const h = harness();
    await run(h, "desktop_shot", { window: "w-edit" });
    expect(h.puts.length).toBe(1);
    expect(h.puts[0]?.transient).toBe(true);
  });
});
