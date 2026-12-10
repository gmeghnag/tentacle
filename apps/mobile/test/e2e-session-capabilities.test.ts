/**
 * Flow 25's switch step (docs/feat/session-capabilities.md S5). The flow itself
 * needs a simulator; this pins its WIRING, so a renamed testID or a missing hook
 * fails here instead of silently on the next simulator run.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hookFor } from "../e2e/hooks.ts";

const root = join(import.meta.dir, "..");
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8");

describe("flow 34-hub-tools: the MCP switch step", () => {
  test("`session-capabilities` is a served hook, wired to the daemon's own snapshot", () => {
    expect(hookFor("/session-capabilities")).toBe("session-capabilities");
    expect(read("e2e", "run.ts")).toMatch(/capabilities: \(session\) => capabilitiesOf\(/);
  });

  test("the flow taps the switch, checks the daemon OFF, taps again, checks it ON", () => {
    const flow = read("e2e", "flows", "34-hub-tools.yaml");
    const at = (needle: string, from = 0): number => flow.indexOf(needle, from);
    const firstTap = at('tapOn:\n    id: "tools-mcp:demo-switch"');
    const off = at('EXPECT: "off"', firstTap);
    const secondTap = at('tapOn:\n    id: "tools-mcp:demo-switch"', off);
    const on = at('EXPECT: "on"', secondTap);
    expect(firstTap).toBeGreaterThan(-1);
    expect(off).toBeGreaterThan(firstTap);
    expect(secondTap).toBeGreaterThan(off);
    expect(on).toBeGreaterThan(secondTap);
    // Flow 25 (Session info) no longer touches the switch.
    expect(read("e2e", "flows", "25-session-info.yaml")).not.toContain("session-capabilities");
  });

  test("the flow's testID is the one the Tools sheet draws for a band's switch", () => {
    const sheet = read("src", "screens", "ToolsSheet.tsx");
    expect(sheet).toContain("testID={`tools-${band.key}-switch`}");
    // The band key of an MCP server is `capabilityKey("mcp", name)`: `mcp:demo`.
    expect(read("src", "session-info.ts")).toMatch(
      /capabilityKey[\s\S]{0,200}\$\{kind\}:\$\{name\}/,
    );
  });

  test("the script reads the hook and fails loudly on either wrong state", () => {
    const script = read("e2e", "flows", "25-session-capabilities.js");
    expect(script).toContain("/session-capabilities?session=${HUBITEM_ID}");
    expect(script).toMatch(/EXPECT === "off" && !off[\s\S]*throw/);
    expect(script).toMatch(/EXPECT === "on" && off[\s\S]*throw/);
  });
});
