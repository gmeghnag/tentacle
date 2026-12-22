import { describe, expect, test } from "bun:test";
import type { BrowserAutoApprove, HubOp } from "@tentacle/browser";
import type {
  PermissionRequest,
  PermissionResponse,
  Tool,
  ToolContext,
  ToolResult,
} from "@tentacle/core";
import { createBrowserToolset } from "../src/browser.ts";

// docs/feat/browser-auto-approve.md D3/D4: the gate raises the SAME ask, marked
// `browserConfigAuto` only when the build's `browser.autoApprove` covers the
// verdict, and says «auto-approved by config» only when the DAEMON's answer
// carries `autoApproved`. Each test names its mutation.

const ctx = (): ToolContext =>
  ({
    sessionId: "session-1",
    signal: new AbortController().signal,
    env: {},
    toolCallId: "call-1",
  }) as unknown as ToolContext;

function hub(facts: Record<string, unknown>) {
  return (op: HubOp): unknown => {
    if (op.op === "claim") return {};
    if (op.op === "open") return { tab: 5, url: "https://a.test/", title: "A", loading: false };
    if ((op.op === "click" || op.op === "type") && op.probe === true) return { facts };
    if (op.op === "click" || op.op === "type") return { facts, typed: "x" };
    return {};
  };
}

function rig(
  facts: Record<string, unknown>,
  level: BrowserAutoApprove | undefined,
  answer: (req: PermissionRequest) => PermissionResponse = () => ({ allowed: true }),
) {
  const asked: PermissionRequest[] = [];
  const set = createBrowserToolset({ backend: { call: async (op) => hub(facts)(op) } });
  const list = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req) => {
      asked.push(req);
      return answer(req);
    },
    ...(level !== undefined ? { autoApprove: level } : {}),
  });
  const exec = (name: string, input: unknown): Promise<ToolResult> => {
    const t = list.find((x) => x.name === name) as Tool<unknown>;
    return t.execute(t.inputSchema.parse(input), ctx());
  };
  return { asked, exec };
}

const SUBMIT = { tag: "button", name: "Go", submits: true };
const ACTIONS: Array<[string, string, unknown, Record<string, unknown>]> = [
  ["a submit click", "browser_click", { tab: 5, ref: "e1" }, SUBMIT],
  [
    "a type with submit",
    "browser_type",
    { tab: 5, ref: "e1", text: "q", submit: true },
    { tag: "input", type: "search" },
  ],
  ["a Delete click", "browser_click", { tab: 5, ref: "e1" }, { tag: "button", name: "Delete" }],
  [
    "a submit named Send",
    "browser_click",
    { tab: 5, ref: "e1" },
    { tag: "button", name: "Send", submits: true },
  ],
  ["a payment click", "browser_click", { tab: 5, ref: "e1" }, { tag: "button", name: "Pay now" }],
  [
    "password typing",
    "browser_type",
    { tab: 5, ref: "e1", text: "hunter2" },
    { tag: "input", type: "password" },
  ],
];

/** The two asks (open a new domain, then the action) under `level`. */
async function asksFor(
  level: BrowserAutoApprove | undefined,
  tool: string,
  input: unknown,
  facts: Record<string, unknown>,
): Promise<PermissionRequest[]> {
  const r = rig(facts, level);
  await r.exec("browser_open", { url: "https://a.test/" });
  await r.exec(tool, input);
  expect(r.asked).toHaveLength(2);
  return r.asked;
}

describe("off: the request is today's", () => {
  test.each(ACTIONS)("%s", async (_name, tool, input, facts) => {
    // Mutation: mark regardless of the level → the key appears.
    const unset = await asksFor(undefined, tool, input, facts);
    const off = await asksFor("off", tool, input, facts);
    expect(off).toEqual(unset);
    for (const req of unset) expect("browserConfigAuto" in req).toBe(false);
  });
});

describe("the mark follows the level and the verdict", () => {
  // [action, marked under `navigation`, marked under `navigation+forms`]
  const WANT: Record<string, [boolean, boolean]> = {
    "a submit click": [false, true],
    "a type with submit": [false, false],
    "a Delete click": [false, false],
    "a submit named Send": [false, false],
    "a payment click": [false, false],
    "password typing": [false, false],
  };
  test.each(ACTIONS)("%s", async (name, tool, input, facts) => {
    // Mutation: mark every non-hard ask (`browserAuto`'s rule) → Delete/Send flip.
    const want = WANT[name] ?? [true, true];
    const nav = await asksFor("navigation", tool, input, facts);
    const forms = await asksFor("navigation+forms", tool, input, facts);
    // The new-domain open is covered by both levels.
    expect(nav[0]?.browserConfigAuto).toBe(true);
    expect(forms[0]?.browserConfigAuto).toBe(true);
    expect(nav[1]?.browserConfigAuto === true).toBe(want[0]);
    expect(forms[1]?.browserConfigAuto === true).toBe(want[1]);
    // A hard ask is never marked (the daemon's belt and braces aside).
    if (nav[1]?.browserHard !== undefined) expect(nav[1]?.browserConfigAuto).toBeUndefined();
  });
});

describe("browser_show", () => {
  // feat/browser-show-tab: showing asks every time; no config level covers it
  // (it is not navigation), only the session's auto-accept. Mutation: give the
  // show verdict an autoNeed → browserConfigAuto appears here.
  test("no config level auto-approves it", async () => {
    const r = rig({}, "navigation+forms");
    const out = await r.exec("browser_show", { tab: 5 });
    expect(out.isError).toBeUndefined();
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]?.browserAuto).toBe(true);
    expect(r.asked[0]?.browserConfigAuto).toBeUndefined();
  });
});

describe("the note (D4)", () => {
  test("an answer carrying `autoApproved` → the result starts with the note", async () => {
    // Mutation: drop the note push in `gate` → no `note:` line.
    const r = rig(SUBMIT, "navigation", () => ({
      allowed: true,
      scope: "once",
      autoApproved: "browser.autoApprove",
    }));
    const out = await r.exec("browser_open", { url: "https://a.test/" });
    expect(out.isError).toBeUndefined();
    expect(out.content.split("\n")[0]).toBe(
      "note: Open https://a.test auto-approved by config browser.autoApprove (navigates to a new domain (a.test))",
    );
  });

  test("a person's allow (no `autoApproved`) → no note, even when the ask was marked", async () => {
    // Mutation: note whenever the request was marked → a person's answer is mislabelled.
    const r = rig(SUBMIT, "navigation+forms", () => ({ allowed: true, scope: "once" }));
    const out = await r.exec("browser_open", { url: "https://a.test/" });
    expect(r.asked[0]?.browserConfigAuto).toBe(true);
    expect(out.content).not.toContain("auto-approved");
  });

  test("a denial is a denial: no note, nothing done", async () => {
    const r = rig(SUBMIT, "navigation+forms", () => ({ allowed: false }));
    const out = await r.exec("browser_open", { url: "https://a.test/" });
    expect(out.isError).toBe(true);
    expect(out.content).not.toContain("auto-approved");
  });

  test("the note is per call: the next call of the same toolset has none", async () => {
    let n = 0;
    const r = rig(SUBMIT, "navigation+forms", () =>
      n++ === 0
        ? { allowed: true, scope: "once", autoApproved: "browser.autoApprove" }
        : { allowed: true, scope: "once" },
    );
    expect((await r.exec("browser_open", { url: "https://a.test/" })).content).toContain(
      "auto-approved",
    );
    const click = await r.exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.asked).toHaveLength(2);
    expect(click.content).not.toContain("auto-approved");
  });
});

describe("no asker", () => {
  test("a covered action with nobody to ask is still refused, never done", async () => {
    // Failure mode «no asker»: config never approves without the broker.
    const set = createBrowserToolset({
      backend: { call: async (op) => hub(SUBMIT)(op) },
    });
    const list = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, autoApprove: "navigation" });
    const t = list.find((x) => x.name === "browser_open") as Tool<unknown>;
    const out = await t.execute(t.inputSchema.parse({ url: "https://a.test/" }), ctx());
    expect(out.isError).toBe(true);
    expect(out.content).toContain("no one can be asked here");
  });
});
