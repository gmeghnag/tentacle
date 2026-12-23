import { describe, expect, test } from "bun:test";
import type { HubOp } from "@tentacle/browser";
import type {
  PermissionRequest,
  PermissionResponse,
  Tool,
  ToolContext,
  ToolResult,
} from "@tentacle/core";
import { type BrowserBackend, createBrowserToolset } from "../src/browser.ts";

// Journey of docs/feat/browser-action-outcomes.md (E3): the agent clicks a
// submit → the user is asked (browser_action, through the session's ONE broker)
// → allowed → Chrome navigates → the SAME tool result names the new page. The
// real toolset drives the REAL extension ops (`createOps(...).handle`) over a
// fake `chrome`; only the hub's pass-through is elided.

type Any = Record<string, unknown>;
type Ops = {
  handle(m: Any): Promise<{ ok: boolean; result?: unknown; error?: string }>;
  onTabUpdated(tab: number, info: Any): void;
};

async function realOps(chrome: Any): Promise<Ops> {
  // A computed specifier: the extension is plain JS outside tsc's projects.
  const url = new URL("../../../apps/browser-extension/src/ops.js", import.meta.url).href;
  const mod = (await import(url)) as { createOps: (o: Any) => Ops };
  return mod.createOps({ chrome, send: () => {} });
}

async function journey() {
  const facts = {
    tag: "button",
    name: "Send",
    submits: true,
    formAction: "https://shop.test/post",
  };
  const tabs: Record<number, Any> = {};
  const acted: string[] = [];
  const link: { ops?: Ops } = {};
  const chrome = {
    tabs: {
      get: async (id: number) => {
        const t = tabs[id];
        if (t === undefined) throw new Error("no tab");
        return t;
      },
      create: async (o: Any) => {
        tabs[5] = { id: 5, url: o.url, title: "Shop", status: "complete" };
        return tabs[5];
      },
      group: async () => 7,
      sendMessage: async (id: number, m: Any) => {
        if (m.probe === true) return { value: { facts } };
        acted.push(String(m.kind));
        // The form posts: Chrome navigates the tab, then the page loads.
        queueMicrotask(() => {
          tabs[id] = { id, url: "https://shop.test/thanks", title: "Thanks", status: "complete" };
          link.ops?.onTabUpdated(id, { status: "loading", url: "https://shop.test/thanks" });
          link.ops?.onTabUpdated(id, { status: "complete" });
        });
        return { value: { facts, clicked: true } };
      },
    },
    tabGroups: { update: async () => {} },
    scripting: { executeScript: async () => {} },
  };
  const real = await realOps(chrome);
  link.ops = real;
  const backend: BrowserBackend = {
    call: async (op: HubOp) => {
      const r = await real.handle(op as unknown as Any);
      if (!r.ok) throw new Error(r.error ?? "failed");
      return r.result;
    },
  };
  const asked: PermissionRequest[] = [];
  const ask = async (req: PermissionRequest): Promise<PermissionResponse> => {
    asked.push(req);
    return { allowed: true, scope: "once" };
  };
  const list = createBrowserToolset({ backend, launchPollMs: 1 }).tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask,
  });
  const ctx = {
    sessionId: "session-1",
    signal: new AbortController().signal,
    env: {},
    toolCallId: "call-1",
  } as unknown as ToolContext;
  const exec = (name: string, input: unknown): Promise<ToolResult> => {
    const t = list.find((x) => x.name === name) as Tool<unknown> | undefined;
    if (t === undefined) throw new Error(`no ${name}`);
    return t.execute(t.inputSchema.parse(input), ctx);
  };
  return { exec, asked, acted };
}

describe("journey: a click's outcome reaches the agent in the same result (E3)", () => {
  test("agent clicks submit → user allows the browser_action ask → the result names the new page", async () => {
    const j = await journey();
    const opened = await j.exec("browser_open", { url: "https://shop.test/" });
    expect(opened.content).toContain("· loaded");
    j.asked.length = 0;
    const r = await j.exec("browser_click", { tab: 5, ref: "e1" });
    // One ask, through the one broker, the auto-accept may answer (not `hard`).
    expect(j.asked).toHaveLength(1);
    expect(j.asked[0]?.kind).toBe("browser_action");
    expect(j.asked[0]?.human).toBeUndefined();
    expect(j.acted).toEqual(["click"]);
    expect(r.isError).toBeUndefined();
    expect(r.content).toContain("navigated to https://shop.test/thanks · Thanks — loaded");
    expect(String(r.content).split("\n")[0]).toContain("from https://shop.test");
  });
});
