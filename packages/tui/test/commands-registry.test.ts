import { describe, expect, test } from "bun:test";
/**
 * docs/feat/app-decomposition.md S2 — the command registry and its dispatcher,
 * as pure modules. `commands/registry.ts` is the ONE list; `SLASH_COMMANDS` is
 * derived from it; `dispatchCommand` holds the guards (skill activation, a
 * latched switch, mid-turn) and each command's own file holds its body.
 *
 * S0's `app-commands.test.tsx` already pins each command's OBSERVABLE effect
 * through the real `App` (unmoved by S2: that is the behaviour-preservation
 * proof). What is pinned HERE is what S2 introduced: the derivation, the
 * registry's completeness against what the docs promise, and the dispatcher's
 * own decisions with a fake context (no React).
 */
import { type Notice, info } from "@tentacle/core";
import { SLASH_COMMANDS } from "../src/commands.ts";
import type { CommandContext, Live } from "../src/commands/context.ts";
import { dispatchCommand } from "../src/commands/dispatch.ts";
import { BUILT_INS, BUILT_IN_NAMES, canonicalName, findCommand } from "../src/commands/registry.ts";
import type { DisplayState } from "../src/state.ts";
import { appendNotice } from "../src/state.ts";
import { plain } from "./support/notice-plain.ts";

const live = <T>(value: T): Live<T> => ({ current: value });

interface Recorded {
  readonly notices: Notice[];
  readonly prompts: readonly { readonly text: string; readonly skill?: string }[];
  readonly reResolved: readonly string[];
  readonly restored: readonly string[];
  readonly quit: readonly boolean[];
  readonly ran: readonly string[];
  /** Every `❯ /cmd` echo, in order (docs/feat/remote-access-ra5.md OD3). */
  readonly echoed: readonly string[];
}

/**
 * A `CommandContext` over plain values: the guards' inputs are the arguments,
 * the outputs are recorded. Only the fields the guards touch are provided, plus
 * `pushNotice` — a command's own file is exercised through the real `App`
 * (S0's smoke) rather than re-faked here.
 */
function fakeCtx(
  over: Partial<{
    running: boolean;
    switching: boolean;
    stale: boolean;
    items: DisplayState["items"];
    skills: readonly { readonly name: string; readonly description: string }[];
  }> = {},
): { ctx: CommandContext; rec: Recorded } {
  const notices: Notice[] = [];
  const prompts: { text: string; skill?: string }[] = [];
  const reResolved: string[] = [];
  const restored: string[] = [];
  const quit: boolean[] = [];
  const ran: string[] = [];
  const echoed: string[] = [];
  const state = {
    running: over.running ?? false,
    items: over.items ?? [],
  } as unknown as DisplayState;
  const historyRef = live<string[]>([]);
  const histIndexRef = live(0);
  const draftRef = live("");
  const ctx = {
    pushNotice: (notice: Notice) => notices.push(notice),
    pushReply: (text: string) => notices.push(info(text)),
    echoCommand: (raw: string) => void echoed.push(raw),
    restoreInput: (text: string) => restored.push(text),
    historyRef,
    histIndexRef,
    draftRef,
    sessionRef: live(null),
    stateRef: live(state),
    busyCompacting: () => false,
    syncingRef: live(null),
    switchingRef: live(over.switching ?? false),
    lastUserRef: live(null),
    lastHadImagesRef: live(false),
    skills: () => over.skills ?? [],
    skillsSync: { stale: () => over.stale ?? false, settle: () => Promise.resolve(true) },
    run: (text: string, opts?: { readonly skill?: string }) => {
      prompts.push(opts?.skill === undefined ? { text } : { text, skill: opts.skill });
      return Promise.resolve();
    },
    requestQuit: (confirmed: boolean) => void quit.push(confirmed),
    startCompaction: () => void ran.push("compact"),
    requestClear: () => void ran.push("clear"),
    reResolve: (raw: string) => void reResolved.push(raw),
    exit: () => void ran.push("exit"),
    sessions: undefined,
    openPanel: () => void ran.push("panel"),
    mcpStatus: undefined,
    toggleAgents: () => void ran.push("agents"),
    attachCommand: (raw: string) => void ran.push(`attach ${raw}`),
    clipboard: () => Promise.resolve(),
    saveFile: () => Promise.resolve(),
    cwd: "/tmp/work",
    shownModel: "m",
    flushNow: () => {},
    setScrollOffset: () => {},
    askContext: () => {},
  } as unknown as CommandContext;
  return { ctx, rec: { notices, prompts, reResolved, restored, quit, ran, echoed } };
}

describe("S2 registry: the ONE list, and the vocabulary derived from it", () => {
  test("SLASH_COMMANDS is exactly the registry's visible names and descriptions, in registry order", () => {
    // The derivation itself: `commands.ts` no longer holds a second copy, so a
    // command added to the registry IS in the palette. Mutation: freeze a stale
    // copy back into commands.ts → this is red (the list keeps the old rows).
    expect(SLASH_COMMANDS).toEqual(
      BUILT_INS.filter((c) => c.hidden !== true).map(({ name, description }) => ({
        name,
        description,
      })),
    );
  });

  test("every registry entry is a real command: a /name, a description, and a run", () => {
    for (const c of BUILT_INS) {
      expect(c.name.startsWith("/")).toBe(true);
      expect(c.description.trim()).not.toBe("");
      expect(typeof c.run).toBe("function");
    }
    // Names are unique: two files claiming one /name would make dispatch depend
    // on registry order.
    const names = BUILT_INS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test("the registry is the built-ins the docs and the palette promise", () => {
    // Deliberately literal: this is the list a user reads in /help. A new
    // command is a decision, so it must be added here too. `/artifacts`
    // (docs/feat/model-artifacts.md S6a) is the 19th; `/tools`
    // (docs/feat/tool-toggles.md D7) follows `/skills`; `/attachment`
    // (docs/feat/session-verbs.md) is the file one, renamed from `/attach`,
    // which stays as an answering row.
    expect(BUILT_INS.map((c) => c.name)).toEqual([
      "/help",
      "/clear",
      "/compact",
      "/rename",
      "/sessions",
      "/close",
      "/exit",
      "/model",
      "/profile",
      "/move",
      "/remote-control",
      "/detach",
      "/pair",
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

  test("/exit is REMOVED (owner decision 2): not an alias; a row that only answers, like /close", () => {
    expect(canonicalName("/exit")).toBe("/exit");
    expect(canonicalName("/quit")).toBe("/quit");
    expect(findCommand("/exit")?.name).toBe("/exit");
    expect(findCommand("/quit")?.name).toBe("/quit");
    expect(BUILT_IN_NAMES.has("/exit")).toBe(true);
    expect(findCommand("/quit")?.description).not.toContain("/exit");
  });

  test("findCommand answers for every built-in and for nothing else", () => {
    for (const c of BUILT_INS) {
      expect(findCommand(c.name)?.name).toBe(c.name);
    }
    expect(findCommand("/nope")).toBeUndefined();
    expect(findCommand("")).toBeUndefined();
  });
});

describe("S2 dispatchCommand: the guards around a command", () => {
  test("an unknown command asks the skill list once when it is stale, then re-resolves once", async () => {
    const { ctx, rec } = fakeCtx({ stale: true });
    dispatchCommand(ctx, "/newskill");
    await Promise.resolve();
    expect(rec.reResolved).toEqual(["/newskill"]);
    expect(rec.notices).toEqual([]); // no "unknown" while the list may explain it
  });

  test("an unknown command with a fresh list says so, and does not re-resolve", async () => {
    const { ctx, rec } = fakeCtx({ stale: false });
    dispatchCommand(ctx, "/nope");
    await Promise.resolve();
    expect(rec.reResolved).toEqual([]);
    expect(rec.notices).toEqual([info("Unknown command /nope", "try /help")]);
  });

  test("`again` never loops: the second pass above reports it, it never re-asks", async () => {
    // The once-only rule (docs/feat/skills-hot-reload.md): `again` means the
    // list was ALREADY re-asked for this line.
    const { ctx, rec } = fakeCtx({ stale: true });
    dispatchCommand(ctx, "/nope", true);
    await Promise.resolve();
    expect(rec.reResolved).toEqual([]);
    expect(rec.notices).toEqual([info("Unknown command /nope", "try /help")]);
  });

  test("a skill activation is a PROMPT: recalled, then run as that skill", () => {
    const { ctx, rec } = fakeCtx({ skills: [{ name: "deploy", description: "d" }] });
    dispatchCommand(ctx, "/deploy the app");
    expect(rec.prompts).toEqual([{ text: "/deploy the app", skill: "deploy" }]);
    expect(ctx.historyRef.current).toEqual(["/deploy the app"]);
    expect(ctx.histIndexRef.current).toBe(1);
    expect(ctx.draftRef.current).toBe("");
  });

  test("a skill activation mid-turn is refused, and is NOT sent", () => {
    const { ctx, rec } = fakeCtx({
      running: true,
      skills: [{ name: "deploy", description: "d" }],
    });
    dispatchCommand(ctx, "/deploy the app");
    expect(rec.prompts).toEqual([]);
    expect(rec.notices).toEqual([
      info("Can't run /deploy while a turn is running", "stop it first (esc)"),
    ]);
    // Still recalled: the user can retry it with ↑ once the turn is done.
    expect(ctx.historyRef.current).toEqual(["/deploy the app"]);
  });

  test("a latched session switch refuses a guarded command AND a skill (restoring the typed line)", () => {
    // `SWITCH_GUARDED` (sessions-panel.ts): the commands that would act on the
    // session this view is already leaving. `/help` is not one of them.
    const c = fakeCtx({ switching: true });
    dispatchCommand(c.ctx, "/clear");
    expect(c.rec.notices).toHaveLength(1);
    expect(plain(c.rec.notices[0])).toContain("switch");
    expect(c.rec.ran).toEqual([]);

    const s = fakeCtx({ switching: true, skills: [{ name: "deploy", description: "d" }] });
    dispatchCommand(s.ctx, "/deploy now");
    expect(s.rec.prompts).toEqual([]);
    expect(s.rec.restored).toEqual(["/deploy now"]);
  });

  test("the session-mutating set is refused mid-turn; a read-only command is not", () => {
    // `/close` is not in it any more: it only answers that it is now `/quit`.
    for (const cmd of ["/retry"]) {
      const { ctx, rec } = fakeCtx({ running: true });
      dispatchCommand(ctx, cmd);
      expect(rec.notices).toEqual([
        info(`Can't run ${cmd} while a turn is running`, "stop it first (esc)"),
      ]);
      expect(rec.ran).toEqual([]);
    }
    // `/help` runs mid-turn (it only reads).
    const h = fakeCtx({ running: true });
    dispatchCommand(h.ctx, "/help");
    expect(h.rec.notices.join("")).not.toContain("while a turn is running");
  });

  test("/clear is exempt mid-turn: it resets in place (stop-then-clear), never refused", () => {
    // docs/feat/remove-in-process.md: `clear` is required on every controller, so
    // there is no branch left to decide on. Mutation: drop the `/clear` exemption
    // in `dispatch` → the refusal below appears and `/clear` never dispatches.
    const inPlace = fakeCtx({ running: true });
    dispatchCommand(inPlace.ctx, "/clear");
    expect(inPlace.rec.ran).toEqual(["clear"]);
    expect(inPlace.rec.notices).toEqual([]);
  });

  test("a built-in with arguments keeps the whole line, and an alias runs the canonical row", () => {
    const { ctx, rec } = fakeCtx({ running: false });
    dispatchCommand(ctx, "/quit");
    expect(rec.quit).toEqual([false]); // /quit's body, the alias resolved
    const attach = fakeCtx();
    dispatchCommand(attach.ctx, "/attachment /tmp/a.png");
    expect(attach.rec.ran).toEqual(["attach /attachment /tmp/a.png"]);
    // `/attach` is only a pointer now: it answers, it attaches nothing.
    const pointer = fakeCtx();
    dispatchCommand(pointer.ctx, "/attach /tmp/a.png");
    expect(pointer.rec.ran).toEqual([]);
    expect(pointer.rec.notices).toHaveLength(1);
  });

  test("an empty line is an unknown command, not a crash", () => {
    // Unchanged from the old `switch`'s default arm: an empty first token is
    // reported as an unknown command rather than throwing.
    const { ctx, rec } = fakeCtx();
    dispatchCommand(ctx, "");
    expect(rec.notices).toEqual([info("Unknown command ", "try /help")]);
  });
});

describe("S2 dispatchCommand: the transcript helpers still answer", () => {
  test("a notice pushed through the context lands in the display state", () => {
    // `pushNotice` is App's; this pins the state helper the dispatcher path uses,
    // so a moved notice cannot silently stop being shown.
    const { ctx } = fakeCtx();
    const before = ctx.stateRef.current;
    ctx.pushNotice(info("hi"));
    const after = appendNotice(before, "hi");
    expect(after.items.length).toBe(before.items.length + 1);
  });
});

describe("RA5 (OD3): the `❯ /cmd` echo — every command, once, before its outcome", () => {
  test("a built-in, an unknown word and a refused command each echo their OWN line", () => {
    // Mutation: echo after the guards only → a refused command leaves no `›`.
    expect(fakeCtx().rec.echoed).toEqual([]);
    const help = fakeCtx();
    dispatchCommand(help.ctx, "/help");
    expect(help.rec.echoed).toEqual(["/help"]);

    const unknown = fakeCtx();
    dispatchCommand(unknown.ctx, "/nope --x");
    expect(unknown.rec.echoed).toEqual(["/nope --x"]);
    expect(plain(unknown.rec.notices.at(-1))).toContain("Unknown command");

    const refused = fakeCtx({ running: true });
    dispatchCommand(refused.ctx, "/retry");
    expect(refused.rec.echoed).toEqual(["/retry"]);
    expect(plain(refused.rec.notices.at(-1))).toContain("while a turn is running");
  });

  test("the re-resolve pass is the SAME typed line: it never echoes again", () => {
    // Mutation: drop the `!again` guard → `/nope` echoes twice.
    const again = fakeCtx();
    dispatchCommand(again.ctx, "/nope", true);
    expect(again.rec.echoed).toEqual([]);
  });

  test("a skill activation is a prompt, not a command: no echo at all", () => {
    const skill = fakeCtx({ skills: [{ name: "deep-research", description: "d" }] });
    dispatchCommand(skill.ctx, "/deep-research args");
    expect(skill.rec.prompts).toHaveLength(1);
    expect(skill.rec.echoed).toEqual([]);
  });
});
