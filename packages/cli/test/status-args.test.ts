import { describe, expect, test } from "bun:test";
import { ARGS, USAGE, cliMode, modeUsesModel, parseArgs } from "../src/flags.ts";

/** The parser side of docs/feat/tentacle-doctor.md. */
describe("tentacle status / the shared integration verbs", () => {
  test("`status` is a mode, not a prompt; `--` keeps the prompt", () => {
    expect(cliMode(["status"])).toBe("status");
    expect(cliMode(["--", "status"])).not.toBe("status");
  });

  test("status uses no model and takes no argument", () => {
    expect(modeUsesModel("status")).toBe(false);
    expect(parseArgs(["extra"], ARGS.status ?? {}).ok).toBe(false);
    expect(parseArgs([], ARGS.status ?? {}).ok).toBe(true);
  });

  test("--yes is accepted by desktop, voice and browser", () => {
    for (const mode of ["desktop", "voice", "browser"] as const) {
      const parsed = parseArgs(["remove", "--yes"], ARGS[mode] ?? {});
      expect(parsed.ok && parsed.bools.has("yes")).toBe(true);
      expect(parsed.ok && parsed.positional).toEqual(["remove"]);
    }
  });

  test("USAGE names the shared shape", () => {
    for (const mode of ["desktop", "voice", "browser"] as const) {
      expect(USAGE[mode]).toContain("setup [--yes] | status | remove [--yes]");
    }
    expect(USAGE.browser).not.toContain("install");
  });
});
