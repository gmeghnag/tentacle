/**
 * The interactive permission dialog's state, isolated from the App.
 *
 * Installs this App as the `PermissionBroker`'s requester: when a tool needs
 * approval the broker calls us, we surface a prompt (unless auto-accept is on)
 * and resolve the broker's promise with the user's choice. Auto-accept (Shift+
 * Tab) is mirrored in a ref so toggling it mid-session takes effect without
 * re-installing the requester.
 *
 * A prompt can end without a person's choice: its request is withdrawn (the
 * signal aborts — answered on another device, or its turn cancelled) or the
 * TUI unmounts. Both resolve `DISMISSED`: over RPC nothing is sent (the request
 * stays pending for another client); on the worker's own broker the gate reads
 * it as a refusal.
 */
import {
  type AutoAcceptMode,
  DISMISSED,
  type Guard,
  type GuardRequest,
  type PermissionBroker,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
  askGuardQuestion,
  autoAcceptOn,
  autoApproves,
  autoVerdict,
  browserHardWords,
  guardEntryOf,
  nextAutoAcceptMode,
  ownRequest,
  parseFieldValue,
  settleGuarded,
} from "@tentacle/core";
import type { GuardVerdictBody } from "@tentacle/protocol";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type ApprovalScroll,
  NO_APPROVAL_SCROLL,
  approvalHint,
  approvalRows,
} from "./approval-scroll.ts";
import { type AskMenu, type AskSource, EMPTY_MENU, askMenu, askSourceOf } from "./ask-menu.ts";
import { truncateCells, wrapCells } from "./cells.ts";
import { oneLine } from "./commands.ts";
import {
  MENU,
  type OrphanCause,
  type ReplyMode,
  draftOf,
  leaseMinutesOf,
  pickedOf,
} from "./permission-reply.ts";

/** The sub-agent a request comes from. */
export interface PermissionAgent {
  readonly type: string;
  readonly description: string;
  /** A BACKGROUND child's `sa-N` (absent: a foreground sub-agent). */
  readonly id?: string;
}

export type { PermissionChoice } from "./ask-menu.ts";

/*
 * `autoApproves` and `ownRequest` moved to `@tentacle/core` (docs/feat/
 * session-auto-accept.md D4): the phone's permission sheet decides with the
 * SAME rule and cannot import the TUI (React 19 vs 18, AGENTS §6). Re-exported
 * here so every existing importer — the App, the detached run's
 * `relay-policy.ts` — keeps working unchanged.
 */
export { autoApproves, ownRequest };

/**
 * The own-vs-foreign test the session offers, or `undefined` when it decides
 * nothing (a local session: every request is mine). The WIDEST one wins:
 * `autoAcceptsTurn` (own turns, and on a trusted `serve` the session's own wake
 * turns) over `ownsTurn`, so a wake turn's ask — and one of a background child
 * it spawned — is not mistaken for another device's
 * (docs/fix/autoaccept-wake-turns.md A5).
 *
 * Pure on purpose (AGENTS §7: branching lives in a pure module): the App hands
 * this to `usePermissionBroker` and renders nothing of it.
 */
export function autoAcceptTest(
  session:
    | { ownsTurn?(turnId: string): boolean; autoAcceptsTurn?(turnId: string): boolean }
    | null
    | undefined,
): ((turnId: string) => boolean) | undefined {
  if (session?.autoAcceptsTurn) {
    return (turnId: string) => session.autoAcceptsTurn?.(turnId) === true;
  }
  if (session?.ownsTurn) {
    return (turnId: string) => session.ownsTurn?.(turnId) === true;
  }
  return undefined;
}

/** Whether the dialog shows the cwd row (`permissionCwdLine`): tool calls only, not a trust or a hop request. */
export function permissionShowsCwd(req: PermissionRequest): boolean {
  return req.kind !== "hooks_trust" && req.kind !== "session_hop";
}

/**
 * The cwd row's note (docs/feat/write-tmpdir.md). Static: the TUI does not know
 * the daemon's `tools.writableDirs` (no wire field for a label); the detail row
 * above already shows the concrete path.
 */
export const WRITES_NOTE = "writes limited to here + allowed dirs";

/** The dialog's cwd row: the cwd cut to fit, then the note — one row at `columns`. */
export function permissionCwdLine(cwd: string, columns: number): string {
  // The row's leading space + " · " + the note, and one spare cell.
  const reserved = 1 + 3 + WRITES_NOTE.length + 1;
  const line = `${truncateCells(cwd, Math.max(10, columns - reserved))} · ${WRITES_NOTE}`;
  // Too narrow for both: cut the whole row (the note's end first), so it never
  // wraps and `permissionPromptRows` stays true (review LOW 3).
  return truncateCells(line, Math.max(1, columns - 2));
}

/**
 * The dialog's row naming the sub-agent that asks
 * (`Asked by: sub-agent explore · "find callers"`), truncated to the width.
 * Display only: nothing decides on it (docs/feat/ask-asker-line.md).
 */
export function permissionAgentLine(
  agent: PermissionAgent,
  columns: number,
  /** The child's LABEL (its slug, else `agent #N`): its id when absent (D9). */
  label?: string,
): string {
  const name = agent.id !== undefined ? (label ?? agent.id) : agent.type;
  const line =
    agent.id !== undefined
      ? `Asked by: sub-agent ${name} · ${agent.type} · "${agent.description}" · background`
      : `Asked by: sub-agent ${name} · "${agent.description}"`;
  return truncateCells(line, Math.max(10, columns - 3));
}

/** At most this many detail rows in the dialog (a hooks trust request lists several). */
export const MAX_DETAIL_ROWS = 10;

/**
 * The dialog's detail rows: one for a tool (its subject, or "—"); the asker's
 * own lines for a hooks trust or a session-hop request (each a laptop-written
 * fact, or an already-sanitized one), capped at `MAX_DETAIL_ROWS` (the last row
 * then says how many were left out). The component truncates each row.
 */
export function permissionDetailLines(req: PermissionRequest): string[] {
  if (req.kind === undefined || req.kind === "tool") {
    return [req.detail ? req.detail : "—"];
  }
  const lines = (req.detail ?? "—").split("\n");
  if (lines.length <= MAX_DETAIL_ROWS) {
    return lines;
  }
  return capRows(lines);
}

/** At most `MAX_DETAIL_ROWS`; when cut, the last row says how many were left out. */
function capRows(lines: readonly string[]): string[] {
  if (lines.length <= MAX_DETAIL_ROWS) {
    return [...lines];
  }
  const kept = lines.slice(0, MAX_DETAIL_ROWS - 1);
  return [...kept, `… ${lines.length - kept.length} more lines`];
}

/** What the dialog draws under its title: the subject rows and the model's sentence. */
export interface PermissionView {
  /** Each row already fits `columns − 3` cells (the component draws them as they are). */
  readonly detailRows: string[];
  /** `the model says: “…”`, one row; `null` when there is no sentence to show. */
  readonly intentRow: string | null;
  /**
   * A `workflow_approve`'s WHOLE wrapped list: how many rows it takes, and how
   * tall its window is. The key layer scrolls with these (the scroll's one
   * decision lives here, beside the paint); 0 for any other ask.
   */
  readonly detailTotal: number;
  readonly detailWindow: number;
}

/**
 * The ONE decision both the layout (row count) and `PermissionPrompt` (paint)
 * read (docs/feat/shell-intent-line.md Design §5, Q3). A `shell` ask shows the
 * WHOLE command: each of its lines wrapped to the width, capped at
 * `MAX_DETAIL_ROWS` with a `… N more lines` row — never a silent cut (a shell
 * ROW cuts its command to make room for `exit=N`; the ask must show what really
 * runs). A `workflow_approve` shows its WHOLE step list the same way — every
 * `run` command verbatim, wrapped, never cut — in a window of at most
 * `MAX_DETAIL_ROWS` rows, scrolled by `scroll` with a row saying how much is
 * left (docs/fix/workflow-approve-detail.md D2: an approval must never hide a
 * command, and Yes stays allowed). Other asks: today's rows, each cut to one row.
 * `intent`: the asking call's own sentence (display only, never decided on).
 */
export function permissionView(
  req: PermissionRequest,
  intent: string | null,
  columns: number,
  scroll: ApprovalScroll = NO_APPROVAL_SCROLL,
): PermissionView {
  const width = Math.max(10, columns - 3);
  if (req.kind === "workflow_approve") {
    // Every line of the list, wrapped: the dialog never cuts a step or a command.
    const wrapped = (req.detail ?? "—").split("\n").flatMap((line) => wrapCells(line, width));
    // Scrollable: the last row is the hint, so the window is one row shorter and
    // the dialog stays exactly `MAX_DETAIL_ROWS` tall (the layout counts this).
    const scrollable = wrapped.length > MAX_DETAIL_ROWS - 1;
    const window = scrollable ? MAX_DETAIL_ROWS - 1 : Math.max(1, wrapped.length);
    const { rows, below } = approvalRows(wrapped, scroll.offset, window);
    return {
      detailRows: [...rows, ...(scrollable ? [truncateCells(approvalHint(below), width)] : [])],
      intentRow: intent === null ? null : truncateCells(`the model says: “${intent}”`, width),
      detailTotal: wrapped.length,
      detailWindow: window,
    };
  }
  const detailRows =
    req.tool === "shell" && (req.kind === undefined || req.kind === "tool")
      ? capRows(
          req.detail ? req.detail.split("\n").flatMap((line) => wrapCells(line, width)) : ["—"],
        )
      : permissionDetailLines(req).map((line) => truncateCells(line, width));
  const intentRow = intent === null ? null : truncateCells(`the model says: “${intent}”`, width);
  return { detailRows, intentRow, detailTotal: 0, detailWindow: 0 };
}

/**
 * The line under a desktop ask's options (docs/feat/desktop-control-d4b.md D4):
 * what «Allow N min» lends, in one row. `null` — no row at all — for any other
 * ask AND for a HARD desktop ask, whose own title already says «asked every
 * time: <reason>» (D5): explaining a button that is not drawn would be worse
 * than silent.
 *
 * It says «from the PC», never «from here»: the phone's banner can stop a live
 * lease, a terminal has no Stop (desktop-control-d4 D4 O9).
 *
 * `minutes` is the minutes field's live text (D7): the sentence names the
 * number the answer would lend, and a value that is not a lease length says
 * what to type instead of guessing (`parseFieldValue` is the one gate, so a
 * half-typed «4» is INVALID here — never silently the default). The numbers and
 * the unit are the option's `field`; without an editable row it is the default.
 */
export function permissionCaption(
  req: PermissionRequest,
  menu: AskMenu,
  minutes = "",
): string | null {
  // A HARD browser ask says why the auto-accept cannot answer it
  // (docs/feat/browser-ask-switch.md D3, docs/feat/browser-asks-simplify.md S4):
  // one row, already budgeted by the layout (`permissionCaption` is the
  // budget's own source). Any other browser ask adds no row.
  if (req.kind === "browser_action") {
    const words = browserHardWords(req.browserHard);
    return words === null ? null : `always asks: ${words} — auto-accept never answers it`;
  }
  const field = menu.field;
  if (req.kind !== "desktop_action" || field === undefined) {
    return null;
  }
  const editable = menu.choices.some((c) => c.minutesField === true);
  const parsed = editable ? parseFieldValue(field, minutes) : null;
  const unit = oneLine(field.unit);
  if (editable && minutes.trim() !== "" && parsed === null) {
    return `Type ${field.min}–${field.max} ${unit}.`;
  }
  const n = parsed ?? field.default;
  return `${n} ${unit} = only this window, only this turn. Stop it from the PC.`;
}

/**
 * Auto-accept's answer: once, naming the daemon's quick allow when the ask came
 * with its options. A laptop-built ask keeps the bare shape its caller reads.
 */
function autoAnswer(req: PermissionRequest, source: AskSource | null): PermissionResponse {
  if (source === null || source.responses !== undefined) {
    return { allowed: true, scope: "once" };
  }
  const menu = askMenu(source, { req });
  const quick = menu.keys.y === undefined ? undefined : menu.choices[menu.keys.y];
  return quick?.response ?? { allowed: true, scope: "once" };
}

export interface PermissionController {
  /** The request currently awaiting a choice, or null. */
  readonly pending: PermissionRequest | null;
  /** The sub-agent that asks `pending`, or null (the session's own call). */
  readonly pendingAgent: PermissionAgent | null;
  /** The workflow asker of `pending`, or null (not a workflow's ask). */
  readonly pendingWorkflow: NonNullable<PermissionRequestOptions["workflow"]> | null;
  /** The call the pending ask is for (its own, or the parent `agent_task` of a sub-agent), or null. */
  readonly pendingCallId: string | null;
  /**
   * The decision guard held `pending` for the person (docs/feat/decision-guard.md
   * D10): its one reason line, or null.
   */
  readonly pendingGuardNote: string | null;
  /** The dialog's menu for `pending`, by the ask's own options (empty when idle). */
  readonly menu: AskMenu;
  /** `menu.choices`: the selectable rows. */
  readonly choices: AskMenu["choices"];
  /**
   * The lease's minutes field, live ("" when no field is open,
   * docs/feat/desktop-control-d4c.md D7): what the caption and the layout's row
   * count read, so both stay on the number the answer would carry.
   */
  readonly leaseMinutes: string;
  /** Highlighted option index. */
  readonly selected: number;
  readonly setSelected: Dispatch<SetStateAction<number>>;
  /** Resolve the pending request with `response` and clear the prompt. */
  answer(response: PermissionResponse): void;
  /** Auto-accept is on (`on` or `guarded`): `"ask"` tools run without prompting. */
  readonly autoApprove: boolean;
  /** The switch's mode (docs/feat/decision-guard.md D7). */
  readonly autoMode: AutoAcceptMode;
  /** Toggle auto-accept; granting a prompt already on screen when turning on. */
  toggleAutoApprove(): void;
  /**
   * Turn auto-accept OFF in THIS TUI *and* in the shared feed — what a hop does
   * (D9: a move never inherits an approval). Turning it off from outside the
   * toggle needs this: `feed.set` alone publishes the flip for other terminals
   * and leaves this one's state (and status bar) saying "on".
   */
  clearAutoApprove(): void;
  /** The dialog's mode: the menu, or the reply field open (`permission-reply.ts`). */
  readonly mode: ReplyMode;
  /** The mode as of now (a ref: keys and pastes arriving between renders compose). */
  readMode(): ReplyMode;
  setMode(mode: ReplyMode): void;
  /**
   * When the dialog for `pending` was first DRAWN, or the last key was typed over it
   * (`Date.now()`, null when no request is up or it has not committed yet): the arming window's stamp
   * (docs/fix/quit-enter-ask.md). A ref read, not a render value — the window's
   * length is real time, not frames.
   */
  quietSince(): number | null;
  /** A key was typed over the question for something else: the window starts again. */
  typed(at: number): void;
  /**
   * Where a `workflow_approve`'s detail is scrolled to, as of NOW (a ref: the
   * key path composes scrolls inside one tick, docs/fix/workflow-approve-detail.md
   * D2). Reset with `quietSince`, so a new request always starts at the top.
   */
  approvalScroll(): ApprovalScroll;
  /** Write the scroll the key decided (`stepApprovalScroll`). */
  setApprovalScroll(scroll: ApprovalScroll): void;
}

/**
 * Auto-accept held outside this TUI (a detached run's session, shared by
 * every TUI on it, docs/fix/detach-live.md B3): its state at mount, a flip
 * from elsewhere (`onChange`), and this TUI's own flips (`set`).
 */
export interface AutoAcceptFeed {
  current(): AutoAcceptMode;
  set(mode: AutoAcceptMode): void;
  /** Another TUI flipped it; returns the unsubscribe. */
  onChange(listener: (mode: AutoAcceptMode) => void): () => void;
}

/**
 * A feed that can also report flips from ANOTHER DEVICE
 * (docs/feat/session-auto-accept.md D5): the routing feed binds to a shared
 * session's link, so a contrast between what this TUI last showed and what the
 * daemon says came from somewhere else. `lastBy()` names it when the daemon
 * did (display only: untrusted text, so a surface must sanitize it).
 */
export interface AutoAcceptSharedFeed extends AutoAcceptFeed {
  /** Who made the last change, when the daemon named one. */
  lastBy(): string | undefined;
  /**
   * Was the last change another DEVICE's? Only one of those earns a transcript
   * notice: the person who pressed Shift+Tab here saw the status bar change, and
   * reporting their own flip back to them as news would be noise.
   */
  remote(): boolean;
}

/**
 * Where a reply's text goes when it was not sent (docs/feat/permission-reply.md,
 * owner Q4 "a message is never lost silently"): the request closed with a
 * draft in the field, or a sent reply did not reach the agent. `App` puts it
 * back in the main input with `orphanNotice(cause)`.
 */
export type DraftBack = (text: string, cause: OrphanCause) => void;

/**
 * What a laptop requester needs to guard an ask (docs/feat/decision-guard.md
 * D9, R5.1, R5.3): this laptop's guard now, the person's requests of the
 * session on screen (`undefined` → not a turn this client sent: not guarded),
 * and the session's own worker to record each verdict.
 */
export interface GuardPort {
  readonly guard: Guard | undefined;
  /** Shift+Tab offers `guarded` (D10): this laptop guards, or the host does. */
  readonly offer: boolean;
  requests(turnId: string | undefined): readonly GuardRequest[] | undefined;
  record(entry: GuardVerdictBody): void;
}

const actionOf = (req: PermissionRequest): { kind: string; tool: string } => ({
  kind: req.kind ?? "tool",
  tool: req.tool,
});

/**
 * `ownsTurn`: read at each request — the current session's own-vs-foreign test
 * (`ownRequest`), or undefined when no session decides. Auto-accept answers
 * only a request of my own turn — or, on a trusted `serve` daemon, of the
 * session's own wake turn (the App supplies `autoAcceptTest`'s widest test, so
 * a `wake-…` ask is not another device's; docs/fix/autoaccept-wake-turns.md
 * A5). `feed`: auto-accept's state lives there (seeded at mount, so a request
 * held until mount is answered by it); absent, it starts off and stays this
 * TUI's.
 */
export function usePermissionBroker(
  permissions?: PermissionBroker,
  ownsTurn?: () => ((turnId: string) => boolean) | undefined,
  feed?: AutoAcceptFeed,
  onDraftBack?: DraftBack,
  guardPort?: () => GuardPort | undefined,
): PermissionController {
  const [pending, setPending] = useState<PermissionRequest | null>(null);
  const [pendingAgent, setPendingAgent] = useState<PermissionAgent | null>(null);
  const [pendingWorkflow, setPendingWorkflow] = useState<NonNullable<
    PermissionRequestOptions["workflow"]
  > | null>(null);
  const [pendingCallId, setPendingCallId] = useState<string | null>(null);
  const [pendingGuardNote, setPendingGuardNote] = useState<string | null>(null);
  /** The turn and call of the request on screen (a guard on a flip reads them). */
  const pendingAtRef = useRef<{ turnId?: string; callId?: string }>({});
  /** The request on screen was already held by the HOST's guard (D3): never re-guarded. */
  const pendingHeldRef = useRef(false);
  const guardPortRef = useRef(guardPort);
  guardPortRef.current = guardPort;
  const [selected, setSelected] = useState(0);
  const [autoMode, setAutoApprove] = useState<AutoAcceptMode>(() => feed?.current() ?? "off");
  const autoApprove = autoAcceptOn(autoMode);
  const [mode, setModeState] = useState<ReplyMode>(MENU);
  const resolveRef = useRef<((r: PermissionResponse) => void) | null>(null);
  // Seeded before any effect: the broker's held requests reach the requester
  // installed below, and are answered by THIS value.
  const autoApproveRef = useRef<AutoAcceptMode | null>(null);
  if (autoApproveRef.current === null) {
    autoApproveRef.current = feed?.current() ?? "off";
  }
  const pendingRef = useRef<PermissionRequest | null>(null);
  /**
   * The options of the request on screen. Set and replaced with `pending`
   * (a new ask writes both), and read only while `pending` is not null.
   */
  const sourceRef = useRef<AskSource | null>(null);
  /** The request on screen is of my own turn (auto-accept may answer it). */
  const pendingOwnRef = useRef(true);
  const ownsTurnRef = useRef(ownsTurn);
  ownsTurnRef.current = ownsTurn;
  /** Mirrors `mode` for the callbacks (a withdrawal reads the draft at once). */
  const modeRef = useRef<ReplyMode>(MENU);
  /**
   * When the current request's dialog was first drawn or last typed over, for the arming window
   * (docs/fix/quit-enter-ask.md): `null` until the commit that draws it.
   */
  const quietSinceRef = useRef<number | null>(null);
  /**
   * The `workflow_approve` detail's scroll for the request on screen
   * (docs/fix/workflow-approve-detail.md D2): a ref, like `quietSince` — keys in one
   * tick compose, and the paint reads it each render. Reset with `quietSince`.
   */
  const approvalScrollRef = useRef<ApprovalScroll>(NO_APPROVAL_SCROLL);
  /** Bumped to repaint after a scroll key wrote only the ref. */
  const [, setApprovalScrollTick] = useState(0);
  const draftBackRef = useRef(onDraftBack);
  draftBackRef.current = onDraftBack;

  const setMode = useCallback((next: ReplyMode) => {
    modeRef.current = next;
    setModeState(next);
  }, []);
  const readMode = useCallback(() => modeRef.current, []);
  const quietSince = useCallback(() => quietSinceRef.current, []);
  const typed = useCallback((at: number) => {
    if (quietSinceRef.current !== null) quietSinceRef.current = at;
  }, []);
  const approvalScroll = useCallback(() => approvalScrollRef.current, []);
  const setApprovalScroll = useCallback((next: ApprovalScroll) => {
    approvalScrollRef.current = next;
    setApprovalScrollTick((n) => n + 1);
  }, []);

  /** The request closed: an unsent draft goes back (`cause`), the mode resets. */
  const closeDraft = useCallback(
    (cause: OrphanCause) => {
      const draft = draftOf(modeRef.current);
      setMode(MENU);
      if (draft.trim() !== "") {
        draftBackRef.current?.(draft, cause);
      }
    },
    [setMode],
  );

  const answer = useCallback(
    (response: PermissionResponse) => {
      const resolve = resolveRef.current;
      resolveRef.current = null;
      pendingRef.current = null;
      setPending(null);
      approvalScrollRef.current = NO_APPROVAL_SCROLL;
      const message = response.message;
      if (message !== undefined) {
        // Sent: the field's text IS the message. If it never reaches the
        // agent, the runtime hands it back (`onAnswerLost`).
        setMode(MENU);
        resolve?.({
          ...response,
          onAnswerLost: (cause) => draftBackRef.current?.(message, cause),
        });
        return;
      }
      closeDraft(response.dismissed ? "withdrawn" : "answered");
      resolve?.(response);
    },
    [closeDraft, setMode],
  );

  /** The one way auto-accept changes: this TUI's toggle and a flip from the feed. */
  const applyAuto = useCallback(
    (next: AutoAcceptMode) => {
      autoApproveRef.current = next;
      setAutoApprove(next);
      // If a request is on screen when auto-accept turns on, grant it immediately
      // — unless auto-accept may not answer it (a hooks trust request, another
      // device's turn). Its reply draft, if any, goes back (owner Q3): the
      // field of a request NOT granted stays open — still being answered.
      const shown = pendingRef.current;
      const settle = resolveRef.current;
      if (!settle || !shown) return;
      const verdict = autoVerdict(shown, pendingOwnRef.current, next);
      if (verdict === "auto") {
        closeDraft("approved");
        answer(autoAnswer(shown, sourceRef.current));
        return;
      }
      // An ask the HOST's guard held is the person's here (D3): never re-guarded.
      if (verdict !== "guard" || pendingHeldRef.current) return;
      // `guarded` with an ask on screen (D9 `:505`): guard it; the dialog stays
      // while it waits. D2: only the live mode and the SAME ask still shown may
      // be answered by an allow; a block adds the reason line.
      const at = pendingAtRef.current;
      const port = guardPortRef.current?.();
      const requests = port?.requests(at.turnId);
      if (port === undefined || requests === undefined) return;
      const present = (): boolean => resolveRef.current === settle && pendingRef.current === shown;
      void settleGuarded({
        guard: port.guard,
        question: askGuardQuestion(shown, requests),
        live: () => autoApproveRef.current ?? "off",
        present,
      }).then((settled) => {
        if (settled.result !== undefined)
          port.record(guardEntryOf(actionOf(shown), at, settled.result));
        if (!present()) return;
        if (settled.outcome === "allow") {
          closeDraft("approved");
          answer(autoAnswer(shown, sourceRef.current));
        } else if (settled.outcome === "person" && settled.result?.verdict === "block") {
          setPendingGuardNote(settled.reason ?? null);
        }
      });
    },
    [answer, closeDraft],
  );

  const feedRef = useRef(feed);
  feedRef.current = feed;
  const toggleAutoApprove = useCallback(() => {
    const next = nextAutoAcceptMode(
      autoApproveRef.current ?? "off",
      guardPortRef.current?.()?.offer === true,
    );
    applyAuto(next);
    feedRef.current?.set(next);
  }, [applyAuto]);
  /**
   * D9's reset (a hop moved the session): this TUI's state AND the shared feed.
   * `applyAuto` is the half `feed.set` cannot do — the flip from elsewhere
   * arrives only through `onChange`, which a no-op feed never calls.
   */
  const clearAutoApprove = useCallback(() => {
    applyAuto("off");
    feedRef.current?.set("off");
  }, [applyAuto]);

  useEffect(() => {
    const off = feed?.onChange(applyAuto);
    // A flip between the render's read and this subscription has no later event.
    if (feed && feed.current() !== autoApproveRef.current) {
      applyAuto(feed.current());
    }
    return off;
  }, [feed, applyAuto]);

  useEffect(() => {
    if (!permissions) {
      return;
    }
    permissions.setRequester(async (req, options) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        return DISMISSED;
      }
      const own = ownRequest(options?.turnId, ownsTurnRef.current?.());
      // Auto-accept mode: grant without prompting (not remembered — scope once).
      // A HOP answer also carries `auto: true`, saying no human was asked, so the
      // outcome line can say `(auto-accepted)` (docs/feat/session-hop-ux OD4) —
      // and ONLY a hop: every other tool's answer keeps its long-standing shape
      // (the tests, and the runtimes, compare it whole). Process-internal either
      // way: the router sends only `optionId`/`message`.
      const source = askSourceOf(req, options?.ask);
      const verdict = autoVerdict(req, own, autoApproveRef.current ?? "off");
      const quick = (): PermissionResponse => ({
        ...autoAnswer(req, source),
        ...(req.kind === "session_hop" ? { auto: true as const } : {}),
      });
      if (verdict === "auto") {
        return quick();
      }
      const at = {
        ...(options?.turnId !== undefined ? { turnId: options.turnId } : {}),
        ...(options?.toolCallId !== undefined ? { callId: options.toolCallId } : {}),
      };
      // The HOST's guard already held it (a `serve`, D3): its reason line, and it
      // is the person's here — never guarded a second time.
      const held = options?.ask?.guard;
      let note: string | null = held?.reason ?? null;
      if (verdict === "guard" && held === undefined) {
        // decision-guard D9 (`:557`): only an ask of a turn THIS client sent is
        // guarded here (R5.3); nothing is drawn while the guard is asked.
        const port = guardPortRef.current?.();
        const requests = port?.requests(options?.turnId);
        if (port !== undefined && requests !== undefined) {
          const settled = await settleGuarded({
            guard: port.guard,
            question: askGuardQuestion(req, requests),
            ...(signal !== undefined ? { signal } : {}),
            live: () => autoApproveRef.current ?? "off",
          });
          if (settled.result !== undefined) {
            port.record(guardEntryOf(actionOf(req), at, settled.result));
          }
          if (settled.outcome === "gone") return DISMISSED;
          if (settled.outcome === "allow") return quick();
          if (settled.result?.verdict === "block") note = settled.reason ?? null;
        }
      }
      return new Promise<PermissionResponse>((resolve) => {
        const onAbort = (): void => {
          // Withdrawn: close the dialog only if it is still this request's
          // (its unsent reply draft goes back to the input).
          if (resolveRef.current === settle) {
            resolveRef.current = null;
            pendingRef.current = null;
            setPending(null);
            approvalScrollRef.current = NO_APPROVAL_SCROLL;
            closeDraft("withdrawn");
          }
          resolve(DISMISSED);
        };
        const settle = (response: PermissionResponse): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve(response);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        resolveRef.current = settle;
        pendingRef.current = req;
        pendingOwnRef.current = own;
        // A NEW request: the window starts when its dialog commits (the effect
        // below), never when the request arrived — a slow render must not eat it.
        quietSinceRef.current = null;
        approvalScrollRef.current = NO_APPROVAL_SCROLL;
        sourceRef.current = source;
        setSelected(askMenu(source, { req }).preselect);
        setMode(MENU);
        setPendingAgent(options?.agent ?? null);
        setPendingWorkflow(options?.workflow ?? null);
        setPendingCallId(options?.toolCallId ?? null);
        setPendingGuardNote(note);
        pendingAtRef.current = at;
        pendingHeldRef.current = held !== undefined;
        setPending(req);
      });
    });
    return () => {
      // Unmounting is not a decision: resolve a dangling request DISMISSED.
      // (A reply draft is lost with the TUI: the session view ends.)
      resolveRef.current?.(DISMISSED);
      resolveRef.current = null;
      permissions.reset();
    };
  }, [permissions, closeDraft, setMode]);

  /**
   * Stamp the arming window at the commit that DRAWS the dialog (post-render, so
   * a slow frame does not shorten the window). Keyed on `pending`: each request
   * restamps, so a second ask opening right after the first was answered is
   * guarded too.
   */
  useEffect(() => {
    if (pending !== null) {
      quietSinceRef.current = Date.now();
    }
  }, [pending]);

  const source = sourceRef.current;
  const picked = pickedOf(mode);
  const menu =
    pending && source
      ? askMenu(source, {
          req: pending,
          leaseMinutes: leaseMinutesOf(mode),
          ...(picked === undefined ? {} : { picked }),
        })
      : EMPTY_MENU;
  return {
    pending,
    menu,
    pendingAgent: pending ? pendingAgent : null,
    pendingWorkflow: pending ? pendingWorkflow : null,
    pendingCallId: pending ? pendingCallId : null,
    pendingGuardNote: pending ? pendingGuardNote : null,
    choices: menu.choices,
    leaseMinutes: leaseMinutesOf(mode),
    selected,
    setSelected,
    answer,
    autoApprove,
    autoMode,
    toggleAutoApprove,
    clearAutoApprove,
    mode,
    readMode,
    setMode,
    quietSince,
    typed,
    approvalScroll,
    setApprovalScroll,
  };
}
