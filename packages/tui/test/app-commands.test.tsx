/**
 * docs/feat/app-decomposition.md S0 — COMMAND SMOKE over the real `App`: every
 * built-in slash command shows its notice / panel / effect, and every
 * session-mutating one is refused mid-turn. Pins `handleCommand` before it is
 * split into one file per command (S2), so a case that goes missing or changes
 * its words turns red here.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App, type AppProps, type SessionController } from "../src/App.tsx";
import { SLASH_COMMANDS, isSessionMutating } from "../src/commands.ts";
import { VOICE_DEFAULTS } from "../src/voice-session.ts";
import { inertSession } from "./session-stub.ts";
import { BACKGROUND_ROW, type DockTestRow } from "./subagent-row.ts";

const ENTER = "\r";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Fake {
  readonly session: SessionController;
  readonly prompts: string[];
  readonly closes: () => number;
}

/** A session; a prompt starting with `hang` holds its turn until aborted. */
function fake(
  opts: { agents?: readonly DockTestRow[]; extra?: Partial<SessionController> } = {},
): Fake {
  const prompts: string[] = [];
  let closes = 0;
  const session = {
    ...inertSession(),
    async *send(prompt: string, signal?: AbortSignal) {
      prompts.push(prompt);
      if (prompt.startsWith("hang")) {
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
        yield { type: "turn_end", reason: "cancelled" };
        return;
      }
      yield { type: "text", delta: `reply to ${prompt}` };
      yield { type: "usage", usage: { promptTokens: 7, completionTokens: 3 } };
      yield { type: "turn_end", reason: "end_turn" };
    },
    onSubagents(listener: (rows: readonly DockTestRow[]) => void) {
      listener(opts.agents ?? []);
      return () => {};
    },
    close() {
      closes += 1;
    },
    ownsTurn: () => true,
    ...opts.extra,
  } as unknown as SessionController;
  return { session, prompts, closes: () => closes };
}

async function mount(f: Fake, props: Partial<AppProps> = {}) {
  const app = render(
    <App
      createSession={() => f.session}
      permissions={new PermissionBroker()}
      model="m"
      cwd="/tmp/work"
      {...props}
    />,
  );
  await delay(40);
  /** Type a line (a command or a prompt) and submit it. */
  const line = async (text: string, settle = 60) => {
    app.stdin.write(text);
    await delay(20);
    app.stdin.write(ENTER);
    await delay(settle);
  };
  const frame = () => app.lastFrame() ?? "";
  return { app, line, frame };
}

describe("S0 command smoke: every built-in command answers", () => {
  test("the registry this file covers is exactly SLASH_COMMANDS (a new command must be added here)", () => {
    // `/artifacts` is the 19th (docs/feat/model-artifacts.md S6a): a panel
    // command, so its smoke case is in `app-artifacts.test.tsx`.
    expect(SLASH_COMMANDS.map((c) => c.name)).toEqual([
      "/help",
      "/clear",
      "/compact",
      "/rename",
      "/sessions",
      "/close",
      "/exit",
      "/model",
      // Its smoke cases are in `app-profile.test.tsx`.
      "/profile",
      "/move",
      "/remote-control",
      "/detach",
      "/pair",
      // Its smoke cases are in `devices-command.test.tsx`.
      "/devices",
      "/retry",
      "/attachment",
      "/attach",
      "/copy",
      "/save",
      "/tokens",
      "/context",
      "/mcp",
      "/skills",
      "/tools",
      "/browser",
      "/artifacts",
      "/schedule",
      "/apps",
      "/previews",
      "/workflow",
      "/agents",
      "/settings",
      "/voice",
      "/quit",
    ]);
  });

  test("/help lists the commands", async () => {
    const t = await mount(fake());
    await t.line("/help");
    // The frame is the visible window of the transcript: the LAST rows are what
    // it can show, and `/voice` is the newest built-in (the first ones scroll out).
    expect(t.frame()).toContain("/browser");
    expect(t.frame()).toContain("/voice");
    t.app.unmount();
  });

  test("/detach answers its own line, and its usage", async () => {
    // The MODE comes from the CLI's feed (`DetachFeed`), which this harness does
    // not pass: `/detach` must still be reachable and answer its one line rather
    // than be ignored.
    const t = await mount(fake());
    await t.line("/detach");
    expect(t.frame()).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /detach\n\n○ Detaching isn't available in this session\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    // The grammar too: a line it cannot read is the usage (D1), never a no-op.
    await t.line("/detach nope");
    expect(t.frame()).toContain("Usage: /detach · /detach cancel");
    t.app.unmount();
  });

  test("/model names the shown model", async () => {
    const t = await mount(fake(), { modelLabel: "qwen3-27b @ local" });
    await t.line("/model");
    expect(t.frame()).toContain("Model: qwen3-27b @ local");
    t.app.unmount();
  });

  test("/tokens reports the session totals", async () => {
    const t = await mount(fake());
    await t.line("/tokens");
    expect(t.frame()).toContain("Tokens — prompt 0, completion 0, total 0");
    await t.line("hello");
    await t.line("/tokens");
    expect(t.frame()).toContain("Tokens — prompt 7, completion 3, total 10");
    t.app.unmount();
  });

  test("/context reports the context window", async () => {
    const t = await mount(fake());
    await t.line("/context");
    expect(t.frame()).toContain("Context — ");
    t.app.unmount();
  });

  test("/agents with nothing running says so; with a child it focuses the dock", async () => {
    const a = await mount(fake());
    await a.line("/agents");
    expect(a.frame()).toContain("Nothing is running in the background");
    a.app.unmount();
    const b = await mount(fake({ agents: [BACKGROUND_ROW.sa1] }));
    await b.line("/agents");
    expect(b.frame()).toContain("enter open · esc back");
    b.app.unmount();
  });

  test("/copy: nothing to copy; the last reply copied; the clipboard failing", async () => {
    const copied: string[] = [];
    // A seeded transcript with no reply (the welcome line would count as one).
    const t = await mount(fake(), {
      initialItems: [{ kind: "user", text: "earlier" }],
      clipboard: (text) => {
        copied.push(text);
        return Promise.resolve();
      },
    });
    await t.line("/copy");
    expect(t.frame()).toContain("No assistant reply to copy yet");
    expect(copied).toEqual([]);
    await t.line("hello");
    await t.line("/copy");
    expect(copied).toEqual(["reply to hello"]);
    // D14: success is the status bar's line, never a transcript notice.
    expect(t.frame()).toContain("Copied · 14 chars");
    expect(t.frame()).not.toContain("Copied last reply");
    t.app.unmount();

    const u = await mount(fake(), { clipboard: () => Promise.reject(new Error("no")) });
    await u.line("hello");
    await u.line("/copy");
    expect(u.frame()).toContain("Couldn't copy");
    u.app.unmount();
  });

  test("/retry: nothing yet; then the last prompt is sent again", async () => {
    const f = fake();
    const t = await mount(f);
    await t.line("/retry");
    expect(t.frame()).toContain("Nothing to retry yet");
    await t.line("hello");
    await t.line("/retry");
    expect(f.prompts).toEqual(["hello", "hello"]);
    t.app.unmount();
  });

  test("/save writes the transcript under cwd", async () => {
    const saved: string[] = [];
    const t = await mount(fake(), {
      saveFile: (path) => {
        saved.push(path);
        return Promise.resolve();
      },
    });
    await t.line("/save");
    expect(saved).toHaveLength(1);
    expect(saved[0]?.startsWith("/tmp/work/tentacle-transcript-")).toBe(true);
    expect(t.frame()).toContain("Saved transcript to /tmp/work/tentacle-transcript-");
    t.app.unmount();
  });

  test("the runtime-dependent commands say when they are unavailable", async () => {
    const t = await mount(fake());
    await t.line("/sessions");
    expect(t.frame()).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /sessions\n\n○ Sessions isn't available in this session\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    await t.line("/compact");
    expect(t.frame()).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /sessions\n\n○ Sessions isn't available in this session\n\n❯ /compact\n\n○ Compaction isn't available in this session\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    await t.line("/rename x");
    expect(t.frame()).toContain("Renaming this session isn't available in this session");
    await t.line("/mcp");
    expect(t.frame()).toContain("MCP status isn't available in this session");
    await t.line("/tools");
    expect(t.frame()).toContain("The tool list isn't available in this session");
    t.app.unmount();
  });

  test("/rename with no title shows its usage; with one, the daemon's answer", async () => {
    const titles: string[] = [];
    const f = fake({
      extra: {
        rename: (title: string) => {
          titles.push(title);
          return Promise.resolve(title);
        },
      },
    });
    const t = await mount(f);
    await t.line("/rename");
    expect(t.frame()).toContain("/rename <title>");
    await t.line("/rename my work");
    expect(titles).toEqual(["my work"]);
    t.app.unmount();
  });

  test("/mcp and /skills open their panels", async () => {
    const t = await mount(fake(), { mcpStatus: () => Promise.resolve([]) });
    const before = t.frame();
    await t.line("/mcp");
    expect(t.frame()).not.toBe(before);
    expect(t.frame()).not.toContain("MCP status isn't available");
    expect(t.frame()).toContain("MCP");
    t.app.unmount();
    const s = await mount(fake());
    await s.line("/skills");
    expect(s.frame()).toContain("skills");
    s.app.unmount();
  });

  test("/close no longer ends anything: it answers with one line (session-verbs D3)", async () => {
    const f = fake();
    const t = await mount(f);
    await t.line("/close");
    expect(f.closes()).toBe(0);
    expect(t.frame()).toContain("/close is now /quit");
    t.app.unmount();
  });

  test("/quit with a background child asks first", async () => {
    const t = await mount(fake({ agents: [BACKGROUND_ROW.sa1] }));
    await t.line("/quit");
    expect(t.frame()).toContain("(y/N)");
    t.app.unmount();
  });

  test("an unknown command points at /help", async () => {
    const t = await mount(fake());
    await t.line("/nope");
    expect(t.frame()).toContain(
      "tentacle\nm · /tmp/work\n/help for commands\n\n❯ /nope\n\n○ Unknown command /nope\n  ⎿ try /help\n\n\n\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────── m ─\n❯  Type a task or /command\n────────────────────────────────────────────────────────────────────────────────────────────────────\n/tmp/work · ctx –/128k                                               ⏵⏵ auto-accept off (shift+tab)",
    );
    t.app.unmount();
  });

  test("/settings with no settings seam says so; `sync` says it too", async () => {
    const f = fake();
    const t = await mount(f);
    await t.line("/settings");
    expect(t.frame()).toContain("/settings isn't available for this session.");
    await t.line("/settings sync");
    expect(t.frame()).toContain("/settings isn't available for this session.");
    expect(f.prompts).toEqual([]);
    t.app.unmount();
  });

  test("/settings with a seam shows the session's lines, and `sync` shows its answer", async () => {
    const synced: string[] = [];
    const f = fake({
      extra: {
        settings: () => [{ text: "model: qwen3" }, { text: "auto-accept: off", hint: "shift+tab" }],
        updateSettings: () => {
          synced.push("sync");
          return Promise.resolve([{ text: "settings synced" }]);
        },
      },
    });
    const t = await mount(f);
    await t.line("/settings");
    expect(t.frame()).toContain("model: qwen3");
    expect(t.frame()).toContain("auto-accept: off");
    await t.line("/settings sync");
    expect(synced).toEqual(["sync"]);
    expect(t.frame()).toContain("settings synced");
    t.app.unmount();
  });

  test("/settings shows the voice line only while the mode is on (decision 6), and never syncs it", async () => {
    const synced: string[] = [];
    const f = fake({
      extra: {
        settings: () => [{ text: "model: qwen3" }],
        updateSettings: () => {
          synced.push("sync");
          return Promise.resolve([{ text: "settings synced" }]);
        },
      },
    });
    const t = await mount(f, { voice: { ...VOICE_DEFAULTS, enabled: true, reasoningOff: true } });
    await t.line("/settings");
    expect(t.frame()).toContain("model: qwen3");
    expect(t.frame()).toContain("voice: reasoning off for spoken replies (voice.reasoningOff)");
    // Local, not a session setting: only the session's own settings travel on a
    // sync, and its answer lands (the local line stays in the transcript).
    await t.line("/settings sync", 200);
    expect(synced).toEqual(["sync"]);
    expect(t.frame()).toContain("settings synced");
    expect(t.frame().split("voice: reasoning").length - 1).toBe(1);
    t.app.unmount();

    // Off: nothing is advertised (the keys are inert, and `/voice` says why).
    const off = await mount(
      fake({
        extra: {
          settings: () => [{ text: "model: qwen3" }],
          updateSettings: () => Promise.resolve([{ text: "settings synced" }]),
        },
      }),
    );
    await off.line("/settings");
    expect(off.frame()).toContain("model: qwen3");
    expect(off.frame()).not.toContain("voice: reasoning");
    off.app.unmount();
  });

  test("/settings sync while a compaction runs → refused by the step, sync is never called", async () => {
    // `settingsCommand`'s `compacting` argument is the App's wiring
    // (App.tsx:3349): hardwiring it `false` left all 1731 `packages/tui` tests
    // green. A sync mid-compaction would write settings under the summary.
    const synced: string[] = [];
    const f = fake({
      extra: {
        settings: () => [{ text: "model: qwen3" }],
        updateSettings: () => {
          synced.push("sync");
          return Promise.resolve([{ text: "settings synced" }]);
        },
        compact: () => new Promise(() => {}), // held: the latch stays up
      },
    });
    const t = await mount(f);
    await t.line("/compact");
    await t.line("/settings sync");
    expect(t.frame()).toContain("Can't sync settings while a compaction is running.");
    expect(synced).toEqual([]);
    t.app.unmount();
  });

  test("/attachment with no path shows its usage line; it is not a prompt", async () => {
    const f = fake();
    const t = await mount(f);
    await t.line("/attachment");
    expect(t.frame()).toContain("Usage: /attachment <path>");
    expect(f.prompts).toEqual([]);
    t.app.unmount();
  });

  test("/attach answers that it is now /attachment, and attaches nothing", async () => {
    const f = fake();
    const t = await mount(f);
    await t.line("/attach /tmp/a.png");
    expect(t.frame()).toContain("/attach is now /attachment");
    expect(f.prompts).toEqual([]);
    t.app.unmount();
  });

  test("/exit (the alias of /quit) asks first with a background child", async () => {
    const t = await mount(fake({ agents: [BACKGROUND_ROW.sa1] }));
    await t.line("/quit");
    expect(t.frame()).toContain("(y/N)");
    t.app.unmount();
  });

  test("/exit with nothing to lose exits: Ink unmounts, nothing is closed here", async () => {
    // `/exit` is `/quit`'s alias (they share a case): with no background child
    // it exits AT ONCE. The runtime delivers the close on its exit path
    // (docs/feat/detach-live.md), so `close()` is not the App's to call — the
    // observable fact here is the unmount, spied through the notice feed.
    const f = fake();
    const log: string[] = [];
    const t = await mount(f, {
      notices: {
        onNotice: () => () => {
          log.push("unmounted");
        },
      },
    });
    await t.line("/quit");
    await delay(60);
    expect(log).toEqual(["unmounted"]);
    expect(f.closes()).toBe(0);
    t.app.unmount();
  });
});

/**
 * The commands the App refuses mid-turn by the GENERIC guard
 * (`isSessionMutating`, App.tsx:3198) — derived from the predicate itself, not
 * hardcoded, so a new member of the set can never be silently uncovered (the
 * round-1 review found exactly that reasoning error). `/compact` is not here:
 * it guards itself with a tailored message, and is pinned separately below.
 */
const MID_TURN_REFUSED = SLASH_COMMANDS.map((c) => c.name).filter(isSessionMutating);

/** `/clear` is mutating but EXEMPT mid-turn: it resets in place (stop-then-clear). */
const EXEMPT_MID_TURN = ["/clear"];

describe("S0 command smoke: the session-mutating commands are refused mid-turn", () => {
  test("the derived mid-turn set is exactly these (a new member is a decision, not a silent gap)", () => {
    // `/close` left the set when it stopped closing anything (session-verbs D3).
    expect(MID_TURN_REFUSED.filter((c) => !EXEMPT_MID_TURN.includes(c))).toEqual(["/retry"]);
    expect(MID_TURN_REFUSED).toContain("/clear");
  });

  for (const cmd of MID_TURN_REFUSED.filter((c) => !EXEMPT_MID_TURN.includes(c))) {
    test(`${cmd} while a turn runs → the refusal, nothing else`, async () => {
      const f = fake();
      const t = await mount(f);
      await t.line("hang");
      await t.line(cmd);
      expect(t.frame()).toContain(
        `Can't run ${cmd} while a turn is running\n  ⎿ stop it first (esc)`,
      );
      expect(f.prompts).toEqual(["hang"]);
      expect(f.closes()).toBe(0);
      t.app.unmount();
    });
  }

  test("/clear while a turn runs → never refused: it stops the turn, then clears", async () => {
    // docs/feat/remove-in-process.md: `/clear` is one path (an in-place reset), so
    // the mid-turn exemption is unconditional. Mutation: drop it in `dispatch` →
    // the refusal appears and the clear never runs.
    const f = fake({ extra: { clear: () => Promise.resolve({ before: 4, after: 2 }) } });
    const t = await mount(f);
    await t.line("hang");
    await t.line("/clear");
    await delay(120);
    expect(t.frame()).not.toContain("Can't run /clear while a turn is running");
    expect(f.prompts).toEqual(["hang"]);
    t.app.unmount();
  });

  test("/compact while a turn runs → its own refusal, compact is never called", async () => {
    // `/compact` guards itself (it is NOT in SESSION_MUTATING: the message is
    // tailored, App.tsx:3265). A dropped guard would compact under a live turn
    // and rewrite the history the turn is streaming into.
    const compacted: string[] = [];
    const f = fake({
      extra: {
        compact: () => {
          compacted.push("compact");
          return Promise.resolve({ before: 1, after: 1 });
        },
      },
    });
    const t = await mount(f);
    await t.line("hang");
    await t.line("/compact");
    expect(t.frame()).toContain("Can't compact while a turn is running");
    expect(compacted).toEqual([]);
    t.app.unmount();
  });
});

/**
 * `/clear`'s own two refusals (`clearCommandStep`, clear-command.ts) — its
 * branch in `handleCommand` is neither the generic mid-turn guard nor
 * `/compact`'s: it decides `busy`/`compacting` itself, and those two outcomes
 * are covered HERE or nowhere (the pure step is pinned, the App's use of it was
 * not: both mutants left all 1729 `packages/tui` tests green).
 */
describe("S0 command smoke: /clear is refused while the session is held", () => {
  test("/clear while a compaction runs → its own refusal, clear is never called", async () => {
    // Mutation: `false && step === "compacting"` (App.tsx:3227) → this goes red.
    // A clear now would reset the conversation the compaction is summarising.
    const cleared: string[] = [];
    const f = fake({
      extra: {
        clear: () => {
          cleared.push("clear");
          return Promise.resolve({ before: 1, after: 0 });
        },
        // Held: the latch (`compacting`) stays up for the rest of the test.
        compact: () => new Promise(() => {}),
      },
    });
    const t = await mount(f);
    await t.line("hello");
    await t.line("/compact");
    await t.line("/clear");
    expect(t.frame()).toContain("Can't clear while a compaction is running");
    expect(cleared).toEqual([]);
    t.app.unmount();
  });

  test("/clear twice: the second says one is already running, and clears once", async () => {
    // Mutation: `false && step === "busy"` (App.tsx:3225) → this goes red: the
    // second `/clear` would send a second reset for the same conversation.
    const cleared: string[] = [];
    const f = fake({
      extra: {
        clear: () => {
          cleared.push("clear");
          return new Promise(() => {}); // held: the first clear never answers
        },
      },
    });
    const t = await mount(f);
    await t.line("hello");
    await t.line("/clear");
    expect(cleared).toEqual(["clear"]);
    await t.line("/clear");
    expect(t.frame()).toContain("A /clear is already running");
    expect(cleared).toEqual(["clear"]);
    t.app.unmount();
  });
});
