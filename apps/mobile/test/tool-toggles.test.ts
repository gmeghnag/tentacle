/**
 * The Tools sheet's Built-in segment and the skills' expansion
 * (docs/feat/mobile-tool-toggles.md OD1-OD5, OD10, OD11): the view-model, the
 * hub's figures, the controller's pull and the app's wiring of it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  SessionCapabilitiesWire,
  SessionSkillsResult,
  SessionToolsResult,
  SkillListEntry,
  ToolListEntry,
} from "@tentacle/protocol";
import { JsonRpcErrorCode } from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import { hubContextOf } from "../src/hub-session.ts";
import { type InfoPort, createSessionInfo } from "../src/session-info-controller.ts";
import { type CapabilitySwitches, switchNote } from "../src/session-info.ts";
import {
  type ToolsFacts,
  type ToolsUi,
  toolsRim,
  toolsSummary,
  toolsView,
} from "../src/tools-view.ts";

const NOTHING: SessionSkillsResult = { slash: [], skills: [], problems: [], moreProblems: 0 };

const TOOLS: readonly ToolListEntry[] = [
  { name: "bash", group: "shell", tokens: 600 },
  { name: "bash_output", group: "shell", tokens: 300 },
  { name: "bash_kill", group: "shell", tokens: 200 },
  { name: "web_fetch", tokens: 400 },
  { name: "skill", tokens: 100, locked: true },
];

const caps = (
  disabledTools: string[] | undefined,
  over: Partial<CapabilitySwitches> = {},
): CapabilitySwitches => {
  const state: SessionCapabilitiesWire = {
    disabledMcp: [],
    disabledSkills: [],
    ...(disabledTools === undefined ? {} : { disabledTools }),
  };
  return { phase: "on", state, changedBy: {}, error: null, ...over };
};

function facts(over: Partial<ToolsFacts> = {}): ToolsFacts {
  return {
    phase: "open",
    link: "up",
    computerName: "MacBook Pro",
    mcp: { state: "ready", value: { servers: [] } },
    skills: { state: "ready", value: NOTHING },
    builtins: { state: "ready", value: { tools: [...TOOLS] } },
    capabilities: caps([]),
    ...over,
  };
}

const ui = (over: Partial<ToolsUi> = {}): ToolsUi => ({
  segment: "tool",
  query: "",
  open: new Set<string>(),
  ...over,
});

const rows = (view: ReturnType<typeof toolsView>) => view.bands;
const row = (view: ReturnType<typeof toolsView>, key: string) =>
  view.bands.find((band) => band.key === key);

describe("the Built-in segment (OD1, OD2)", () => {
  test("three segments in order; Built-in counts GROUPS", () => {
    const view = toolsView(facts(), ui());
    expect(view.segments.map((s) => [s.id, s.label, s.count])).toEqual([
      ["mcp", "MCP", 0],
      ["skill", "Skills", 0],
      ["tool", "Built-in", 3],
    ]);
  });

  test("one row per group (or ungrouped tool), in first-appearance order, with summed tokens", () => {
    const view = toolsView(facts(), ui());
    expect(rows(view).map((b) => [b.key, b.title, b.value, b.subtitle])).toEqual([
      ["tool:shell", "shell", "~1.1k", "3 tools"],
      ["tool:web_fetch", "web_fetch", "~400", "1 tool"],
      ["tool:skill", "skill", "~100", "Always on · it runs your skills"],
    ]);
    expect(row(view, "tool:shell")?.tools).toEqual({
      names: ["bash", "bash_output", "bash_kill"],
      more: 0,
    });
  });

  test("on: a live switch; off: dim, `Off` words, and a tap that turns it on", () => {
    const on = row(toolsView(facts(), ui()), "tool:shell");
    expect(on?.switch).toEqual({
      kind: "tool",
      name: "shell",
      on: true,
      interactive: true,
      accessibilityLabel: "Show shell to the model in this session",
    });
    expect(on?.dim).toBe(false);
    const off = row(
      toolsView(facts({ capabilities: caps(["bash", "bash_kill", "bash_output"]) }), ui()),
      "tool:shell",
    );
    expect(off?.subtitle).toBe("Off · hidden from the model");
    expect(off?.switch?.on).toBe(false);
    expect(off?.dim).toBe(true);
    expect(off?.toolsDim).toBe(true);
  });

  test("F8: a partial group reads OFF and names the off members (a tap turns it all on)", () => {
    const one = row(toolsView(facts({ capabilities: caps(["bash_kill"]) }), ui()), "tool:shell");
    expect(one?.switch?.on).toBe(false);
    expect(one?.subtitle).toBe("Partly off · bash_kill");
    const more = toolsView(
      facts({
        builtins: {
          state: "ready",
          value: {
            tools: ["a", "b", "c", "d"].map((name) => ({ name, group: "g", tokens: 1 })),
          },
        },
        capabilities: caps(["a", "b", "c"]),
      }),
      ui(),
    );
    expect(row(more, "tool:g")?.subtitle).toBe("Partly off · a, b +1");
  });

  test("locked: a ghost switch, on, whatever the set says", () => {
    const locked = row(toolsView(facts(), ui()), "tool:skill");
    expect(locked?.switch).toMatchObject({ on: true, interactive: false });
    const other = toolsView(
      facts({
        builtins: { state: "ready", value: { tools: [{ name: "ask", tokens: 1, locked: true }] } },
      }),
      ui(),
    );
    expect(row(other, "tool:ask")?.subtitle).toBe("Always on");
  });

  test("F7: a disabled name in no listed group makes no phantom row", () => {
    const view = toolsView(facts({ capabilities: caps(["browser_open"]) }), ui());
    expect(rows(view)).toHaveLength(3);
    expect(view.note).toStartWith("~1.6k tokens offered · 0 tools off");
  });

  test("OD4: the footnote sums the ON members, counts the off ones, then explains", () => {
    const view = toolsView(facts({ capabilities: caps(["bash", "web_fetch"]) }), ui());
    expect(view.note).toBe(
      "~600 tokens offered · 2 tools off\nOff hides it from the model in this session, from the next reply.",
    );
    expect(toolsView(facts({ capabilities: caps(["bash"]) }), ui()).note).toContain(
      " · 1 tool off",
    );
  });

  test("F6: a refused set is said under the band", () => {
    const view = toolsView(
      facts({ capabilities: caps([], { error: { kind: "tool", text: "unknown tool" } }) }),
      ui(),
    );
    expect(view.note).toContain("Couldn't switch: unknown tool");
  });

  test("F2: no `disabledTools` → read-only rows from the entries' own flags, and `update it`", () => {
    const view = toolsView(
      facts({
        capabilities: caps(undefined),
        builtins: {
          state: "ready",
          value: {
            tools: [{ name: "web_fetch", tokens: 400, disabled: true }, ...TOOLS.slice(0, 3)],
          },
        },
      }),
      ui(),
    );
    expect(rows(view).every((b) => b.switch === undefined)).toBe(true);
    expect(row(view, "tool:web_fetch")?.subtitle).toBe("Off · hidden from the model");
    expect(view.note).toContain("The tentacle on MacBook Pro can't turn tools off — update it.");
  });

  test("F4: the link down dims every row and nothing is interactive", () => {
    const view = toolsView(
      facts({ link: "down", capabilities: caps([], { phase: "offline" }) }),
      ui(),
    );
    expect(rows(view).every((b) => b.dim)).toBe(true);
    expect(rows(view).every((b) => b.switch?.interactive === false)).toBe(true);
  });

  test("F1/F3/F5/F9: the pull's phases and words, and no rows", () => {
    const phaseOf = (builtins: ToolsFacts["builtins"]) => {
      const view = toolsView(facts({ builtins }), ui());
      expect(view.bands).toEqual([]);
      expect(view.note).toBeUndefined();
      return view.segments[2];
    };
    expect(phaseOf({ state: "loading" })).toMatchObject({ phase: "loading", count: null });
    expect(phaseOf({ state: "error", kind: "unsupported" })).toMatchObject({
      phase: "unsupported",
      empty: { title: "Needs a newer tentacle on MacBook Pro" },
    });
    expect(phaseOf({ state: "error", kind: "not-open" })).toMatchObject({
      phase: "not-open",
      empty: { title: "Open the session to turn tools on or off" },
    });
    expect(phaseOf({ state: "error", kind: "offline" })?.phase).toBe("offline");
    expect(phaseOf({ state: "error", kind: "error" })).toMatchObject({
      phase: "error",
      retry: true,
    });
    expect(phaseOf({ state: "ready", value: { tools: [] } })).toMatchObject({
      phase: "empty",
      count: 0,
    });
  });

  test("search matches a group, or a member (which forces the row open)", () => {
    const byGroup = toolsView(facts(), ui({ query: "shel" }));
    expect(rows(byGroup).map((b) => [b.key, b.expanded])).toEqual([["tool:shell", false]]);
    const byMember = toolsView(facts(), ui({ query: "bash_out" }));
    expect(rows(byMember).map((b) => [b.key, b.expanded])).toEqual([["tool:shell", true]]);
    expect(toolsView(facts(), ui({ query: "zzz" })).noMatches).toBe(true);
    const opened = toolsView(facts(), ui({ open: new Set(["tool:shell"]) }));
    expect(row(opened, "tool:shell")?.expanded).toBe(true);
  });
});

describe("a skill row expands to its description (OD10)", () => {
  const skill = (over: Partial<SkillListEntry> = {}): SkillListEntry => ({
    name: "deploy",
    description: "Ships the app",
    scope: "project",
    user: true,
    model: true,
    location: "/srv/app/.agents/skills/deploy/SKILL.md",
    ...over,
  });
  const view = (entry: SkillListEntry, open: string[] = []) =>
    toolsView(
      facts({ skills: { state: "ready", value: { ...NOTHING, skills: [entry] } } }),
      ui({ segment: "skill", open: new Set(open) }),
    ).bands[0];

  test("`detail` is the description; `expanded` follows `open`", () => {
    expect(view(skill())).toMatchObject({ detail: "Ships the app", expanded: false });
    expect(view(skill(), ["skill:deploy"])?.expanded).toBe(true);
  });

  test("an Off skill keeps its description as the detail, its subtitle the Off words", () => {
    const off = view(skill({ user: false, model: false }));
    expect(off?.detail).toBe("Ships the app");
  });

  test("F12: an empty description is not expandable", () => {
    expect(view(skill({ description: "" }), ["skill:deploy"])).toMatchObject({
      detail: null,
      expanded: false,
    });
  });
});

describe("switchNote for the built-in tools (OD4)", () => {
  test("an older daemon, a closed session and a refused set read as `tools`", () => {
    expect(switchNote(caps([], { phase: "unsupported" }), "tool", "MacBook Pro", true)).toBe(
      "The tentacle on MacBook Pro can't turn tools off — update it.",
    );
    expect(switchNote(caps([], { phase: "not-open" }), "tool", "MacBook Pro", true)).toBe(
      "Open the session to turn tools on or off",
    );
    expect(
      switchNote(caps([], { error: { kind: "tool", text: "unknown" } }), "tool", "Mac", true),
    ).toBe("Couldn't switch: unknown");
  });
});

describe("the hub's figures (OD5)", () => {
  test("`builtins` counts the toggleable groups; the rim ignores them", () => {
    const summary = toolsSummary(facts({ capabilities: caps(["web_fetch"]) }));
    expect(summary).toEqual({ known: true, total: 0, on: 0, builtins: 2 });
    expect(toolsRim(summary)).toBeNull();
    expect(
      toolsSummary(facts({ builtins: { state: "error", kind: "unsupported" } })).builtins,
    ).toBe(0);
  });

  test("F11: no MCP and no skills does not dim Tools while built-in groups exist", () => {
    const dimmed = (builtins: number) =>
      hubContextOf({
        link: "up",
        turn: null,
        ended: null,
        dictation: false,
        tools: { known: true, total: 0, on: 0, builtins },
      }).toolsEmpty;
    expect(dimmed(2)).toBe(false);
    expect(dimmed(0)).toBe(true);
  });
});

describe("the controller pulls the built-ins (OD11)", () => {
  const RESULT: SessionToolsResult = { tools: [{ name: "web_fetch", tokens: 400 }] };
  type Handle = NonNullable<ReturnType<InfoPort["session"]>>;

  const harness = (tools: Handle["tools"], phase: "open" | "failed" = "open") => {
    const handle: Handle = {
      skills: () => Promise.resolve(NOTHING),
      context: () => Promise.resolve({ used: 0, exact: true }),
      ...(tools === undefined ? {} : { tools }),
    };
    return createSessionInfo({
      daemon: () => undefined,
      now: () => 0,
      computerName: () => "MacBook Pro",
      title: () => "t",
      phase: () => phase,
      sessionId: "s-1",
      mcpStatus: () => Promise.resolve([]),
      sessionList: () => Promise.resolve({ sessions: [] }),
      session: () => handle,
    });
  };

  test("open pulls them; pullTools re-pulls them", async () => {
    let asked = 0;
    const info = harness(() => {
      asked += 1;
      return Promise.resolve(RESULT);
    });
    await info.open();
    expect(info.state().tools.builtins).toEqual({ state: "ready", value: RESULT });
    await info.pullTools();
    expect(asked).toBe(2);
  });

  test("F1: no `tools` on the handle, or MethodNotFound → unsupported", async () => {
    const without = harness(undefined);
    await without.open();
    expect(without.state().tools.builtins).toEqual({ state: "error", kind: "unsupported" });
    const old = harness(() =>
      Promise.reject(new RpcError(JsonRpcErrorCode.MethodNotFound, "no such method")),
    );
    await old.open();
    expect(old.state().tools.builtins).toEqual({ state: "error", kind: "unsupported" });
    await old.pullTools();
    expect(old.state().tools.builtins).toEqual({ state: "error", kind: "unsupported" });
  });

  test("F3: not attached → not-open, and nothing is asked", async () => {
    let asked = 0;
    const info = harness(() => {
      asked += 1;
      return Promise.resolve(RESULT);
    }, "failed");
    await info.open();
    await info.pullTools();
    expect(info.state().tools.builtins).toEqual({ state: "error", kind: "not-open" });
    expect(asked).toBe(0);
  });

  test("F10: an answer from before a reopen is dropped", async () => {
    let served = 0;
    let late: (value: SessionToolsResult) => void = () => {};
    const info = harness(() => {
      served += 1;
      if (served === 2) {
        return new Promise((resolve) => {
          late = resolve;
        });
      }
      return Promise.resolve({ tools: [{ name: `served-${served}`, tokens: 1 }] });
    });
    await info.open();
    const slow = info.pullTools();
    info.close();
    await info.open();
    late({ tools: [{ name: "late", tokens: 1 }] });
    await slow;
    const pull = info.state().tools.builtins;
    expect(pull.state === "ready" ? pull.value.tools.map((t) => t.name) : null).toEqual([
      "served-3",
    ]);
  });

  test("the app's handle wrapper forwards `tools()` (App.tsx `infoWiring`)", () => {
    const app = readFileSync(join(import.meta.dir, "..", "App.tsx"), "utf8");
    const at = app.indexOf("function infoWiring(");
    expect(at).toBeGreaterThan(-1);
    const wiring = app.slice(at, app.indexOf("\n}\n", at));
    expect(wiring).toContain("tools: () => remote.tools()");
  });
});
