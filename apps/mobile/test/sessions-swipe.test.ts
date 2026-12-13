/**
 * The Sessions row's swipe, the pure modules (docs/feat/sessions-swipe.md
 * Design 5–7): the actions it reveals, when Archive asks first, the Archived
 * collapse, and the swipe state. Mutations that must turn these red are named
 * on each starred test.
 */
import { describe, expect, test } from "bun:test";
import { archiveConfirm, deleteConfirm, swipeActions } from "../src/drawer-row-menu.ts";
import { archivedView, groupSessions } from "../src/session-groups.ts";
import type { SessionRow } from "../src/session-list.ts";
import {
  SWIPE_ACTIONS_WIDTH,
  SWIPE_SCROLL_CLOSE,
  swipeClaims,
  swipeOffset,
  swipeReduce,
  swipeRelease,
} from "../src/swipe-row.ts";

const facts = (over: Partial<Parameters<typeof swipeActions>[0]> = {}) => ({
  sessionId: "s1",
  title: "Fix the build",
  archived: false,
  running: false,
  attached: 0,
  jobs: 0,
  ...over,
});

describe("swipeActions (mockup B)", () => {
  test("idle: Delete (trash) then Archive (archive box); only Delete asks", () => {
    const [left, right] = swipeActions(facts());
    expect(left).toEqual({
      kind: "delete",
      label: "Delete",
      icon: "trash",
      badge: null,
      testID: "session-s1-delete",
      confirm: true,
    });
    expect(right).toEqual({
      kind: "archive",
      label: "Archive",
      icon: "archivebox",
      badge: null,
      testID: "session-s1-archive",
      confirm: false,
    });
  });

  test("★ running: «Stop & archive», a stop mark on the box, and it asks first", () => {
    // Mutation: drop the `running` branch of `archiveConfirm` → `confirm` false.
    const [, right] = swipeActions(facts({ running: true }));
    expect(right.label).toBe("Stop & archive");
    expect(right.icon).toBe("archivebox");
    expect(right.badge).toBe("stop.fill");
    expect(right.confirm).toBe(true);
  });

  test("archived: Delete then Unarchive (tray up), Unarchive never asks", () => {
    const [left, right] = swipeActions(facts({ archived: true }));
    expect(left.kind).toBe("delete");
    expect(right).toEqual({
      kind: "unarchive",
      label: "Unarchive",
      icon: "tray.and.arrow.up",
      badge: null,
      testID: "session-s1-unarchive",
      confirm: false,
    });
  });

  test("shape AND word tell the two apart, never colour alone", () => {
    for (const row of [facts(), facts({ running: true }), facts({ archived: true })]) {
      const [a, b] = swipeActions(row);
      expect(a.icon).not.toBe(b.icon);
      expect(a.label).not.toBe(b.label);
    }
  });
});

describe("archiveConfirm (D4: asks only when it destroys something)", () => {
  test("a plain idle archive asks nothing", () => {
    expect(archiveConfirm(facts())).toBeNull();
    expect(archiveConfirm(facts({ archived: true }))).toBeNull();
  });

  test("★ each loss is said, in order", () => {
    // Mutation: drop the `jobs` clause → the jobs-only row archives silently.
    expect(archiveConfirm(facts({ running: true }))).toEqual({
      title: "Fix the build",
      message: "Stops its running turn, then archives it.",
      confirmLabel: "Stop & archive",
    });
    expect(archiveConfirm(facts({ jobs: 2 }))?.message).toBe("Its background jobs will stop.");
    expect(archiveConfirm(facts({ jobs: 1 }))?.confirmLabel).toBe("Archive");
    expect(archiveConfirm(facts({ attached: 1 }))?.message).toBe("It is open on another device.");
    expect(archiveConfirm(facts({ running: true, jobs: 1, attached: 2 }))?.message).toBe(
      "Stops its running turn, then archives it. Its background jobs will stop. It is open on another device.",
    );
  });

  test("Delete reuses the drawer's confirmation, same words (screen 5)", () => {
    expect(deleteConfirm(facts({ running: true }), { isOpen: false }).message).toBe(
      "Deletes this session and its conversation. Its running turn will stop.",
    );
  });
});

const row = (sessionId: string, over: Partial<SessionRow> = {}): SessionRow => ({
  sessionId,
  title: sessionId,
  cwd: "",
  subtitle: "5m ago",
  badges: [],
  wakes: 0,
  asks: 0,
  workflows: 0,
  jobs: 0,
  archived: false,
  running: false,
  attached: 0,
  pinned: false,
  ...over,
});

describe("archivedView (Design 6)", () => {
  const sections = {
    pinned: [],
    active: [row("alpha"), row("beta", { running: true })],
    archived: [row("old-1", { archived: true }), row("old-2", { archived: true })],
  };

  test("★ collapsed by default: the count, no rows", () => {
    // Mutation: `options.open ?? onlyArchivedMatch` → `options.open ?? true` → rows shown.
    const view = archivedView(groupSessions(sections, ""), { open: undefined, query: "" });
    expect(view).toEqual({ count: 2, rows: null });
  });

  test("opened by the person: its rows", () => {
    const view = archivedView(groupSessions(sections, ""), { open: true, query: "" });
    expect(view.rows?.map((r) => r.sessionId)).toEqual(["old-1", "old-2"]);
  });

  test("★ a search that matches ONLY archived rows opens it by itself", () => {
    // Mutation: drop `onlyArchivedMatch` → the matches stay hidden behind the toggle.
    const groups = groupSessions(sections, "old-2");
    const view = archivedView(groups, { open: undefined, query: "old-2" });
    expect(view.rows?.map((r) => r.sessionId)).toEqual(["old-2"]);
    // Matches elsewhere too: stays collapsed.
    const mixed = archivedView(groupSessions(sections, "a"), { open: undefined, query: "a" });
    expect(mixed.rows).toBeNull();
    // An explicit collapse wins.
    expect(archivedView(groups, { open: false, query: "old-2" }).rows).toBeNull();
  });

  test("nothing archived: count 0, never rows (even opened)", () => {
    const view = archivedView(groupSessions({ ...sections, archived: [] }, ""), {
      open: true,
      query: "",
    });
    expect(view).toEqual({ count: 0, rows: null });
  });
});

describe("swipe-row (Design 7)", () => {
  test("F14 only a clearly horizontal pan is ours; leftward, or rightward when open", () => {
    expect(swipeClaims(-40, 2, false)).toBe(true);
    expect(swipeClaims(-20, 30, false)).toBe(false); // a scroll
    expect(swipeClaims(40, 2, false)).toBe(false); // the back gesture
    expect(swipeClaims(40, 2, true)).toBe(true); // closing the open row
    expect(swipeClaims(-5, 0, false)).toBe(false); // under the claim slop
  });

  test("★ the list's lock refuses the row (fix/swipe-axis-lock)", () => {
    // Mutation: drop `!rowMay` in `swipeClaims` → both become true.
    expect(swipeClaims(-30, 2, false, false)).toBe(false);
    expect(swipeClaims(30, 2, true, false)).toBe(false);
    // The default (a row outside a provider, or its own lock) is unchanged.
    expect(swipeClaims(-30, 2, false)).toBe(true);
    expect(swipeClaims(-30, 2, false, true)).toBe(true);
    expect(swipeClaims(-5, 0, false, false)).toBe(false); // the slop still applies
  });

  test("the row never travels past its actions (no full-swipe)", () => {
    expect(swipeOffset(-1000, false)).toBe(-SWIPE_ACTIONS_WIDTH);
    expect(swipeOffset(-30, false)).toBe(-30);
    expect(swipeOffset(500, true)).toBe(0);
    expect(swipeOffset(30, true)).toBe(-SWIPE_ACTIONS_WIDTH + 30);
  });

  test("★ snap: past ⅓ of the actions or a leftward fling opens; else closed", () => {
    // Mutation: `> width / 3` → `> width / 2` → the 60 pt release stays closed.
    const third = SWIPE_ACTIONS_WIDTH / 3;
    expect(swipeRelease(-(third + 1), 0, false)).toEqual({ open: true });
    expect(swipeRelease(-(third - 1), 0, false)).toEqual({ open: false });
    expect(swipeRelease(-10, -1, false)).toEqual({ open: true });
    expect(swipeRelease(10, 1, true)).toEqual({ open: false });
    expect(swipeRelease(third + 10, 0, true)).toEqual({ open: true });
  });

  test("★ the gesture never fires an action: a release answers `open` only", () => {
    // Mutation: a full-swipe shortcut (e.g. `{ open, fire: dx < -2 * width }`) → extra key.
    for (const [dx, vx] of [
      [-10_000, -50],
      [-SWIPE_ACTIONS_WIDTH * 3, 0],
    ] as const) {
      expect(Object.keys(swipeRelease(dx, vx, false))).toEqual(["open"]);
    }
  });

  test("F13 at most one row open; a scroll / tap elsewhere / an action closes it", () => {
    let s = swipeReduce(
      { open: null, openedAt: null },
      { type: "settled", id: "a", open: true, y: 0 },
    );
    expect(s.open).toBe("a");
    s = swipeReduce(s, { type: "settled", id: "b", open: true, y: 0 });
    expect(s.open).toBe("b");
    // A late close of the row that is no longer open changes nothing.
    expect(swipeReduce(s, { type: "settled", id: "a", open: false, y: 0 }).open).toBe("b");
    expect(swipeReduce(s, { type: "dismiss" }).open).toBeNull();
    expect(swipeReduce(s, { type: "action", id: "b" }).open).toBeNull();
    expect(swipeReduce(s, { type: "action", id: "a" }).open).toBe("b");
  });

  test("★ a real scroll closes the open row, a small one does not (fix/swipe-axis-lock)", () => {
    // Mutation: `>` → `>=` closes at 40; drop the abs() misses the upward scroll.
    const open = swipeReduce(
      { open: null, openedAt: null },
      { type: "settled", id: "a", open: true, y: 100 },
    );
    expect(open).toEqual({ open: "a", openedAt: 100 });
    // Under the threshold, either way, it stays open.
    expect(swipeReduce(open, { type: "scrolled", y: 139 }).open).toBe("a");
    expect(swipeReduce(open, { type: "scrolled", y: 140 }).open).toBe("a");
    expect(swipeReduce(open, { type: "scrolled", y: 61 }).open).toBe("a");
    // Past it (down or UP, pull-to-refresh's negative y included) it closes.
    expect(swipeReduce(open, { type: "scrolled", y: 141 }).open).toBeNull();
    expect(swipeReduce(open, { type: "scrolled", y: 59 }).open).toBeNull();
    expect(swipeReduce(open, { type: "scrolled", y: -1 }).open).toBeNull();
    // Nothing open: a scroll is identity.
    const closed = { open: null, openedAt: null };
    expect(swipeReduce(closed, { type: "scrolled", y: 900 })).toBe(closed);
  });

  test("★ the threshold is 40 pt (registered as the owner's «~40 pt»)", () => {
    expect(SWIPE_SCROLL_CLOSE).toBe(40);
  });
});

describe("the swipe reveals by narrowing (docs/fix/sessions-swipe-row-title.md)", () => {
  test("swipeReveal is the actions' width at full travel, never negative", async () => {
    const { swipeReveal } = await import("../src/swipe-row.ts");
    expect(swipeReveal(swipeOffset(-1000, false))).toBe(SWIPE_ACTIONS_WIDTH);
    expect(swipeReveal(0)).toBe(0);
    expect(swipeReveal(10)).toBe(0);
  });
  test("swipeRevealTo: open → the width, closed → 0", async () => {
    const { swipeRevealTo } = await import("../src/swipe-row.ts");
    expect(swipeRevealTo(true)).toBe(SWIPE_ACTIONS_WIDTH);
    expect(swipeRevealTo(false)).toBe(0);
  });
  test("* swipeShowsChevron hides it only on the open row", async () => {
    const { swipeShowsChevron } = await import("../src/swipe-row.ts");
    expect(swipeShowsChevron("a", "a")).toBe(false);
    expect(swipeShowsChevron("b", "a")).toBe(true);
    expect(swipeShowsChevron(null, "a")).toBe(true);
  });
});
