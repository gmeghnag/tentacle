/**
 * docs/feat/generic-ask-web.md: the pending ask draws its options as PLAIN TEXT.
 * Never a control: the browser does not answer. Mutation: render an option as a
 * `<button>` → the no-control assertions are red.
 */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { webAskView } from "../src/ask-view.ts";
import { AskWaiting } from "../src/transcript/Rows.tsx";
import type { AskRow } from "../src/web-asks.ts";

const row = (view: AskRow["view"]): AskRow => ({
  id: "r1",
  kind: "permission",
  words: "Share · web",
  asker: null,
  origin: "main",
  view,
});
const html = (view: AskRow["view"]) =>
  renderToStaticMarkup(createElement(AskWaiting, { ask: row(view) }));

describe("AskWaiting options", () => {
  test("labels, RISK word and the daemon's sentence; no control; the phone line stays", () => {
    const out = html(
      webAskView({
        options: [
          { optionId: "d", name: "Don't share", role: "deny" },
          { optionId: "x", name: "Share anyway", role: "allow", danger: { risk: "It is public" } },
        ],
        undrawn: 1,
      }),
    );
    expect(out).toContain("Don&#x27;t share");
    expect(out).toContain("RISK");
    expect(out).toContain("It is public");
    expect(out).toContain("Confirm it on your phone");
    expect(out).toContain("1 more option needs a newer tentacle");
    expect(out).toContain("Waiting for approval on your phone");
    expect(out).not.toContain("<button");
    expect(out).not.toContain('role="button"');
    expect(out).not.toContain("onClick");
  });

  test("nothing drawable → «This needs another device»; no view → today's row", () => {
    const none = html(
      webAskView({ options: [{ optionId: "r", name: "Say", role: "reply" }], undrawn: 1 }),
    );
    expect(none).toContain("This needs another device");
    const plain = html(null);
    expect(plain).toContain("Waiting for approval on your phone");
    expect(plain).not.toContain("RISK");
  });

  test("a hostile label is escaped text, not markup", () => {
    const out = html({
      choices: ["<img src=x onerror=alert(1)>"],
      danger: [],
      note: null,
      nothingDrawable: false,
    });
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });
});
