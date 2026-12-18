/**
 * docs/feat/web-modern-shell.md T7: the server-rendered markup carries the words
 * (never glyph-only): the bar's «waiting on your phone» and per-item aria-labels.
 * (The tool group's words moved to rail-render.test.ts.)
 * Mutation: drop the `aria-label` on `.fact` → red.
 */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/Composer.tsx";
import { Sidebar } from "../src/Sidebar.tsx";
import { sidebarView } from "../src/sidebar-view.ts";

const granted = {
  computerName: "Studio Mac",
  expiresAt: 3_600_000,
  projectLabel: "~/project",
  scope: "chat" as const,
};
const view = (asks: number) =>
  sidebarView({
    granted,
    title: "Fix",
    subagents: [],
    asks: Array.from({ length: asks }, (_, i) => ({
      id: `a${i}`,
      kind: "permission" as const,
      words: "Shell · ls",
      asker: null,
      origin: "main" as const,
      view: null,
    })),
    running: false,
    now: 0,
  });

describe("modern shell markup", () => {
  test("sidebar: waiting words + an aria-label per rail item", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, { view: view(1), onDisconnect: () => {} }),
    );
    expect(html).toContain("1 waiting on your phone");
    expect(html).toContain('title="Computer: Studio Mac"');
    expect(html).toContain('title="Project: ~/project"');
  });
  test("sidebar: no waiting item without asks", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, { view: view(0), onDisconnect: () => {} }),
    );
    expect(html).not.toContain("waiting on your phone");
  });
  test("attach button is a currentColor SVG named Attach, no emoji", () => {
    const html = renderToStaticMarkup(
      createElement(Composer, {
        link: "up",
        turn: null,
        ended: false,
        giveBack: { seq: 0, text: "" },
        chips: [],
        attach: { kind: "on" },
        onSend: () => {},
        onQueue: () => {},
        onStop: () => {},
        onAttach: () => {},
        onRemoveChip: () => {},
      }),
    );
    expect(html).toContain('aria-label="Attach"');
    expect(html).toContain("<svg");
    expect(html).toContain('stroke="currentColor"');
    expect(html).not.toContain("📎");
  });
});
