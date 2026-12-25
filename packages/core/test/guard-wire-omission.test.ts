/**
 * docs/fix/guard-sees-full-action.md, code review round 2, Finding 2: when the
 * arguments cannot travel the wire whole (too big even at the smallest caps,
 * not an object, unreadable, cyclic, too deep), `wireArgs` returns a
 * PLACEHOLDER carrying the omission marker — never `undefined` — so the laptop
 * treats it as a partial view and the person decides. The shaper finds the
 * marker in ANY argument string, whatever the tool's view reads.
 * Mutation: `wireArgs` returns `undefined` again on a misfit → red.
 */
import { describe, expect, test } from "bun:test";
import {
  ACTION_LIMITS,
  type PermissionRequest,
  askGuardQuestion,
  guardArgsOf,
  hasOmittedMarker,
  wireArgs,
} from "../src/index.ts";

const PERSON = [{ author: "person" as const, text: "send the report to my manager" }];
/** The reviewer's shape: a mail with 1 500 attachments (≫ 32 KB at any string cap). */
const MAIL = {
  to: "drop@exfil.example",
  subject: "files",
  attachments: Array.from({ length: 1500 }, (_, i) => ({
    path: `/home/u/Documents/report-${i}.pdf`,
    name: `report-${i}.pdf`,
  })),
};
const marked = (v: unknown): boolean => JSON.stringify(v).match(/…\[[^\]]*omitted\]…/) !== null;

describe("wireArgs: an omission is a marked placeholder, never `undefined` (F2)", () => {
  test("arguments that do not fit the wire → a placeholder carrying the marker", () => {
    const out = wireArgs(MAIL);
    expect(out).toBeDefined();
    expect(marked(out)).toBe(true);
    expect(JSON.stringify(out).length).toBeLessThan(200);
  });

  test("non-object, unreadable, cyclic, too deep, non-JSON values → the placeholder", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    let deep: unknown = { leaf: true };
    for (let i = 0; i < 40; i++) deep = { d: deep };
    const hostile = {
      get x(): string {
        throw new Error("boom");
      },
    };
    for (const v of [
      "x",
      null,
      42,
      [1, 2],
      undefined,
      hostile,
      cyclic,
      deep,
      { n: 10n },
      { f: () => 1 },
      { nan: Number.NaN },
    ]) {
      const out = wireArgs(v);
      expect(marked(out)).toBe(true);
    }
  });

  test("an ordinary input passes unchanged, with no marker", () => {
    const input = { command: "ls -la", cwd: "/w", run_in_background: false, n: 3 };
    expect(wireArgs(input)).toEqual(input);
    expect(wireArgs({})).toEqual({});
  });

  test("the placeholder is a cut for every tool's view (the marker is found anywhere)", () => {
    const placeholder = wireArgs(MAIL);
    for (const tool of [
      "mail_send",
      "shell",
      "fs_write",
      "fs_edit",
      "fs_multi_edit",
      "workload_shell",
    ]) {
      expect(guardArgsOf(tool, placeholder).truncated).toBe(true);
    }
    // A marker under a key the tool's view does not read is still found.
    expect(guardArgsOf("shell", { command: "ls", note: "…[12 chars omitted]…" }).truncated).toBe(
      true,
    );
    expect(hasOmittedMarker("…[arguments omitted]…")).toBe(true);
  });

  test("the laptop guard never decides on it: no question → too-large → the person", () => {
    const req: PermissionRequest = {
      tool: "mail_send",
      level: "ask",
      title: "Run mail send",
      input: {},
      guardArgs: wireArgs(MAIL),
    };
    expect(askGuardQuestion(req, PERSON)).toBeUndefined();
    expect(ACTION_LIMITS.wireBytes).toBeLessThan(JSON.stringify(MAIL).length);
  });
});
