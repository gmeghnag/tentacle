/**
 * fix/notice-typed: a system line is TYPED by its caller. It is never guessed
 * from its text, never drawn as the model, and a warning says the WORD (the owner
 * is colour-blind, so every assertion here is on text with the SGR stripped).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Notice, info, warning } from "@tentacle/core";
import ts from "typescript";
import { renameFailedNotice, renamedNotice } from "../src/commands.ts";
import { BUILT_INS } from "../src/commands/registry.ts";
import { stoppedNotice } from "../src/link-status.ts";
import { modelSwitchFailedNotice, switchedNotice } from "../src/model-switch.ts";
import { itemLines, transcriptRows } from "../src/render-lines.ts";
import { onCompactionSettled } from "../src/send-now.ts";
import {
  type DisplayState,
  appendHostNotice,
  backgroundExitNotice,
  failTurn,
  initialState,
  pushNoticeItem,
  pushReply,
} from "../src/state.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "").trimEnd();
const rows = (state: DisplayState, width = 80): string[] =>
  transcriptRows(state.items, { width, expandAll: false }).map(strip);

describe("the typed call", () => {
  test("a warning is a notice with its level and reason, never the model's look", () => {
    const s = pushNoticeItem(initialState, warning("Server context is 32k", "config says 200k"));
    expect(s.items).toEqual([
      { kind: "notice", level: "warn", text: "Server context is 32k", detail: "config says 200k" },
    ]);
    expect(rows(s)).toEqual(["○ Warning · Server context is 32k", "  ⎿ config says 200k"]);
  });

  test("a bare info string is a system line too", () => {
    const s = pushNoticeItem(initialState, info(", text: info(unavailableHere("));
    expect(s.items[0]?.kind).toBe("notice");
    expect(rows(s)).toEqual(["○ , text: info(unavailableHere("]);
  });

  test("a failed turn is a warning with the error as its reason, no ⚠ and no ●", () => {
    const s = failTurn(initialState, "boom", 0);
    expect(s.items).toEqual([
      { kind: "notice", level: "warn", text: "The model returned an error", detail: "boom" },
    ]);
    expect(rows(s)).toEqual(["○ Warning · The model returned an error", "  ⎿ boom"]);
  });

  test("a command's multi-line answer is the one path to the model's look", () => {
    const s = pushReply(initialState, "a\nb");
    expect(s.items).toEqual([{ kind: "assistant", text: "a\nb", notice: true }]);
    expect(rows(s)[0]?.startsWith("● ")).toBe(true);
  });

  test("a host notice keeps level and reason, marked host", () => {
    const s = appendHostNotice(initialState, warning("Save failed", "disk full"));
    expect(s.items).toEqual([
      { kind: "notice", host: true, level: "warn", text: "Save failed", detail: "disk full" },
    ]);
  });

  test("a long reason wraps under ⎿ and is never cut; an empty one draws no row", () => {
    const reason = Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ");
    const out = rows(pushNoticeItem(initialState, warning("Failed", reason)), 40);
    expect(out[1]?.startsWith("  ⎿ w0 ")).toBe(true);
    expect(out.length).toBeGreaterThan(3);
    for (const row of out.slice(2)) {
      expect(row.startsWith("    w")).toBe(true);
      expect(row.length).toBeLessThanOrEqual(40);
    }
    expect(out.slice(1).join(" ").replace(/\s+/g, " ").replace("⎿ ", "").trim()).toBe(reason);
    expect(out.join("")).not.toContain("…");
    expect(rows(pushNoticeItem(initialState, warning("Failed", "")))).toEqual([
      "○ Warning · Failed",
    ]);
  });
});

describe("failures are warnings, their success or refused twins are not", () => {
  const compaction = (sendNowOwns: boolean, error: unknown) =>
    onCompactionSettled({
      rows: [],
      sendNowOwns,
      turnRunning: false,
      result: { ok: false, error },
    }).notice;
  const job = (code: number, agent?: { stopReason: string; toolUses: number }) =>
    backgroundExitNotice("bg-1", { label: "job", note: "" }, "exited", code, agent).level;

  test("the level table", () => {
    expect(renameFailedNotice("no").level).toBe("warning");
    expect(renamedNotice("x").level).toBe("info");
    expect(stoppedNotice({ state: "stopped", reason: "gone" })?.level).toBe("warning");
    expect(modelSwitchFailedNotice("x").level).toBe("warning");
    expect(switchedNotice("a", { active: "b", model: "b", contextWindow: 1000 }).level).toBe(
      "info",
    );
    expect(compaction(false, new Error("down"))?.level).toBe("warning");
    expect(job(1)).toBe("warn");
    expect(job(0)).toBeUndefined();
    expect(job(1, { stopReason: "error", toolUses: 1 })).toBe("warn");
    expect(job(0, { stopReason: "end_turn", toolUses: 1 })).toBeUndefined();
  });

  test("a failed job says the word", () => {
    const item = backgroundExitNotice("bg-1", { label: "build", note: "" }, "exited", 1);
    expect(strip(itemLines(item, { width: 80, expandAll: false })[0] ?? "")).toStartWith(
      "○ Warning · build failed",
    );
  });
});

describe("answers to a question keep the model's look (never a ○ line)", () => {
  /** A command's context that records which of the two paths it used. */
  const spy = () => {
    const replies: string[] = [];
    const notices: Notice[] = [];
    const panels: unknown[] = [];
    const ctx = {
      pushReply: (text: string) => void replies.push(text),
      pushNotice: (n: Notice) => void notices.push(n),
      openPanel: (initial: unknown) => void panels.push(initial),
      skills: () => [],
      skillsSync: { settle: () => Promise.resolve() },
      stateRef: { current: initialState },
      sessionRef: {
        current: {
          models: () =>
            Promise.resolve({
              active: null,
              start: { model: "m", contextWindow: 1000 },
              entries: [],
            }),
          setModel: () => Promise.reject(new Error("no")),
        },
      },
      contextWindow: () => 1000,
      contextTokens: () => null,
      shownModel: "m",
      modelSwitched: () => {},
    };
    return { replies, notices, panels, ctx };
  };

  test("/help, /tokens and /context are replies; /model opens the picker", async () => {
    const named = (name: string) => {
      const found = BUILT_INS.find((c) => c.name === name);
      if (!found) {
        throw new Error(`no command ${name}`);
      }
      return found;
    };
    const help = named("/help");
    const tokens = named("/tokens");
    const context = named("/context");
    const model = named("/model");
    const { replies, notices, panels, ctx } = spy();
    help.run(ctx as never, "/help");
    tokens.run(ctx as never, "/tokens");
    context.run({ ...ctx, sessionRef: { current: null } } as never, "/context");
    model.run(ctx as never, "/model");
    await new Promise((r) => setImmediate(r));
    expect(replies).toHaveLength(3);
    // S2: `/model` is a panel now (D5), not a text answer.
    expect(panels).toHaveLength(1);
    expect(notices).toEqual([]);
  });
});

describe("source scan: nothing bakes the level into the words", () => {
  const root = join(import.meta.dir, "../../..");
  const sources = ["packages/cli/src", "packages/tui/src", "packages/core/src"].flatMap((dir) =>
    [...new Bun.Glob("**/*.{ts,tsx}").scanSync(join(root, dir))].map((f) => `${dir}/${f}`),
  );

  /** Every string/template literal of a file, plus `pushNotice(<literal>)` calls. */
  function scan(file: string) {
    const sf = ts.createSourceFile(
      file,
      readFileSync(join(root, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const literals: string[] = [];
    const stringCalls: string[] = [];
    const wrapped: string[] = [];
    const isLit = (n: ts.Node) => ts.isStringLiteralLike(n) || ts.isTemplateExpression(n);
    const visit = (n: ts.Node): void => {
      if (isLit(n)) literals.push(n.getText());
      if (ts.isCallExpression(n) && /(^|\.)pushNotice$/.test(n.expression.getText())) {
        const a = n.arguments[0];
        if (a && isLit(a)) stringCalls.push(a.getText());
      }
      if (ts.isCallExpression(n) && /^(info|infoNotice|warning)$/.test(n.expression.getText())) {
        const a = n.arguments[0];
        // The retired markdown convention: a notice's text is plain.
        if (a && isLit(a) && /^.\s*_[\s\S]*_.$/.test(a.getText())) wrapped.push(a.getText());
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return { literals, stringCalls, wrapped };
  }

  /** Literals with a `⚠` that are NOT notices: a y/N prompt and a row status. */
  const NOT_NOTICES = [
    "packages/cli/src/workspace-mount.ts",
    "packages/tui/src/background-list.ts",
  ];
  /** The glyph table's own entry for an ask's danger row (generic-ask-tui), this literal only. */
  const GLYPH_ENTRY = 'packages/tui/src/glyphs.ts: "⚠"';

  test("no literal reaches pushNotice; no baked ⚠ or «Warning ·»", () => {
    const bad: string[] = [];
    for (const file of sources) {
      const { literals, stringCalls, wrapped } = scan(file);
      bad.push(...wrapped.map((w) => `${file}: _wrapped_ ${w}`));
      bad.push(...stringCalls.map((c) => `${file}: pushNotice(${c})`));
      for (const lit of literals) {
        const hit = `${file}: ${lit}`;
        if (lit.includes("⚠") && !NOT_NOTICES.includes(file) && hit !== GLYPH_ENTRY) bad.push(hit);
        if (lit.includes("Warning ·") && file !== "packages/core/src/notice.ts") {
          bad.push(`${file}: ${lit}`);
        }
      }
    }
    expect(sources.length).toBeGreaterThan(100);
    expect(bad).toEqual([]);
  });
});
