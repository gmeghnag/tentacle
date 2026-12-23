import { describe, expect, test } from "bun:test";
import { info } from "@tentacle/core";
import {
  PALETTE_MAX_ROWS,
  SLASH_COMMANDS,
  helpText,
  isSessionMutating,
  lastAssistantText,
  lastUserText,
  matchCommands,
  mcpStatusError,
  paletteWindow,
  quitAction,
  quitCommandStep,
  quitConfirmKey,
  quitConfirmText,
  resolveSlash,
  retryPlan,
  slashCatalog,
  transcriptToMarkdown,
} from "../src/commands.ts";
import type { DisplayItem } from "../src/state.ts";
import { plain } from "./support/notice-plain.ts";

const items: DisplayItem[] = [
  { kind: "user", text: "first" },
  { kind: "assistant", text: "reply one" },
  {
    kind: "tool",
    id: "t1",
    name: "fs_write",
    args: '{"path":"a"}',
    status: "ok",
    durationMs: 1,
    detail: { kind: "diff", path: "a", patch: "@@\n+x\n", added: 1, removed: 0 },
  },
  { kind: "user", text: "second" },
  { kind: "assistant", text: "reply two" },
];

describe("help text", () => {
  test("lists every slash command", () => {
    const text = helpText();
    for (const c of SLASH_COMMANDS) {
      expect(text).toContain(c.name);
    }
  });
});

describe("matchCommands (palette autocomplete)", () => {
  test("a bare slash lists every command", () => {
    expect(matchCommands("/")).toEqual(SLASH_COMMANDS);
  });

  test("filters by case-insensitive prefix", () => {
    const names = matchCommands("/co").map((c) => c.name);
    expect(names).toEqual(["/compact", "/copy", "/context"]);
    expect(matchCommands("/CO").map((c) => c.name)).toEqual(["/compact", "/copy", "/context"]);
  });

  test("closes once the name is fully and unambiguously typed", () => {
    expect(matchCommands("/compact")).toEqual([]);
  });

  test("is inactive without a leading slash or once a space is typed", () => {
    expect(matchCommands("hello")).toEqual([]);
    expect(matchCommands("/save now")).toEqual([]);
  });

  test("returns nothing for an unknown command", () => {
    expect(matchCommands("/zzz")).toEqual([]);
  });
});

describe("last-message lookup", () => {
  test("finds the most recent assistant and user text", () => {
    expect(lastAssistantText(items)).toBe("reply two");
    expect(lastUserText(items)).toBe("second");
  });

  test("returns null when absent", () => {
    expect(lastAssistantText([])).toBeNull();
    // A command's notice (`/mcp`, `/model`) is not a reply: /copy skips it.
    expect(
      lastAssistantText([
        { kind: "assistant", text: "the reply" },
        { kind: "assistant", text: "Model: `m`", notice: true },
      ]),
    ).toBe("the reply");
    expect(lastUserText([{ kind: "assistant", text: "x" }])).toBeNull();
  });
});

describe("transcriptToMarkdown", () => {
  test("renders users, assistants and tools with a diff fence", () => {
    const md = transcriptToMarkdown(items);
    expect(md).toContain("## User\n\nfirst");
    expect(md).toContain("## Assistant\n\nreply one");
    expect(md).toContain("### Tool ✔ `fs_write`");
    expect(md).toContain("```diff");
    expect(md).toContain("+x");
  });

  test("omits empty assistant items", () => {
    const md = transcriptToMarkdown([{ kind: "assistant", text: "   " }]);
    expect(md.trim()).toBe("");
  });
});

describe("isSessionMutating", () => {
  test("flags turn-starting / session-swapping commands only", () => {
    expect(isSessionMutating("/retry")).toBe(true);
    expect(isSessionMutating("/clear")).toBe(true);
    // Read-only or self-guarding commands are safe to run mid-turn.
    for (const cmd of ["/help", "/model", "/tokens", "/copy", "/save", "/compact", "/exit"]) {
      expect(isSessionMutating(cmd)).toBe(false);
    }
  });
});

describe("quitAction", () => {
  test("idle quits; mid-turn /exit stops first; a second request quits; Ctrl+C mid-turn only stops", () => {
    expect(quitAction("command", false, false)).toBe("exit");
    expect(quitAction("ctrl-c", false, false)).toBe("exit");
    expect(quitAction("command", true, false)).toBe("stop-then-exit");
    expect(quitAction("ctrl-c", true, false)).toBe("stop");
    expect(quitAction("command", true, true)).toBe("exit");
    expect(quitAction("ctrl-c", true, true)).toBe("exit");
  });

  test("a foreign turn (docs/feat/tui-foreign-turns.md C4): /exit exits at once, Ctrl+C still only stops it", () => {
    expect(quitAction("command", true, false, true)).toBe("exit");
    expect(quitAction("ctrl-c", true, false, true)).toBe("stop");
    expect(quitAction("ctrl-c", true, true, true)).toBe("exit");
  });

  test("a runtime that detaches on quit (connect, docs/feat/connect-sessions.md): /exit mid-own-turn exits at once; Ctrl+C still stops", () => {
    // Mutation: ignore `detaches` → "stop-then-exit".
    expect(quitAction("command", true, false, false, true)).toBe("exit");
    expect(quitAction("ctrl-c", true, false, false, true)).toBe("stop");
    expect(quitAction("command", true, false, false, false)).toBe("stop-then-exit");
  });
});

describe("D1 quitCommandStep (docs/fix/detach-live.md A1)", () => {
  const base = {
    running: false,
    exitPending: false,
    foreign: false,
    detaches: false,
    endsSession: false,
    others: 0,
    // 6a-2: no background sub-agents running, so nothing is lost by quitting.
    agents: 0,
    confirmed: false,
  };
  test("every row, first match wins", () => {
    // Mutations: drop the `confirm` row; `endsSession` honours `foreign` (FAIL 39's path back).
    // A second request: out at once, even with others and no confirmation.
    expect(quitCommandStep({ ...base, exitPending: true, running: true, others: 2 })).toBe("exit");
    // Others on the session, not confirmed: ask first, idle or running.
    expect(quitCommandStep({ ...base, endsSession: true, others: 1 })).toBe("confirm");
    expect(quitCommandStep({ ...base, endsSession: true, others: 2, running: true })).toBe(
      "confirm",
    );
    // Confirmed, or alone: a running turn stops first, a FOREIGN one too.
    expect(
      quitCommandStep({ ...base, endsSession: true, others: 2, confirmed: true, running: true }),
    ).toBe("stop-then-exit");
    expect(
      quitCommandStep({
        ...base,
        endsSession: true,
        running: true,
        foreign: true,
        confirmed: true,
      }),
    ).toBe("stop-then-exit");
    expect(quitCommandStep({ ...base, endsSession: true })).toBe("exit");
    // A turn running on a session this quit ENDS: ask first (owner decision 2); N = stay.
    expect(quitCommandStep({ ...base, endsSession: true, running: true })).toBe("confirm");
    expect(quitCommandStep({ ...base, endsSession: true, running: true, confirmed: true })).toBe(
      "stop-then-exit",
    );
    // Otherwise `quitAction` as today: a foreign turn is left running; `connect` leaves at once.
    expect(quitCommandStep({ ...base, running: true, foreign: true })).toBe("exit");
    expect(quitCommandStep({ ...base, running: true, detaches: true })).toBe("exit");
    expect(quitCommandStep({ ...base, running: true })).toBe("stop-then-exit");
    expect(quitCommandStep(base)).toBe("exit");
  });

  test("a running turn is asked in its own words; another client attached keeps its own", () => {
    expect(quitConfirmText({ others: 0, agents: 0, names: [], turn: true })).toBe(
      "the agent is still working — end it? (/detach leaves it running) (y/N)",
    );
    expect(quitConfirmText({ others: 1, agents: 0, names: [], turn: true })).toBe(
      "1 other terminal attached — close the session for all? (y/N)",
    );
  });

  test("the text, singular and plural; only y/Y confirms, Enter is No", () => {
    expect(quitConfirmText({ others: 1, agents: 0, names: [] })).toBe(
      "1 other terminal attached — close the session for all? (y/N)",
    );
    expect(quitConfirmText({ others: 3, agents: 0, names: [] })).toBe(
      "3 other terminals attached — close the session for all? (y/N)",
    );
    expect(quitConfirmKey("y")).toBe("yes");
    expect(quitConfirmKey("Y")).toBe("yes");
    for (const char of ["", "\r", "n", "N", "\u001b", "q", "yes"]) {
      expect(quitConfirmKey(char)).toBe("no");
    }
    // Ink reports Ctrl+Y as `y` with `ctrl`: not a yes.
    expect(quitConfirmKey("y", true)).toBe("no");
  });
});

describe("/sessions and /close (docs/feat/connect-sessions.md, session-verbs D3)", () => {
  test("/sessions is a read; /close is kept only to ANSWER that it is now /quit", () => {
    const names = SLASH_COMMANDS.map((c) => c.name);
    expect(names).toContain("/sessions");
    // Registered to answer, but not offered (docs/fix/help-stale-entries.md).
    expect(names).not.toContain("/close");
    expect(resolveSlash("/close", []).kind).toBe("builtin");
    // It mutates nothing any more, so it is not gated as a session-mutating
    // command: it must answer mid-turn too.
    expect(isSessionMutating("/close")).toBe(false);
    expect(isSessionMutating("/sessions")).toBe(false);
  });
});

describe("skills as /name (docs/feat/skills-slash.md)", () => {
  const skills = [
    { name: "deploy-app", description: "Deploy the app\nto staging." },
    { name: "help", description: "a skill named like a built-in" },
    { name: "quit", description: "shadowed by the /exit alias" },
    { name: "deploy-app", description: "duplicate" },
    { name: "compact-notes", description: "Notes." },
  ];

  test("resolveSlash: only an exact first token selects a skill; the rest is never parsed", () => {
    const cases: [string, ReturnType<typeof resolveSlash>][] = [
      ["/deploy-app", { kind: "skill", name: "deploy-app", text: "/deploy-app" }],
      [
        "/deploy-app to staging, then /tmp/x",
        { kind: "skill", name: "deploy-app", text: "/deploy-app to staging, then /tmp/x" },
      ],
      ["/deploy-app\nmore", { kind: "skill", name: "deploy-app", text: "/deploy-app\nmore" }],
      ["/help", { kind: "builtin", command: "/help" }],
      ["/help me", { kind: "builtin", command: "/help" }],
      ["/quit", { kind: "builtin", command: "/quit" }],
      ["/tmp/x is broken", { kind: "unknown", command: "/tmp/x" }],
      ["/deploy-app/x", { kind: "unknown", command: "/deploy-app/x" }],
      ["/Deploy-App", { kind: "unknown", command: "/Deploy-App" }],
      ["/deploy", { kind: "unknown", command: "/deploy" }],
      ["/", { kind: "unknown", command: "/" }],
    ];
    for (const [text, want] of cases) {
      expect({ text, got: resolveSlash(text, skills) }).toEqual({ text, got: want });
    }
    // Without the daemon's catalog nothing is a skill.
    expect(resolveSlash("/deploy-app", [])).toEqual({ kind: "unknown", command: "/deploy-app" });
  });

  test("slashCatalog: built-ins first, skills after; a built-in name shadows a skill (reported)", () => {
    const catalog = slashCatalog(skills);
    expect(catalog.commands.slice(0, SLASH_COMMANDS.length)).toEqual([...SLASH_COMMANDS]);
    expect(catalog.commands.slice(SLASH_COMMANDS.length)).toEqual([
      { name: "/deploy-app", description: "Deploy the app to staging.", skill: true },
      { name: "/compact-notes", description: "Notes.", skill: true },
    ]);
    expect(catalog.shadowed).toEqual(["help", "quit"]);
    expect([...catalog.skillNames]).toEqual(["deploy-app", "compact-notes"]);
  });

  test("matchCommands lists skills by prefix; /compact keeps the palette open for /compact-notes", () => {
    expect(matchCommands("/dep", skills).map((c) => c.name)).toEqual(["/deploy-app"]);
    expect(matchCommands("/compact", skills).map((c) => c.name)).toEqual([
      "/compact",
      "/compact-notes",
    ]);
    expect(matchCommands("/deploy-app", skills)).toEqual([]);
    expect(matchCommands("/", skills)).toHaveLength(SLASH_COMMANDS.length + 2);
    expect(matchCommands("/dep")).toEqual([]);
  });

  test("an exactly typed name comes first, so Enter/Tab run what was typed (review finding 1)", () => {
    // Precedence order across scopes is not alphabetical: project deploy-prod
    // before user deploy. Built-ins are listed first: a skill `c` after /clear.
    const ordered = [
      { name: "deploy-prod", description: "p" },
      { name: "deploy", description: "d" },
      { name: "c", description: "c" },
    ];
    expect(matchCommands("/deploy", ordered).map((c) => c.name)).toEqual([
      "/deploy",
      "/deploy-prod",
    ]);
    expect(matchCommands("/c", ordered)[0]?.name).toBe("/c");
    // No exact match: catalog order, unchanged.
    expect(matchCommands("/dep", ordered).map((c) => c.name)).toEqual(["/deploy-prod", "/deploy"]);
  });

  test("descriptions drop bidi overrides and zero-width characters (review finding 5)", () => {
    const [entry] = slashCatalog([
      { name: "a", description: "safe\u202e txt.exe\u200b\u2066x\u2069\ufeff" },
    ]).commands.filter((c) => c.skill);
    expect(entry?.description).toBe("safe txt.exex");
  });

  test("helpText lists the skills and the shadowed ones; unchanged without skills", () => {
    const help = helpText(skills);
    expect(help).toContain("**Skills**");
    expect(help).toContain("`/deploy-app [what to do]` — Deploy the app to staging.");
    expect(help).toContain("skill `help` is hidden by the built-in `/help`");
    expect(helpText([])).toBe(helpText());
    expect(helpText()).not.toContain("Skills");
  });

  test("retryPlan: a prompt as is; a past activation is an activation again, or gone", () => {
    expect(retryPlan("fix the bug", skills)).toEqual({ kind: "prompt", text: "fix the bug" });
    expect(retryPlan("/deploy-app now", skills)).toEqual({
      kind: "skill",
      name: "deploy-app",
      text: "/deploy-app now",
    });
    expect(retryPlan("/deploy-app now", [])).toEqual({ kind: "gone", command: "/deploy-app" });
  });

  test("paletteWindow keeps the selection visible within PALETTE_MAX_ROWS rows", () => {
    expect(paletteWindow(0, 0)).toEqual({ start: 0, end: 0 });
    expect(paletteWindow(3, 2)).toEqual({ start: 0, end: 3 });
    expect(paletteWindow(200, 0)).toEqual({ start: 0, end: PALETTE_MAX_ROWS });
    expect(paletteWindow(200, PALETTE_MAX_ROWS - 1)).toEqual({ start: 0, end: PALETTE_MAX_ROWS });
    expect(paletteWindow(200, PALETTE_MAX_ROWS)).toEqual({ start: 1, end: PALETTE_MAX_ROWS + 1 });
    expect(paletteWindow(200, 199)).toEqual({ start: 200 - PALETTE_MAX_ROWS, end: 200 });
    expect(paletteWindow(200, 999)).toEqual({ start: 200 - PALETTE_MAX_ROWS, end: 200 });
    for (let sel = 0; sel < 30; sel++) {
      const w = paletteWindow(30, sel);
      expect(sel >= w.start && sel < w.end && w.end - w.start === PALETTE_MAX_ROWS).toBe(true);
    }
  });
});

describe("/mcp (docs/feat/mcp-status.md; the panel: mcp-panel.test.ts)", () => {
  test("is a built-in, not session-mutating", () => {
    expect(SLASH_COMMANDS.map((c) => c.name)).toContain("/mcp");
    expect(isSessionMutating("/mcp")).toBe(false);
  });

  test("errors: MethodNotFound → unsupported daemon; anything else → its message", () => {
    expect(mcpStatusError(Object.assign(new Error("unknown method"), { code: -32601 }))).toEqual(
      info("Can't use /mcp here", "it needs a newer tentacle"),
    );
    expect(plain(mcpStatusError(new Error("not connected to the daemon")))).toBe(
      "Warning · Couldn't use MCP status — not connected to the daemon",
    );
  });
});

describe("transcriptToMarkdown with images (attachments-tui D7)", () => {
  test("a saved transcript carries the prompt's image lines", () => {
    const md = transcriptToMarkdown([
      { kind: "user", text: "what is this?", images: ["[image: a.png]", "[image: b.png]"] },
    ]);
    expect(md).toContain("## User");
    expect(md).toContain("what is this?");
    expect(md).toContain("[image: a.png]");
    expect(md).toContain("[image: b.png]");
  });

  test("an image-only prompt saves its image lines", () => {
    const md = transcriptToMarkdown([{ kind: "user", text: "", images: ["[image: a.png]"] }]);
    expect(md).toContain("[image: a.png]");
  });
});
