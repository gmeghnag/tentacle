import { expect, test } from "bun:test";
import { autoApproves, kindOfTool } from "../src/index.ts";

const MAPPED = [
  ["workflow_approve", "workflow_approve"],
  ["browser_action", "browser_action"],
  ["a2a_add_agent", "agent_add"],
  ["app_publish", "app_publish"],
  ["container_preview", "container_preview"],
  ["container_share", "container_share"],
  ["desktop_action", "desktop_action"],
] as const;

test("each of the seven tools has its kind, and auto-accept never answers it", () => {
  for (const [tool, kind] of MAPPED) {
    expect(kindOfTool(tool)).toBe(kind);
    const request = { tool, kind: kindOfTool(tool), level: "ask", title: "t", input: {} } as const;
    expect(autoApproves(request, true)).toBe(false);
  }
});

test("an ordinary tool, and a prototype name, have none", () => {
  expect(kindOfTool("shell")).toBeUndefined();
  expect(kindOfTool("constructor")).toBeUndefined();
});
