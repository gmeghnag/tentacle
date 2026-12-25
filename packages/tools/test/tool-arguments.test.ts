/**
 * docs/fix/guard-sees-full-action.md, code review round 2: which plain tools
 * need arguments, derived from their own schemas (no hand list).
 * Mutation: `argumentsNeedOf` always `"none"` → the ask-level tools read as
 * argument-free (red).
 */
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { argumentsNeedOf, laptopToolArguments } from "../src/index.ts";

describe("laptopToolArguments", () => {
  test("the ask-level tools that take arguments read `required`, from their schemas", () => {
    const need = laptopToolArguments();
    for (const tool of [
      "shell",
      "fs_write",
      "fs_edit",
      "fs_multi_edit",
      "context_reset",
      "workload_shell",
    ]) {
      expect(need(tool)).toBe("required");
    }
  });

  test("only a schema with no property reads `none`; an unknown tool `unknown`", () => {
    expect(argumentsNeedOf(z.object({}))).toBe("none");
    // Optional properties still carry the action: not "no arguments".
    expect(argumentsNeedOf(z.object({ verbose: z.boolean().optional() }))).toBe("required");
    expect(laptopToolArguments()("schedule_create")).toBe("required");
    expect(argumentsNeedOf(z.object({ q: z.string() }))).toBe("required");
    const need = laptopToolArguments([{ name: "ping", inputSchema: z.object({}) }]);
    expect(need("ping")).toBe("none");
    expect(need("mcp_lookup")).toBe("unknown");
  });
});
