import { describe, expect, test } from "bun:test";
import {
  browserDefaultOff,
  desktopDefaultOff,
  isDefaultOffTool,
  sensorsDefaultOff,
} from "@tentacle/core";
import {
  BUILTIN_TOOL_NAMES,
  TOOL_GROUPS,
  disabledToolsOf,
  expandToolName,
  groupOfTool,
  toolToggleIssues,
  toolToggleNotices,
} from "../src/tool-groups.ts";

// Built-in tool switches (docs/feat/tool-toggles.md D1): the name table and
// the `tools.enabled` resolution.

const ALL_ON = { subagents: true, contextReset: true, sessionHop: true, workloadShell: true };

describe("tool groups", () => {
  test("a group expands to its members, a tool to itself, skill and unknown to undefined", () => {
    expect(expandToolName("visuals")).toEqual([
      "chart",
      "diagram",
      "scene3d",
      "scene3d_physics",
      "scene3d_motion",
      "present",
    ]);
    expect(expandToolName("shell")).toEqual(["shell", "shell_output", "shell_kill"]);
    expect(expandToolName("fs_multi_edit")).toEqual(["fs_multi_edit"]);
    expect(expandToolName("context_reset")).toEqual(["context_reset"]);
    expect(expandToolName("skill")).toBeUndefined();
    expect(expandToolName("fs_mult_edit")).toBeUndefined();
    expect(expandToolName("toString")).toBeUndefined();
  });

  test("groupOfTool reads the table; an ungrouped tool has none", () => {
    expect(groupOfTool("agent_notify")).toBe("subagents");
    expect(groupOfTool("present")).toBe("visuals");
    expect(groupOfTool("scene3d")).toBe("visuals");
    expect(groupOfTool("fs_read")).toBeUndefined();
    expect(groupOfTool("skill")).toBeUndefined();
  });

  test("BUILTIN_TOOL_NAMES holds every group member and skill, sorted", () => {
    for (const members of Object.values(TOOL_GROUPS)) {
      for (const m of members) expect(BUILTIN_TOOL_NAMES).toContain(m);
    }
    expect(BUILTIN_TOOL_NAMES).toContain("skill");
    expect([...BUILTIN_TOOL_NAMES]).toEqual([...BUILTIN_TOOL_NAMES].sort());
  });
});

describe("disabledToolsOf", () => {
  test("groups expand; the result is sorted and de-duplicated", () => {
    expect(disabledToolsOf({ visuals: false, chart: false, fs_multi_edit: false })).toEqual([
      "chart",
      "diagram",
      "fs_multi_edit",
      "present",
      "scene3d",
      "scene3d_motion",
      "scene3d_physics",
    ]);
  });

  test("a single tool beats its group, in both directions (Q2), whatever the key order", () => {
    expect(disabledToolsOf({ agent_task: true, subagents: false })).toEqual([
      "agent_control",
      "agent_kill",
      "agent_message",
      "agent_notify",
      "agent_status",
    ]);
    expect(disabledToolsOf({ subagents: true, agent_task: false })).toEqual(["agent_task"]);
  });

  test("true alone disables nothing; skill and unknown names are ignored", () => {
    expect(disabledToolsOf({ visuals: true })).toEqual([]);
    expect(disabledToolsOf({ skill: false, nope: false })).toEqual([]);
  });
});

describe("toolToggleIssues", () => {
  test("an unknown name is an issue naming it and the valid names", () => {
    const [issue] = toolToggleIssues({ fs_mult_edit: false });
    expect(issue).toContain("tools.enabled.fs_mult_edit");
    expect(issue).toContain("visuals");
    expect(issue).toContain("fs_multi_edit");
  });

  test("skill is an issue: it is always on", () => {
    expect(toolToggleIssues({ skill: false })).toEqual([
      "tools.enabled.skill: skill is always on and cannot be switched",
    ]);
  });

  test("known names are fine", () => {
    expect(toolToggleIssues({ visuals: false, fs_read: true, agent_notify: false })).toEqual([]);
  });
});

describe("toolToggleNotices", () => {
  test("true on a tool whose feature switch is off → one notice per switch", () => {
    const enabled = {
      subagents: true,
      context_reset: true,
      move_session: true,
      workload_shell: true,
    };
    expect(
      toolToggleNotices(enabled, {
        subagents: false,
        contextReset: false,
        sessionHop: false,
        workloadShell: false,
      }),
    ).toEqual([
      "tools.enabled: subagents has no effect — subagents.enabled is off",
      "tools.enabled: context_reset has no effect — contextReset.enabled is off",
      "tools.enabled: move_session has no effect — sessionHop.tool is off",
      "tools.enabled: workload_shell has no effect — workloadShell.tool is off",
    ]);
    expect(toolToggleNotices(enabled, ALL_ON)).toEqual([]);
  });

  test("a member name reads its group's switch; false never notices", () => {
    expect(
      toolToggleNotices(
        { agent_task: true, workload_shell: false },
        { ...ALL_ON, subagents: false, workloadShell: false },
      ),
    ).toEqual(["tools.enabled: agent_task has no effect — subagents.enabled is off"]);
  });
});

describe("browser group coupling (fix/desktop-browser-routing Q2)", () => {
  const BROWSER_TOOLS = [
    "browser_tabs",
    "browser_open",
    "browser_read",
    "browser_shot",
    "browser_net",
    "browser_console",
    "browser_click",
    "browser_type",
    "browser_scroll",
    "browser_close",
    "browser_show",
  ];

  // Mutation: ignore `desktopOn` → a desktop-only session drives web pages by
  // pixels and the browser group comes back OFF → red.
  test("turning the desktop on at build time turns the browser group on too", () => {
    expect(browserDefaultOff({ desktop: true }, true)).toEqual([]);
    expect(browserDefaultOff({ desktop: true }, false)).toEqual(BROWSER_TOOLS);
    expect(browserDefaultOff({}, true)).toEqual(BROWSER_TOOLS);
    // Not a group: one desktop tool on names no desktop.
    expect(browserDefaultOff({ desktop_shot: true }, true)).toEqual(BROWSER_TOOLS);
  });

  // An explicit `tools.enabled.browser: false` is the person's own choice and
  // still wins: the coupled group is not registered on.
  test("an explicit browser: false is not overridden", () => {
    expect(browserDefaultOff({ desktop: true, browser: false }, true)).toEqual([]);
    for (const name of BROWSER_TOOLS) {
      expect(disabledToolsOf({ desktop: true, browser: false })).toContain(name);
    }
  });
});

// The `desktop` group (docs/feat/desktop-control-d1.md D1, D3): three read-only
// tools plus the seven D3 acting ones, OFF per session unless `tools.enabled`
// names them — the browser group's shape (`browserDefaultOff`).
const DESKTOP_TOOLS = [
  "desktop_windows",
  "desktop_shot",
  "desktop_tree",
  "desktop_type",
  "desktop_keys",
  "desktop_mouse",
  "desktop_do",
  "desktop_focus",
  "desktop_launch",
  "desktop_close",
  "desktop_clipboard",
];

describe("desktop group (D1 + D3)", () => {
  test("the group is the read-only tools then the acting ones, each expandable on its own", () => {
    expect(TOOL_GROUPS.desktop).toEqual(DESKTOP_TOOLS);
    expect(expandToolName("desktop")).toEqual(DESKTOP_TOOLS);
    expect(expandToolName("desktop_shot")).toEqual(["desktop_shot"]);
    expect(expandToolName("desktop_type")).toEqual(["desktop_type"]);
    expect(groupOfTool("desktop_tree")).toBe("desktop");
    expect(groupOfTool("desktop_clipboard")).toBe("desktop");
    for (const name of TOOL_GROUPS.desktop ?? []) expect(BUILTIN_TOOL_NAMES).toContain(name);
  });

  // Mutation: `desktopDefaultOff` returning [] → the group starts ON → red.
  test("all ten are off by default", () => {
    expect(desktopDefaultOff({})).toEqual(DESKTOP_TOOLS);
  });

  // Mutation: ignore the single-tool key → naming one tool un-hides nothing → red.
  test("the group key turns them all on; a single tool un-hides only itself", () => {
    expect(desktopDefaultOff({ desktop: true })).toEqual([]);
    expect(desktopDefaultOff({ desktop_shot: true })).toEqual(
      DESKTOP_TOOLS.filter((name) => name !== "desktop_shot"),
    );
  });

  // Mutation: `isDefaultOffTool` reading only the browser group → a `serve`
  // reload would come back with `desktop_*` ON → red (desktop d1, failure modes).
  test("a default-off tool is one of either group", () => {
    expect(isDefaultOffTool("desktop_shot")).toBe(true);
    expect(isDefaultOffTool("desktop_windows")).toBe(true);
    expect(isDefaultOffTool("desktop_type")).toBe(true);
    expect(isDefaultOffTool("browser_shot")).toBe(true);
    expect(isDefaultOffTool("fs_read")).toBe(false);
  });

  // docs/feat/mobile-sensors-tools.md T5: a reload whose record has sensors ON
  // still comes back OFF, exactly like the browser and desktop groups.
  test("the sensors group is default-off, and its tools are default-off", () => {
    expect(DESKTOP_TOOLS.length).toBeGreaterThan(0);
    expect(expandToolName("sensors")).toEqual(["sensor_status", "sensor_read"]);
    expect(groupOfTool("sensor_read")).toBe("sensors");
    expect(sensorsDefaultOff({})).toEqual(["sensor_status", "sensor_read"]);
    expect(sensorsDefaultOff({ sensors: true })).toEqual([]);
    expect(sensorsDefaultOff({ sensor_read: true })).toEqual(["sensor_status"]);
    expect(isDefaultOffTool("sensor_read")).toBe(true);
    expect(isDefaultOffTool("sensor_status")).toBe(true);
  });
});
