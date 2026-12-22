/**
 * The built-in tool name table (docs/feat/tool-toggles.md D1): pure data and
 * functions, no I/O, no Node — so the agent, the daemon, the config validation,
 * the TUI AND the phone's bundle (via `@tentacle/client`) read ONE table.
 * `@tentacle/config` re-exports it next to the `tools.enabled` resolution.
 */

import { visualGroupTools } from "./visual-kinds.ts";

/** Tools that can never be switched off (single skills stay switchable via `/skills`). */
export const ALWAYS_ON_TOOLS: readonly string[] = ["skill"];

/** The switchable groups, by name. A single-member group is named after its tool. */
export const TOOL_GROUPS: Readonly<Record<string, readonly string[]>> = {
  subagents: [
    "agent_task",
    "agent_status",
    "agent_control",
    "agent_message",
    "agent_kill",
    "agent_notify",
  ],
  shell: ["shell", "shell_output", "shell_kill"],
  schedule: ["schedule_create", "schedule_control"],
  // Derived from the ONE visuals table (docs/feat/visual-api.md V1).
  visuals: visualGroupTools(),
  context_reset: ["context_reset"],
  move_session: ["move_session"],
  workload_shell: ["workload_shell"],
  // The user's real Chrome (docs/feat/browser-inspect.md B4): OFF per session
  // unless `tools.enabled.browser` says otherwise (`browserDefaultOff`).
  browser: [
    "browser_tabs",
    "browser_open",
    "browser_read",
    "browser_shot",
    "browser_net",
    "browser_console",
    // B5: acting (each asks the user itself when the action is consequential).
    "browser_click",
    "browser_type",
    // docs/feat/browser-act.md OD2: never asks (a scroll touches only the page's
    // own viewport), and it lives in the classifier like every other action.
    "browser_scroll",
    "browser_close",
    // feat/browser-show-tab: brings one of the session's tabs (and its window)
    // to the front when the person asks; it asks every time, like any action.
    "browser_show",
  ],
  // The person's own desktop, READ ONLY (docs/feat/desktop-control.md §3, slice
  // D1): OFF per session unless `tools.enabled.desktop` says otherwise
  // (`desktopDefaultOff`). Only the worker and `serve` register them, and only
  // when the native helper answered `probe` with `ok`.
  // D3 adds acting on that desktop: each action asks the person itself, and a
  // lease on ONE window covers the rest of the turn (≤ 10 min).
  desktop: [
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
  ],
  // The paired phone's sensors (docs/feat/mobile-sensors-tools.md D1): OFF per
  // session unless `tools.enabled.sensors` says otherwise (`sensorsDefaultOff`).
  // Only `serve` registers them, and only once a source was seen.
  sensors: ["sensor_status", "sensor_read"],
};

/**
 * The browser tools a session starts with switched OFF (B4 «off by default»):
 * every member unless `tools.enabled` names it or the `browser` group. Applied
 * only where the tools are registered (the worker, `serve`).
 * `desktopOn`: the build turned the `desktop` group on, so the browser group
 * comes with it (Q2, fix/desktop-browser-routing) — driving a web page by
 * pixels is what the browser tools exist for. An explicit
 * `tools.enabled.browser: false` still wins (it is a key, and it returns []
 * above; `disabledToolsOf` then switches the group off).
 */
export function browserDefaultOff(
  enabled: Readonly<Record<string, boolean>>,
  desktopOn = false,
): string[] {
  if (Object.hasOwn(enabled, "browser")) {
    return [];
  }
  if (desktopOn && enabled.desktop === true) {
    return [];
  }
  return (TOOL_GROUPS.browser ?? []).filter((tool) => !Object.hasOwn(enabled, tool));
}

/**
 * The desktop tools a session starts with switched OFF (D1 «off by default»):
 * the same shape as `browserDefaultOff`, and the same rule — the `desktop`
 * group key turns every member on, a single tool only itself.
 */
export function desktopDefaultOff(enabled: Readonly<Record<string, boolean>>): string[] {
  if (Object.hasOwn(enabled, "desktop")) {
    return [];
  }
  return (TOOL_GROUPS.desktop ?? []).filter((tool) => !Object.hasOwn(enabled, tool));
}

/**
 * The sensor tools a session starts with switched OFF: the same shape as
 * `browserDefaultOff` — the group key turns every member on, a single tool only
 * itself.
 */
export function sensorsDefaultOff(enabled: Readonly<Record<string, boolean>>): string[] {
  if (Object.hasOwn(enabled, "sensors")) {
    return [];
  }
  return (TOOL_GROUPS.sensors ?? []).filter((tool) => !Object.hasOwn(enabled, tool));
}

/**
 * The desktop tools whose result carries a FRAME of the person's screen
 * (docs/feat/desktop-act-observe.md D6): a request resends only the newest few,
 * so a long desktop task does not re-upload twenty screenshots every round.
 */
export const DESKTOP_FRAME_TOOL_NAMES: readonly string[] = ["desktop_shot", "desktop_do"];

/** The groups that start OFF (the one list `isDefaultOffTool` and the prompt hint share). */
export const DEFAULT_OFF_GROUPS: readonly string[] = ["browser", "desktop", "sensors"];

/**
 * A tool that is OFF unless the host's config turns it on (the browser and
 * desktop groups).
 * A `serve` reload keeps such a tool off when its host built it off: a record
 * cannot tell "the person turned it on" from "written before it existed"
 * (all-on logs nothing), and the safe reading of either is off.
 */
export function isDefaultOffTool(name: string): boolean {
  return DEFAULT_OFF_GROUPS.some((group) => (TOOL_GROUPS[group] ?? []).includes(name));
}

/** Built-ins in no group. */
const UNGROUPED_TOOLS: readonly string[] = [
  "fs_read",
  "fs_write",
  "fs_edit",
  "fs_multi_edit",
  "search",
  "skill",
  "workflow",
];

/** Every built-in a session may offer (grouped or not), `skill` included. Sorted. */
export const BUILTIN_TOOL_NAMES: readonly string[] = [
  ...new Set([...Object.values(TOOL_GROUPS).flat(), ...UNGROUPED_TOOLS]),
].sort();

/** Whether `name` is a switchable group's name. */
export const isToolGroup = (name: string): boolean => Object.hasOwn(TOOL_GROUPS, name);

/**
 * A group → its members, a switchable tool → `[tool]`; an unknown name or an
 * always-on tool → `undefined`. A single-member group's name is its tool's, so
 * both readings agree.
 */
export function expandToolName(name: string): readonly string[] | undefined {
  if (ALWAYS_ON_TOOLS.includes(name)) {
    return undefined;
  }
  if (isToolGroup(name)) {
    return TOOL_GROUPS[name];
  }
  return BUILTIN_TOOL_NAMES.includes(name) ? [name] : undefined;
}

/** The group a tool belongs to; ungrouped → `undefined`. */
export function groupOfTool(tool: string): string | undefined {
  for (const [group, members] of Object.entries(TOOL_GROUPS)) {
    if (members.includes(tool)) {
      return group;
    }
  }
  return undefined;
}
