/**
 * docs/feat/visual-api.md V2 (phone): one pure resolution of a tool row's
 * inline view; an unknown / MCP / `present` row ⇒ the generic tool row (which
 * shows an attached artifact's card).
 */
import { describe, expect, test } from "bun:test";
import { PHONE_INLINE_VISUALS, phoneInlineVisualOf } from "../src/visual-registry.ts";

describe("phoneInlineVisualOf", () => {
  test("each built-in inline visual resolves by its tool name", () => {
    for (const kind of PHONE_INLINE_VISUALS) expect(phoneInlineVisualOf({ name: kind })).toBe(kind);
  });

  test("present, a format tool, MCP and unknown names ⇒ the generic row", () => {
    for (const name of ["present", "scene3d_physics", "mcp__srv__chart", "shell", ""]) {
      expect(phoneInlineVisualOf({ name })).toBeUndefined();
    }
  });
});
