/**
 * docs/feat/browser-asks-simplify.md D6 (S6), AGENTS §7 separate scopes: the
 * browser has no pause or watch through the desktop helper any more. A
 * `pause` handed to the toolset (what `serve` / the worker used to pass, the
 * desktop toolset's `browserPause()`) is not read: a paused or stopped
 * desktop session holds no browser act, and no act is watched.
 */
import { describe, expect, test } from "bun:test";
import type { HubOp } from "@tentacle/browser";
import type { Tool, ToolContext } from "@tentacle/core";
import { createBrowserToolset } from "../src/browser.ts";

/** A desktop pause that is on and ended «stopped» — and records whether anyone looked. */
function stoppedPause() {
  const looked: string[] = [];
  const port = {
    watch: async () => {
      looked.push("watch");
      return "w1";
    },
    unwatch: () => looked.push("unwatch"),
    awaitPause: async () => {
      looked.push("awaitPause");
      return "stopped" as const;
    },
    pauseView: () => {
      looked.push("pauseView");
      return { pauseId: "p1", app: "Chrome", title: "", input: "click" };
    },
    pauses: () => 1,
    pauseResult: () => ({ outcome: "stopped" as const }),
    isRevoked: () => {
      looked.push("isRevoked");
      return true;
    },
    browse: () => looked.push("browse"),
  };
  return { port, looked };
}

describe("the browser has no pause through the desktop helper", () => {
  test("a desktop pause, stopped, holds no browser act and is never read", async () => {
    const ops: string[] = [];
    const { port, looked } = stoppedPause();
    const set = createBrowserToolset({
      backend: {
        call: async (op: HubOp) => {
          ops.push(op.op);
          if (op.op === "open") return { tab: 5, url: op.url, title: "A", loading: false };
          return { y: 1, maxY: 2, moved: 1 };
        },
      },
      // What the hosts used to pass: ignored now (an unknown option).
      ...({ pause: () => port } as object),
    });
    const tools = set.tools({
      maxEdge: 1568,
      maxImageBytes: 1_000_000,
      ask: async () => ({ allowed: true, scope: "once" }),
    });
    const ctx = {
      sessionId: "s1",
      turnId: "t1",
      signal: new AbortController().signal,
      env: {},
    } as unknown as ToolContext;
    const run = (name: string, input: unknown) => {
      const tool = tools.find((t) => t.name === name) as Tool<unknown> | undefined;
      if (tool === undefined) throw new Error(`no ${name}`);
      return tool.execute(tool.inputSchema.parse(input), ctx);
    };
    expect((await run("browser_open", { url: "https://a.test/" })).isError).toBeUndefined();
    const scrolled = await run("browser_scroll", { tab: 5 });
    expect(scrolled.isError).toBeUndefined();
    expect(scrolled.content).not.toContain("the person");
    expect(ops).toContain("scroll");
    expect(looked).toEqual([]);
  });
});
