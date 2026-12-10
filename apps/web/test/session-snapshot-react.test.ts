/**
 * docs/fix/web-blank-after-pair.md T2 — the owner's observable: a real
 * react-dom 19 root subscribed to the page store exactly as `Session.tsx` does
 * (`useSyncExternalStore(session.subscribe, session.view)`) renders without an
 * uncaught error and a bounded number of times across a whole turn. Before the
 * fix `view()` built a new object per call, React looped (54 renders) and threw
 * "Maximum update depth exceeded", unmounting the page (a blank page).
 * The fake container is the smallest one a component rendering `null` needs.
 * Every React step runs inside `act`, so no work is left on React's Scheduler
 * after the test (it reads `window.event`), and the globals can be restored.
 * Mutation: `view` back to a new object per call → red (#185 is caught).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { until } from "../../../packages/client/test/support/fakes.ts";
import { type WebSession, startWebSession } from "../src/web-session.ts";
import { done, newSpy, phoneOn, serveHost, text, webDialer } from "./support/daemon.ts";

type Globals = {
  window?: unknown;
  HTMLIFrameElement?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: unknown;
};
const KEYS = ["window", "HTMLIFrameElement", "IS_REACT_ACT_ENVIRONMENT"] as const;
const g = globalThis as Globals;
let saved: Globals = {};

function fakeContainer(): Element {
  const doc: Record<string, unknown> = {
    nodeType: 9,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  const container = {
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: doc,
    addEventListener() {},
    removeEventListener() {},
    removeChild() {},
    appendChild() {},
    insertBefore() {},
  };
  class HTMLIFrameElement {}
  const win = { event: undefined, HTMLIFrameElement, document: doc };
  doc.documentElement = container;
  doc.defaultView = win;
  g.window = win;
  g.HTMLIFrameElement = HTMLIFrameElement;
  return container as unknown as Element;
}

function lastAssistant(web: WebSession): string {
  const rows = web.view().transcript.rows.filter((r) => r.kind === "assistant");
  const row = rows[rows.length - 1];
  return row?.kind === "assistant" ? row.text : "";
}

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((key) => [key, g[key]]));
  g.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete g[key];
    else g[key] = saved[key];
  }
});

describe("the Session screen's store subscription on a real React root", () => {
  test("renders a whole turn with no uncaught error and a bounded number of renders", async () => {
    const { host } = serveHost([[text("hello"), done]]);
    phoneOn(host);
    const web = await startWebSession({
      channelFactory: webDialer(() => host, newSpy()),
      sessionId: "S",
      version: "0",
      onEnded: () => {},
    });
    expect(web).not.toBeNull();
    if (web === null) return;

    let renders = 0;
    function Probe(): null {
      if (web === null) return null;
      useSyncExternalStore(web.subscribe, web.view);
      renders++;
      return null;
    }
    const errors: string[] = [];
    const root = createRoot(fakeContainer(), {
      onUncaughtError: (error) => errors.push(String((error as Error).message)),
    });
    // React 19's `act` rethrows a render error; it is recorded like an uncaught one.
    const step = async (fn: () => unknown): Promise<void> => {
      try {
        await act(async () => {
          await fn();
        });
      } catch (error) {
        errors.push(String((error as Error).message));
      }
    };
    try {
      await step(() => root.render(createElement(Probe)));
      expect(renders).toBeGreaterThan(0);
      await step(async () => {
        web.send("hi");
        await until(() => lastAssistant(web) === "hello" && web.view().transcript.turn === null);
      });
      expect(errors).toEqual([]);
      expect(renders).toBeLessThanOrEqual(10);
    } finally {
      await step(() => root.unmount());
      web.close();
    }
  });
});
