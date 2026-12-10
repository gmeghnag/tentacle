// The scene3d page's host bridge (docs/feat/web-scene3d-view.md OD3, T1).
import { describe, expect, test } from "bun:test";
import { frameInbound, frameOutbound } from "../src/scene3d/frame-bridge.ts";

type Sent = { data: string; origin?: string };

function parentWindow(sent: Sent[]) {
  return { postMessage: (data: string, origin: string) => sent.push({ data, origin }) };
}

/** A top-level window: its parent is itself. */
function topWindow(sent: Sent[]) {
  const w: { parent: unknown; postMessage: (d: string, o: string) => void } = {
    parent: null,
    postMessage: (data, origin) => sent.push({ data, origin }),
  };
  w.parent = w;
  return w;
}

describe("frameOutbound", () => {
  test("the phone bridge wins, even when framed", () => {
    const toParent: Sent[] = [];
    const toPhone: Sent[] = [];
    const win = {
      parent: parentWindow(toParent),
      ReactNativeWebView: { postMessage: (data: string) => toPhone.push({ data }) },
    };
    const send = frameOutbound(win);
    expect(send).not.toBeNull();
    send?.('{"t":"ready","id":"a"}');
    expect(toPhone).toEqual([{ data: '{"t":"ready","id":"a"}' }]);
    expect(toParent).toEqual([]);
  });

  test("framed with no phone bridge → the parent, target origin '*'", () => {
    const toParent: Sent[] = [];
    const send = frameOutbound({ parent: parentWindow(toParent) });
    send?.('{"t":"ready","id":"a"}');
    expect(toParent).toEqual([{ data: '{"t":"ready","id":"a"}', origin: "*" }]);
  });

  test("a top-level page with no phone bridge (the TUI tab) posts nothing", () => {
    const sent: Sent[] = [];
    expect(frameOutbound(topWindow(sent))).toBeNull();
    expect(sent).toEqual([]);
  });

  test("a parent that cannot be posted to → nothing", () => {
    expect(frameOutbound({ parent: {} })).toBeNull();
    expect(frameOutbound({ parent: null })).toBeNull();
  });
});

describe("frameInbound", () => {
  const parent = parentWindow([]);
  const win = { parent };

  test("a JSON string from the parent → the parsed request", () => {
    expect(frameInbound({ source: parent, data: '{"op":"reset"}' }, win)).toEqual({ op: "reset" });
  });

  test("another source is refused", () => {
    expect(frameInbound({ source: parentWindow([]), data: '{"op":"reset"}' }, win)).toBeNull();
    expect(frameInbound({ source: null, data: '{"op":"reset"}' }, win)).toBeNull();
  });

  test("non-string data is refused", () => {
    expect(frameInbound({ source: parent, data: { op: "reset" } }, win)).toBeNull();
  });

  test("bad JSON is refused, never thrown", () => {
    expect(frameInbound({ source: parent, data: "{op:" }, win)).toBeNull();
  });

  test("a top-level page accepts nothing (not framed, even from itself)", () => {
    const top = topWindow([]);
    expect(frameInbound({ source: top, data: '{"op":"reset"}' }, top)).toBeNull();
  });
});
