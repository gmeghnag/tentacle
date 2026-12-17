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
  DESKTOP_SESSION_ALLOW_NAME,
  DESKTOP_WHOLE_PC_NAME,
  DISMISSED,
  LEASE_DEFAULT_MINUTES,
  type PermissionBroker,
  type PermissionRequest,
  type PermissionRequestOptions,
  type PermissionResponse,
  autoApproves,
  browserHardWords,
  onceOnlyAsk,
  ownRequest,
  parseLeaseMinutes,
} from "@tentacle/core";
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
import { cellWidth, graphemes, truncateCells } from "./cells.ts";
import {
  MENU,
  type OrphanCause,
  type ReplyMode,
  draftOf,
  leaseMinutesOf,
} from "./permission-reply.ts";

/** The sub-agent a request comes from. */
export interface PermissionAgent {
  readonly type: string;
  readonly description: string;
  /** A BACKGROUND child's `sa-N` (absent: a foreground sub-agent). */
  readonly id?: string;
}

export interface PermissionChoice {
  readonly label: string;
  readonly response: PermissionResponse;
  /** "No, let's talk about it": opens the reply field instead of answering. */
  readonly reply?: true;
  /**
   * This answer ALSO turns the session's browser switch on (docs/feat/
   * browser-ask-switch.md D3): only ever on a browser ask's own third row, and
   * nothing else reads it.
   */
  readonly browserAuto?: true;
  /**
   * This row carries the minutes FIELD (docs/feat/desktop-control-d4c.md D7):
   * typing a digit on it opens `ReplyMode`'s `minutes` mode. Set only when the
   * ask says `desktopLeaseMinutes` — the laptop-only bit, so a pod-forwarded
   * ask has no editable duration at all.
   */
  readonly minutesField?: true;
}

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

/** `line` cut into consecutive pieces of at most `width` cells (`""` stays one row). */
function wrapCells(line: string, width: number): string[] {
  const rows: string[] = [];
  let row = "";
  let used = 0;
  for (const g of graphemes(line)) {
    const w = cellWidth(g);
    if (used + w > width && row !== "") {
      rows.push(row);
      row = "";
      used = 0;
    }
    row += g;
    used += w;
  }
  rows.push(row);
  return rows;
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
 * what to type instead of guessing (`parseLeaseMinutes` is the one gate, so a
 * half-typed «4» is INVALID here — never silently the default). Without the ask's
 * `desktopLeaseMinutes` bit there is no field, and the row is D4b's fixed one.
 */
export function permissionCaption(req: PermissionRequest, minutes = ""): string | null {
  // A HARD browser ask says why the browser switch cannot answer it
  // (docs/feat/browser-ask-switch.md D3): one row, already budgeted by the
  // layout (`permissionCaption` is the budget's own source). An ELIGIBLE one
  // adds no row.
  if (req.kind === "browser_action") {
    const words = browserHardWords(req.browserHard);
    return words === null ? null : `always asks: ${words} — the browser switch never answers it`;
  }
  if (req.kind !== "desktop_action" || req.desktopLease !== true) {
    return null;
  }
  const editable = req.desktopLeaseMinutes === true;
  const parsed = editable ? parseLeaseMinutes(minutes) : null;
  if (editable && minutes.trim() !== "" && parsed === null) {
    return "Type 1–240 min.";
  }
  const n = parsed ?? LEASE_DEFAULT_MINUTES;
  return `${n} min = only this window, only this turn. Stop it from the PC.`;
}

/** The trust menu: 4 choices when the laptop stores decisions, else this session only. */
function hooksTrustChoices(req: PermissionRequest): PermissionChoice[] {
  const input = req.input as { storeBacked?: unknown } | null;
  const storeBacked = input !== null && typeof input === "object" && input.storeBacked === true;
  return storeBacked
    ? [
        { label: "Trust for this session", response: { allowed: true, scope: "once" } },
        { label: "Always trust this project", response: { allowed: true, scope: "session" } },
        { label: "Don't trust", response: { allowed: false } },
        { label: "Never for this project", response: { allowed: false, scope: "session" } },
      ]
    : [
        { label: "Trust for this session", response: { allowed: true, scope: "once" } },
        { label: "Don't trust", response: { allowed: false } },
      ];
}

/** The session-hop menu (D9): yes ONCE, or no — never a standing approval. */
function hopChoices(req: PermissionRequest): PermissionChoice[] {
  // A refusal may carry the owner's own words (D9's `[move declined]` line is
  // the laptop's, but a typed reply is the model's to read). Offered only when
  // the asker takes one (`req.reply`), exactly as a tool refusal does.
  return [
    { label: "Yes, move it", response: { allowed: true, scope: "once" } },
    { label: "No", response: { allowed: false } },
    ...(req.reply
      ? [
          {
            label: "No, let's talk about it",
            response: { allowed: false },
            reply: true as const,
          },
        ]
      : []),
  ];
}

/**
 * The arrow-menu options for a request: once / always (scoped) / deny.
 *
 * `leaseMinutes` is the minutes field's live text, meaningful only for a
 * desktop ask that offers the field (D7): the lease row's label and its answer
 * then carry it. Absent/invalid ⇒ the default 10 minutes, and the answer omits
 * `leaseMinutes` entirely (the daemon's own default is the same number).
 */
export function buildPermissionChoices(
  req: PermissionRequest,
  leaseMinutes = "",
  browserSwitch = false,
): PermissionChoice[] {
  if (req.kind === "hooks_trust") {
    return hooksTrustChoices(req);
  }
  if (req.kind === "session_hop") {
    return hopChoices(req);
  }
  // A remote agent's question (docs/feat/a2a-client.md C10): the answer is the
  // reply TEXT (`allowed:true + message`, sent by the field), never a grant.
  if (req.kind === "question") {
    return [
      ...(req.reply
        ? [{ label: "Answer…", response: { allowed: true as const }, reply: true as const }]
        : []),
      { label: "Skip", response: { allowed: false } },
    ];
  }
  // A model-proposed remote agent: once-only, session-scoped, no "always".
  if (req.kind === "agent_add") {
    return [
      { label: "Yes, for this session", response: { allowed: true, scope: "once" } },
      { label: "No", response: { allowed: false } },
      ...(req.reply
        ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
        : []),
    ];
  }
  // Publishing a public page (docs/feat/session-apps-publish.md D3): this one
  // publish or not — no "always" exists.
  if (req.kind === "app_publish") {
    // A pod's request to take a page OFFLINE (docs/feat/app-publish-in-pod.md O5):
    // the same kind (never auto-accepted, once-only), a different verb.
    const input = req.input as { readonly op?: unknown } | null | undefined;
    const label = input?.op === "unpublish" ? "Stop once" : "Publish once";
    return [
      { label, response: { allowed: true, scope: "once" } },
      // A FIRST publish only (docs/fix/apps-down-on-exit.md S4): never
      // pre-selected, and no quick key picks it.
      ...(req.appSync === true
        ? [
            {
              label: "Allow & keep updated",
              response: { allowed: true, scope: "once", choice: "sync" } as const,
            },
          ]
        : []),
      { label: "No", response: { allowed: false } },
      ...(req.reply
        ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
        : []),
    ];
  }
  // A container preview (docs/feat/container-apps-devices.md OD2): once or no.
  if (req.kind === "container_preview") {
    return [
      { label: "Show once", response: { allowed: true, scope: "once" } },
      { label: "No", response: { allowed: false } },
      ...(req.reply
        ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
        : []),
    ];
  }
  // A port on the internet (docs/feat/session-apps-container-ports.md): who may
  // open it is the person's choice. The secret link is first (pre-selected);
  // public is never the default.
  if (req.kind === "container_share") {
    return [
      { label: "Share with a secret link", response: { allowed: true, scope: "once" } },
      {
        label: "Share PUBLICLY: anyone with the address",
        response: { allowed: true, scope: "once", choice: "public" },
      },
      { label: "No", response: { allowed: false } },
      ...(req.reply
        ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
        : []),
    ];
  }
  // A desktop action (docs/feat/desktop-control-d4b.md D3): Allow once FIRST
  // and pre-selected — Enter is the reflex, so it must be the narrow answer —
  // then the 10-minute lease, ONLY when the ask really offers it (the daemon
  // omits it when it can open none), then Deny. Otherwise allow-once / deny,
  // like the workflow approval below.
  if (req.kind === "desktop_action") {
    // D7: the duration is the person's, typed into the lease row itself when the
    // laptop says a field may be offered. The label is the ONE place it shows —
    // the menu never grows a row for it (`permissionPromptRows` stays exact).
    const editable = req.desktopLeaseMinutes === true;
    const parsed = editable ? parseLeaseMinutes(leaseMinutes) : null;
    // An invalid text («0», «999») is spelled as typed — never relabelled as the
    // default — while the caption says what to type and Enter answers nothing.
    const typed = editable ? leaseMinutes.trim() : "";
    const minutes = parsed ?? (typed !== "" ? typed : LEASE_DEFAULT_MINUTES);
    return [
      {
        // Under auto-accept this first contact IS the app's session grant: say
        // so (docs/fix/desktop-app-grant-repeat.md D2). The answer is the same
        // narrow `once` — never a lease.
        label: req.desktopSession === true ? DESKTOP_SESSION_ALLOW_NAME : "Allow once",
        response: { allowed: true, scope: "once" },
      },
      ...(req.desktopLease === true
        ? [
            {
              label: `Allow ${minutes} min`,
              response: {
                allowed: true,
                scope: "once" as const,
                choice: "lease" as const,
                ...(parsed === null ? {} : { leaseMinutes: parsed }),
              },
              ...(editable ? { minutesField: true as const } : {}),
            },
          ]
        : []),
      // feat/desktop-whole-pc D6: it widens the scope, so it is never the
      // pre-selected row and no quick key picks it. The default minutes only.
      ...(req.desktopWholePc === true
        ? [
            {
              label: DESKTOP_WHOLE_PC_NAME,
              response: { allowed: true, scope: "once" as const, choice: "whole_pc" as const },
            },
          ]
        : []),
      { label: "Deny", response: { allowed: false } },
      ...(req.reply
        ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
        : []),
    ];
  }
  // A workflow approval (the hash, or an approve step) is ONE human decision:
  // the daemon offers allow-once / deny only (`daemon/src/permission-map.ts`),
  // so an "always" here would be rejected as "option not offered". A browser
  // action likewise (docs/feat/browser-inspect.md B5).
  if (onceOnlyAsk(req)) {
    return [
      { label: "Yes", response: { allowed: true, scope: "once" } },
      { label: "No", response: { allowed: false } },
      // One more answer on an ELIGIBLE browser ask (docs/feat/browser-ask-switch.md
      // D3): this one, and «act without asking» for the session's browsing. A
      // HARD ask (`browserHard` names why: payment, password / card) never gets
      // it — the switch cannot answer it — and neither does a surface that cannot
      // set the switch (`browserSwitch`, off by default). No quick key (`y`/`a`)
      // picks it: a lasting switch is turned on only by selecting its own row.
      ...(req.kind === "browser_action" && req.browserHard === undefined && browserSwitch
        ? [
            {
              label: "Yes, and act without asking in this session's browser",
              response: { allowed: true, scope: "once" as const },
              browserAuto: true as const,
            },
          ]
        : []),
      ...(req.reply
        ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
        : []),
    ];
  }
  // `workload_shell`'s "always" is scoped to the SINGLE workload
  // (docs/feat/workload-shell.md D6), so its label says so — and with no
  // derivable prefix there is nothing to scope, so no "always" is offered at
  // all. Offering the session-wide wording here would read as broader than the
  // rule; the rule being narrower than the label is the safe direction, but a
  // label that is simply WRONG is not.
  if (req.tool === "workload_shell") {
    return [
      { label: "Yes", response: { allowed: true, scope: "once" } },
      ...(req.suggestion
        ? [
            {
              label: `Yes, and don't ask again for \`${req.suggestion.prefix}\` commands on this workload`,
              response: { allowed: true, scope: "session" as const },
            },
          ]
        : []),
      { label: "No", response: { allowed: false } },
      ...(req.reply
        ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
        : []),
    ];
  }
  const always = req.suggestion
    ? `Yes, and don't ask again for \`${req.suggestion.prefix}\` commands`
    : "Yes, and don't ask again this session";
  return [
    { label: "Yes", response: { allowed: true, scope: "once" } },
    { label: always, response: { allowed: true, scope: "session" } },
    { label: "No", response: { allowed: false } },
    // Only where the asker takes a reply (docs/feat/permission-reply.md).
    ...(req.reply
      ? [{ label: "No, let's talk about it", response: { allowed: false }, reply: true as const }]
      : []),
  ];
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
  /** The menu options for `pending` (empty when idle). */
  readonly choices: PermissionChoice[];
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
  /** Auto-accept mode: `"ask"` tools run without prompting. */
  readonly autoApprove: boolean;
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
   * When the dialog for `pending` was first DRAWN (`Date.now()`, null when no
   * request is up or it has not committed yet): the arming window's stamp
   * (docs/fix/quit-enter-ask.md). A ref read, not a render value — the window's
   * length is real time, not frames.
   */
  shownAt(): number | null;
  /**
   * Where a `workflow_approve`'s detail is scrolled to, as of NOW (a ref: the
   * key path composes scrolls inside one tick, docs/fix/workflow-approve-detail.md
   * D2). Reset with `shownAt`, so a new request always starts at the top.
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
  current(): boolean;
  set(on: boolean): void;
  /** Another TUI flipped it; returns the unsubscribe. */
  onChange(listener: (on: boolean) => void): () => void;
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
  /**
   * This surface can turn the session's browser switch on (docs/feat/
   * browser-ask-switch.md D3): caps reported, the browser tool offered and the
   * controller able to set a switch. False ⇒ no third row on a browser ask.
   */
  browserSwitch = false,
): PermissionController {
  const [pending, setPending] = useState<PermissionRequest | null>(null);
  const [pendingAgent, setPendingAgent] = useState<PermissionAgent | null>(null);
  const [pendingWorkflow, setPendingWorkflow] = useState<NonNullable<
    PermissionRequestOptions["workflow"]
  > | null>(null);
  const [pendingCallId, setPendingCallId] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [autoApprove, setAutoApprove] = useState(() => feed?.current() ?? false);
  const [mode, setModeState] = useState<ReplyMode>(MENU);
  const resolveRef = useRef<((r: PermissionResponse) => void) | null>(null);
  // Seeded before any effect: the broker's held requests reach the requester
  // installed below, and are answered by THIS value.
  const autoApproveRef = useRef<boolean | null>(null);
  if (autoApproveRef.current === null) {
    autoApproveRef.current = feed?.current() ?? false;
  }
  const pendingRef = useRef<PermissionRequest | null>(null);
  /** The request on screen is of my own turn (auto-accept may answer it). */
  const pendingOwnRef = useRef(true);
  const ownsTurnRef = useRef(ownsTurn);
  ownsTurnRef.current = ownsTurn;
  /** Mirrors `mode` for the callbacks (a withdrawal reads the draft at once). */
  const modeRef = useRef<ReplyMode>(MENU);
  /**
   * When the current request's dialog was first drawn, for the arming window
   * (docs/fix/quit-enter-ask.md): `null` until the commit that draws it.
   */
  const shownAtRef = useRef<number | null>(null);
  /**
   * The `workflow_approve` detail's scroll for the request on screen
   * (docs/fix/workflow-approve-detail.md D2): a ref, like `shownAt` — keys in one
   * tick compose, and the paint reads it each render. Reset with `shownAt`.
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
  const shownAt = useCallback(() => shownAtRef.current, []);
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
    (next: boolean) => {
      autoApproveRef.current = next;
      setAutoApprove(next);
      // If a request is on screen when auto-accept turns on, grant it immediately
      // — unless auto-accept may not answer it (a hooks trust request, another
      // device's turn). Its reply draft, if any, goes back (owner Q3): the
      // field of a request NOT granted stays open — still being answered.
      if (
        next &&
        resolveRef.current &&
        pendingRef.current &&
        autoApproves(pendingRef.current, pendingOwnRef.current)
      ) {
        closeDraft("approved");
        answer({ allowed: true, scope: "once" });
      }
    },
    [answer, closeDraft],
  );

  const feedRef = useRef(feed);
  feedRef.current = feed;
  const toggleAutoApprove = useCallback(() => {
    const next = !autoApproveRef.current;
    applyAuto(next);
    feedRef.current?.set(next);
  }, [applyAuto]);
  /**
   * D9's reset (a hop moved the session): this TUI's state AND the shared feed.
   * `applyAuto` is the half `feed.set` cannot do — the flip from elsewhere
   * arrives only through `onChange`, which a no-op feed never calls.
   */
  const clearAutoApprove = useCallback(() => {
    applyAuto(false);
    feedRef.current?.set(false);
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
    permissions.setRequester((req, options) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        return Promise.resolve(DISMISSED);
      }
      const own = ownRequest(options?.turnId, ownsTurnRef.current?.());
      // Auto-accept mode: grant without prompting (not remembered — scope once).
      // A HOP answer also carries `auto: true`, saying no human was asked, so the
      // outcome line can say `(auto-accepted)` (docs/feat/session-hop-ux OD4) —
      // and ONLY a hop: every other tool's answer keeps its long-standing shape
      // (the tests, and the runtimes, compare it whole). Process-internal either
      // way: the router sends only `optionId`/`message`.
      if (autoApproveRef.current && autoApproves(req, own)) {
        return Promise.resolve({
          allowed: true,
          scope: "once",
          ...(req.kind === "session_hop" ? { auto: true as const } : {}),
        });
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
        shownAtRef.current = null;
        approvalScrollRef.current = NO_APPROVAL_SCROLL;
        setSelected(0);
        setMode(MENU);
        setPendingAgent(options?.agent ?? null);
        setPendingWorkflow(options?.workflow ?? null);
        setPendingCallId(options?.toolCallId ?? null);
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
      shownAtRef.current = Date.now();
    }
  }, [pending]);

  const choices = pending
    ? buildPermissionChoices(pending, leaseMinutesOf(mode), browserSwitch)
    : [];
  return {
    pending,
    pendingAgent: pending ? pendingAgent : null,
    pendingWorkflow: pending ? pendingWorkflow : null,
    pendingCallId: pending ? pendingCallId : null,
    choices,
    leaseMinutes: leaseMinutesOf(mode),
    selected,
    setSelected,
    answer,
    autoApprove,
    toggleAutoApprove,
    clearAutoApprove,
    mode,
    readMode,
    setMode,
    shownAt,
    approvalScroll,
    setApprovalScroll,
  };
}
