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

  // Live Chrome check (10/12): the web frame inherits the page CSP, which blocks the
  // <style> mermaid inserts before it measures — boxes came out 754×252 instead of
  // 637×171 with off-centre labels. The driver adopts that CSS through CSSOM and draws again.
  const STYLED =
    '<svg id="tentacle-d1" viewBox="0 0 637 171"><style>#tentacle-d1{font-size:16px;}#tentacle-d1 .a&gt;b{x:1}</style><g/></svg>';

  function cssomWindow(native: boolean) {
    const replaced: string[] = [];
    const renders: Array<{ id: string; sheet: string | undefined }> = [];
    const posted: string[] = [];
    class Sheet {
      css = "";
      replaceSync(css: string) {
        this.css = css;
        replaced.push(css);
      }
    }
    const document: { adoptedStyleSheets: Sheet[] } = { adoptedStyleSheets: [] };
    class Parser {
      parseFromString(text: string) {
        const m = /<style>([\s\S]*?)<\/style>/.exec(text);
        const css = (m?.[1] ?? "").replace(/&gt;/g, ">");
        return { querySelector: () => (m ? { textContent: css } : null) };
      }
    }
    const window: Record<string, unknown> = {
      document,
      CSSStyleSheet: Sheet,
      DOMParser: Parser,
      parent: { postMessage: (d: string) => posted.push(d) },
      addEventListener: () => undefined,
    };
    if (native) window.ReactNativeWebView = { postMessage: (d: string) => posted.push(d) };
    const mermaid = {
      initialize: () => undefined,
      render: async (id: string) => {
        renders.push({ id, sheet: document.adoptedStyleSheets[0]?.css });
        return { svg: STYLED };
      },
    };
    new Function("window", "mermaid", DIAGRAM_DRIVER)(window, mermaid);
    const draw = (id: string) =>
      (window[RENDERER_GLOBAL] as (r: unknown) => void)({ id, source: "x", variables: {} });
    return { document, replaced, renders, posted, draw };
  }

  test("web: mermaid's CSS is adopted through CSSOM and the drawing is measured again with it", async () => {
    const w = cssomWindow(false);
    w.draw("w1");
    await settle();
    expect(w.renders).toEqual([
      { id: "tentacle-d1", sheet: "" },
      { id: "tentacle-d1", sheet: "#tentacle-d1{font-size:16px;}#tentacle-d1 .a>b{x:1}" },
    ]);
    expect(w.posted.length).toBe(1);
    // The next drawing starts from an empty sheet: no stale rules measure it.
    w.draw("w2");
    await settle();
    expect(w.renders[2]).toEqual({ id: "tentacle-d2", sheet: "" });
  });

  test("phone (RN bridge): one render, no adopted sheet", async () => {
    const w = cssomWindow(true);
    w.draw("p1");
    await settle();
    expect(w.renders.length).toBe(1);
    expect(w.document.adoptedStyleSheets).toEqual([]);
    expect(w.posted.length).toBe(1);
  });
});
