/**
 * A drawer row's long-press menu and its delete confirmation
 * (docs/feat/mobile-session-actions.md S2, Owner Q2/Q3).
 *
 * Pure and React-free (AGENTS §7): the drawer maps these strings 1:1 to
 * `ActionSheet` actions and decides nothing. The wording of a delete is the
 * one the TUI already uses (owner R3, `packages/tui/src/sessions-panel.ts`
 * `deleteConfirmHint`), so the two devices say the same thing about a stopped
 * turn; the phone adds what only the phone knows — whether the session is the
 * one on screen, and whether anyone else is on it.
 */
import type { DrawerRow } from "./drawer-list.ts";

/** One item of the row menu. `destructive` is drawn in red by `ActionSheet`. */
export interface RowMenuItem {
  readonly label: string;
  readonly testID: string;
  readonly destructive?: boolean;
  readonly kind: "pin" | "unpin" | "rename" | "delete";
}

/**
 * The row's menu, in order: the pin switch first (it is the reversible one),
 * Rename, then Delete last and in red — the iOS action-sheet convention, and
 * the one place a mistake cannot be undone.
 */
export function rowMenu(row: Pick<DrawerRow, "pinned">): readonly RowMenuItem[] {
  return [
    row.pinned
      ? { kind: "unpin", label: "Unpin", testID: "drawer-row-unpin" }
      : { kind: "pin", label: "Pin to top", testID: "drawer-row-pin" },
    { kind: "rename", label: "Rename", testID: "drawer-row-rename" },
    { kind: "delete", label: "Delete", testID: "drawer-row-delete", destructive: true },
  ];
}

/** What the delete confirmation shows. `message` is one sentence, then the warnings. */
export interface DeleteConfirm {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: "Delete";
}

export interface DeleteConfirmContext {
  /** This row is the session on screen right now (Owner Q2: allowed, but said). */
  readonly isOpen: boolean;
}

/**
 * The confirmation a delete asks first. What is lost is the session and its
 * conversation; each warning is a daemon fact, never a guess:
 * `running` → its turn stops (the TUI's R3 rule); `attached > 0` → someone else
 * is on it (its count is other devices only, the phone's own attach is not
 * counted); `isOpen` → this is the one being read.
 */
export function deleteConfirm(
  row: Pick<DrawerRow, "title" | "running" | "attached">,
  context: DeleteConfirmContext,
): DeleteConfirm {
  const parts = ["Deletes this session and its conversation."];
  if (row.running) {
    parts.push("Its running turn will stop.");
  }
  if (row.attached > 0) {
    parts.push("It is open on another device.");
  }
  if (context.isOpen) {
    parts.push("This is the session you are in.");
  }
  return { title: row.title, message: parts.join(" "), confirmLabel: "Delete" };
}

/**
 * A Sessions-screen row's swipe actions (docs/feat/sessions-swipe.md, mockup
 * B): outline icon + the word under it, never colour alone (the owner is
 * colour-blind). Order is left → right as drawn: Delete, then the archive
 * action next to the row's edge. Nothing fires from the gesture — only a tap.
 */
export interface SwipeAction {
  readonly kind: "delete" | "archive" | "unarchive";
  readonly label: "Delete" | "Archive" | "Stop & archive" | "Unarchive";
  /** An outline SF Symbol (`ui/Icon.tsx`): its SHAPE tells the actions apart. */
  readonly icon: "trash" | "archivebox" | "tray.and.arrow.up";
  /** A small second glyph on the icon: «Stop & archive» carries a stop mark. */
  readonly badge: "stop.fill" | null;
  readonly testID: string;
  /** A tap asks first (an `ActionSheet`); false → the tap sends at once. */
  readonly confirm: boolean;
}

/** The facts a swipe decides on — a `SessionRow`'s, all daemon-reported. */
export interface SwipeRowFacts {
  readonly sessionId: string;
  readonly title: string;
  readonly archived: boolean;
  readonly running: boolean;
  readonly attached: number;
  readonly jobs: number;
}

/**
 * The row's two actions: Delete (always confirmed), and Archive / Stop &
 * archive / Unarchive. An Archive asks first only when it destroys something
 * (`archiveConfirm`, D4); an Unarchive never does.
 */
export function swipeActions(row: SwipeRowFacts): readonly [SwipeAction, SwipeAction] {
  const id = row.sessionId;
  const remove: SwipeAction = {
    kind: "delete",
    label: "Delete",
    icon: "trash",
    badge: null,
    testID: `session-${id}-delete`,
    confirm: true,
  };
  if (row.archived) {
    return [
      remove,
      {
        kind: "unarchive",
        label: "Unarchive",
        icon: "tray.and.arrow.up",
        badge: null,
        testID: `session-${id}-unarchive`,
        confirm: false,
      },
    ];
  }
  return [
    remove,
    {
      kind: "archive",
      label: row.running ? "Stop & archive" : "Archive",
      icon: "archivebox",
      badge: row.running ? "stop.fill" : null,
      testID: `session-${id}-archive`,
      confirm: archiveConfirm(row) !== null,
    },
  ];
}

/** What an Archive's confirmation shows. */
export interface ArchiveConfirm {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: "Archive" | "Stop & archive";
}

/**
 * The confirmation an Archive asks first — only when it would destroy
 * something (D4): a running turn stops, background jobs stop, or another
 * device is on it. A plain idle Archive is reversible and asks nothing: null.
 */
export function archiveConfirm(
  row: Pick<SwipeRowFacts, "title" | "running" | "attached" | "jobs" | "archived">,
): ArchiveConfirm | null {
  if (row.archived) {
    return null;
  }
  const parts: string[] = [];
  if (row.running) {
    parts.push("Stops its running turn, then archives it.");
  }
  if (row.jobs > 0) {
    parts.push("Its background jobs will stop.");
  }
  if (row.attached > 0) {
    parts.push("It is open on another device.");
  }
  if (parts.length === 0) {
    return null;
  }
  return {
    title: row.title,
    message: parts.join(" "),
    confirmLabel: row.running ? "Stop & archive" : "Archive",
  };
}
