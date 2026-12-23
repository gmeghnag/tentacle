/**
 * docs/feat/browser-asks-simplify.md R2-1 (S5), AGENTS §7 separate scopes: the
 * desktop's ⌃⌥⎋ and the desktop helper's end no longer stop, close or re-ask
 * the browser. The browser's stop is «Ferma» / Esc (journey J3). The REAL
 * browser tools on a real `DesktopLeases` (still the browser's pause until S6),
 * fake hub. Replaces `browser-kill-switch.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import type { HubOp } from "@tentacle/browser";
import type { PermissionRequest, Tool, ToolContext, ToolResult } from "@tentacle/core";
import { createBrowserToolset } from "../src/browser.ts";
import { DesktopLeases } from "../src/desktop-leases.ts";

function harness() {
  const state = { at: undefined as undefined | { op: string; run: () => void } };
  const ops: string[] = [];
  const asks: PermissionRequest[] = [];
  let wakes = 0;
  let n = 0;
  const store = new DesktopLeases({
    now: () => 1_000,
    arm: async () => {},
    disarm: () => {},
    token: () => `w${++n}`,
    wake: () => {
      wakes += 1;
    },
    pause: { show: () => {}, clear: () => {} },
    watch: { on: async () => {}, off: () => {} },
  });
  const set = createBrowserToolset({
    backend: {
      call: async (op: HubOp) => {
        const name = `${op.op}${"probe" in op && op.probe === true ? ":probe" : ""}`;
        ops.push(name);
        if (state.at?.op === name) {
          const { run } = state.at;
          state.at = undefined;
          run();
        }
        if (op.op === "open") return { tab: 5, url: op.url, title: "A", loading: false };
        if (op.op === "read") return { url: "https://a.test/", title: "A", text: "the page" };
        if (op.op === "click") {
          const facts = { tag: "button", name: "More", page: "https://a.test/" };
          return op.probe === true ? { facts } : { facts, outcomes: [{ kind: "none" }] };
        }
        return { tabs: [] };
      },
    },
    pause: () => store.browserPort(),
  });
  const tools = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async (req) => {
      asks.push(req);
      return { allowed: true, scope: "once" };
    },
  });
  const call = (name: string, input: unknown, turnId = "t1"): Promise<ToolResult> => {
    const tool = tools.find((t) => t.name === name) as Tool<unknown> | undefined;
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(tool.inputSchema.parse(input), {
      sessionId: "s1",
      turnId,
      signal: new AbortController().signal,
      env: {},
      toolCallId: "c",
    } as unknown as ToolContext);
  };
  const press = () => store.onHelperEvent({ event: "stopped", token: "*", reason: "hotkey" });
  return { state, ops, asks, store, call, press, wakes: () => wakes };
}

/** Tab 5 open on a.test, the turn over, nothing asked since. */
async function opened() {
  const h = harness();
  await h.call("browser_open", { url: "https://a.test/" });
  h.store.turnFinished("s1", "t1");
  h.ops.length = 0;
  h.asks.length = 0;
  return h;
}

describe("the desktop's stops leave the browser alone", () => {
  test("after ⌃⌥⎋ a read asks nothing, and an act asks only its own site question", async () => {
    const h = await opened();
    h.press();
    expect((await h.call("browser_read", { tab: 5 }, "t2")).content).toContain("the page");
    expect(h.asks).toEqual([]);
    await h.call("browser_click", { tab: 5, ref: "e1" }, "t2");
    expect(h.asks.length).toBe(1);
    expect(h.asks[0]?.human).toBeUndefined();
    expect(h.asks[0]?.detail ?? "").not.toContain("stopped");
    expect(h.ops).toContain("click");
  });

  test("⌃⌥⎋ during a browser read does not cut it", async () => {
    const h = await opened();
    h.state.at = { op: "read", run: () => h.press() };
    const out = await h.call("browser_read", { tab: 5 }, "t2");
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("the page");
  });

  test("the helper's end: the next browser call asks nothing new", async () => {
    const h = await opened();
    h.store.helperExited();
    expect((await h.call("browser_read", { tab: 5 }, "t2")).content).toContain("the page");
    expect(h.asks).toEqual([]);
  });

  test("a browser-only session is not a session the desktop's stop knows", async () => {
    const h = await opened();
    h.state.at = { op: "read", run: () => h.press() };
    await h.call("browser_read", { tab: 5 }, "t2");
    // The desktop's stop revokes the turns IT lent; a browser call made none.
    expect(h.store.isRevoked("s1", "t2")).toBe(false);
  });
});
