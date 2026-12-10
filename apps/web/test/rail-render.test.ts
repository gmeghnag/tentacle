/**
 * docs/feat/web-v2-rail.md Tests: the rail's server-rendered markup, and the CORE
 * USER JOURNEY (AGENTS §8) — the user sends a prompt on the web; the real daemon
 * (fake model) thinks, runs a described shell call (running), fails it, answers;
 * the web shows the rail in order, in words, with no reasoning text.
 * Mutations: drop `thought = null` (pass the folded text on) / drop `isBlock`
 * from the projection / `reduce` ignored by `runningDotLook` -> red.
 */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { until } from "../../../packages/client/test/support/fakes.ts";
import type { Row, ToolRow, ToolStatus } from "../../mobile/src/transcript-rows.ts";
import { isWebBlockRow } from "../src/scene3d-web.ts";
import { railItems } from "../src/step-view.ts";
import { RailTranscript } from "../src/transcript/Rail.tsx";
import { startWebSession } from "../src/web-session.ts";
import {
  done,
  newSpy,
  phoneOn,
  reasoning,
  serveHost,
  shellCall,
  text,
  webDialer,
} from "./support/daemon.ts";

const CANARY = "SECRET-REASONING-CANARY";
const shell = (key: string, status: ToolStatus, extra: Partial<ToolRow> = {}): ToolRow => ({
  kind: "tool",
  key,
  id: `c-${key}`,
  name: "shell",
  label: "Bash",
  args: JSON.stringify({ command: `make ${key}`, description: "Run the build" }),
  status,
  ...extra,
});
const user = { kind: "user", key: "u", text: "go" } as unknown as Row;

function render(
  rows: readonly Row[],
  o: { running?: boolean; reduce?: boolean; openGroups?: string[]; openSteps?: string[] } = {},
): string {
  const rail = railItems({
    rows,
    running: o.running ?? false,
    isBlock: isWebBlockRow,
    openGroups: o.openGroups ?? [],
    openSteps: o.openSteps ?? [],
  });
  return renderToStaticMarkup(
    createElement(RailTranscript, {
      rail,
      now: 5000,
      reduce: o.reduce ?? false,
      onToggleGroup: () => {},
      onToggleStep: () => {},
      renderRow: (row: Row) =>
        createElement("div", { key: row.key, "data-row": row.kind }, "text" in row ? row.text : ""),
    }),
  );
}

const failed = shell("b", "error", { durationMs: 900, output: "exit=125\nboom" });
const finished = [user, shell("a", "ok", { durationMs: 300, output: "exit=0\nfine" }), failed];

describe("rail markup", () => {
  test("a described step: stacked, with the branch and the $ line, on the phone's variables", () => {
    const html = render(finished, { openGroups: ["group:a"] });
    expect(html).toContain('data-stack="true"');
    expect(html).toContain("wv-branch");
    expect(html).toContain("$ make a");
    expect(html).toContain("--rail-ny");
  });

  test("the header is a button whose aria-expanded flips, with the owner's chevron gap", () => {
    expect(render(finished)).toContain('aria-expanded="false"');
    const open = render(finished, { openGroups: ["group:a"] });
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain("--rail-head-gap:10px");
    expect(open).toContain("Ran 2 commands · 1 error");
  });

  test("the failing step says the word, and there is no ✕ shape", () => {
    const html = render(finished, { openGroups: ["group:a"] });
    expect(html).toContain("exit 125");
    expect(html).toContain("wv-node-error");
    expect(html).not.toContain("✕");
  });

  test("a running step is always also a word", () => {
    const html = render([user, shell("a", "running", { at: 1000 })], { running: true });
    expect(html).toContain("running");
  });

  test("Reduce Motion: nothing animates; without it the running dot and Thinking do", () => {
    const running = [user, shell("a", "running", { at: 1000 })];
    const thinking = [user, { kind: "reasoning", key: "r", text: "", version: 0 } as Row];
    const still =
      render(running, { running: true, reduce: true }) +
      render(thinking, { running: true, reduce: true });
    expect(still).not.toContain("data-animate");
    expect(still).not.toContain("wv-blink");
    expect(still).not.toContain("wv-shimmer");
    expect(still).toContain("Thinking");
    const moving = render(running, { running: true });
    expect(moving).toContain('data-animate="blink"');
    expect(moving).toContain('data-animate="shimmer"');
    const live = render(thinking, { running: true });
    expect(live).toContain('data-animate="breathe"');
    expect(live).toContain("Thinking");
  });

  test("the live ∴ has three dots, and its clock counts from the turn's start", () => {
    const html = render(
      [user, { kind: "reasoning", key: "r", text: "", version: 0, at: 1000 } as Row],
      {
        running: true,
      },
    );
    expect(html.match(/wv-tdot /g)?.length).toBe(3);
    expect(html).toContain("4 s");
  });
});

describe("core user journey: web prompt -> thinking -> running -> failed -> answer", () => {
  test("the web shows the rail in order, in words, and never the reasoning text", async () => {
    const { host, release } = serveHost([
      [reasoning(CANARY), shellCall("c1", "make fail slow", "Run the build"), done],
      [text("The build failed."), done],
    ]);
    const phone = phoneOn(host);
    const web = await startWebSession({
      channelFactory: webDialer(() => host, newSpy()),
      sessionId: "S",
      version: "0",
      onEnded: () => {},
    });
    expect(web).not.toBeNull();
    if (web === null) return;
    try {
      const rows = (): readonly Row[] => web.view().transcript.rows;
      const running = (): boolean => web.view().transcript.turn !== null;
      web.send("build it");
      await until(() => rows().some((r) => r.kind === "tool" && r.status === "running"));
      const live = render(rows(), { running: running() });
      // The phone's header counts live from the first call and says «Ran» (mobile-tool-group-header D2).
      expect(live).toContain("Ran 1 command");
      expect(live).toContain('data-animate="blink"');
      expect(live).toContain("running");
      expect(live).not.toContain(CANARY);
      // Permission routing: the ask is the PHONE's to answer; the web only shows it waiting.
      await until(() => phone.asks().length === 1 && web.view().asks.length === 1);
      phone.hosted.resolvePermission(phone.asks()[0]?.requestId ?? "", "allow_once");
      await until(() => web.view().asks.length === 0);
      release();
      await until(
        () =>
          !running() &&
          rows().some((r) => r.kind === "assistant" && r.text === "The build failed."),
      );
      const closed = render(rows());
      expect(closed).toContain("Ran 1 command · 1 error");
      expect(closed).toContain("The build failed.");
      expect(closed).not.toContain(CANARY);
      const head = railItems({
        rows: rows(),
        running: false,
        isBlock: isWebBlockRow,
        openGroups: [],
        openSteps: [],
      }).items.find((i) => i.kind === "groupHeader");
      const groupKey = head?.kind === "groupHeader" ? head.groupKey : "";
      const open = render(rows(), { openGroups: [groupKey] });
      expect(open).toContain("exit 125");
      expect(open).not.toContain("✕");
      expect(open).not.toContain(CANARY);
      // Reload convergence: the projection is a pure function of the rows.
      expect(render([...rows()], { openGroups: [groupKey] })).toBe(open);
    } finally {
      release();
      web.close();
    }
  });
});
