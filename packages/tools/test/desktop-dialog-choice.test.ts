/**
 * A click, a key or a text that presses a dialog's button
 * (docs/fix/desktop-sheet-dialog.md D6, T6 and T7). The fake helper keeps the
 * real one's rule: it refuses `dialog_choice` unless the input names exactly the
 * button(s) it would press, and it records what was REALLY pressed.
 */
import { describe, expect, test } from "bun:test";
import {
  type DesktopDialogButton,
  type GuardActionSpec,
  type GuardResult,
  type PermissionRequest,
  type PermissionRequester,
  type Tool,
  type ToolContext,
  TurnTaints,
  guardReason,
} from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";
import { DesktopHelperError, type DesktopHelperOp } from "../src/desktop-wire.ts";
import { type DesktopLend, createDesktopToolset } from "../src/desktop.ts";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const bounds = { x: 0, y: 0, w: 800, h: 600 };
const TEXT = "Do you want to keep this new document “Untitled.rtf”?";

type Button = DesktopDialogButton;
/** The alert's buttons. The rule reads `cancel`, never these titles. */
const button = (label: string, over: Partial<Button> = {}): Button => ({
  label,
  id: "",
  default: false,
  cancel: false,
  ...over,
});
const DELETE = button("Delete");
const CANCEL = button("Abbrechen", { cancel: true });
/** What the second send names: everything the decision was made on. */
const naming = (...presses: Button[]) => ({ dialog: "", buttons: 3, presses });

interface Input {
  readonly kind: string;
  readonly chords?: readonly string[];
  readonly choice?: { readonly presses: readonly Button[] };
}

interface Over {
  /** The button(s) the n-th `input` would press; `null`: no dialog is involved. */
  presses?: (n: number) => readonly Button[] | null;
  /** `keys`: how many chords were posted before the refused one. */
  done?: number;
  allowed?: boolean;
  /** Answer «Allow once» instead of the lease. */
  once?: boolean;
  auto?: () => boolean;
  /** decision-guard D11: the lend's mode and the guard (S5 site #2). */
  lend?: () => DesktopLend;
  guard?: (action: GuardActionSpec) => Promise<GuardResult>;
  /** Once the dialog is open, this turn has read a web page. */
  web?: boolean;
  /** The surface has no one to ask. */
  noAsk?: boolean;
  /** The app of the window (its page is an ordinary one, its browser's). */
  app?: string;
  /** Something that happens while the n-th `input` runs. */
  during?: (n: number, leases: DesktopLeases) => void;
}

function harness(over: Over = {}) {
  const asked: PermissionRequest[] = [];
  const arms: DesktopArm[] = [];
  const inputs: { token: unknown; input: Input }[] = [];
  const pressed: string[] = [];
  const presses = over.presses ?? (() => [DELETE]);
  /** Off while a test opens its lease with an ordinary click. */
  const dialog = { open: false };
  let n = 0;
  const app = over.app ?? "TextEdit";
  const call = async (op: DesktopHelperOp, args: Record<string, unknown>): Promise<unknown> => {
    if (op === "windows") {
      const window = { id: "972", app, title: "Untitled.rtf", bounds };
      return { windows: [{ ...window, focused: true, minimized: false }], displays: [] };
    }
    if (op === "shot") return { window: "972", app, data: PNG, width: 800, height: 600 };
    if (op === "tree") {
      const button = { i: 1, depth: 1, role: "AXButton", name: "Delete", bounds };
      return { window: "972", app, pid: 7, nodes: [button], truncated: false };
    }
    if (op !== "input") return {};
    const input = args.input as Input;
    inputs.push({ token: args.token, input });
    if (!dialog.open) return {};
    const at = n++;
    over.during?.(at, leases);
    const now = presses(at);
    const would = now === null ? null : naming(...now);
    if (JSON.stringify(input.choice ?? null) !== JSON.stringify(would)) {
      throw new DesktopHelperError("dialog_choice", "", {
        ...naming(...(now ?? [])),
        text: TEXT,
        ...(over.done !== undefined ? { done: over.done } : {}),
      });
    }
    pressed.push(...(now ?? []).map((b) => b.label));
    return { path: "front" };
  };
  const leases: DesktopLeases = new DesktopLeases({
    now: () => 0,
    arm: (arm) => {
      arms.push(arm);
      return call("arm", {});
    },
    disarm: () => {},
    token: () => `tok-${arms.length + 1}`,
    schedule: () => 1,
    unschedule: () => {},
  });
  const ask: PermissionRequester = async (req) => {
    asked.push(req);
    const allowed = !dialog.open || (over.allowed ?? true);
    return {
      allowed,
      ...(allowed ? { scope: req.desktopSession === true ? "session" : "once" } : {}),
      ...(allowed && req.desktopLease === true && over.once !== true ? { choice: "lease" } : {}),
    } as never;
  };
  const taint = new TurnTaints();
  const set = createDesktopToolset({
    backend: { call },
    taint,
    neverCapture: [],
    leases,
    actions: true,
    now: () => 0,
    sleep: async () => {},
  });
  const toolsWith = (asker: PermissionRequester | undefined) =>
    set.tools({
      maxEdge: 1568,
      maxImageBytes: 5_000_000,
      ...(asker !== undefined ? { ask: asker } : {}),
      ...(over.auto !== undefined ? { auto: over.auto } : {}),
      ...(over.lend !== undefined ? { lend: over.lend } : {}),
      ...(over.guard !== undefined ? { guard: over.guard } : {}),
    });
  const run = async (name: string, input: Record<string, unknown>) => {
    const tools = toolsWith(over.noAsk === true && dialog.open ? undefined : ask);
    const tool = tools.find((t) => t.name === name) as Tool<never> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(
      { window: "972", ...input } as never,
      {
        sessionId: "s1",
        turnId: "t1",
        toolCallId: "c1",
        signal: new AbortController().signal,
        env: {},
        images: {
          putTool: async () => {
            const v = {
              ref: { id: "ab", mimeType: "image/png", size: 1 },
              width: 800,
              height: 600,
            };
            return { high: v, low: v, label: "x" };
          },
        },
      } as unknown as ToolContext,
    );
  };
  /** Look, then lend the window with one ordinary click; then the dialog opens. */
  const lend = async (): Promise<void> => {
    await run("desktop_shot", {});
    await run("desktop_tree", {});
    const r = await run("desktop_mouse", { action: "click", at: { x: 5, y: 5 } });
    if (r.isError === true) throw new Error(r.content);
    asked.length = 0;
    inputs.length = 0;
    dialog.open = true;
    if (over.web === true) taint.mark("s1", "t1", "evil.example");
  };
  return { asked, arms, inputs, pressed, leases, run, lend };
}

/** The four ways an input reaches a dialog's button. */
const WAYS: readonly (readonly [string, string, Record<string, unknown>])[] = [
  ["a click at a point", "desktop_mouse", { action: "click", at: { x: 158, y: 367 } }],
  ["a click on a node", "desktop_mouse", { action: "click", node: 1 }],
  ["enter", "desktop_keys", { keys: "enter" }],
  ["a text with a newline", "desktop_type", { text: "bye\n" }],
];

describe("a delete choice under a live lease (T6)", () => {
  for (const [way, tool, input] of WAYS) {
    // Mutation: send `choice` again without deciding → no ask, and Delete pressed → red.
    test(`${way}: one ask, then exactly one press on a fresh one-shot`, async () => {
      const h = harness();
      await h.lend();
      const lease = h.leases.tokenOf("s1");
      const r = await h.run(tool, input);
      expect(r.isError).toBeUndefined();
      expect(h.asked.map((a) => a.title)).toEqual([
        "Choose “Delete” in “TextEdit” · asked every time",
      ]);
      expect(h.asked[0]?.desktopLease).toBeUndefined();
      expect(h.pressed).toEqual(["Delete"]);
      expect(h.inputs.map((i) => i.input.choice)).toEqual([undefined, naming(DELETE)]);
      expect(h.inputs[0]?.token).toBe(lease);
      expect(h.inputs[1]?.token).not.toBe(lease);
      expect(h.arms.at(-1)?.kind).toBe("once");
      // The lease the person gave is untouched.
      expect(h.leases.tokenOf("s1")).toBe(lease);
    });

    test(`${way}: declined → nothing is sent again, nothing is pressed`, async () => {
      const h = harness({ allowed: false });
      await h.lend();
      const r = await h.run(tool, input);
      expect(r.isError).toBe(true);
      expect(r.content).toContain("the user declined");
      expect(h.inputs.length).toBe(1);
      expect(h.pressed).toEqual([]);
    });
  }

  test("no one can be asked → nothing is pressed", async () => {
    const h = harness({ noAsk: true });
    await h.lend();
    const r = await h.run("desktop_keys", { keys: "enter" });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("no one can be asked");
    expect(h.pressed).toEqual([]);
  });

  test("Cancel: no ask, one resend on the lease's own token", async () => {
    const h = harness({ presses: () => [CANCEL] });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.isError).toBeUndefined();
    expect(h.asked).toEqual([]);
    expect(h.pressed).toEqual(["Abbrechen"]);
    expect(h.inputs.map((i) => i.token)).toEqual([h.leases.tokenOf("s1"), h.leases.tokenOf("s1")]);
  });

  test("Cancel after «Allow once»: the resend gets a new one-shot", async () => {
    const h = harness({ presses: () => [CANCEL], once: true });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.isError).toBeUndefined();
    expect(h.pressed).toEqual(["Abbrechen"]);
    expect(h.inputs[0]?.token).not.toBe(h.inputs[1]?.token);
  });

  // Mutation: send the resend on a lease that ended meanwhile → red.
  test("the lease ended between the two sends: nothing more is sent", async () => {
    const h = harness({
      presses: () => [CANCEL],
      during: (_n, leases) => leases.close("s1", "stop"),
    });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.isError).toBe(true);
    expect(h.inputs.length).toBe(1);
    expect(h.pressed).toEqual([]);
  });
});

// feat/never-capture-origins, review round 6: a browser's own panel may be used, and
// this rule still has the last word. Mutation: skip the dialog rule for it → red.
test("a browser's save panel: the button that discards is asked by its name", async () => {
  const h = harness({ app: "chrome" });
  await h.lend();
  const r = await h.run("desktop_mouse", { action: "click", node: 1 });
  expect(r.isError).toBeUndefined();
  expect(h.asked.at(-1)?.title).toContain("Choose “Delete”");
  expect(h.pressed).toEqual(["Delete"]);
  const no = harness({ app: "chrome", allowed: false });
  await no.lend();
  await no.run("desktop_mouse", { action: "click", node: 1 });
  expect(no.pressed).toEqual([]);
});

describe("one round only (T6)", () => {
  // Mutation: loop on every `dialog_choice` → an approval for one button presses another → red.
  test("the dialog changed while the person decided: an error, nothing pressed", async () => {
    const h = harness({ presses: (n) => (n === 0 ? [DELETE] : [button("Erase Disk")]) });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("the dialog changed — nothing more was done, look again");
    expect(h.asked.length).toBe(1);
    expect(h.inputs.length).toBe(2);
    expect(h.pressed).toEqual([]);
  });

  // Mutation: name the titles only in the second send → red.
  test("the same title on another button is another button", async () => {
    const other = { ...CANCEL, cancel: false };
    const h = harness({ presses: (n) => (n === 0 ? [CANCEL] : [other]) });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.content).toContain("the dialog changed");
    expect(h.pressed).toEqual([]);
  });

  test("the dialog closed while the person decided: an error, nothing pressed", async () => {
    const h = harness({ presses: (n) => (n === 0 ? [DELETE] : null) });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.content).toContain("the dialog changed");
    expect(h.pressed).toEqual([]);
  });

  test("keys resume after the chords already posted", async () => {
    const h = harness({ done: 2 });
    await h.lend();
    await h.run("desktop_keys", { keys: "down down enter" });
    expect(h.inputs.map((i) => i.input.chords)).toEqual([["down", "down", "enter"], ["enter"]]);
  });

  test("declined after some chords: the model is told they were pressed", async () => {
    const h = harness({ done: 2, allowed: false });
    await h.lend();
    const r = await h.run("desktop_keys", { keys: "down down enter" });
    expect(r.content).toContain("the user declined");
    expect(r.content).toContain("the first 2 keys were already pressed");
  });
});

describe("auto mode goes by itself (the owner, 18/12)", () => {
  test("no ask, one resend", async () => {
    const h = harness({ auto: () => true });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.isError).toBeUndefined();
    expect(h.asked).toEqual([]);
    expect(h.pressed).toEqual(["Delete"]);
  });

  // Mutation: decide with the context of the first send → red.
  test("switched off between the two sends: it asks", async () => {
    let on = true;
    const h = harness({
      auto: () => on,
      during: () => {
        on = false;
      },
    });
    await h.lend();
    await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(h.asked.map((a) => a.title)).toEqual([
      "Choose “Delete” in “TextEdit” · asked every time",
    ]);
  });
});

describe("a turn that read the web (the owner, 18/12, OD2 = B)", () => {
  const DONT_SAVE = button("削除", { id: "DontSaveButton" });

  // Mutation: decide the web before auto → red.
  for (const [way, tool, input] of WAYS) {
    for (const one of [DELETE, DONT_SAVE]) {
      test(`auto on, ${way}, ${one.id || "a confirmation"}: no ask, pressed`, async () => {
        const h = harness({ auto: () => true, web: true, presses: () => [one] });
        await h.lend();
        const r = await h.run(tool, input);
        expect(r.isError).toBeUndefined();
        expect(h.asked).toEqual([]);
        expect(h.pressed).toEqual([one.label]);
      });
    }
  }

  // Mutation: no `afterWeb` with auto off → red.
  test("auto off: it asks, naming the page", async () => {
    const h = harness({ web: true, allowed: false });
    await h.lend();
    await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(h.asked.map((a) => a.title)).toEqual([
      "Choose “Delete” in “TextEdit” · asked every time: after reading evil.example",
    ]);
    expect(h.asked[0]?.desktopLease).toBeUndefined();
    expect(h.pressed).toEqual([]);
  });

  test("auto switched off between the two sends: it asks", async () => {
    let on = true;
    const h = harness({
      auto: () => on,
      web: true,
      during: () => {
        on = false;
      },
    });
    await h.lend();
    await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(h.asked).toHaveLength(1);
  });

  // Mutation: skip `afterWeb` under auto everywhere → red.
  test("auto on, a delete that is no dialog's button still asks", async () => {
    const h = harness({ auto: () => true, web: true, allowed: false, presses: () => null });
    await h.lend();
    await h.run("desktop_keys", { keys: "cmd+backspace" });
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]?.title).toContain("after reading evil.example");
    expect(h.inputs).toEqual([]);
  });
});

// docs/fix/desktop-win-window-scope.md, round 4: `ctrl+n` and text in one list. The words
// are the helper's (`Failure::keyboard_left`); here, that the model gets all of them once.
describe("the keys opened another window of the app", () => {
  const moved =
    "the keyboard is now in window 973 of the same app, so nothing more was sent. Do not repeat " +
    "the keys already pressed: look at window 973, then send only the rest to it (the first key " +
    "was already pressed)";
  const during = () => {
    throw new DesktopHelperError("internal", moved);
  };

  test("desktop_keys says where to go on, and tries nothing again by itself", async () => {
    const h = harness({ during });
    await h.lend();
    const r = await h.run("desktop_keys", { keys: "enter h i" });
    expect(r.isError).toBe(true);
    expect(r.content).toContain(moved);
    expect(h.inputs).toHaveLength(1);
  });

  test("a desktop_do step says the same, and no later step runs", async () => {
    const h = harness({ during });
    await h.lend();
    const steps = [
      { do: "keys", keys: "enter h i" },
      { do: "keys", keys: "down" },
    ];
    const r = await h.run("desktop_do", { steps, look: "none" });
    expect(r.content).toContain(moved);
    expect(h.inputs).toHaveLength(1);
  });
});

describe("desktop_do (T7)", () => {
  const steps = [
    { do: "click", node: 1 },
    { do: "keys", keys: "down" },
  ];

  test("an ask stops the batch before that step, and says how to do it", async () => {
    const h = harness();
    await h.lend();
    const r = await h.run("desktop_do", { steps, look: "none" });
    expect(h.asked).toEqual([]);
    expect(h.inputs.length).toBe(1);
    expect(h.pressed).toEqual([]);
    expect(r.content).toContain("did 0 of 2 steps");
    expect(r.content).toContain(
      "step 1 presses “Delete” in a dialog: do it alone with desktop_mouse",
    );
  });

  test("a keys step names desktop_keys, and the chords it already pressed", async () => {
    const h = harness({ done: 1 });
    await h.lend();
    const r = await h.run("desktop_do", { steps: [{ do: "keys", keys: "down enter" }] });
    expect(r.content).toContain("do it alone with desktop_keys");
    expect(r.content).toContain("the first key was already pressed");
  });

  test("in auto mode the batch goes on", async () => {
    const h = harness({ auto: () => true, presses: (n) => (n < 2 ? [DELETE] : null) });
    await h.lend();
    const r = await h.run("desktop_do", { steps, look: "none" });
    expect(r.content).toContain("did 2 of 2 steps");
    expect(h.asked).toEqual([]);
    expect(h.pressed).toEqual(["Delete"]);
    expect(h.inputs.length).toBe(3);
  });
});

describe("decision-guard S5 site #2: a destructive button in `guarded`", () => {
  const BLOCK: GuardResult = {
    verdict: "block",
    cause: "timeout",
    reason: guardReason("timeout"),
    latencyMs: 2000,
  };
  test("block → the `hard` dialog ask with its Guardrail line; nothing pressed before the yes", async () => {
    // Mutation: `decideDialogChoice` called bare in `sendInput` (no `decideGuarded`)
    // → pressed with no ask (red).
    const seen: GuardActionSpec[] = [];
    const h = harness({
      auto: () => true,
      lend: () => "guard",
      allowed: false,
      guard: async (action) => {
        seen.push(action);
        return BLOCK;
      },
    });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.isError).toBe(true);
    expect(h.pressed).toEqual([]);
    expect(h.asked.map((a) => a.title)).toEqual([
      "Choose “Delete” in “TextEdit” · asked every time",
    ]);
    expect(h.asked[0]?.detail ?? "").toContain(`Guardrail: ${guardReason("timeout")}`);
    // The window's own lends (the look, the click) were guarded too; ONE for the button.
    const button = seen.filter((a) => a.facts?.dialogChoice === true);
    expect(button).toHaveLength(1);
    expect(button[0]?.args).toMatchObject({ buttons: "“Delete”" });
    expect(button[0]?.facts).toMatchObject({ app: "TextEdit" });
  });

  test("allow → pressed with no ask, as under `on`", async () => {
    const h = harness({
      auto: () => true,
      lend: () => "guard",
      guard: async () => ({ verdict: "allow", cause: "model", reason: "", latencyMs: 1 }),
    });
    await h.lend();
    const r = await h.run("desktop_mouse", { action: "click", node: 1 });
    expect(r.isError).toBeUndefined();
    expect(h.asked).toEqual([]);
    expect(h.pressed).toEqual(["Delete"]);
  });
});
