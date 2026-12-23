/**
 * docs/feat/browser-asks-simplify.md R2-3 (S9), owner (a): the desktop knows no
 * SITES. A browser window is an app's window like any other: what page it shows
 * is never asked (no `page` op), a password-vault page in it is not refused, and
 * its title is listed like any app's. The desktop keeps only its never-list of
 * APPS (`desktop.neverCapture` + the built-in vault apps).
 */
import { describe, expect, test } from "bun:test";
import type {
  PermissionRequest,
  PermissionRequester,
  ToolContext,
  ToolImageStore,
} from "@tentacle/core";
import { DesktopLeases } from "../src/desktop-leases.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const bounds = { x: 0, y: 0, w: 800, h: 600 };
const VAULT = "https://vault.bitwarden.com/#/vault";

function rig(app: string, neverCapture: readonly string[] = []) {
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const window = {
    id: "w-b",
    app,
    title: "Bitwarden Web Vault",
    bounds,
    focused: true,
    minimized: false,
  };
  const backend = {
    call: async (op: DesktopHelperOp, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (op === "windows") return { windows: [window], displays: [] };
      if (op === "shot") return { window: "w-b", app, data: PNG, width: 1, height: 1 };
      if (op === "tree") return { window: "w-b", app, pid: 7, nodes: [{ i: 0, name: "Vault" }] };
      // What an older helper would answer: a password vault's page.
      if ((op as string) === "page") return { window: "w-b", app, pages: [VAULT] };
      return {};
    },
  };
  const asked: PermissionRequest[] = [];
  const ask: PermissionRequester = async (req) => {
    asked.push(req);
    return { allowed: true } as never;
  };
  let n = 0;
  const leases = new DesktopLeases({
    now: () => 0,
    arm: async () => ({}),
    disarm: () => {},
    token: () => `tok-${++n}`,
    schedule: () => 1,
    unschedule: () => {},
  });
  const set = createDesktopToolset({
    backend,
    neverCapture,
    leases,
    actions: true,
    now: () => 0,
    sleep: async () => {},
  });
  const tools = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
  const images: ToolImageStore = {
    putTool: async (input) => {
      const v = {
        ref: { id: "ab".repeat(32), mimeType: input.mimeType, size: 1, name: input.label },
        width: 1,
        height: 1,
      };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
  const run = async (name: string, input: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    const ctx = {
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
      env: {},
      toolCallId: "c1",
      images,
    } as unknown as ToolContext;
    return tool.execute(input as never, ctx);
  };
  return { run, calls, asked };
}

describe("the desktop knows no sites", () => {
  for (const app of ["Google Chrome", "Safari", "Firefox", "Microsoft Edge"]) {
    // Mutation: keep the page gate → refused as a password manager's page, `page` asked → red.
    test(`${app} showing a password vault: looked at, read and typed into; no page is asked`, async () => {
      const r = rig(app);
      const listed = await r.run("desktop_windows", {});
      expect(String(listed.content)).toContain("Bitwarden Web Vault");
      const shot = await r.run("desktop_shot", { window: "w-b" });
      expect([app, shot.isError]).toEqual([app, undefined]);
      const tree = await r.run("desktop_tree", { window: "w-b" });
      expect([app, tree.isError]).toEqual([app, undefined]);
      const typed = await r.run("desktop_type", { window: "w-b", text: "hello" });
      expect([app, typed.isError]).toEqual([app, undefined]);
      expect(r.calls.filter((c) => c.op === "input")).toHaveLength(1);
      expect(r.calls.some((c) => (c.op as string) === "page")).toBe(false);
      for (const req of r.asked) expect(req.title).not.toMatch(/never read|password manager/);
    });
  }

  // Mutation: drop the app never-list → the Bitwarden APP is shot → red.
  test("the Bitwarden app itself is still refused (desktop.neverCapture), nobody asked", async () => {
    const r = rig("Bitwarden", ["Bitwarden"]);
    const shot = await r.run("desktop_shot", { window: "w-b" });
    expect(shot.isError).toBe(true);
    expect(String(shot.content)).toContain("never captured");
    expect(r.asked).toEqual([]);
    expect(r.calls.some((c) => c.op === "shot")).toBe(false);
  });
});
