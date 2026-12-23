import { describe, expect, test } from "bun:test";
import { browserSubcommand } from "../src/browser-view.ts";
/**
 * docs/fix/help-stale-entries.md — `/help` and the palette list only commands
 * that DO something, and `/browser`'s words match what it accepts.
 */
import { SLASH_COMMANDS, helpText, matchCommands, resolveSlash } from "../src/commands.ts";
import { command as attach } from "../src/commands/attach.ts";
import { command as browserCommand } from "../src/commands/browser.ts";
import { command as close } from "../src/commands/close.ts";
import { command as exitGone } from "../src/commands/exit-gone.ts";
import { BUILT_INS, BUILT_IN_NAMES, findCommand } from "../src/commands/registry.ts";
import { plain } from "./support/notice-plain.ts";

const TOMBSTONES = ["/close", "/exit", "/attach"];

describe("tombstone commands are not offered", () => {
  test("/help lists no tombstone", () => {
    const text = helpText();
    for (const name of TOMBSTONES) {
      expect(text).not.toContain(`\`${name}\``);
    }
    expect(text).not.toContain("no longer exists");
  });

  test("the palette (SLASH_COMMANDS, matchCommands) offers no tombstone", () => {
    const names = SLASH_COMMANDS.map((c) => c.name);
    for (const name of TOMBSTONES) {
      expect(names).not.toContain(name);
    }
    expect(matchCommands("/").map((c) => c.name)).not.toContain("/close");
    expect(matchCommands("/cl").map((c) => c.name)).not.toContain("/close");
    expect(matchCommands("/at").map((c) => c.name)).not.toContain("/attach");
  });

  test("a tombstone is still registered, still a built-in name, still answers", () => {
    for (const name of TOMBSTONES) {
      expect(findCommand(name)?.name).toBe(name);
      expect(BUILT_IN_NAMES.has(name)).toBe(true);
      expect(resolveSlash(name, []).kind).toBe("builtin");
    }
    const said: string[] = [];
    const ctx = { pushNotice: (n: unknown) => said.push(JSON.stringify(plain(n))) };
    close.run(ctx);
    exitGone.run(ctx);
    expect(said[0]).toContain("/quit");
    expect(said[1]).toContain("/quit");
    expect(attach.name).toBe("/attach");
    expect(
      BUILT_INS.filter((c) => c.hidden === true)
        .map((c) => c.name)
        .sort(),
    ).toEqual([...TOMBSTONES].sort());
  });
});

describe("/browser words match what it accepts", () => {
  test("the description offers no auto or ask", () => {
    expect(browserCommand.description).not.toMatch(/\b(auto|ask)\b/);
    for (const word of browserCommand.description.match(/\(([^)]*)\)/)?.[1]?.split("|") ?? []) {
      expect(browserSubcommand(word).kind).not.toBe("usage");
    }
  });

  test("/help says nothing of /browser auto|ask", () => {
    expect(helpText()).not.toMatch(/browser[^\n]*\b(auto|ask)\b/);
  });
});
