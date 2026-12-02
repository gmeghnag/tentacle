/**
 * docs/feat/remote-access-ra5.md OD2 — the `❯ /cmd` echo is a NEW DisplayItem
 * kind, not a user item. These tests are the three reasons why:
 * `/retry` must not retry it, "this turn" must not be cut in two by it, and
 * `/save` must not write it. Plus what it looks like (a prompt row).
 */
import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@tentacle/agent";
import { lastUserText, transcriptToMarkdown } from "../src/commands.ts";
import { itemLines, stripAnsi } from "../src/render-lines.ts";
import {
  type DisplayState,
  appendCommandEcho,
  appendNotice,
  applyEvent,
  initialState,
  pushNoticeItem,
  startTurn,
} from "../src/state.ts";

function fold(state: DisplayState, events: AgentEvent[]): DisplayState {
  let current = state;
  let now = 1000;
  for (const event of events) {
    current = applyEvent(current, event, now);
    now += 10;
  }
  return current;
}

/** One turn in flight, with a reply already on screen. */
function midTurn(echo?: string): DisplayState {
  let state = startTurn(initialState, "do the thing", 1);
  state = applyEvent(state, { type: "text", delta: "working on it" }, 2);
  return echo === undefined ? state : appendCommandEcho(state, echo);
}

describe("appendCommandEcho: one `command` row, and nothing for an empty line", () => {
  test("the item kind is `command`, one row, the typed line as written", () => {
    // Mutation: append it as a `user` item → `/retry` retries "/help".
    const s = appendCommandEcho(initialState, "  /help  ");
    expect(s.items).toEqual([{ kind: "command", text: "/help" }]);
  });

  test("a line whose text collapses to nothing pushes nothing", () => {
    expect(appendCommandEcho(initialState, "   ").items).toEqual([]);
    expect(appendCommandEcho(initialState, "\n\t").items).toEqual([]);
  });

  test("a control byte cannot make it two rows (it is one display line)", () => {
    const s = appendCommandEcho(initialState, "/help\nsecond");
    expect(s.items).toEqual([{ kind: "command", text: "/help second" }]);
  });

  test("it renders like a prompt row: the `❯ ` marker and the text", () => {
    // Mutation: `case "command"` missing → the row is a tool row (or a crash).
    const item = appendCommandEcho(initialState, "/help").items[0];
    if (item === undefined) throw new Error("no echo item");
    expect(
      itemLines(item, { width: 80, expandAll: false }).map((l) => stripAnsi(l).trimEnd()),
    ).toEqual(["❯ /help"]);
  });
});

describe("the echo is never conversation", () => {
  test("`/retry`'s source (`lastUserText`) skips it", () => {
    // Mutation: store the echo as a user item → this returns "/help".
    let state = startTurn(initialState, "the real prompt", 1);
    state = appendCommandEcho(state, "/help");
    expect(lastUserText(state.items)).toBe("the real prompt");
    expect(lastUserText(appendCommandEcho(initialState, "/help").items)).toBeNull();
  });

  test("`/save` (`transcriptToMarkdown`) omits it", () => {
    // Mutation: let "command" fall into the tool branch → a `### Tool ⟳` block.
    let state = startTurn(initialState, "the real prompt", 1);
    state = appendCommandEcho(state, "/help");
    state = appendNotice(state, "the outcome");
    const saved = transcriptToMarkdown(state.items);
    expect(saved).toContain("## User\n\nthe real prompt");
    expect(saved).toContain("> the outcome");
    expect(saved).not.toContain("/help");
  });

  test("an echo mid-turn does not cut THIS TURN in two", () => {
    // The turn-scoping helpers find the last `user` item; a `command` row is not
    // one, so the same cut reported twice in one turn is ONE notice.
    // Mutation: append the echo as a user item → `turnNotices` restarts and the
    // second cut prints a second line.
    const cut: AgentEvent[] = [{ type: "truncated_reply", reason: "cut", retrying: false }];
    const without = fold(midTurn(), cut);
    const twice = fold(without, cut);
    const withEcho = fold(appendCommandEcho(without, "/help"), cut);
    const notices = (s: DisplayState) => s.items.filter((i) => i.kind === "notice").length;
    expect(notices(without)).toBe(1);
    expect(notices(twice)).toBe(1);
    // The echo neither adds a notice nor loses the turn's earlier model text.
    expect(notices(withEcho)).toBe(1);
    expect(withEcho.items.at(-1)).toEqual({ kind: "command", text: "/help" });
  });
});

describe("the ring mark (OD5)", () => {
  test('`pushNoticeItem(…, "ring")` appends the text LITERALLY, marked `ring`', () => {
    // Mutation: route the ring through `harnessNoticeOf` → the text is not a
    // `_…_` harness notice, so it becomes an assistant notice instead.
    const s = pushNoticeItem(initialState, "remote control on · live on your phone", "ring");
    expect(s.items).toEqual([
      { kind: "notice", text: "remote control on · live on your phone", mark: "ring" },
    ]);
  });

  test("a ring line draws `○` and a following info line re-opens its own `◇`", () => {
    let state = pushNoticeItem(initialState, "_a harness line_");
    state = pushNoticeItem(state, "remote control on", "ring");
    state = pushNoticeItem(state, "_another harness line_");
    const rows = state.items
      .flatMap((item) => itemLines(item, { width: 80, expandAll: false }))
      .map((l) => stripAnsi(l).trimEnd());
    expect(rows[0]?.startsWith("◇ ")).toBe(true);
    expect(rows[1]?.startsWith("○ ")).toBe(true);
    expect(rows[2]?.startsWith("◇ ")).toBe(true);
  });
});
