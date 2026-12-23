/**
 * docs/feat/app-decomposition.md S10 — the frame's VIEW-MODEL, pure and
 * React-free (AGENTS §7: every decision with branching lives in a pure module,
 * unit-tested; a component only renders).
 *
 * This module is the last slice's payload: the derived rows `App.tsx` used to
 * compute inline between its state and its `useInput` (the palette window, the
 * input box's height, the panel's view, the dock's dropdown/drawer, the pill,
 * the reply field, and the row arithmetic that decides the transcript's viewport
 * and where a click landed) all come from ONE call here — `frameLayout(input)` —
 * over an explicit input, so the whole frame's geometry is a function of values
 * and testable without mounting Ink.
 *
 * It is a MOVE, not a redesign: every expression below is the expression
 * `App.tsx` carried (same order, same comments), and the DECISIONS are still the
 * existing pure modules' (`statusTokens`, `contextShown`, `matchCommands`,
 * `paletteWindow`, `inputRowCount`, `tokenLabels`/`uploadStatusText`, `panelView`,
 * `shownRows`, `backgroundListView`, `jobDrawerView`/`drawerView`, `dockRows`,
 * `pillView`, `replyView`, `permissionPromptRows`, `panelHeight`/`panelMaxBody`).
 * Nothing here paints: the text and the glyphs stay `AppView.tsx`'s.
 *
 * What deliberately did NOT move: `useDockClock` (a hook — it owns an effect, so
 * it keeps its exact position in `App`'s hook order, Fable H1), the layout of the
 * transcript itself (`layoutTranscript`/`blink` — its consumers are three
 * `useEffect`s that must stay in `App` in today's order), and `statusRowRef`
 * (a ref, written by `App`'s `onPillRange` callback). Those arrive as inputs or
 * leave as values.
 */
import { askOrigin, askerLine, othersExist } from "@tentacle/client";
import type { AppRow, BrowserStatusResult, WorkflowRow } from "@tentacle/protocol";
import { appsStatusLabel } from "./apps-view.ts";
import type { ArtifactConfirmView } from "./artifact-open.ts";
import { dangerRows } from "./ask-menu.ts";
import { type AttachDraft, tokenLabels, uploadStatusText } from "./attach-draft.ts";
import type { WholePcHint } from "./auto-accept-hint.ts";
import type { DockState } from "./background-focus.ts";
import {
  type DockJobRow,
  backgroundListView,
  dockRows,
  drawerView,
  jobDrawerView,
  listVisible,
} from "./background-list.ts";
import { type BackgroundAgentRow, agentLabel } from "./background-view.ts";
import { browserStatusSign } from "./browser-view.ts";
import { type CapsPhase, capsMarker } from "./capability-toggles.ts";
import {
  type QuitConfirmFacts,
  type SlashSkill,
  matchCommands,
  paletteWindow,
} from "./commands.ts";
import { permissionPromptRows } from "./components/PermissionPrompt.tsx";
import { QUIT_CONFIRM_ROWS } from "./components/QuitConfirm.tsx";
import { VOICE_STRIP_ROWS } from "./components/VoiceStrip.tsx";
import { DESKTOP_VIEW_ROWS, type DesktopWatch } from "./desktop-view-row.ts";
import { type GuardAvailability, guardNoteLine } from "./guard-note.ts";
import { inputRowCount } from "./input-view.ts";
import type { LinkIndicator } from "./link-status.ts";
import { type PairState, pairLines } from "./pair-view.ts";
import type { OpenPanel } from "./panel.ts";
import { panelView } from "./panel.ts";
import { replyView } from "./permission-reply.ts";
import {
  type PermissionController,
  permissionAgentLine,
  permissionCaption,
  permissionShowsCwd,
  permissionView,
} from "./permission-ui.ts";
import type { DaemonQueue, QueuedRows } from "./queued.ts";
import { shownRows } from "./queued.ts";
import type { ScheduleDockRow } from "./schedule-view.ts";
import type { Selection } from "./selection.ts";
import { slotView } from "./spinner-slot.ts";
import type { DisplayState } from "./state.ts";
import { type ContextOpen, contextShown, pillView, statusTokens } from "./status-view.ts";
import type { TargetBadge } from "./target-view.ts";
import { showLive } from "./token-rate.ts";
import { panelHeight, panelMaxBody } from "./tree-panel.ts";
import type { VoiceStripView } from "./voice-view.ts";
import { type CatalogueView, type RailLine, railRows, workflowRailLines } from "./workflow-view.ts";

/** Rows reserved below the transcript viewport: a blank spacer, the input/thinking
 * line, the status bar, plus one slack row so the frame never overflows the
 * terminal (which, on the alternate screen, has no scrollback to absorb it). */
const RESERVED_ROWS = 4;
/** Max content lines the input box shows before it windows around the cursor. */
export const MAX_INPUT_ROWS = 10;

/**
 * Everything the frame's rows are a function of — the render values `App` holds,
 * the refs a row reads directly today (`subagentsRef`, `jobRowsRef`,
 * `jobOutputRef`, `dockFinishedRef`), and the two facts a hook owns (`dockNow`
 * from `useDockClock`, `blinkClock` for the layout) that `App` passes in.
 *
 * The refs stay in the input on purpose, and read where they are read today: a
 * row sourced from a ref keeps that source (the plan's freshness rule, H3), so
 * two keys with no render between them behave as before.
 */
export interface FrameInput {
  readonly state: DisplayState;
  readonly permission: PermissionController;
  readonly dock: DockState;
  /** `useDockClock`'s current tick — the dock's own clock, passed in as a value. */
  readonly dockNow: number;
  readonly subagents: readonly BackgroundAgentRow[] | undefined;
  readonly subagentsRef: { current: readonly BackgroundAgentRow[] | undefined };
  /**
   * The main agent's model as the status line paints it (`shownModel`): an
   * inherited child's row fills its model cell with it (docs/feat/subagent-slug-model.md D1).
   */
  readonly mainModel: string;
  readonly jobRows: readonly DockJobRow[] | undefined;
  readonly jobRowsRef: { current: readonly DockJobRow[] | undefined };
  /**
   * The session's ARMED scheduled wakes (cron-tool S5): they ride the same dock
   * and pill as the children and jobs. `undefined` = no table to report.
   */
  readonly scheduleRows: readonly ScheduleDockRow[] | undefined;
  /**
   * The session's CURRENT workflow run (docs/feat/workflows-ui.md D3): the rail
   * above the queued/slot block paints it, and ONLY while it has no `endedAt`
   * (its end is an ordinary transcript note). `undefined` = no run, or no run
   * feed at all: nothing is painted either way.
   */
  readonly workflowRun?: WorkflowRow | undefined;
  /**
   * When the rail's live durations were computed. Absent: `now` (the frame's own
   * clock, already an input). Only the rail reads it, so a test can hold it.
   */
  readonly workflowNow?: number;
  /**
   * The project's workflows (docs/feat/workflows-ui.md D8, slice 2b): what the
   * `/workflow` panel's "Workflows" section paints. It is NOT painted at rest any
   * more (fix/workflows-ux D7: an at-rest catalogue line above the input read like
   * a lingering finished run) — only the panel lists the project's files.
   */
  readonly workflowCatalogue?: CatalogueView;
  readonly drawerRow: BackgroundAgentRow | null;
  readonly drawerJob: DockJobRow | null;
  /** `jobOutputRef.current`: a job's cached output tail, keyed by its wire id. */
  readonly jobOutput: Readonly<
    Record<
      string,
      {
        readonly output: readonly string[];
        readonly truncated?: boolean;
        readonly exitCode?: number | null;
      }
    >
  >;
  /** `dockFinishedRef.current`: when the last child finished (for the pill). */
  readonly dockFinished: { readonly id: string; readonly at: number } | null;
  readonly quitConfirm: QuitConfirmFacts | null;
  /**
   * `/pair`'s open window (docs/feat/remote-access-pair.md OD1): a MODAL block
   * above the input that takes the rows it needs — the QR alone needs 28–36 rows
   * by 55–71 columns, which the panel slot cannot give. `null` = no window.
   */
  readonly pair?: PairState | null;
  /** The artifact open confirm (model-artifacts D8): the quit dialog's slot. */
  readonly artifactConfirm: ArtifactConfirmView | null;
  readonly panel: OpenPanel | null;
  /** The session's own id (`sessionRef.current?.sessionId ?? null`). */
  readonly sessionId: string | null;
  /**
   * The session's MCP/skill switches (docs/feat/session-capabilities.md S4):
   * the panels' switch column and the status-line marker. Absent: none.
   */
  readonly capsPhase?: CapsPhase;
  /**
   * The session's last `browser/status` read (browser-inspect B6a): the status
   * bar's tab count. Null/absent: not read — the sign then shows no count.
   */
  readonly browserStatus?: BrowserStatusResult | null;
  /** The session's published apps (session apps D10): the status line's words. */
  readonly appRows?: readonly AppRow[] | undefined;
  /**
   * The session is open daemon-side (`SessionController.opened()`), so a panel
   * can tell "not started yet" from "this runtime has none"
   * (docs/fix/workflows-ux.md S1: the `/workflow` panel said "this session is not
   * open yet" — true, but the runs note beside it said "not supported by this
   * computer's tentacle", which is false). Absent: taken as open.
   */
  readonly sessionOpened?: boolean;
  readonly field: {
    readonly value: string;
    readonly cursor: number;
    readonly anchor?: number | null;
  };
  readonly attach: AttachDraft;
  readonly skills: readonly SlashSkill[];
  readonly commandIndex: number;
  /** The terminal's size, before the frame's own floors. */
  readonly sizeColumns: number;
  readonly sizeRows: number;
  readonly contextOpen: ContextOpen | null;
  readonly queued: QueuedRows;
  readonly daemonQueue: DaemonQueue | undefined;
  readonly loading: { readonly done: number; readonly total: number } | null;
  readonly compacting: boolean;
  /**
   * When this TUI's own `/compact` began, and when it last succeeded — the
   * spinner slot's two figures (`spinner-slot.ts`, docs/feat/harness-notices.md
   * S3). `null`: none runs / nothing to celebrate.
   */
  readonly compactingSince: number | null;
  readonly compactedAt: number | null;
  /** The frame's clock for the slot's 3 s window (a test hands it a fake one). */
  readonly now: number;
  /**
   * The dictation strip's view-model (`voice-view.ts`), or null when it draws
   * nothing. Its rows are INSIDE the input box and counted HERE, once, so the
   * frame's height never changes while a dictation runs (P8, same rule as the
   * attach row above it).
   */
  readonly voiceStrip?: VoiceStripView | null;
  /** The phone watching a window here: one row in the input box, counted as the strip's. */
  readonly desktopWatch?: DesktopWatch | null;
  /**
   * A dictation's live partial, previewed greyed after the cursor
   * (`voiceGhost`, docs/feat/voice-live-transcript.md); `""`/absent for none.
   * It may wrap, so the input box's height counts it HERE, like the text.
   */
  readonly voiceGhost?: string;
}

/**
 * The frame's derived rows, in the order `App.tsx` computed them (a later row
 * reads an earlier one: the palette's window feeds the bottom area's height, the
 * heights feed the viewport, the viewport feeds where a click lands).
 */
export function frameLayout(input: FrameInput) {
  const {
    state: st,
    permission,
    dock,
    dockNow,
    subagents,
    subagentsRef,
    mainModel,
    jobRows,
    jobRowsRef,
    scheduleRows,
    workflowRun,
    workflowNow,
    drawerRow,
    drawerJob,
    jobOutput: jobOutputMap,
    dockFinished,
    quitConfirm,
    pair = null,
    artifactConfirm,
    panel,
    sessionId,
    capsPhase,
    browserStatus,
    appRows,
    sessionOpened,
    field,
    attach,
    skills,
    commandIndex,
    sizeColumns,
    sizeRows,
    contextOpen,
    queued,
    daemonQueue,
    loading,
    compacting,
    compactingSince,
    compactedAt,
    now,
    voiceStrip,
    desktopWatch = null,
    voiceGhost = "",
  } = input;

  const tokensShown = statusTokens(st);
  const ctxShown = contextShown(tokensShown.context, contextOpen);
  const columns = Math.max(20, sizeColumns);
  // The input is the one row that must never be wider than the real terminal:
  // its wrap and its measured height both use the actual width, so a token
  // shortened for a narrow screen is measured exactly where it is painted.
  const inputColumns = Math.max(1, sizeColumns);
  const termRows = Math.max(8, sizeRows);
  // Slash-command autocomplete: open only while idle and typing a `/command`.
  const paletteCommands =
    !permission.pending && !st.running && !panel && pair === null
      ? matchCommands(field.value, skills)
      : [];
  const paletteOpen = paletteCommands.length > 0;
  // The quit dialog OR the artifact open confirm: one row in the same slot, and
  // either one owns the screen the same way (the dock and drawer step aside).
  const confirmShown = quitConfirm !== null || artifactConfirm !== null;
  const commandSel = paletteOpen
    ? Math.min(Math.max(0, commandIndex), paletteCommands.length - 1)
    : 0;
  // With many skills a bare "/" lists them all: show a window around the selection.
  const paletteWin = paletteWindow(paletteCommands.length, commandSel);
  const paletteRows = paletteCommands.slice(paletteWin.start, paletteWin.end);
  // The draft's tokens, as the input renders them (`[label]`): a token is a
  // character of the text now, so it is counted by the input's own rows — there
  // is no separate 📎 row any more (feat/tui-inline-attachment).
  const inputTokens = tokenLabels(attach);
  // The input box grows with a multi-line prompt (paste / `\`-continuation),
  // (and with a soft-wrapped long line), capped at MAX_INPUT_ROWS content rows;
  // +2 for its top/bottom borders.
  const inputContentLines = inputRowCount(field.value, field.cursor, inputColumns, MAX_INPUT_ROWS, {
    ghost: voiceGhost,
    anchor: field.anchor ?? null,
    tokens: inputTokens,
  });
  // The upload in flight is the STATUS LINE's sentence now (the old 📎 row is
  // gone): computed here, painted by `StatusBar`.
  const uploadStatus = uploadStatusText(attach);
  // The dictation strip is the same kind of row: inside the input box, counted
  // once here, zero rows when it paints nothing.
  const voiceRows = voiceStrip === null || voiceStrip === undefined ? 0 : VOICE_STRIP_ROWS;
  const watchRows = desktopWatch === null ? 0 : DESKTOP_VIEW_ROWS;
  const inputBoxRows = inputContentLines + 2 + voiceRows + watchRows;
  const listView = panel
    ? panelView(panel, columns, panelMaxBody(termRows), sessionId, capsPhase, sessionOpened)
    : null;
  // `/pair`'s block (OD1): the QR whole or the note, the paste line and the
  // window's facts — `pair-view.ts` decides every cell; this only budgets the
  // rows it takes above the input, so the frame never overflows the terminal.
  const pairBlock =
    pair === null ? null : pairLines(pair, columns, Math.max(1, termRows - RESERVED_ROWS), now);
  // The status-line marker while something is off (owner Q2): null otherwise.
  const liveCaps = capsPhase?.kind === "on" ? capsPhase.caps : undefined;
  // The published apps ride the same suffix («2 apps», «app down»), before it.
  const markers = [appsStatusLabel(appRows), capsMarker(liveCaps)].filter((m) => m !== null);
  const capsShown = markers.length === 0 ? null : markers.join(" · ");
  const browserSign = browserStatusSign(liveCaps, browserStatus ?? null);
  // Rows above the input/panel while a turn runs: the thinking line + the
  // queued-message lines (each one row: `wrap="truncate-end"`) + the send-now
  // hint row under them + one blank row between the hint and the thinking line.
  // The rows shown: the daemon's list (every writer's) + my rows not acked yet (C7).
  const shown = shownRows(queued, daemonQueue);
  // The slot's ONE decision (docs/feat/harness-notices.md S3.1): the row above
  // the input says `loading history`, `Thinking…`/`Working…`, `Compacting…` or
  // `Compacted ✓`. BOTH the row budget below and `AppView` read THIS view — the
  // second rule that used to hold ("a row exists while running or loading") is
  // what left a compaction drawing transcript lines and the frame a row short.
  const slot = slotView({
    loading,
    running: st.running,
    reasoning: st.reasoning,
    reasoningStartedAt: st.reasoningStartedAt,
    turnStartedAt: st.turnStartedAt,
    compactingSince,
    compactedAt,
    showRate: st.rate?.mode !== undefined && showLive(st.rate.mode),
    now,
  });
  const runningRows =
    (slot === null ? 0 : 1) +
    (st.running || compacting ? shown.length + (shown.length > 0 ? 1 : 0) : 0) +
    (st.running && shown.length > 0 ? 1 : 0);
  /**
   * The workflow rail's lines (docs/feat/workflows-ui.md D3, mockup TUI 1): the
   * run in flight, as `workflow-view.ts` projects it — this module adds no cell.
   * `null` when it paints nothing: no run, a run that ENDED (its end is already a
   * transcript note), a panel OWNING that slot, or a terminal too short to give
   * the rail any room beside the transcript's floor.
   */
  const workflowRail = workflowRailLines(workflowRun, columns, workflowNow ?? now, {
    slotTaken:
      listView !== null ||
      paletteOpen ||
      confirmShown ||
      permission.pending !== null ||
      pairBlock !== null,
    termRows,
    runningRows,
    inputBoxRows,
  });
  /**
   * The rail's rows, INSIDE the live area's budget (`activeRows`): the transcript
   * viewport gives them up, so the input and the status bar never move when the
   * rail appears or leaves. That is the property the frames test pins — not "the
   * frame's height is constant", which a rail painted below the input would also
   * satisfy.
   */
  const workflowHeight = workflowRail === null ? 0 : railRows(workflowRail);
  // Rows the bottom area occupies: the permission dialog; or the running rows,
  // then the list panel or the input box (plus any open palette rows, which
  // only open while idle).
  //
  // The dock's view-models (pure; the components only paint them) are computed
  // HERE, before the layout, because their height feeds `activeRows` (Review H3:
  // they used to be built after it, so the frame was taller than the terminal).
  // The DROPDOWN is shown only when the focus reached it: DOWN focuses the pill,
  // Enter opens the dropdown — at rest nothing is listed at all (the owner: "no
  // permanent list anywhere"). A quit confirm owns the screen. A PERMISSION PROMPT
  // does not take the dropdown away: the prompt may be a background child's ask,
  // and its row says `⚠ needs your permission` — hiding the list there made that
  // row unreachable (Review M1).
  const dockListVisible =
    dock.focus.kind === "list" &&
    listVisible(subagents, jobRows, scheduleRows) &&
    !confirmShown &&
    pairBlock === null;
  const dockView = dockListVisible
    ? backgroundListView({
        rows: subagentsRef.current,
        jobs: jobRowsRef.current,
        schedules: scheduleRows ?? [],
        askingId: permission.pendingAgent?.id ?? null,
        focus: dock.focus,
        width: columns,
        now: dockNow,
        mainModel,
      })
    : null;
  // The drawer: a child's (its tools and messages), or a job's (its output tail).
  const drawerOpen =
    dock.focus.kind === "open" && !confirmShown && !permission.pending
      ? { id: dock.focus.id, ended: dock.focus.ended }
      : null;
  const jobOutput = drawerOpen === null ? undefined : jobOutputMap[drawerOpen.id];
  // The target's LABEL (D9): the slug the person reads and addresses, from the
  // live rows — or, for a drawer whose child already ended, from its FROZEN row.
  const targetLabel =
    drawerOpen === null || drawerJob !== null
      ? undefined
      : agentLabel(drawerOpen.id, subagentsRef.current, drawerRow ?? undefined);
  // The child that ASKS (a background one): the prompt's first token is its
  // label too (D9 — a foreground sub-agent has no id and none is needed).
  const permissionLabel =
    permission.pendingAgent?.id === undefined
      ? undefined
      : agentLabel(permission.pendingAgent.id, subagentsRef.current);
  // The asker line (docs/feat/ask-asker-line.md): words, and a lone main agent
  // says nothing. A sub-agent keeps its quoted description; a workflow names
  // itself; a main agent names itself only when another asker exists in the
  // session. Its row is inside `activeRows`.
  // The decision guard's reason line (decision-guard D10): one dialog row.
  const permissionGuardRow = guardNoteLine(permission.pendingGuardNote, columns);
  const permissionAgentRow =
    permission.pending === null
      ? null
      : permission.pendingAgent !== null
        ? permissionAgentLine(permission.pendingAgent, columns, permissionLabel)
        : askerLine(
            permission.pendingWorkflow === null
              ? { kind: "main" }
              : askOrigin({ workflow: permission.pendingWorkflow }),
            othersExist(
              subagents,
              workflowRun !== undefined && workflowRun.endedAt === undefined ? 1 : 0,
            ),
          );
  const drawer =
    drawerOpen === null
      ? null
      : drawerJob !== null
        ? jobDrawerView({
            row: drawerJob,
            output: jobOutput?.output,
            ...(jobOutput?.truncated !== undefined ? { truncated: jobOutput.truncated } : {}),
            ...(jobOutput?.exitCode !== undefined ? { exitCode: jobOutput.exitCode } : {}),
            outcome: drawerOpen.ended,
            width: columns,
            now: dockNow,
            // Review 4 (fix round 1): the drawer used to be a fixed 14 rows, so on
            // a short terminal (80×20, 80×16) the frame was TALLER than the screen
            // and Ink re-cleared it on every repaint. The budget is what the
            // layout has left once the transcript's floor, the running rows and
            // the input+status block are reserved — the same parts `activeRows`
            // sums below, so `dockRows` can never reserve more than this.
            maxRows: Math.max(1, termRows - (RESERVED_ROWS - 1) - inputBoxRows - runningRows - 3),
          })
        : drawerRow !== null
          ? drawerView({
              row: drawerRow,
              ...(targetLabel !== undefined ? { label: targetLabel } : {}),
              sent: dock.sent[drawerOpen.id] ?? [],
              outcome: drawerOpen.ended,
              width: columns,
              now: dockNow,
            })
          : null;
  /** The rows the dock takes ABOVE the input: the dropdown's, or the drawer's. */
  // A permission prompt REPLACES the whole bottom area (it is the input, as
  // today), so nothing of the dock paints under it and it reserves no rows. The
  // "who is asking" the dropdown's ⚠ row used to carry is now the PILL's job —
  // the pill paints under the prompt (`▲ sa-1 asks`), which is strictly better:
  // it is visible with the dock closed too (docs/feat/subagent-panel.md).
  const dockHeight = permission.pending ? 0 : dockRows(dockView, drawer);
  // The status bar's pill (docs/feat/subagent-panel.md, UI revision): ONE control
  // for the background work, its words and state decided by the pure view-model.
  const pill = pillView({
    agents: subagents?.length ?? 0,
    jobs: jobRows?.length ?? 0,
    schedules: scheduleRows?.length ?? 0,
    // The pill NAMES the child by its label (slug, else `agent #N`, D9).
    askingId: permissionLabel ?? null,
    finished:
      dockFinished === null
        ? null
        : { ...dockFinished, id: agentLabel(dockFinished.id, subagentsRef.current) },
    now: dockNow,
    focus:
      dock.focus.kind === "pill"
        ? "pill"
        : dock.focus.kind === "list"
          ? "dropdown"
          : dock.focus.kind === "open"
            ? "open"
            : "input",
    width: columns,
  });
  // The reply field's view while it is open (its rows feed the viewport maths).
  const replyMax = permission.pending?.reply?.maxChars ?? 0;
  const replyShown =
    permission.pending && permission.mode.mode === "reply"
      ? replyView(permission.mode, columns, replyMax)
      : undefined;
  // The danger step's rows while it is open: the same rows are counted and painted.
  const dangerShown = permission.pending
    ? dangerRows(permission.menu, permission.mode, columns)
    : undefined;
  // The dialog's subject rows: the SAME view `PermissionPrompt` paints (a
  // wrapped shell command takes several rows, the sentence one more; a
  // `workflow_approve` list is wrapped and windowed, never cut).
  const permView = permission.pending
    ? permissionView(permission.pending, null, columns, permission.approvalScroll())
    : null;
  const activeRows = confirmShown
    ? QUIT_CONFIRM_ROWS
    : permission.pending
      ? permissionPromptRows(
          dangerShown?.length ?? permission.menu.rows.length,
          permView === null
            ? 0
            : permView.detailRows.length +
                (permView.intentRow !== null ? 1 : 0) +
                (permissionGuardRow !== null ? 1 : 0),
          permission.pending !== null && permissionShowsCwd(permission.pending),
          replyShown?.rows.length,
          permissionAgentRow !== null,
          permission.pending !== null &&
            dangerShown === undefined &&
            permissionCaption(permission.pending, permission.menu, permission.leaseMinutes) !==
              null,
        ) + dockHeight
      : runningRows +
        (listView
          ? panelHeight(listView)
          : pairBlock !== null
            ? pairBlock.length
            : inputBoxRows + paletteRows.length) +
        workflowHeight +
        dockHeight;
  const viewport = Math.max(3, termRows - (RESERVED_ROWS - 1 + activeRows));
  // Terminal row (1-based) of the panel's first body row: the transcript
  // viewport, the bottom area's marginTop row, the running rows, the title rule.
  const panelBodyTop = viewport + 1 + workflowHeight + runningRows + 2;
  /**
   * Where the DOCK's first row sits on screen (1-based), or `null` when it paints
   * nothing. Derived from the same parts `activeRows` sums, in the order the
   * tree paints them: the transcript viewport, the `marginTop` spacer, the running
   * rows, then the dock (the dropdown's rule + rows, or the drawer's block) — the
   * input rule, the input and the status bar come after it.
   *
   * A panel, the palette, a quit confirm and a permission prompt each own that
   * slot instead, and none of them paints the dock. The workflow rail sits ABOVE
   * it, in the same live area (its rows are `workflowHeight`'s, inside
   * `activeRows`).
   */
  const dockTop =
    dockHeight === 0 || listView || paletteOpen || confirmShown || permission.pending || pairBlock
      ? null
      : viewport + 1 + workflowHeight + runningRows + 1;
  /**
   * The row the STATUS BAR paints on (1-based): the frame's own rows, derived
   * exactly as the tree lays them out (the transcript viewport, the spacer, the
   * running rows, the dock, the input box), plus the bar's own one.
   *
   * It is a number, not a write: `App` owns `statusRowRef` and its `onPillRange`
   * callback pairs this row with the cell range the bar reports. The App must not
   * re-derive either (AGENTS §7: one source of truth — the component paints and
   * reports, it decides nothing), which is why the arithmetic lives here, once.
   */
  const statusRowY =
    viewport +
    1 +
    workflowHeight +
    runningRows +
    dockHeight +
    (pairBlock !== null ? pairBlock.length : inputBoxRows) +
    1;

  return {
    tokensShown,
    ctxShown,
    columns,
    inputColumns,
    termRows,
    paletteCommands,
    paletteOpen,
    commandSel,
    paletteWin,
    paletteRows,
    inputContentLines,
    inputTokens,
    uploadStatus,
    voiceStrip,
    desktopWatch,
    voiceGhost,
    voiceRows,
    inputBoxRows,
    pairBlock,
    listView,
    capsShown,
    browserSign,
    shown,
    slot,
    runningRows,
    workflowRail,
    workflowHeight,
    dockListVisible,
    dockView,
    drawerOpen,
    jobOutput,
    drawer,
    targetLabel,
    permissionLabel,
    permissionAgentRow,
    permissionGuardRow,
    dockHeight,
    pill,
    replyMax,
    replyShown,
    dangerShown,
    activeRows,
    viewport,
    panelBodyTop,
    dockTop,
    statusRowY,
  };
}

/** The frame's view-model: what `App` hands `AppView` besides the raw render values. */
export type FrameLayout = ReturnType<typeof frameLayout>;

/**
 * The whole model `AppView` renders: the computed rows (`FrameLayout`), the
 * render values and the transcript window the tree paints, the callbacks it
 * fires, and nothing that is a decision (the view re-derives no geometry).
 *
 * Every field is either a value `App`'s render already held or a `FrameLayout`
 * row, which is what makes the move checkable: `AppView` destructures these back
 * to the pre-move identifiers, so no use site inside the tree changed.
 */
export type AppViewModel = FrameLayout & {
  /** The transcript's state (`stateRef.current`), read by the tree's own copy. */
  readonly st: DisplayState;
  readonly field: {
    readonly value: string;
    readonly cursor: number;
    readonly anchor: number | null;
  };
  readonly permission: PermissionController;
  /**
   * This client's daemon controls the PERSON's own desktop, so the session's
   * auto-accept also lends it (feat/desktop-auto-accept D7). The bar paints
   * `autoAcceptHint`'s string from it; nothing else reads it.
   */
  readonly desktopControl?: boolean;
  /** The mode is `guarded`, and how its guard stands (decision-guard D10). */
  readonly guarded?: GuardAvailability | undefined;
  /** The whole-computer consent while it stands (feat/desktop-whole-pc D7). */
  readonly wholePc?: WholePcHint | null;
  /** The person's config lets every ordinary app through (feat/desktop-whole-pc P4 c). */
  readonly noAppQuestions?: boolean;
  readonly dock: DockState;
  readonly drawerJob: DockJobRow | null;
  readonly linkView: LinkIndicator | null;
  readonly shownModel: string;
  readonly shownTarget: TargetBadge | null;
  readonly cwd: string;
  readonly contextWindow: number;
  readonly expandAll: boolean;
  readonly selection: Selection | null;
  /** The status bar's transient "Copied · N chars" (`copiedLabel`), or null. */
  readonly copiedNote: string | null;
  readonly quitConfirm: QuitConfirmFacts | null;
  /** The artifact open confirm (model-artifacts D8): the quit dialog's slot. */
  readonly artifactConfirm: ArtifactConfirmView | null;
  /** The hop's own status row (`null`: no hop runs — the normal bar paints). */
  readonly hopRow: string | null;
  readonly loading: { readonly done: number; readonly total: number } | null;
  readonly compacting: boolean;
  /**
   * The live tokens-per-second label at `now`, or null (docs/feat/tui-tokens-per-second.md):
   * read by the slot's `Thinking` on its OWN tick (never computed at paint, so a
   * stalled stream's label goes away instead of freezing). Absent when the key is off.
   */
  readonly rateAt?: (now: number) => string | null;
  /** The visible transcript window: where it starts, its rows, and the flags. */
  readonly win: { readonly start: number; readonly end: number };
  readonly visible: readonly string[];
  readonly scrolledUp: boolean;
  readonly hiddenAbove: number;
  /**
   * The bar's report of the cells it painted the pill in. `App` supplies it (it
   * writes `statusRowRef`); the view only forwards it — §7: the component paints
   * and reports, the App owns the click's state.
   */
  readonly onPillRange:
    | ((range: { readonly start: number; readonly end: number } | null) => void)
    | undefined;
};
