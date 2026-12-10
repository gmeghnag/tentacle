/**
 * docs/feat/web-inline-visuals.md OD3 — the diagram driver's web path: without
 * `window.ReactNativeWebView` it listens to its parent frame and replies through
 * `parent.postMessage`; with it, the phone's path is untouched.
 */
import { describe, expect, test } from "bun:test";
import { parseDiagramReply } from "../src/diagram-bridge.ts";
import { DIAGRAM_DRIVER, RENDERER_GLOBAL } from "../src/diagram-renderer-page.ts";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320.5 180"><g/></svg>';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const mermaid = { initialize: () => undefined, render: async () => ({ svg: SVG }) };

type Handler = (e: { source: unknown; data: unknown }) => void;

describe("the driver's web path", () => {
  test("with the RN bridge: replies go through it, parent.postMessage is never called, no listener", async () => {
    const parentPosts: string[] = [];
    const listeners: string[] = [];
    const posted: string[] = [];
    const window: Record<string, unknown> = {
      ReactNativeWebView: { postMessage: (d: string) => posted.push(d) },
      parent: { postMessage: (d: string) => parentPosts.push(d) },
      addEventListener: (t: string) => listeners.push(t),
    };
    new Function("window", "mermaid", DIAGRAM_DRIVER)(window, mermaid);
    (window[RENDERER_GLOBAL] as (r: unknown) => void)({ id: "r1", source: "x", variables: {} });
    await settle();
    expect(posted.length).toBe(1);
    expect(parentPosts).toEqual([]);
    expect(listeners).toEqual([]);
  });

  test("without it: only the parent's well-formed request is drawn, the reply goes to parent.postMessage", async () => {
    const parentPosts: string[] = [];
    const parentWin = { postMessage: (d: string) => parentPosts.push(d) };
    let onMessage: Handler | null = null;
    const window: Record<string, unknown> = {
      parent: parentWin,
      addEventListener: (_t: string, fn: Handler) => {
        onMessage = fn;
      },
    };
    new Function("window", "mermaid", DIAGRAM_DRIVER)(window, mermaid);
    const req = JSON.stringify({ id: "w1", source: "flowchart TD\nA-->B", variables: {} });
    const send = (e: { source: unknown; data: unknown }) => (onMessage as Handler | null)?.(e);
    send({ source: {}, data: req }); // not the parent
    send({ source: parentWin, data: "not json" });
    send({ source: parentWin, data: JSON.stringify({ id: 1 }) });
    await settle();
    expect(parentPosts).toEqual([]);
    send({ source: parentWin, data: req });
    await settle();
    expect(parentPosts.length).toBe(1);
    expect(parseDiagramReply(JSON.parse(parentPosts[0] ?? "null"), new Set(["w1"]))).not.toBeNull();
  });
});
