import { homedir } from "node:os";
import {
  type AttachmentRef,
  type AutoAcceptMode,
  DEFAULT_TOKEN_RATE,
  DISMISSED,
  type Notice,
  type WakeModel,
  autoAcceptNotice,
  info,
  initialWake,
  needsNewer,
  noticePlainText,
  wakeStep,
  warning,
} from "@tentacle/core";
import type {
  AppRow,
  ArtifactMeta,
  BrowserStatusResult,
  PreviewRow,
  VoiceTurn,
  WorkflowRow,
} from "@tentacle/protocol";
import { useApp, useInput, useStdout } from "ink";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppView } from "./AppView.tsx";
import { frameLayout } from "./app-layout.ts";
import {
  type ArtifactJoin,
  checkArtifacts,
  forgetArtifacts,
  newArtifactJoin,
} from "./artifact-join.ts";
import {
  type ArtifactConfirm,
  type ArtifactStep,
  NO_ARTIFACT_IN_TRANSCRIPT,
  artifactOfCall,
  artifactOpenError,
  artifactStep,
} from "./artifact-open.ts";
import { NO_ARTIFACT_OPENER, joinKnownArtifacts } from "./artifacts-panel.ts";
import { SCENE3D_PAGE } from "./scene3d-page.ts";
import {
  NO_SCENE_OPENER,
  type SceneConfirm,
  type SceneOpenStep,
  newestOpenable,
  sceneFileName,
  sceneHtml,
  sceneOpenError,
  sceneOpenStep,
  scenePayload,
} from "./scene3d-row.ts";
import { SCENE_PAGE_BACKGROUND } from "./theme.ts";
import { createRate, formatLive, liveRate, showLive } from "./token-rate.ts";

/** The one confirm slot: an artifact open, or a pod-originated scene's open. */
type OpenConfirm = ArtifactConfirm | SceneConfirm;
import {
  type AttachDraft,
  EMPTY_DRAFT,
  removeLastChip,
  removeTokens,
  uploadDone,
} from "./attach-draft.ts";
import { type AttachedImage, type FileProbe, nodeFileProbe } from "./attach-files.ts";
import {
  type DockOutcome,
  applyLateOutcome,
  clickDock,
  downToDock,
  reconcile,
} from "./background-focus.ts";
import { agentLabel } from "./background-view.ts";
import {
  BLINK_HALF_MS,
  BLINK_IDLE,
  type BlinkClock,
  advanceBlink,
  blinkPhase,
  blinkState,
  syncBlink,
} from "./blink.ts";
import { browserDoneKey } from "./browser-view.ts";
import {
  type CapOp,
  type CapsView,
  sessionCapsPhase,
  settled,
  switchFailedNotice,
} from "./capability-toggles.ts";
import { idleChord } from "./chord.ts";
import { copyToClipboard, readClipboard, readClipboardImage } from "./clipboard.ts";
import { type QuitConfirmFacts, oneLine, paletteStep } from "./commands.ts";
import { dispatchCommand } from "./commands/dispatch.ts";
import { switchModel } from "./commands/model.ts";
import { switchProfile } from "./commands/profile.ts";
import {
  deleteBack as editorDeleteBack,
  deleteForward as editorDeleteForward,
  deleteWord as editorDeleteWord,
  insert as editorInsert,
  insertTokens as editorInsertTokens,
} from "./editor.ts";
import { guardedState } from "./guard-note.ts";
import {
  type LineEditor,
  useDockClock,
  useLineEditor,
  useLinkIndicator,
  usePaintScheduler,
} from "./hooks.ts";
import type { HopNamespace, HopSpec } from "./hop-command.ts";
import { hopShownCwd, hopStatusRow } from "./hop-status.ts";
import { HOP_WAKE_TEXT } from "./hop-wake.ts";
import { startIdleWarm } from "./idle-warm.ts";
import { JOB_TAIL_SHOWN, exitOutcome, jobOutputEntry, refreshDue } from "./job-drawer.ts";
import { emptyLedger, foldExit, foldReports, projectJobItems } from "./job-items.ts";
import { type KeyHost, executeEffects } from "./keys/execute.ts";
import { PURE_LAYERS } from "./keys/layers.ts";
import { resolveLineEffects } from "./keys/line-layer.ts";
import { routeKey } from "./keys/route.ts";
import { stoppedNotice } from "./link-status.ts";
import { linkOpenError, linkOpenStep } from "./links.ts";
import { localSession } from "./local-session.ts";
import { pickPalette } from "./mascot.ts";
import { type SwitchedModel, screenContextTokens, viewModel } from "./model-switch.ts";
import type { PairState, PairWindowView } from "./pair-view.ts";
import { type OpenPanel, panelClick, panelNoSwitchNotice, panelSwitchOp } from "./panel.ts";
import { withModelState, withPickerTab } from "./panels/model.ts";
import {
  NOTHING_TO_PASTE,
  pastePlan,
  pasteTarget,
  quotePathForPaste,
  sanitizePasted,
} from "./paste.ts";
import { insertReply, orphanNotice } from "./permission-reply.ts";
import {
  type AutoAcceptFeed,
  type AutoAcceptSharedFeed,
  type DraftBack,
  autoAcceptTest,
  usePermissionBroker,
} from "./permission-ui.ts";
import type { ScheduleDockRow } from "./schedule-view.ts";
import { nextStartup } from "./startup-commands.ts";
import {
  TOKEN_FIRST,
  TOKEN_LAST,
  type TokenLabels,
  removedTokenMarkers,
  tokenChar,
} from "./token-text.ts";
import { projectToolGroups, stampRunning } from "./tool-group-items.ts";
import { useAttachments } from "./useAttachments.ts";
import { useBrowserStatus } from "./useBrowserStatus.ts";
import { useCatalogue } from "./useCatalogue.ts";
import { useDock } from "./useDock.ts";
import { useHop } from "./useHop.ts";
import { useMouse } from "./useMouse.ts";
import { usePanels } from "./usePanels.ts";
import { useQuitClear } from "./useQuitClear.ts";
import { useSessionLink } from "./useSessionLink.ts";
import { type HopTurnPort, useTurnDriver } from "./useTurnDriver.ts";
import { useVoice } from "./useVoice.ts";
import { useVoiceWiring } from "./useVoiceWiring.ts";
import { useWholePc } from "./useWholePc.ts";
import { foldPress } from "./voice-press.ts";
import { VOICE_DEFAULTS, dictationInsertion } from "./voice-session.ts";
import {
  conversationBarView,
  voiceGhost,
  voiceSettingsLine,
  voiceStripView,
} from "./voice-view.ts";
import { tryWake } from "./wake-gate.ts";
import { type CatalogueView, currentRun } from "./workflow-view.ts";

export type { AutoAcceptFeed, AutoAcceptSharedFeed };

import { meterWindow } from "./context-window-view.ts";
import {
  type ChipMemory,
  type DaemonQueue,
  type QueuedRows,
  afterUnqueue,
  forgetChips,
  handBackRows,
  pullBackTarget,
  rememberChips,
} from "./queued.ts";
import { type RenderOptions, layoutTranscript, sliceLaid, warmRowsChunk } from "./render-lines.ts";
import { runChunked } from "./run-chunked.ts";
import { anchorOffset, applyScroll, clampOffset, isScrolledUp, windowFor } from "./scroll.ts";
import { COPIED_NOTE_MS, type Selection, copiedLabel } from "./selection.ts";
import { withRestored } from "./send-now.ts";
import { SkillsSync } from "./skills-sync.ts";
import { COMPACTED_SHOWN_MS } from "./spinner-slot.ts";
import {
  type DisplayItem,
  type DisplayState,
  type SessionEvent,
  appendBackgroundExit,
  appendCommandEcho,
  appendHostNotice,
  appendNotice,
  backgroundExitNotice,
  initialState,
  pushNoticeItem,
  pushReply as pushReplyItem,
} from "./state.ts";
import type { ContextOpen } from "./status-view.ts";

import { type SessionActivity, warmFailureNotice } from "./turn-feed.ts";

// `AppProps`/`SessionController`/`HopTargetView` are used here; the rest are
// re-exported below so every existing importer (`../src/App.tsx`) keeps working —
// a `from` re-export publishes the module's export, not this import.
import type { AppProps, HopTargetView, PairRun, SessionController } from "./app-types.ts";
import {
  type DesktopWatch,
  type DesktopWatchNotice,
  desktopWatch,
  desktopWatchUntil,
} from "./desktop-view-row.ts";

export type {
  AppProps,
  DetachFeed,
  HopFeed,
  HopRun,
  HopTargetView,
  HopPlaceView,
  NoticeFeed,
  PairFeed,
  PairSink,
  SessionController,
  SessionDirectory,
  SettingsNoticeLine,
  TargetFeed,
  WebGrantsAccess,
} from "./app-types.ts";
// `RunQuit` moved with S8 to the hook that executes it; it is re-exported here
// for every importer that names `../src/App.tsx` (the test boundary).
export type { RunQuit } from "./useQuitClear.ts";

const FRAME_MS = 33; // ~30fps streaming throttle
// If a bracketed paste's closing marker never arrives, recover this long after
// the last paste chunk: flush what we captured and leave paste mode, so input
// is never frozen. Real pastes stream their chunks within one pty read window,
// far faster than this, so a legitimate paste never trips it.
const PASTE_TIMEOUT_MS = 250;

// Clipboard reads are trimmed: copied terminal output often has a trailing
// newline that would otherwise land as a stray blank line.
const flattenPasted = (text: string): string => sanitizePasted(text).trim();

/** The real file seam and the laptop's own paths (a test injects all three). */
const defaultFileProbe: FileProbe = nodeFileProbe();
/** `os.homedir()`, tolerant of a host that cannot answer (`~` then stays as typed). */
function defaultHome(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}
/** The laptop process's cwd: what a relative `/attachment` path means (P15). */
function defaultLocalCwd(): string {
  try {
    return process.cwd();
  } catch {
    return ".";
  }
}

/**
 * A send-now in progress (docs/feat/send-now-c.md). `atomic`: the request is
 * out, or its new turn waits for the old turn's end. `fallback` (an older
 * daemon, or no `sendNow`): what is left of the rows is sent once the old
 * turn ends.
 */
/** What a streamed turn is (`streamTurn`). */
interface StreamOpts {
  /** A send-now's new turn: the rows hand off on its first event. */
  readonly successor?: boolean;
  /** Another device's turn (or one running when this TUI attached). */
  readonly foreign?: boolean;
  /**
   * My own prompt: its bubble and text, withdrawn / restored if it loses the
   * slot. `images`: its refs' row texts — an image-only prompt has none of the
   * text, so it is a prompt, never a wake (docs/feat/attachments-tui.md P10).
   */
  readonly own?: {
    readonly item: DisplayItem | undefined;
    readonly text: string;
    readonly images?: readonly string[];
    /** The chips whose refs this prompt named: put back if the daemon refuses them. */
    readonly restoreChips?: readonly AttachedImage[];
  };
}

interface PendingSendNow {
  mode: "atomic" | "fallback";
  /** The new turn's controller (`atomic`): Esc in the window cancels through it. */
  readonly next: AbortController | null;
  /** The new turn's events, once acknowledged. */
  successor: AsyncIterable<SessionEvent> | null;
  /** A resync replaced the transcript since the chord (read by the fallback only). */
  resetSeen: boolean;
}

export function App({
  agent,
  createSession,
  model,
  modelLabel,
  cwd,
  version,
  contextWindow: startWindow = 128000,
  target,
  permissions,
  jobs,
  autoWakeOnJobExit = true,
  subagentsTwoWay = false,
  wakePending = false,
  wakeHanded = false,
  notices,
  link,
  mcpStatus,
  clipboard = copyToClipboard,
  paste = readClipboard,
  pasteImage = readClipboardImage,
  fileProbe = defaultFileProbe,
  home = defaultHome(),
  localCwd = defaultLocalCwd(),
  saveFile = (path, content) => Bun.write(path, content).then(() => undefined),
  artifactOpener,
  sceneOpener,
  linkOpener,
  initialItems,
  initialPrompt,
  initialCommands,
  pair,
  webGrants,
  daemonInPod = false,
  detachOnQuit = false,
  closeOnQuit,
  othersOnSession,
  sessions,
  runQuit,
  autoAccept,
  autoAcceptShared,
  guard,
  guardState,
  hop,
  detach,
  targetFeed,
  columns: fixedColumns,
  chartGlyphs = "braille",
  tokenRate = DEFAULT_TOKEN_RATE,
  jobRefreshMs,
  voice: voiceConfig = VOICE_DEFAULTS,
  voiceConfigDir,
  voiceSpawner,
  voiceHost,
  hostPlatform,
  desktopControl,
  desktopUnasked,
}: AppProps): ReactElement {
  const { exit } = useApp();
  // The TYPED `/quit` (`/exit`) of a daemon-hosted session ENDS it
  // (docs/eval/session-verbs.md D3): `useQuitClear` sets `quitExitRef` when its
  // decision is to leave, and the two exits the quit path reaches — at once, or
  // after the turn it stopped has settled (`useTurnDriver`) — go through this
  // wrapper. Every other exit (a hop's swap, a command's) is untouched, and an
  // implicit one never reaches here at all.
  const quitExitRef = useRef(false);
  // Whether that quit answered `y` to «close it for all»: what `closeOnQuit`
  // is told, so an unconfirmed close stays `ifLast` (app-types `closeOnQuit`).
  const quitForAllRef = useRef(false);
  // The daemon's answer to «how many OTHER clients are on this session?», asked
  // once by `useQuitClear` before a `/quit`: null until it lands. App's ref, like
  // the two above (§7: the hook owns no state and no ref of its own).
  const othersProbeRef = useRef<number | null>(null);
  const quitExit = useCallback(() => {
    if (quitExitRef.current) {
      closeOnQuit?.(quitForAllRef.current);
    }
    exit();
  }, [closeOnQuit, exit]);
  const { stdout } = useStdout();
  // The host platform the key routing reads, resolved ONCE: a console's byte
  // meanings are the host's, and a test supplies them as data
  // (fix/windows-tui-keys). Never read inside the pure modules.
  const platform = hostPlatform ?? process.platform;
  // The name the screen SHOWS for the model: the daemon's own, when `connect`
  // learned it at `initialize`; `model` otherwise. Never read by a decision —
  // `model === "remote"` still means "the daemon's model" (the error hint).
  const startLabel = modelLabel ?? model;
  // The last `/model` switch: shown (with its window) only on the session it moved.
  const [switched, setSwitched] = useState<SwitchedModel | null>(null);

  const [size, setSize] = useState(() => ({
    columns: fixedColumns ?? stdout?.columns ?? 80,
    rows: stdout?.rows ?? 24,
  }));
  const [scrollOffset, setScrollOffset] = useState(0);
  const [expandAll, setExpandAll] = useState(false);
  // The tool calls whose full command is shown wrapped under the header (a left
  // click on ONE call; docs/feat/tui-tool-expand.md). Keyed by the call's stable
  // daemon id, so it survives re-renders and new messages; sorted, so it is a
  // cheap layout cache key. (The click recogniser's state lives in `useMouse`.)
  const [expandedIds, setExpandedIds] = useState<readonly string[]>([]);
  // Scene pages written for a call while no browser could open them
  // (docs/feat/scene3d-tui-browser.md): callId → path, an in-memory hint only.
  const [sceneSaved, setSceneSaved] = useState<ReadonlyMap<string, string>>(() => new Map());
  // The ONE blink clock of running tool calls (docs/feat/tui-tool-blink.md).
  // `blink.ts` owns the whole rule — when the clock runs, when it restarts ON,
  // what a tick renders; the App only relays a timer into `advanceBlink` and
  // passes the resulting phase to the layout (AGENTS §7).
  const [blinkClock, setBlinkClock] = useState<BlinkClock>(BLINK_IDLE);
  const editor = useLineEditor();
  // The LIVE field value for an async handler: `field` is this render's object,
  // so a promise that lands frames later would read a stale `field.value`
  // (Review H2's placement asks whether the field is empty NOW).
  const fieldValueRef = useRef("");
  fieldValueRef.current = editor.value;
  const [commandIndex, setCommandIndex] = useState(0);
  // Messages the user queued while a turn is running (steering), shown above
  // the input until the agent injects them (a `steer` event clears them FIFO).
  // The ref is the truth (a send-now reads it synchronously); the state renders.
  const [queued, setQueued] = useState<QueuedRows>([]);
  const rowsRef = useRef<QueuedRows>([]);
  // Chips of queued steers by row id, outliving the turn end that empties the
  // rows: a cancelled turn's returned row still gets its images back.
  const chipMemoryRef = useRef<ChipMemory>(new Map());
  // Queued ids whose pull-back (↑) awaits its answer (docs/feat/queue-unqueue.md).
  const pullingRef = useRef(new Set<string>());
  const setRows = useCallback((f: (rows: QueuedRows) => QueuedRows) => {
    rowsRef.current = f(rowsRef.current);
    chipMemoryRef.current = rememberChips(chipMemoryRef.current, rowsRef.current);
    setQueued(rowsRef.current);
  }, []);
  // Send-now (`Ctrl+X Ctrl+S`): the chord's state, the one in progress, the
  // ids it ever took (a late enqueue refusal of one says nothing), and the
  // per-session latches (reset when `/clear` opens a new session): the daemon
  // answered `MethodNotFound`; the fallback notice shown.
  const chordRef = useRef(idleChord);
  const sendNowRef = useRef<PendingSendNow | null>(null);
  const ownedIdsRef = useRef(new Set<string>());
  const sendNowUnsupportedRef = useRef(false);
  const fallbackNoticedRef = useRef(false);
  // This TUI's own `/compact` is running (docs/feat/send-now-d.md): Enter
  // queues a local row (no turn to enqueue to), the chord targets it. The ref
  // is the truth; the state renders the rows. `compactionOwnedRef`: a send-now
  // of ours took it — the rows are the send-now's, not the settle hook's.
  const compactingRef = useRef(false);
  /** The session a `/settings sync` is in flight on (docs/feat/session-settings-apply.md F4). */
  const syncingRef = useRef<SessionController | null>(null);
  const [compacting, setCompactingState] = useState(false);
  /**
   * When this TUI's own `/compact` began (`null`: none runs), and when it last
   * succeeded — the spinner slot's two figures (docs/feat/harness-notices.md S3).
   * `setCompacting` keeps the first beside the latch (they are one fact), and a
   * compaction starting replaces a lingering `Compacted ✓` at once.
   */
  const [compactingSince, setCompactingSince] = useState<number | null>(null);
  const [compactedAt, setCompactedAt] = useState<number | null>(null);
  const setCompacting = useCallback((on: boolean) => {
    compactingRef.current = on;
    setCompactingState(on);
    setCompactingSince(on ? Date.now() : null);
    setCompactedAt(null);
  }, []);
  const compactionOwnedRef = useRef(false);
  // Interactive tool-approval dialog + auto-accept (Shift+Tab), all self-contained.
  // Auto-accept answers only my own turns' requests: the current session decides.
  // A detached run's TUI: auto-accept is its session's, shared (`autoAccept`, B3).
  // A reply draft that was not sent goes back to the input (wired below, once
  // `restoreInput` exists; docs/feat/permission-reply.md).
  const draftBackRef = useRef<DraftBack | null>(null);
  // A pasted text's router (prose → insert, image paths → chips): a ref, because
  // the paste handlers are defined before the one that decides.
  const routeAttachRef = useRef<(text: string) => void>(() => {});
  // The last prompt named images: `/retry` re-sends its TEXT only, and says so
  // (docs/feat/attachments-tui.md decision 8).
  const lastHadImagesRef = useRef(false);
  // The session's MCP/skill switches as the daemon last reported them
  // (docs/feat/session-capabilities.md S4): the state renders, the ref is what
  // the key executor and the change handler read live.
  const capsRef = useRef<CapsView | undefined>(undefined);
  // The session driving this view (declared before the dialog, whose
  // auto-accept test reads it); assigned on attach.
  const sessionRef = useRef<SessionController | null>(null);
  const guardRef = useRef(guard);
  guardRef.current = guard;
  const permission = usePermissionBroker(
    permissions,
    () => autoAcceptTest(sessionRef.current),
    autoAccept,
    (text, cause) => draftBackRef.current?.(text, cause),
    // decision-guard D9: this laptop's guard, the requests of the session on
    // screen, and its own worker to record each verdict (R5.1, R5.3).
    () => {
      const session = sessionRef.current;
      const guard = guardRef.current?.();
      return {
        guard,
        offer: guard !== undefined || session?.hostGuards?.() === true,
        requests: (turnId) => session?.guardRequests?.(turnId),
        record: (entry) => session?.recordGuard?.(entry),
      };
    },
  );
  // The open list panel (`/mcp`, `/skills`, `/sessions`; docs/feat/skills-panel.md)
  // or null. The panel's own state and its generation live in `usePanels` (S7);
  // the STATE stays here because the frame reads it (the palette's gate, the
  // list view) and `panelRef` is assigned in render, above every executor that
  // inserts text outside the key path.
  const [panel, setPanel] = useState<OpenPanel | null>(null);
  // The panel as of the last render, for text inserted outside the key path
  // (a paste, a timer-flushed paste or held "["): behind a panel the hidden
  // input takes none of it.
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const [selection, setSelectionState] = useState<Selection | null>(null);
  const selectionRef = useRef<Selection | null>(null);
  // Bracketed paste: the carry-over buffer while a paste spans chunks, and its
  // recovery timer (see below). The MOUSE hold moved to `useMouse` (S4).
  const pasteBufRef = useRef<string | null>(null);
  // Recovery timer: fires if a paste's closing marker never arrives (see below).
  const pasteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Shell-style prompt history, kept in refs (session-local, in-memory; the
  // input line is not React state, so no re-render is forced on recall).
  // `histIndexRef === historyRef.length` means "on the live draft" (see
  // `history.ts`); `draftRef` is the text saved when history is first entered,
  // restored once the walk returns to the draft slot.
  const historyRef = useRef<string[]>([]);
  const histIndexRef = useRef(0);
  const draftRef = useRef("");
  // The input's image chips + the upload in flight (docs/feat/attachments-tui.md
  // D6). The REF is the truth an async handler reads; the state renders and
  // feeds `inputBoxRows`. The one-decision-at-a-time chain (two pastes are
  // serialized, so `existing` is always the current chips) lives with the
  // executor, in `useAttachments.ts` — never a second one here; `attachGenRef`
  // stays, and drops a late result after an unmount.
  const [attach, setAttachState] = useState<AttachDraft>(EMPTY_DRAFT);
  const attachRef = useRef<AttachDraft>(EMPTY_DRAFT);
  const setAttach = useCallback((next: AttachDraft | ((prev: AttachDraft) => AttachDraft)) => {
    const value = typeof next === "function" ? next(attachRef.current) : next;
    attachRef.current = value;
    setAttachState(value);
  }, []);
  const attachGenRef = useRef(0);
  // Session-wide token markers. A counter, never reused: a restored raw text
  // may still carry an old marker, so a new attachment must never take it
  // (feat/tui-inline-attachment).
  const tokenCounterRef = useRef(0);
  // The live markers, for the editor: only these are tokens. A private-use
  // char the user pasted (Nerd Font / Powerline) is plain text.
  const editorValueRef = useRef("");
  editorValueRef.current = editor.value;
  const allocateToken = useCallback(() => {
    // Never hand out a marker that is already in the buffer as plain text:
    // otherwise a pasted U+E000 would silently become the first token.
    const span = TOKEN_LAST - TOKEN_FIRST + 1;
    for (let n = 0; n < span; n++) {
      const token = tokenChar(tokenCounterRef.current);
      tokenCounterRef.current += 1;
      if (!editorValueRef.current.includes(token)) {
        return token;
      }
    }
    const token = tokenChar(tokenCounterRef.current);
    tokenCounterRef.current += 1;
    return token;
  }, []);
  // The frame's token map, read by the editing handlers. `frameLayout` is the
  // one place that derives it (the structure test keeps `tokenLabels` out of
  // this file); the ref is written below, once the view-model exists.
  const liveTokensRef = useRef<TokenLabels>(new Map());
  // The editor the rest of the App uses. A token is one code unit, so every
  // edit already treats it as one; the MUTATING ops additionally report the
  // markers they removed, and the chips follow the tokens
  // (feat/tui-inline-attachment): deleting a token drops its image. Movement
  // and word ops get the live marker set, so a pasted private-use glyph is not
  // a token boundary.
  const field: LineEditor = {
    ...editor,
    insert: (text: string) => {
      const next = editorInsert(editor, text);
      editor.insert(text);
      const removed = removedTokenMarkers(editor.value, next.value, liveTokensRef.current);
      if (removed.length > 0) {
        setAttach((draft) => removeTokens(draft, removed));
      }
    },
    insertTokens: (tokens: readonly string[]) => {
      const next = editorInsertTokens(editor, tokens);
      editor.insertTokens(tokens);
      const removed = removedTokenMarkers(editor.value, next.value, liveTokensRef.current);
      if (removed.length > 0) {
        setAttach((draft) => removeTokens(draft, removed));
      }
    },
    deleteBack: () => {
      const next = editorDeleteBack(editor);
      editor.deleteBack();
      const removed = removedTokenMarkers(editor.value, next.value, liveTokensRef.current);
      if (removed.length > 0) {
        setAttach((draft) => removeTokens(draft, removed));
      }
    },
    deleteForward: () => {
      const next = editorDeleteForward(editor);
      editor.deleteForward();
      const removed = removedTokenMarkers(editor.value, next.value, liveTokensRef.current);
      if (removed.length > 0) {
        setAttach((draft) => removeTokens(draft, removed));
      }
    },
    deleteWord: (dir: -1 | 1) => {
      const next = editorDeleteWord(editor, dir, liveTokensRef.current);
      editor.deleteWord(dir, liveTokensRef.current);
      const removed = removedTokenMarkers(editor.value, next.value, liveTokensRef.current);
      if (removed.length > 0) {
        setAttach((draft) => removeTokens(draft, removed));
      }
    },
    moveWord: (dir: -1 | 1, extend = false) => editor.moveWord(dir, extend, liveTokensRef.current),
    moveVertical: (dir: -1 | 1, extend = false) =>
      editor.moveVertical(dir, extend, liveTokensRef.current),
  };
  // The text a `convert` already probed and put back with `NOT_AN_IMAGE_NOTICE`:
  // the next Enter on that same text sends it as a message instead of probing
  // the same paths again forever (review round 2, finding R2-1).
  const probedTextRef = useRef<string | null>(null);
  useEffect(() => {
    return () => {
      attachGenRef.current += 1; // a decision landing after this is ignored
      // Nothing is left half-sent on a quit either: an upload in flight is
      // aborted, exactly as Esc aborts it (the failure table's "unmount mid-
      // upload" row; review round 1, finding 3).
      uploadCtrlRef.current?.abort();
      uploadCtrlRef.current = null;
    };
  }, []);
  // Esc aborts an upload in flight (decision 7's neighbour: nothing is left half-sent).
  const uploadCtrlRef = useRef<AbortController | null>(null);

  const stateRef = useRef<DisplayState>({
    ...initialState,
    // Tokens per second (`tui.tokenRate`): `null` when off, so no fold ever runs.
    rate: createRate(tokenRate, 0),
    // A resumed session seeds its prior transcript; a fresh one opens on the
    // startup header — tentacle + version, the model and folder, the /help hint,
    // and (when the terminal can paint it) the mascot, whose palette is drawn
    // ONCE here so every re-render and resize keeps the same sprite
    // (docs/feat/tui-mascot.md D2/D3).
    items:
      initialItems && initialItems.length > 0
        ? [...initialItems]
        : [
            {
              kind: "header",
              ...(version !== undefined ? { version } : {}),
              model: startLabel,
              cwd,
              ...(home !== undefined ? { home } : {}),
              palette: pickPalette(),
            },
          ],
  });
  // The slot's live-rate getter (docs/feat/tui-tokens-per-second.md): reads the
  // state ref at CALL time, so `Thinking`'s own tick sees a stall. `null` when off.
  const rateAtRef = useRef<((now: number) => string | null) | null>(
    showLive(tokenRate)
      ? (now) => {
          const r = stateRef.current.rate;
          const v = r === null ? null : liveRate(r, now);
          return v === null ? null : formatLive(v);
        }
      : null,
  );
  // What Esc/Ctrl+C aborts: the streamed turn's controller — or, while a
  // send-now's new turn is pending, that turn's (the old one is the daemon's
  // to cancel).
  const abortRef = useRef<AbortController | null>(null);
  // The controller of the turn being streamed, or null when none is.
  const streamCtrlRef = useRef<AbortController | null>(null);
  // This TUI stopped the current turn itself (Esc / Ctrl+C), cleared at the
  // next turn start: a hand-back of my rows then needs no "another device".
  const stoppedHereRef = useRef(false);
  // The current session's `onReturned` subscription (replaced with the session).
  const returnedSubRef = useRef<(() => void) | null>(null);
  // Row ids this TUI put back in the input itself (a send-now cancelled before
  // it started): the daemon's later `returned` of one is not given twice.
  const restoredRef = useRef(new Set<string>());
  // A quit asked for mid-turn: exit as soon as the turn settles (it is saved then).
  const exitPendingRef = useRef(false);
  // `/quit`'s confirmation: who else is attached and which background
  // sub-agents the quit would lose, or null. The ref is the truth for the key
  // handler; the state renders (docs/feat/subagent-background-ui.md).
  const [quitConfirm, setQuitConfirmState] = useState<QuitConfirmFacts | null>(null);
  const quitConfirmRef = useRef<QuitConfirmFacts | null>(null);
  const setQuitConfirm = useCallback((facts: QuitConfirmFacts | null) => {
    quitConfirmRef.current = facts;
    setQuitConfirmState(facts);
  }, []);
  // The artifact open confirm (docs/feat/model-artifacts.md D8: a pod's bytes,
  // or a page with the network): the line and what `y` opens, or null. The ref
  // is the truth for the key handler; the state renders. Never remembered.
  const [artifactConfirm, setArtifactConfirmState] = useState<OpenConfirm | null>(null);
  const artifactConfirmRef = useRef<OpenConfirm | null>(null);
  const setArtifactConfirm = useCallback((next: OpenConfirm | null) => {
    artifactConfirmRef.current = next;
    setArtifactConfirmState(next);
  }, []);
  // What this TUI has learned of the followed session's artifacts, by `present`
  // call. It must outlive a transcript rebuild (S6a review finding 2: a resync
  // or a `/sessions` swap rebuilds rows from `ChatMessage`s, which carry no
  // card), so it is a ref, not a prop of the one frame that fetched it.
  const artifactJoinRef = useRef<ArtifactJoin>(newArtifactJoin());
  // The controller of the FOREIGN turn being streamed (another device's), or
  // null: `/exit` leaves it running (docs/feat/tui-foreign-turns.md C4).
  const foreignRef = useRef<AbortController | null>(null);
  // Session activities that wait for one of my runs to settle (C2), in order.
  const heldRef = useRef<SessionActivity[]>([]);
  // The current session's `watch` / `onQueued` / `onSubagents` subscriptions
  // (replaced with it).
  const activitySubRef = useRef<(() => void) | null>(null);
  const queueSubRef = useRef<(() => void) | null>(null);
  const agentsSubRef = useRef<(() => void) | null>(null);
  /** The current session's `onJobs` subscription (replaced with it). */
  const jobsSubRef = useRef<(() => void) | null>(null);
  /** This session's armed wake feed (cron-tool S5), replaced with the session. */
  const schedulesSubRef = useRef<(() => void) | null>(null);
  /** This session's published-apps feed (session apps D10), and its last report. */
  const appsSubRef = useRef<(() => void) | null>(null);
  const [appRows, setAppRows] = useState<readonly AppRow[] | undefined>(undefined);
  // The paired phone watching a window here (docs/feat/desktop-live-view-phone.md).
  // Nothing while the link is down: the daemon's word is then out of date.
  const desktopSubRef = useRef<(() => void) | null>(null);
  const [watching, setWatching] = useState<DesktopWatch | null>(null);
  const [linkIsUp, setLinkIsUp] = useState(true);
  // The same feed carries the whole-computer consent (docs/feat/desktop-whole-pc.md D7).
  const [consent, setConsent] = useState<DesktopWatchNotice | null>(null);
  // `undefined`: no session has said it yet, so what tentacle started with stands.
  const [unasked, setUnasked] = useState<boolean | undefined>(undefined);
  const desktopNoticeRef = useRef<DesktopWatchNotice | undefined>(undefined);
  const followDesktop = useCallback((notice: DesktopWatchNotice | undefined) => {
    desktopNoticeRef.current = notice;
    setWatching(desktopWatch(notice, Date.now()));
    setConsent(notice?.state.wholePc === undefined ? null : notice);
    setUnasked(notice === undefined ? undefined : notice.state.unasked === true);
  }, []);
  const appsRef = useRef<readonly AppRow[] | undefined>(undefined);
  /** The session's container previews feed (`/previews`), and its last report. */
  const previewsSubRef = useRef<(() => void) | null>(null);
  const previewsRef = useRef<readonly PreviewRow[] | undefined>(undefined);
  /** This session's workflow-run feed (workflows-ui D3), replaced with the session. */
  const workflowsSubRef = useRef<(() => void) | null>(null);
  /** The current session's `onSubagentNotify` subscription (replaced with it). */
  const notifySubRef = useRef<(() => void) | null>(null);
  /** The current session's `onSubagentMessage` subscription (replaced with it). */
  const dockMsgSubRef = useRef<(() => void) | null>(null);
  /** The current session's `onCapabilities` subscription (replaced with it). */
  const capsSubRef = useRef<(() => void) | null>(null);
  // The session's MCP/skill switches as the daemon last reported them
  // (docs/feat/session-capabilities.md S4): the state renders, the ref is what
  // the key executor and the change handler read live. The ref itself lives
  // above the dialog (its browser row reads it).
  const [caps, setCapsState] = useState<CapsView | undefined>(undefined);
  /** This TUI's own switch sets awaiting their answer: their echo is not news. */
  const capsPendingRef = useRef<readonly CapOp[]>([]);
  // My `/compact`s whose history has not arrived yet: that compaction's notice
  // is mine ("Context compacted"), not "on another device" (C6).
  const ownCompactionsRef = useRef(0);
  // `/clear` (docs/feat/clear-keeps-jobs.md): one of this TUI's is in flight;
  // how many of its histories have not arrived yet (theirs is not "on another
  // device"); and a clear waiting for the own turn it stopped to end.
  const clearingRef = useRef(false);
  const ownClearsRef = useRef(0);
  const clearAfterTurnRef = useRef(false);
  const runClearRef = useRef<(() => void) | null>(null);
  // A `/move` (docs/feat/session-hop.md D3): its state and its three drivers
  // (`startHop`/`requestHop`/`hopIfQueued`) live in `useHop.ts` (S11), called
  // below. Two things stay here, because App declares them ABOVE that hook: the
  // forward ref an approved proposal starts through (assigned by the hook), and
  // the live place (`targetFeed`), so the badge and `daemonInPod` follow a move.
  const startHopRef = useRef<
    | ((
        spec: HopSpec,
        opts?: { gateAnswered?: true; autoAccepted?: true; namespace?: HopNamespace },
      ) => void)
    | null
  >(null);
  // OD6: the same late binding for a proposal that ended with nothing to build
  // (`useHop` assigns it; the port above reads it).
  const wakeAfterHopRef = useRef<((outcome: "declined" | "failed") => void) | null>(null);
  /**
   * The host's view of this TUI's own turns (docs/feat/session-hop.md D9, slice
   * H5): it folds each event (`hop.turn`), asks the owner at the turn's end
   * (`hop.turnEnd`), and hands back the line the next prompt must carry
   * (`hop.takeLine`). Nothing is decided here — the fold, the prompt's text and
   * the `once`-only rule all live in the cli's pure modules.
   *
   * A ref, not state: the driver reads it, the frame never renders it.
   */
  const hopTurnPort: HopTurnPort = {
    event: (event, own) => hop?.turn?.(event, own),
    end: async (own) => (await hop?.turnEnd?.(own)) ?? { kind: "none" },
    // OD6: the line is rendered from the TUI's LIVE auto-accept mode, so a moved
    // line never states a stale `on|off`.
    takeLine: (ctx) => hop?.takeLine?.(ctx) ?? null,
    // The prompt that consumed it never ran (its send failed): hand it back, so
    // the next real prompt carries it (OD6's failure mode).
    restoreLine: () => hop?.restoreLine?.(),
    // An approved proposal is an approved `/move`: the ONE place the view moves
    // starts it (D3), through the ref so no dependency cycle is created. OD6: the
    // origin is a MODEL's proposal, which is what lets the session wake afterwards.
    approved: (spec, opts) => {
      hopOriginRef.current = "proposal";
      startHopRef.current?.(spec, opts);
    },
    // OD6: a fact about the OLD session must not ride the new one's first prompt.
    clearPending: () => hop?.clearPending?.(),
    // OD6: one user word restarts the consecutive-wake count.
    onUserPrompt: () => noteUserPrompt(),
    // OD6: a proposal that ended without a spec to build (refused, or unaskable)
    // wakes the model to read the line — when the rule allows it (the App's own
    // `hopWake` firing below is the ONE send path).
    wake: (outcome) => wakeAfterHopRef.current?.(outcome),
  };
  const [targetView, setTargetView] = useState<HopTargetView | null>(() =>
    targetFeed ? targetFeed.current() : null,
  );
  // The badge and `daemonInPod` follow the place the session is at (D2's feed):
  // a hop changes them, and nothing else about the frame.
  useEffect(() => targetFeed?.onTarget((view) => setTargetView(view)), [targetFeed]);
  /** What the badge paints now (`null`: local, no badge, as today). */
  const shownTarget = targetFeed ? (targetView?.badge ?? null) : (target ?? null);
  /** A fact of the place the session is at now: a spilled file lives in the pod. */
  const shownInPod = targetFeed ? (targetView?.daemonInPod ?? false) : daemonInPod;
  /** The footer's and a tool ask's cwd: the hop target's own when it reports one (D4). */
  const shownCwd = hopShownCwd(targetFeed ? targetView : null, cwd);
  // A long history is being warmed before it is committed (C8): activities wait.
  const warmingRef = useRef(false);
  const [loading, setLoading] = useState<{ done: number; total: number } | null>(null);
  // The daemon's queue (every writer's waiting rows), as last reported (C7).
  const [daemonQueue, setDaemonQueueState] = useState<DaemonQueue | undefined>(undefined);
  // The same list for the callbacks that must not re-create themselves on every
  // frame (a `/move`'s turn-boundary read, D4): a ref, updated where it is set —
  // here, the ONE setter `useSessionLink` (S9b) calls for every report and reset.
  const daemonQueueRef = useRef<DaemonQueue | undefined>(undefined);
  const setDaemonQueue = useCallback((next: DaemonQueue | undefined) => {
    daemonQueueRef.current = next;
    setDaemonQueueState(next);
  }, []);
  // ── the dock (S5 — docs/feat/app-decomposition.md) ─────────────────────────
  // The background rows, the dock's focus/drafts/`sent`, the per-job output
  // cache and the four dock actions live in `useDock`. Its EFFECTS stay here, in
  // today's order (Fable H1 / owner Q7 (a)): the hook declares none, and returns
  // the refs and derived triggers they read. The destructuring keeps every
  // pre-S5 identifier (Fable M1), so no use site below changes.
  //
  // `pushNotice` is declared BELOW this hook (it needs `flushNow`, and this
  // block's refs are needed by an effect declared above it): it travels as a ref,
  // the same late binding `routeAttachRef`/`runRef`/`warmErrorRef` already use.
  const pushNoticeRef = useRef<(notice: Notice) => void>(() => {});
  const dockLayer = useDock({
    sessionRef,
    field,
    fieldValueRef,
    pushNoticeRef,
    jobRefreshMs,
  });
  const { subagents, subagentsRef, setAgents, dockLastRowsRef } = dockLayer;
  // How a child is painted where only its id arrives (a notice, the permission
  // prompt's child): its slug, else `agent #N` (docs/feat/subagent-slug-model.md
  // D9 + owner amendment 4). Stable, so the link's subscriptions keep theirs.
  const labelOf = useCallback((id: string) => agentLabel(id, subagentsRef.current), [subagentsRef]);
  const { jobRows, jobRowsRef, setJobs, dockLastJobRowsRef } = dockLayer;
  const { scheduleRows, schedulesRef, setSchedules, ownScheduleDeletesRef, deleteSchedule } =
    dockLayer;
  const { workflowRows, workflowsRef, setWorkflows } = dockLayer;
  // The project's workflows (docs/feat/workflows-ui.md D8 / slice 2b): the last
  // catalogue answer, the ref a non-render caller reads, and the token `/workflow`
  // and an answered approval bump to ask for a fresh read.
  const [workflowCatalogue, setCatalogue] = useState<CatalogueView>(undefined);
  const workflowCatalogueRef = useRef<CatalogueView>(undefined);
  workflowCatalogueRef.current = workflowCatalogue;
  const [workflowCatalogueToken, setCatalogueToken] = useState(0);
  /** The `/workflow` panel's catalogue writer, set where `usePanels` declares it. */
  const setCataloguePanelRef = useRef<(cat: CatalogueView) => void>(() => {});
  /** The input's text writer, for a command that hands back a prepared line (D8). */
  const fieldSetRef = useRef<(text: string) => void>(() => {});
  const { dockOutcomeRef, dockFinishedRef, dockStoppedRef } = dockLayer;
  const { jobOutputRef, setJobOutputGen, jobReadAtRef } = dockLayer;
  const { dock, dockRef, setDock, dockIds, dockVisible } = dockLayer;
  const { drawerRow, drawerJob } = dockLayer;
  const { dockSeenRef, dockIdKey, jobTargetId, jobEndedWhileOpen, refreshMs } = dockLayer;
  const { killChild, killJob, toggleAgents, submitToTarget } = dockLayer;
  const layoutOptsRef = useRef<RenderOptions>({
    expandAll: false,
    width: 80,
    spillInPod: shownInPod,
    chartGlyphs,
    sceneSaved,
  });
  const lastUserRef = useRef<string | null>(null);
  const prevRowsRef = useRef(0);
  // Generation token for the background resize re-layout warm: a newer resize
  // (or unmount) bumps it so the in-flight warm aborts instead of committing.
  const warmGenRef = useRef(0);
  // Cancels the idle warm of the other Ctrl+O view (idle-warm.ts).
  const idleWarmCancelRef = useRef<() => void>(() => {});
  // Where the two background warms (a resize re-layout, the idle warm) surface a
  // throwing chunk. Neither awaits `done`, so without this the throw would be an
  // unhandled rejection (docs/feat/tui-run-chunked.md, Review R1). Set where
  // `pushNotice` is defined, below — the effects only call it later.
  const warmErrorRef = useRef<(error: unknown) => void>(() => {});
  // Autonomous wake on a background-job exit: a job that finishes while a turn
  // is running sets this, so the wake fires once the current turn settles (the
  // running turn won't see the exit — the agent flushes exits at turn START).
  // The decision is `@tentacle/core`'s, shared with a detached run's relay.
  const wakeRef = useRef<WakeModel>(wakePending || wakeHanded ? { pending: true } : initialWake);
  // The relay's wake, handed over: this TUI is its only owner, so if it loses
  // the slot to the adopted turn (not seen here yet) it is owed once more.
  const handedWakeRef = useRef(wakeHanded);
  // Latest `run`, so the jobs subscription and the post-turn check can start a
  // continuation turn without re-subscribing or a circular callback dependency.
  const runRef = useRef<
    | ((
        text: string,
        opts?: {
          continuation?: boolean;
          fallback?: boolean;
          skill?: string;
          attachments?: readonly AttachmentRef[];
          images?: readonly AttachedImage[];
          steer?: boolean;
          /** OD6: a hop's own wake — the pending hop line, and the dim continuing row. */
          hopWake?: boolean;
          /** The turn came from the voice conversation mode. */
          voice?: VoiceTurn;
        },
      ) => void)
    | null
  >(null);
  // Build a session from the factory, or from the local agent by default.
  const makeSession = useCallback((): SessionController => {
    if (createSession) {
      return createSession();
    }
    if (!agent) {
      throw new Error("App requires either `agent` or `createSession`");
    }
    return localSession(agent);
  }, [createSession, agent]);
  if (sessionRef.current === null) {
    sessionRef.current = makeSession();
  }
  // What the wire said about each background job: what names its rows.
  const jobLedgerRef = useRef(emptyLedger(sessionRef.current));
  // When each call was first seen running: the group row's `· N done` clock (tool-group D4).
  const stepSinceRef = useRef<ReadonlyMap<string, number>>(new Map());
  const { label: shownModel, contextWindow } = viewModel(
    { label: startLabel, contextWindow: startWindow },
    switched,
    sessionRef.current,
  );
  // The current session's skills and when to ask again (`skills-sync.ts`); a
  // changed `/name` list re-renders the popup.
  const [, setSkillsVersion] = useState(0);
  const skillsSyncRef = useRef<SkillsSync | null>(null);
  if (skillsSyncRef.current === null) {
    skillsSyncRef.current = new SkillsSync(() => setSkillsVersion((n) => n + 1));
  }
  const skillsSync = skillsSyncRef.current;
  // The view's window, read when `/context` asks (a ref: no command re-binds on it).
  const contextWindowRef = useRef(contextWindow);
  contextWindowRef.current = contextWindow;
  const [contextOpen, setContextOpen] = useState<ContextOpen | null>(null);
  // The ctx count on screen, read when a command asks (`/model`'s window warning).
  const contextOpenRef = useRef(contextOpen);
  contextOpenRef.current = contextOpen;
  const contextTokens = useCallback(
    () => screenContextTokens(stateRef.current, contextOpenRef.current),
    [],
  );
  const skills = useCallback(() => skillsSync.slash(), [skillsSync]);
  // The latest `handleCommand`: an unknown `/word` resolves again through it.
  const handleCommandRef = useRef<((raw: string, again?: boolean) => void) | null>(null);
  // Typing the `/` that opens the popup asks for a fresh list (not every key).
  const prevInputRef = useRef("");
  useEffect(() => {
    skillsSync.input(prevInputRef.current, field.value);
    prevInputRef.current = field.value;
  }, [field.value, skillsSync]);

  // --- throttled rendering -------------------------------------------------
  const { scheduleFlush, flushNow, noteInput } = usePaintScheduler(FRAME_MS);

  /**
   * A history that just landed, with the cards this TUI already knows attached
   * (S6a review finding 2). Every path that rebuilds rows from `ChatMessage`s —
   * a resync's `history_reset`, a `history` replace, a `/sessions` swap — runs
   * it, so a resumed session's cards survive the rebuild instead of going plain
   * (and `Ctrl+X Ctrl+O` finding nothing). The decision and the request are
   * `artifact-join.ts`'s; this is the App's half: which session, which ref, and
   * a repaint once an answer arrives.
   */
  const joinCards = useCallback(
    (state: DisplayState): DisplayState => {
      const session = sessionRef.current;
      const items = checkArtifacts(artifactJoinRef.current, state.items, session, () => {
        if (sessionRef.current !== session) {
          return;
        }
        // The answer has just been folded into the join's map: attach it to the
        // rows on screen NOW (they are the ones the request was made for).
        const learned = joinKnownArtifacts(stateRef.current.items, artifactJoinRef.current.byCall);
        if (learned !== stateRef.current.items) {
          stateRef.current = { ...stateRef.current, items: [...learned] };
        }
        flushNow();
      });
      return items === state.items ? state : { ...state, items: [...items] };
    },
    [flushNow],
  );

  /**
   * A session SWAP: the artifacts learned for the old session must not attach
   * cards in the new one (a `callId` can repeat), so the store is emptied —
   * `joinCards` then asks the new session's own list (S6a review finding 2).
   */
  const forgetJoinedArtifacts = useCallback(() => {
    forgetArtifacts(artifactJoinRef.current);
  }, []);
  const linkView = useLinkIndicator(link);

  // `wakeIfPending`, through a ref: the exit handler below is declared first.
  const wakeIfPendingRef = useRef<(() => void) | null>(null);
  // The mount effect that watches the session has run (set by it, below).
  const watchedRef = useRef(false);

  // --- live background-job exits -------------------------------------------
  /**
   * The ONE wake step a live notice arms (a background exit's, a child's
   * message to the agent): if a turn is running, defer to its post-turn check
   * (it flushes the notes at its next start); if idle, start a continuation
   * turn now. Multiple notices coalesce — the agent drains them all at the next
   * turn's start (docs/feat/agent-message-two-way.md Design 7).
   */
  const armWake = useCallback((): void => {
    wakeRef.current = wakeStep(wakeRef.current, { type: "exit" });
    // Before the session is watched (a subscriber's backlog — exits that arrived
    // before the TUI mounted — is delivered inside THIS effect, ahead of the
    // watch effect): never start the turn here. The history the watch replays
    // next would wipe its rows (docs/fix/attach-unflushed-exits.md, round 3).
    // The deferred check runs after every mount effect, re-reading the gate.
    if (!watchedRef.current) {
      wakeIfPendingRef.current?.();
      return;
    }
    // The GATE and the step are `tryWake`'s (S13): `idle` is the negation of the
    // live `running` ref, `blocked` is the `/clear` latch — derived in ONE place,
    // so this path and `wakeIfPending` cannot disagree about either (review H2).
    const attempt = tryWake(wakeRef.current, {
      enabled: autoWakeOnJobExit,
      running: stateRef.current.running,
      clearing: clearingRef.current,
    });
    wakeRef.current = attempt.model;
    if (attempt.wake) {
      runRef.current?.("", { continuation: true });
    }
  }, [autoWakeOnJobExit]);

  // Surface a finished background job the instant it exits, even while idle.
  // The agent also emits a `background_exit` event at the next turn; the shared
  // jobId dedupes (appendBackgroundExit) so the notice shows exactly once.
  useEffect(() => {
    if (!jobs) {
      return;
    }
    return jobs.onExit((job) => {
      // The outcome's RULE is `exitOutcome`'s (S13): a child's own stop reason, or
      // the shell job's record. `endedAt` is stamped ONCE here — this handler runs
      // once per exit, and the drawer's duration is the job's total run time, so a
      // frozen drawer must not keep measuring to `now` (fix round 2).
      const outcome: DockOutcome = exitOutcome(job, dockStoppedRef.current.has(job.id), Date.now());
      dockOutcomeRef.current[job.id] = outcome;
      // An open drawer may already have frozen on the `stopped` fallback (its row
      // left before this record arrived — review 3): the record is the truth, so
      // correct it now, whatever macrotask the transport used.
      setDock((prev) => applyLateOutcome(prev, job.id, outcome));
      // The pill celebrates it for ~5 s (status-view.ts owns the window), then
      // shows the new counts; the LAST one to end leaves no pill at all.
      dockFinishedRef.current = { id: job.id, at: Date.now() };
      const exit = foldExit(jobLedgerRef.current, sessionRef.current, job);
      jobLedgerRef.current = exit.state;
      stateRef.current = appendBackgroundExit(
        stateRef.current,
        backgroundExitNotice(job.id, exit.naming, job.status, job.exitCode, job.agent),
      );
      setScrollOffset(0);
      flushNow();
      // Autonomous wake: react to the exit without a user prompt.
      armWake();
    });
    // The dock's refs are STABLE objects (`useDock`'s `useRef`s), so naming them
    // here satisfies the rule without re-subscribing on a render (Fable H2: deps
    // name the fields, never the port).
  }, [jobs, flushNow, armWake, setDock, dockFinishedRef, dockOutcomeRef, dockStoppedRef]);

  // --- host notices ----------------------------------------------------------
  // ONE effect for everything that appends a notice from outside a turn: the
  // host feed, and (below) the session's auto-accept when another DEVICE flips
  // it (docs/feat/session-auto-accept.md D5). App keeps exactly its pinned
  // effect count (the structural tests), so a second notice source joins this
  // one rather than adding an effect.
  const autoAcceptSeenRef = useRef<AutoAcceptMode | null>(null);
  useEffect(() => {
    const announceAutoAccept = (on: AutoAcceptMode): void => {
      const was = autoAcceptSeenRef.current;
      autoAcceptSeenRef.current = on;
      if (was === null || was === on) {
        // `null` at a mount: the state a TUI starts in is never "news".
        return;
      }
      if (!(autoAcceptShared?.remote() ?? false)) {
        // THIS TUI's own flip (or its echo): no notice — the status bar says it.
        return;
      }
      // The setter's label is daemon-supplied text: sanitized, never rendered raw.
      const by = autoAcceptShared?.lastBy();
      const notice = autoAcceptNotice(on, by === undefined ? undefined : oneLine(by));
      if (notice === undefined) {
        // Switching OFF is not news (D12, amended 2026-12-15): the asks return.
        return;
      }
      stateRef.current = pushNoticeItem(stateRef.current, notice);
      setScrollOffset(0);
      flushNow();
    };
    let offAutoAccept: (() => void) | undefined;
    if (autoAcceptShared) {
      // The value it starts in is never news; only a LATER flip is.
      announceAutoAccept(autoAcceptShared.current());
      offAutoAccept = autoAcceptShared.onChange(announceAutoAccept);
    }
    const offNotices = notices?.onNotice((notice) => {
      // `host`: an attach's notice outlives the history that follows it (A6).
      stateRef.current = appendHostNotice(stateRef.current, notice);
      setScrollOffset(0);
      flushNow();
    });
    return () => {
      offAutoAccept?.();
      offNotices?.();
    };
  }, [notices, autoAcceptShared, flushNow]);

  // --- a link stop's full reason (the StatusBar row truncates it) -------------
  useEffect(() => {
    if (!link) {
      return;
    }
    // A client stops once; the last text guards a re-subscribe all the same.
    let last: string | null = null;
    return link.onLinkStatus((status) => {
      setLinkIsUp(status.state === "up");
      const notice = stoppedNotice(status);
      if (notice === null || noticePlainText(notice) === last) {
        return;
      }
      last = noticePlainText(notice);
      stateRef.current = pushNoticeItem(stateRef.current, notice);
      setScrollOffset(0);
      flushNow();
    });
  }, [link, flushNow]);

  // --- terminal resize -----------------------------------------------------
  useEffect(() => {
    if (!stdout || typeof stdout.on !== "function") {
      return;
    }
    const onResize = (): void => {
      const next = { columns: stdout.columns ?? 80, rows: stdout.rows ?? 24 };
      // Height-only change: wrapping is unaffected, so resize the viewport now.
      if (next.columns === size.columns) {
        setSize(next);
        return;
      }
      // Width change: re-wrapping the whole transcript is O(transcript) and would
      // freeze the frame. Warm the row cache at the new width off the render
      // thread in time-budgeted chunks, then commit — the committing render is
      // then all cache hits. A newer resize bumps the token and supersedes this
      // warm, coalescing a drag storm onto the latest width.
      warmGenRef.current += 1;
      idleWarmCancelRef.current();
      const gen = warmGenRef.current;
      const items = stateRef.current.items;
      // Including `expandedIds`: the warm must fill the slot the committing
      // render will ask for, a clicked call's expanded command too.
      const opts = {
        expandAll,
        width: next.columns,
        spillInPod: shownInPod,
        expandedIds,
        chartGlyphs,
        sceneSaved,
      };
      runChunked(items.length, (from, budgetMs) => warmRowsChunk(items, opts, from, budgetMs), {
        isStale: () => warmGenRef.current !== gen,
        onDone: () => setSize(next),
        onError: (error) => warmErrorRef.current(error),
      });
    };
    stdout.on("resize", onResize);
    return () => {
      stdout.off?.("resize", onResize);
      warmGenRef.current += 1; // cancel any in-flight warm on unmount/resubscribe
    };
  }, [stdout, size.columns, expandAll, shownInPod, expandedIds, chartGlyphs, sceneSaved]);

  // Reset the palette selection whenever the typed text changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on field.value
  useEffect(() => setCommandIndex(0), [field.value]);

  // --- the frame's view-model (S10 — docs/feat/app-decomposition.md) --------
  // Every row derived below used to be inline here, from `activeRows` down to the
  // status bar's position; they are `app-layout.ts`'s `frameLayout` now (AGENTS §7:
  // computation and branching in a pure module, the component only paints the
  // result). The ONE hook the rows need stays HERE — `useDockClock` owns an
  // effect, and App's effect list keeps its order (Fable H1) — at its old place.
  const dockNow = useDockClock(dock.focus.kind !== "input" || dockVisible());
  /** The transcript's state this frame paints (`stateRef` is the truth; this reads it). */
  const st = stateRef.current;
  // Voice dictation (docs/feat/voice-dictation.md §5): the hook owns the helper
  // child and drives the pure reducer; the App only gives it the two things it
  // can do to the screen — insert text at the cursor, and say one thing. It is
  // declared HERE, above `frameLayout`, because the strip's rows are part of the
  // layout's row budget (`app-layout.ts` counts them once); `pushNotice` is
  // declared below, so it travels as the ref every other late caller already
  // uses (`pushNoticeRef`, set at its definition).
  const voice = useVoice({
    config: voiceConfig,
    // The transcript is INSERTED at the cursor, so what goes to `field.insert` is
    // the appended part only (Review round 1, HIGH 1: passing the WHOLE joined
    // field duplicated everything already typed).
    insert: (text: string) => field.insert(dictationInsertion(field.value, text)),
    notice: (n: Notice) => pushNoticeRef.current(n),
    // The conversation mode's send path: a spoken turn is a typed one with the
    // `voice` profile (or a steer of the running turn). Through `runRef`, which
    // the turn driver (declared below) fills.
    conversation: {
      // A send steers too when a turn runs: the mode learns of a turn at its first
      // event, and the second half of a sentence can come before it (a second
      // prompt would be refused). With no turn it is a plain prompt.
      send: (text, voice) => runRef.current?.(text, { voice, steer: true }),
      steer: (text, voice) => runRef.current?.(text, { voice, steer: true }),
    },
    // The world the availability check reads. Passed explicitly so a test pins it
    // instead of inheriting the host's (Review MEDIUM 6: T7 failed over SSH).
    platform: voiceHost?.platform ?? process.platform,
    env: voiceHost?.env ?? process.env,
    ...(voiceConfigDir === undefined ? {} : { configDir: voiceConfigDir }),
    ...(voiceSpawner === undefined ? {} : { spawner: voiceSpawner }),
  });
  // The phase the key layer reads (`voice()`), as a ref so a key mid-dictation
  // sees the LIVE phase, not this render's.
  // The conversation mode's feed effects live in the hook, so App's own effect
  // list (count and order, pinned by the app-decomposition slices) cannot move.
  const { pressStateRef, chunkPressesRef } = useVoiceWiring({
    voice,
    link,
    askTool: permission.pending?.tool,
    askTitle: permission.pending?.title,
    key: voiceConfig.key,
  });
  const voicePhaseRef = useRef(voice.model.phase);
  voicePhaseRef.current = voice.model.phase;
  // Conversation mode speaking the reply: Esc stops the speech only.
  const voiceSpeakingRef = useRef(false);
  voiceSpeakingRef.current = voice.conversation.model.state === "speaking";

  /**
   * The project's workflow catalogue (docs/feat/workflows-ui.md D8 / slice 2b):
   * ONE read, at the moments that can change it — no watcher, no polling. Since
   * docs/fix/workflows-ux.md S1 the answer has ONE paint site, the `/workflow`
   * panel's "Workflows" section: the at-rest line above the input is gone (it
   * read like a lingering finished run).
   */
  const endedRunId = workflowRows?.find((run) => run.endedAt !== undefined)?.runId ?? null;
  /**
   * ONE answer, two paint sites: the at-rest line's state (a render) and, if it is
   * open, the `/workflow` panel's section. The panel's writer is declared BELOW
   * (with `usePanels`), so it travels through the ref every other late caller in
   * this file already uses — a late binding, not a second source of truth.
   */
  const followCatalogue = useCallback((cat: CatalogueView) => {
    setCatalogue(cat);
    setCataloguePanelRef.current(cat);
  }, []);
  const { refreshCatalogueRef } = useCatalogue({
    sessionRef,
    sessionId: sessionRef.current?.sessionId ?? null,
    running: st.running,
    endedRunId,
    commandToken: workflowCatalogueToken,
    approvalPending: permission.pending?.kind === "workflow_approve",
    catalogueRef: workflowCatalogueRef,
    setCatalogue: followCatalogue,
  });
  /** The command port's re-read trigger: a STABLE callback over the live binding. */
  const askCatalogue = useCallback(() => refreshCatalogueRef.current(), [refreshCatalogueRef]);

  /** Forward ref: `usePanels` (below) owns the panel write the browser read makes. */
  const setBrowserPanelRef = useRef<(status: BrowserStatusResult | null) => void>(() => {});
  const followBrowser = useCallback((status: BrowserStatusResult | null) => {
    setBrowserPanelRef.current(status);
  }, []);
  // The user's Chrome (browser-inspect B6a): `/browser` and the status bar's sign.
  const { status: browserStatus, statusRef: browserStatusRef } = useBrowserStatus({
    sessionRef,
    caps,
    doneKey: caps?.browser === undefined ? 0 : browserDoneKey(st.items),
    panelOpen: panel?.kind === "browser",
    onStatus: followBrowser,
  });

  const wholePc = useWholePc(linkIsUp ? consent : null);

  // --- /pair's state (docs/feat/remote-access-pair.md S1) ------------------
  // Declared ABOVE `frameLayout`, which budgets the window's rows and paints
  // them. The state machine and every word are `pair-view.ts`'s.
  const [pairState, setPairStateShown] = useState<PairState | null>(null);
  const pairStateRef = useRef<PairState | null>(null);
  const setPairState = useCallback((next: PairState | null) => {
    pairStateRef.current = next;
    setPairStateShown(next);
  }, []);
  // Live reads for `/pair`'s own guards: a stable `handleCommand` must not be
  // rebuilt when a hop starts or the feed's identity changes (a ref read, the
  // App's pattern for anything the key path consults mid-tick).
  const pairAvailableRef = useRef(false);
  const hopBusyRef = useRef(false);
  const view = frameLayout({
    state: st,
    permission,
    dock,
    dockNow,
    subagents,
    mainModel: shownModel,
    subagentsRef,
    jobRows,
    jobRowsRef,
    scheduleRows,
    workflowRun: currentRun(workflowRows),
    sessionOpened: sessionRef.current?.opened?.() ?? true,
    drawerRow,
    drawerJob,
    jobOutput: jobOutputRef.current,
    dockFinished: dockFinishedRef.current,
    quitConfirm,
    artifactConfirm,
    pair: pairState,
    panel,
    sessionId: sessionRef.current?.sessionId ?? null,
    capsPhase: sessionCapsPhase(sessionRef.current, caps),
    browserStatus,
    appRows,
    field,
    attach,
    skills: skills(),
    commandIndex,
    sizeColumns: size.columns,
    sizeRows: size.rows,
    contextOpen,
    queued,
    daemonQueue,
    loading,
    compacting,
    compactingSince,
    compactedAt,
    // The frame needs a clock for the slot's 3 s window; it is read ONCE per
    // render (a `setCompactedAt(null)` from the timer is what re-renders).
    now: Date.now(),
    // The strip's contents, computed by the pure view-model; `null` = no rows.
    voiceStrip:
      conversationBarView(voice.conversation, { columns: size.columns }) ??
      voiceStripView(voice.model, { columns: size.columns }),
    desktopWatch: linkIsUp ? watching : null,
    // The live partial, previewed after the cursor (never in the buffer).
    voiceGhost: voiceGhost(voice.model),
  });
  // The one derived token map the editing handlers read (the frame's own
  // `tokenLabels(attach)`): a ref, so the handlers stay stable and the
  // structure test's "no frame maths in App" rule holds.
  liveTokensRef.current = view.inputTokens;
  const frame = { ...view, st };
  // The rows App itself still reads (the key path's snapshot, the mouse layer's
  // snapshot, the effect deps, and the model it hands `AppView`).
  const { columns, paletteCommands, paletteOpen, commandSel } = view;
  const { listView, shown, viewport, panelBodyTop, dockTop, dockView, replyMax } = view;
  const replyMaxRef = useRef(0);
  replyMaxRef.current = replyMax;
  const { readMode: readReplyMode, setMode: setReplyMode } = permission;
  /** Text from outside the key path (a paste, Ctrl+V) into the open reply field; false if none is open. */
  const insertIntoReply = useCallback(
    (text: string): boolean => {
      const mode = readReplyMode();
      if (mode.mode !== "reply") {
        return false;
      }
      setReplyMode(insertReply(mode, text, replyMaxRef.current));
      return true;
    },
    [readReplyMode, setReplyMode],
  );
  // Where the STATUS BAR's row is on screen, and the pill's cells on it, as the
  // last render reported them (docs/feat/subagent-panel.md: "a click on the
  // pill's cells opens the dropdown"). `StatusBar` computes the row's layout and
  // reports the range; the App must not re-derive either (AGENTS §7: one source
  // of truth — the component paints and reports, it decides nothing). The ROW is
  // `frame.statusRowY` (the same arithmetic, in the view-model's one place).
  const statusRowRef = useRef<{
    readonly y: number;
    readonly pill: { readonly start: number; readonly end: number } | null;
  } | null>(null);
  // Positional layout only (O(items) cache lookups, no full array): take the
  // row `total` for scroll maths and materialise just the visible window. The
  // whole transcript is assembled on demand (sliceLaid 0..total) only where a
  // full buffer is genuinely needed — a text selection on mouse-release.
  // What is DRAWN: job reads named by intent and folded (job-rows-s2 D2). A
  // render-time projection — `st.items` stays one item per call.
  jobLedgerRef.current = foldReports(
    jobLedgerRef.current,
    sessionRef.current,
    jobRowsRef.current,
    subagentsRef.current,
  );
  const jobItems = projectJobItems(st.items, jobLedgerRef.current.ledger);
  // Consecutive calls collapse into one group row (docs/feat/tool-group.md). The
  // blink gate keeps the UNGROUPED list: it counts the calls themselves.
  const groupNow = Date.now();
  stepSinceRef.current = stampRunning(stepSinceRef.current, jobItems, groupNow);
  const shownItems = projectToolGroups(jobItems, {
    running: st.running,
    // The call a pending ask is about is drawn alone, never folded into the run
    // (docs/feat/tool-group.md D3, docs/feat/tui-group-step-preview.md). Display
    // only: it picks a row, never feeds a permission decision.
    askedCallId: permission.pendingCallId ?? undefined,
    expandedIds,
    expandAll,
    now: groupNow,
    stepSince: stepSinceRef.current,
  });
  const blink = blinkState(jobItems, st.running);
  const layout = layoutTranscript(shownItems, {
    expandAll,
    width: columns,
    spillInPod: shownInPod,
    blinkPhase: blinkPhase(blinkClock, blink),
    expandedIds,
    chartGlyphs,
    sceneSaved,
  });
  // ARM the ONE blink clock: `blink.running` is the whole gate (the turn runs AND
  // a call is unanswered), so an idle transcript has no timer at all and a dead
  // call left in the transcript by a failed turn cannot blink forever. A new call
  // re-arms it, which restarts the shared phase ON (owner decisions 1 and 2).
  const blinkRuns = blink.running;
  const blinkCalls = blink.calls;
  useEffect(() => {
    if (!blinkRuns) {
      return;
    }
    const id = setInterval(() => setBlinkClock((c) => advanceBlink(c, blinkCalls)), BLINK_HALF_MS);
    return () => clearInterval(id);
  }, [blinkRuns, blinkCalls]);
  // Nothing running → the clock goes back to idle, so the next call starts ON
  // and a finished row is never left on an OFF half. `syncBlink` returns the
  // SAME object when nothing changes, so this cannot loop.
  useEffect(() => {
    setBlinkClock((c) => syncBlink(c, { calls: blinkCalls, running: blinkRuns }));
  }, [blinkRuns, blinkCalls]);
  // The layout options a history warm uses (read off the render thread).
  layoutOptsRef.current = {
    expandAll,
    width: columns,
    spillInPod: shownInPod,
    expandedIds,
    chartGlyphs,
    sceneSaved,
  };
  // Once the transcript is quiet, fill the cache for the OTHER Ctrl+O view in
  // small chunks (idle-warm.ts) so the first toggle is a hit. Any change to the
  // deps (new items, a turn starting, a resize commit, Ctrl+O) cleans up and
  // reschedules; a resize in flight cancels it (onResize).
  // The OTHER Ctrl+O view's projection (groups differ per view); idle, so no clock is read.
  const idleItems = useMemo(
    () =>
      projectToolGroups(jobItems, {
        running: false,
        askedCallId: permission.pendingCallId ?? undefined,
        expandedIds,
        expandAll: !expandAll,
        now: 0,
        stepSince: new Map(),
      }),
    [jobItems, expandedIds, expandAll, permission.pendingCallId],
  );
  const idleRunning = st.running || permission.pending !== null;
  const idleBusy = loading !== null || warmingRef.current;
  useEffect(() => {
    idleWarmCancelRef.current = startIdleWarm(
      {
        items: idleItems,
        opts: {
          expandAll,
          width: columns,
          spillInPod: shownInPod,
          expandedIds,
          chartGlyphs,
          sceneSaved,
        },
        running: idleRunning,
        busy: idleBusy,
      },
      { onError: (error) => warmErrorRef.current(error) },
    );
    return idleWarmCancelRef.current;
  }, [
    idleItems,
    idleRunning,
    idleBusy,
    expandAll,
    columns,
    shownInPod,
    expandedIds,
    chartGlyphs,
    sceneSaved,
  ]);
  const total = layout.total;
  const win = windowFor(total, viewport, scrollOffset);
  const visible = sliceLaid(layout.laid, win.start, win.end);
  const scrolledUp = isScrolledUp(scrollOffset, total, viewport);
  const hiddenAbove = win.start;

  // Keep the read position anchored when new rows arrive while scrolled up —
  // or while a text selection is in progress, so the content the user is
  // selecting (e.g. during a running turn) does not scroll out from under them.
  useEffect(() => {
    const prev = prevRowsRef.current;
    if (prev !== total) {
      // The RULE is `anchorOffset`'s (S13). The guard reads THIS render's offset
      // and the updater's arithmetic reads the commit value, as before: the two
      // disagree inside one batched tick, and that window is the point (H3).
      const updater = anchorOffset({
        prevTotal: prev,
        total,
        rendered: scrollOffset,
        selecting: selectionRef.current !== null,
        viewport,
      });
      if (updater !== null) {
        setScrollOffset(updater);
      }
      prevRowsRef.current = total;
    }
  }, [total, viewport, scrollOffset]);

  const pushNotice = useCallback(
    (notice: Notice) => {
      stateRef.current = pushNoticeItem(stateRef.current, notice);
      setScrollOffset(0);
      flushNow();
    },
    [flushNow],
  );
  pushNoticeRef.current = pushNotice;
  /**
   * An empty paste (Windows Terminal's image-only clipboard) or an empty
   * Ctrl+V read: take the image through the SAME attachment route as a typed
   * path, or say there is nothing usable. The reader owns its temp file.
   */
  const pasteClipboardImage = useCallback((): void => {
    void pasteImage().then(
      (path) => {
        if (path === null) {
          pushNotice(info(NOTHING_TO_PASTE));
          return;
        }
        // The temp dir may contain spaces (a Windows profile name); routeAttach
        // tokenizes like a shell, so hand it one quoted candidate.
        routeAttachRef.current(quotePathForPaste(path));
      },
      () => pushNotice(warning("Couldn't paste", "no clipboard here")),
    );
  }, [pasteImage, pushNotice]);
  // A copy's confirmation lives in the status bar for a moment. It is NOT a
  // transcript notice: `pushNotice` resets scrollOffset (the viewport jump).
  const [copiedNote, setCopiedNote] = useState<string | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashCopied = useCallback((label: string) => {
    setCopiedNote(label);
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedNote(null);
    }, COPIED_NOTE_MS);
  }, []);
  const onCopied = useCallback((chars: number) => flashCopied(copiedLabel(chars)), [flashCopied]);
  // No unmount effect (the structural tests pin App's effect count): the 2 s timer
  // only sets state, a no-op after unmount.

  /** A command's multi-line ANSWER: the one path to the model's look. */
  const pushReply = useCallback(
    (text: string) => {
      stateRef.current = pushReplyItem(stateRef.current, text);
      setScrollOffset(0);
      flushNow();
    },
    [flushNow],
  );

  /**
   * The `› /cmd` echo (docs/feat/remote-access-ra5.md OD2/OD3): a prompt-like row
   * at the transcript's end, for every command, BEFORE its outcome. Display only
   * (a `command` item), so it is never persisted, retried or saved.
   */
  const echoCommand = useCallback(
    (raw: string) => {
      stateRef.current = appendCommandEcho(stateRef.current, raw);
      setScrollOffset(0);
      flushNow();
    },
    [flushNow],
  );

  /**
   * The compaction's grey rule at the transcript's end (docs/feat/harness-notices.md
   * S3): a `NoticeItem` with `separator: true`, so it takes no glyph and no place
   * in a harness block. `markCompacted` starts the 3 s `Compacted ✓`.
   */
  const pushSeparator = useCallback(
    (text: string) => {
      stateRef.current = appendNotice(stateRef.current, text, { separator: true });
      setScrollOffset(0);
      flushNow();
    },
    [flushNow],
  );
  /**
   * `Compacted ✓`'s one timer. A REF, not an effect: App's effect list is frozen
   * at 22 in their order (H1, `app-structural-order`/`app-tidy-structure`), and
   * this needs no render-time subscription — it clears the figure 3 s after it
   * was set (owner: ~3 s). Any newer compaction (or a turn, `clearCompacted`)
   * disarms it first, so a stale fire can never blank a fresh figure.
   */
  const compactedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Send one switch (Space in a panel, or `/browser <word>`). Its echo is this
   * TUI's own, so no notice; a refusal is said. Nothing flips locally.
   */
  const sendSwitch = useCallback(
    (op: CapOp, failure?: (error: unknown) => Notice): void => {
      const session = sessionRef.current;
      if (!session?.setCapability) {
        return;
      }
      capsPendingRef.current = [...capsPendingRef.current, op];
      const done = (): void => {
        capsPendingRef.current = settled(capsPendingRef.current, op);
      };
      const say = failure ?? ((cause: unknown) => switchFailedNotice(op, cause));
      session.setCapability(op.kind, op.name, op.enabled).then(done, (error: unknown) => {
        done();
        pushNotice(say(error));
      });
    },
    [pushNotice],
  );
  const clearCompacted = useCallback(() => {
    if (compactedTimerRef.current !== null) {
      clearTimeout(compactedTimerRef.current);
      compactedTimerRef.current = null;
    }
    setCompactedAt(null);
  }, []);
  const markCompacted = useCallback(() => {
    clearCompacted();
    setCompactedAt(Date.now());
    compactedTimerRef.current = setTimeout(() => {
      compactedTimerRef.current = null;
      setCompactedAt(null);
    }, COMPACTED_SHOWN_MS);
  }, [clearCompacted]);

  /**
   * The daemon reported the session's switches (a snapshot, an echo, another
   * device's change, or none: an older daemon). The rows follow it, silently:
   * another device's MCP/skill/tool toggle is not news (D12).
   */
  const onCapsChange = useCallback((next: CapsView | undefined) => {
    capsRef.current = next;
    setCapsState(next);
  }, []);

  // Rows changed: the dock keeps its selection BY ID, follows it when the row
  // leaves, and returns to the input when the list empties — `reconcile`'s
  // decision, pure (P5 (a): a finished item leaves at once), with the dock's own
  // memory and trigger now in `useDock` (S5).
  useEffect(() => {
    const ids = dockIdKey === "" ? [] : dockIdKey.split(" ");
    const previous = dockSeenRef.current;
    dockSeenRef.current = ids;
    // The outcome comes from the exit the transcript already got (`jobs.onExit`);
    // a departure nobody named still freezes the drawer, honestly.
    const ended = previous
      .filter((id) => !ids.includes(id))
      .map((id) => ({ id, outcome: dockOutcomeRef.current[id] ?? { kind: "stopped" as const } }));
    // Freeze on the rows as they were BEFORE this report dropped the departed
    // ones (`setAgents`/`setJobs` keep them, in the two `dockLast*RowsRef`s).
    setDock((prev) =>
      reconcile(prev, ids, ended, [
        ...dockLastRowsRef.current,
        ...dockLastJobRowsRef.current.map((row) => ({ kind: "job" as const, row })),
      ]),
    );
  }, [dockIdKey, setDock, dockLastJobRowsRef, dockLastRowsRef, dockOutcomeRef, dockSeenRef]);

  // A job's drawer READS its output: at once on open, then at most once a second
  // (`refreshMs`, `JOB_REFRESH_MS` unless a test shortens it), and only while
  // that job's drawer is open — never for a child, the dropdown, or a job nobody
  // opened (docs/feat/shell-jobs-panel.md). The interval is created ONCE per open
  // job target, keyed by its WIRE id, so a re-render (or a fresh read) cannot
  // re-arm it: the deps name only the target id and the cadence — never the
  // output state (AGENTS §9, M4). The target, the cadence and the refs are
  // `useDock`'s (S5); the effect stays HERE in App's order (Fable H1).
  useEffect(() => {
    if (jobTargetId === null) {
      jobReadAtRef.current = null;
      return;
    }
    const session = sessionRef.current;
    // Bound to the session (`connect` hands the TUI a CLASS instance, whose
    // `jobOutput` reads `this`): a method taken off the object would throw.
    const read = session?.jobOutput === undefined ? undefined : session.jobOutput.bind(session);
    if (read === undefined) {
      // An older daemon: one notice, the drawer stays open and its frame intact.
      pushNotice(info(needsNewer("a job's output")));
      return;
    }
    let cancelled = false;
    let last = jobReadAtRef.current;
    if (last?.id !== jobTargetId) {
      last = null;
    }
    const issue = (): void => {
      jobReadAtRef.current = { id: jobTargetId, at: Date.now() };
      void read(jobTargetId, { lines: JOB_TAIL_SHOWN, maxChars: 8192 }).then(
        (result) => {
          // ONE rule for a read's cache entry (S13): the polling read and the
          // final on-exit read below are the same record, built once.
          const entry = jobOutputEntry(result);
          if (cancelled || entry === null) {
            return;
          }
          jobOutputRef.current = { ...jobOutputRef.current, [jobTargetId]: entry };
          setJobOutputGen((n) => n + 1);
        },
        () => {
          // A read that failed changes nothing: the next tick tells.
        },
      );
    };
    // The first read is immediate (`refreshDue` with no prior read: due at once).
    if (refreshDue("job", last?.at ?? null, Date.now(), refreshMs)) {
      issue();
    }
    const timer = setInterval(() => {
      const at = jobReadAtRef.current;
      const lastAt = at?.id === jobTargetId ? at.at : null;
      if (refreshDue("job", lastAt, Date.now(), refreshMs)) {
        issue();
      }
    }, refreshMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobTargetId, refreshMs, pushNotice, jobOutputRef, jobReadAtRef, setJobOutputGen]);

  /**
   * One LAST read when the open job's exit is seen: the registry keeps an exited
   * job, so the drawer's final lines land even though the timer is gone (the
   * focus is still `open`, the target unchanged — the effect above does not
   * re-run for an outcome, so this is the only thing that reads it).
   */
  useEffect(() => {
    if (jobTargetId === null || jobEndedWhileOpen === null) {
      return;
    }
    const session = sessionRef.current;
    const read = session?.jobOutput === undefined ? undefined : session.jobOutput.bind(session);
    if (read === undefined) {
      return;
    }
    let cancelled = false;
    void read(jobTargetId, { lines: JOB_TAIL_SHOWN, maxChars: 8192 }).then(
      (result) => {
        const entry = jobOutputEntry(result);
        if (cancelled || entry === null) {
          return;
        }
        jobOutputRef.current = { ...jobOutputRef.current, [jobTargetId]: entry };
        setJobOutputGen((n) => n + 1);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [jobTargetId, jobEndedWhileOpen, jobOutputRef, setJobOutputGen]);

  warmErrorRef.current = (error: unknown) => pushNotice(warmFailureNotice(error));

  /** Put texts a send-now did not deliver back in the input field (after any draft), and say why. */
  fieldSetRef.current = (text) => field.set(text);
  const restoreInput = useCallback(
    (text: string, why: Notice) => {
      if (text !== "") {
        field.update((draft) => withRestored(draft, text));
      }
      pushNotice(why);
    },
    [field.update, pushNotice],
  );
  draftBackRef.current = (text, cause) => restoreInput(text, orphanNotice(cause));

  // --- images in the input (docs/feat/attachments-tui.md D8) ----------------
  // The decisions are `attach-candidates.ts`/`attach-files.ts`/`attach-draft.ts`'s
  // and their executor is `useAttachments` (S6). The DRAFT STATE stays here: the
  // render reads it (the attach row, the input box's row count) and `submit` /
  // Backspace edit it — the same shape S4 gave `selection`. The refs other layers
  // read (`probedTextRef`, `uploadCtrlRef`, `attachGenRef`) stay here too, so
  // effect 1 below keeps its index and every use-site keeps its identifier.
  const {
    attachMode,
    documentMode,
    restoreChips,
    restoreDocuments,
    routeAttach,
    attachCommand,
    convertToChips,
    sendWithImages,
  } = useAttachments({
    field,
    attachRef,
    setAttach,
    attachGenRef,
    probedTextRef,
    uploadCtrlRef,
    sessionRef,
    runRef,
    pushNotice,
    restoreInput,
    fileProbe,
    home,
    localCwd,
    allocateToken,
  });
  routeAttachRef.current = routeAttach;

  /**
   * Watch `session` for my rows coming back (docs/feat/queued-broadcast.md):
   * they leave the list and go to the input field with the notice. Nothing is
   * sent: the user decides (Enter, or delete).
   */
  const watchReturned = useCallback(
    (session: SessionController | null) => {
      returnedSubRef.current?.();
      returnedSubRef.current =
        session?.onReturned?.((back) => {
          const step = handBackRows(
            rowsRef.current,
            back,
            stoppedHereRef.current,
            restoredRef.current,
            chipMemoryRef.current,
          );
          const gone = new Set(back.map((r) => r.id));
          chipMemoryRef.current = new Map(
            [...chipMemoryRef.current].filter(([id]) => !gone.has(id)),
          );
          setRows(() => step.rows);
          if (step.notice !== null) {
            restoreInput(step.text, step.notice);
            restoreChips(step.chips.images);
            restoreDocuments(step.chips.documents);
          }
        }) ?? null;
    },
    [restoreInput, restoreChips, restoreDocuments, setRows],
  );
  useEffect(() => {
    watchReturned(sessionRef.current);
    return () => {
      returnedSubRef.current?.();
      returnedSubRef.current = null;
    };
  }, [watchReturned]);

  /**
   * A background job that exited mid-turn could not be seen by the turn that
   * was running (the agent flushes exits at turn start). Now idle, fire a
   * continuation so the agent reacts to it.
   */
  const wakeIfPending = useCallback(() => {
    if (!wakeRef.current.pending) {
      return;
    }
    setTimeout(() => {
      // A turn running by now keeps it pending: that turn's end asks again. The
      // same `tryWake` as the live path (S13) — one gate, one step.
      const attempt = tryWake(wakeRef.current, {
        enabled: autoWakeOnJobExit,
        running: stateRef.current.running,
        clearing: clearingRef.current,
      });
      wakeRef.current = attempt.model;
      if (attempt.wake) {
        runRef.current?.("", { continuation: true });
      }
    }, 0);
  }, [autoWakeOnJobExit]);
  wakeIfPendingRef.current = wakeIfPending;

  const onActivityRef = useRef<((activity: SessionActivity) => void) | null>(null);
  // A `/sessions` switch is in flight (its detach, then the target's open):
  // `switchingRefusal` / `sessionsChoose` refuse what would act on the old
  // session until it settles (Review R1). Cleared on every outcome.
  const switchingRef = useRef(false);

  // ── the panels (S7 — docs/feat/app-decomposition.md) ──────────────────────
  // The panel's state, its generation, and the open/close/delete executors live
  // in `usePanels`; the panel's OWN projections and key answers live per kind in
  // `panels/<kind>.ts`, reached through `panels/registry.ts` — a new panel is a
  // file plus one registry line, zero lines here. The STATE (`panel`) and
  // `panelRef` stay above, because the frame reads them and the ref is assigned
  // in render. The destructuring keeps every pre-S7 identifier (Fable M1), so no
  // use site below changes. The hook declares NO effect (Fable H1).
  const {
    panelGenRef,
    panelApply,
    setSessionsState,
    setSchedulesState,
    setSchedulesData,
    setBrowserData,
    setWorkflowsData,
    setCatalogueData,
    fetchWorkflowStep,
    rerunWorkflowStep,
    claimArtifactsPreview,
    setArtifactsPreview,
    deleteSchedule: deleteScheduleInPanel,
    setAppsData,
    unpublishApp,
    republishApp,
    stopAppSync,
    setAppsConfirm,
    setPreviewsData,
    copyPreviewLink,
    stopPreview,
    touchPanel,
    closePanel,
    openPanel,
    sessionsDelete,
  } = usePanels({
    panelRef,
    setPanel,
    clipboard,
    sessions,
    switchingRef,
    columns,
    pushNotice,
    sessionRef,
    ownScheduleDeletesRef,
  });

  setCataloguePanelRef.current = (cat: CatalogueView) => setCatalogueData(cat, Date.now());
  setBrowserPanelRef.current = setBrowserData;

  /** The daemon's `apps` report, for every surface at once (the status line, `/apps`). */
  const followApps = useCallback(
    (rows: readonly AppRow[] | undefined) => {
      appsRef.current = rows;
      setAppRows(rows);
      setAppsData(rows);
    },
    [setAppsData],
  );

  /** The daemon's `previews` report: the next `/previews`, and an open one. */
  const followPreviews = useCallback(
    (rows: readonly PreviewRow[] | undefined) => {
      previewsRef.current = rows;
      setPreviewsData(rows);
    },
    [setPreviewsData],
  );

  /**
   * The daemon's `schedules` report, for EVERY surface at once (cron-tool fix
   * round 1, finding 2): the dock's rows (its own `setSchedules`) and, if it is
   * open, the `/schedule` panel — which otherwise stayed the snapshot it opened
   * on, offering a delete for an id the daemon no longer has. This is the ONE
   * feed the follow installs, so a wake created or deleted while the panel is
   * open shows up there too.
   */
  const followSchedules = useCallback(
    (rows: readonly ScheduleDockRow[] | undefined) => {
      setSchedules(rows);
      setSchedulesData(rows, Date.now());
    },
    [setSchedules, setSchedulesData],
  );

  /**
   * The daemon's `workflows` report, for every surface at once (workflows-ui D3):
   * the rail's rows (the dock's `setWorkflows`) and, if it is open, the
   * `/workflow` panel — which otherwise stayed the snapshot it opened on, its
   * cursor on a step that is no longer where it was, and its fetched detail on
   * an attempt the daemon has replaced. ONE feed, so both follow it.
   */
  const followWorkflows = useCallback(
    (rows: readonly WorkflowRow[] | undefined) => {
      setWorkflows(rows);
      setWorkflowsData(rows, Date.now());
    },
    [setWorkflows, setWorkflowsData],
  );

  // `run "<prompt>"`: the first message, sent once at mount, like a typed one: a
  // failed send leaves it in the conversation with the error under it (it is
  // not put back in the input).
  const sentFirstRef = useRef(false);
  useEffect(() => {
    if (initialPrompt === undefined || sentFirstRef.current) {
      return;
    }
    sentFirstRef.current = true;
    void runRef.current?.(initialPrompt);
  }, [initialPrompt]);

  // A wake handed over by the relay: now if idle, else at the adopted turn's end.
  useEffect(() => {
    wakeIfPending();
  }, [wakeIfPending]);

  /**
   * Ask the daemon for the session's context (never awaited by render). An
   * answer for a session the view has since left is dropped; a failure leaves
   * the figure as it was (`ctx –/max` until something measures).
   */
  const askContext = useCallback((session: SessionController | null): void => {
    void session?.context?.().then(
      (open) => {
        if (sessionRef.current === session) {
          // A server window smaller than configured is not announced (D7): the
          // meter and `/context` carry the figures.
          setContextOpen(open);
        }
      },
      () => {},
    );
  }, []);

  // ── the turn driver (S9a — docs/feat/app-decomposition.md) ────────────────
  // The turn itself — `run`, the ONE `streamTurn` loop, its settle, the
  // send-now, Enter's `submit`, the history commit and `/compact` — lives in
  // `useTurnDriver.ts`. The hook owns only its own latches: every ref below is
  // ALSO read or written by a driver that stays here (the activity handler and
  // `swapSession`, the clear's arm, the key snapshot, the frame), so they are
  // PASSED IN and each use site keeps its identifier and its source (Fable
  // M1/H3). It declares no effect, so the 24 below keep their indices (H1) —
  // the original 20 plus session-hop's `targetFeed` and idle `hopIfQueued` plus
  // remote-access-pair's unmount `cancel` and startup queue — and
  // it is called before `onActivity`/`watchSession` because they START what it
  // streams (`streamTurn`) — `onActivityRef` is how the driver reaches back.
  const { run, commitHistory, streamTurn, sendNow, submit, startCompaction, drainHeld } =
    useTurnDriver({
      sessionRef,
      stateRef,
      rowsRef,
      chipMemoryRef,
      setRows,
      setLoading,
      warmingRef,
      layoutOptsRef,
      abortRef,
      streamCtrlRef,
      foreignRef,
      sendNowRef,
      sendNowUnsupportedRef,
      fallbackNoticedRef,
      wakeRef,
      handedWakeRef,
      stoppedHereRef,
      restoredRef,
      heldRef,
      onActivityRef,
      exitPendingRef,
      clearingRef,
      clearAfterTurnRef,
      runClearRef,
      compactingRef,
      ownCompactionsRef,
      setCompacting,
      pushSeparator,
      markCompacted,
      clearCompacted,
      field,
      historyRef,
      histIndexRef,
      draftRef,
      lastUserRef,
      lastHadImagesRef,
      switchingRef,
      attachRef,
      probedTextRef,
      home,
      flushNow,
      setScrollOffset,
      scheduleFlush,
      pushNotice,
      restoreInput,
      handleCommandRef,
      permission,
      attachMode,
      convertToChips,
      sendWithImages,
      submitToTarget,
      restoreChips,
      documentMode,
      restoreDocuments,
      model,
      skillsSync,
      joinCards,
      askContext,
      wakeIfPending,
      exit: quitExit,
      runRef,
      // The hop's view of this TUI's turns (D9/H5): absent where no `hop` prop is,
      // i.e. exactly the origins where the model is not offered the tool (D8).
      ...(hop ? { hopTurn: hopTurnPort } : {}),
      // The voice conversation mode's turn tap (a no-op while the mode is off).
      voiceTap: voice.feed,
    });
  // The forward reference the jobs subscription, the initial prompt and the
  // wake read (they are declared and run outside the driver).
  runRef.current = run;

  // ── the session link (S9b — docs/feat/app-decomposition.md) ────────────────
  // How this TUI follows a session — the activity feed it streams, the
  // subscriptions a follow installs, the ONE way the view moves to another
  // session, a `/sessions` switch — lives in `useSessionLink.ts`. The hook owns
  // no state and no effect: every ref below is shared with a driver this slice
  // does not own (the turn driver's, the clear's, the key snapshot's, the
  // frame's), so they are PASSED IN and each use site keeps its identifier and
  // its source (Fable M1/H3). It declares no effect, so the 24 below keep their
  // indices (H1: the original 20 plus session-hop's two and pair's two); it is called AFTER
  // `useTurnDriver` because `onActivity` starts what that driver streams
  // (`streamTurn`), and BEFORE the mount effect below,
  // which calls `watchSession`. `armWake`/`wakeIfPending`/`askContext`/
  // `watchReturned` stay here: each is read by an effect (or a port) declared
  // before this point, so moving one would move an effect's index (drift 1).
  const { onActivity, watchSession, swapSession, switchTo } = useSessionLink({
    sessionRef,
    stateRef,
    rowsRef,
    chipMemoryRef,
    setRows,
    setScrollOffset,
    setExpandAll,
    setExpandedIds,
    activitySubRef,
    queueSubRef,
    agentsSubRef,
    jobsSubRef,
    schedulesSubRef,
    appsSubRef,
    setApps: followApps,
    desktopSubRef,
    setDesktopWatch: followDesktop,
    previewsSubRef,
    setPreviews: followPreviews,
    workflowsSubRef,
    notifySubRef,
    dockMsgSubRef,
    // A notice names its child the way the list does (slug, else `agent #N`) —
    // read from the LIVE rows (`subagentsRef`, the dock's own), never sent back.
    // `useCallback` with a stable ref, so the link's subscriptions are not reset
    // on every render.
    agentLabel: labelOf,
    capsSubRef,
    onCapsChange,
    heldRef,
    abortRef,
    streamCtrlRef,
    sendNowRef,
    warmingRef,
    stoppedHereRef,
    clearingRef,
    ownCompactionsRef,
    ownClearsRef,
    clearAfterTurnRef,
    sendNowUnsupportedRef,
    fallbackNoticedRef,
    wakeRef,
    handedWakeRef,
    switchingRef,
    onActivityRef,
    watchReturned,
    flushNow,
    forgetArtifacts: forgetJoinedArtifacts,
    joinCards,
    pushNotice,
    pushSeparator,
    restoreInput,
    restoreChips,
    restoreDocuments,
    setCompacting,
    skillsSync,
    setContextOpen,
    setDaemonQueue,
    askContext,
    streamTurn,
    commitHistory,
    drainHeld,
    setAgents,
    setJobs,
    setSchedules: followSchedules,
    setWorkflows: followWorkflows,
    setDock,
    jobOutputRef,
    touchPanel,
    setQuitConfirm,
    runQuit,
    sessions,
    makeSession,
    wakeIfPending,
    armWake,
    subagentsTwoWay,
    exit,
  });
  onActivityRef.current = onActivity;

  useEffect(() => {
    watchSession(sessionRef.current);
    watchedRef.current = true;
    // The session's artifacts, ONCE per watched session (docs/feat/model-artifacts.md
    // D8): a resumed transcript holds no card metadata (it is not in a
    // `ChatMessage`), so the daemon's list supplies it and the rows join on
    // `callId`. Asked ONLY when a `present` row is still waiting for its card,
    // so a fresh or card-less session says nothing on the wire. A failure (an
    // older daemon: `ArtifactsUnsupportedError`) leaves the transcript exactly
    // as it was — no notice, nothing invented.
    // `checkArtifacts` is the SAME join every later history replace runs
    // (S6a review finding 2), and it remembers what it learns in
    // `artifactJoinRef`: a rebuild from `ChatMessage`s can attach the cards again.
    const watched = sessionRef.current;
    const joined = checkArtifacts(artifactJoinRef.current, stateRef.current.items, watched, () => {
      if (sessionRef.current !== watched) {
        return;
      }
      const learned = joinKnownArtifacts(stateRef.current.items, artifactJoinRef.current.byCall);
      if (learned !== stateRef.current.items) {
        stateRef.current = { ...stateRef.current, items: [...learned] };
      }
      flushNow();
    });
    if (joined !== stateRef.current.items) {
      stateRef.current = { ...stateRef.current, items: [...joined] };
    }
    return () => {
      activitySubRef.current?.();
      activitySubRef.current = null;
      queueSubRef.current?.();
      queueSubRef.current = null;
      agentsSubRef.current?.();
      agentsSubRef.current = null;
      jobsSubRef.current?.();
      jobsSubRef.current = null;
      workflowsSubRef.current?.();
      workflowsSubRef.current = null;
      schedulesSubRef.current?.();
      schedulesSubRef.current = null;
      appsSubRef.current?.();
      appsSubRef.current = null;
      desktopSubRef.current?.();
      desktopSubRef.current = null;
      previewsSubRef.current?.();
      previewsSubRef.current = null;
      notifySubRef.current?.();
      notifySubRef.current = null;
      capsSubRef.current?.();
      capsSubRef.current = null;
    };
  }, [watchSession, flushNow]);

  // --- quit and clear (S8) --------------------------------------------------
  // The three executors live in `useQuitClear.ts`. The hook owns no state and no
  // effect: every ref below is shared with a driver this slice does not own (the
  // turn's settle, the `watch` activity effect, `swapSession`, the key
  // snapshot), so they are PASSED IN — each use site keeps its identifier and its
  // source (Fable M1/H3). `runClearRef` is assigned right below, because the
  // turn's settle calls the clear this hook returns.
  const { requestQuit, runClear, requestClear } = useQuitClear({
    sessionRef,
    stateRef,
    abortRef,
    foreignRef,
    exitPendingRef,
    clearingRef,
    ownClearsRef,
    clearAfterTurnRef,
    stoppedHereRef,
    compactingRef,
    runClearRef,
    subagentsRef,
    jobRowsRef,
    schedulesRef,
    appsRef,
    setQuitConfirm,
    runQuit,
    detachOnQuit,
    closeOnQuit,
    othersOnSession,
    othersProbeRef,
    pushNotice,
    wakeIfPending,
    quitExitRef,
    quitForAllRef,
    exit: quitExit,
    // OD6: a `/clear` drops the pending hop fact with the conversation it belonged
    // to (`hop?.clearPending`, a ref read at call time — no dep cycle).
    clearHopPending: () => hopTurnPort.clearPending?.(),
  });
  runClearRef.current = runClear;

  // ── the hop (S11 — docs/feat/app-decomposition.md) ────────────────────────
  // `/move`'s three drivers — `startHop` (the ONE place the view moves), the
  // typed `/move` (`requestHop`) and the queued hop's start (`hopIfQueued`) —
  // live in `useHop.ts`, with the state they own (`hopRun`, `hopQueued`) and
  // their refs. Every decision they execute is still a pure module's
  // (`parseHopCommand`/`hopStep`/`hopReady`, `hopStatusRow`/`hopMovedNotice`/
  // `hopFailureText`). It declares no effect, so the 24 below keep their indices
  // (H1: the original 20 plus session-hop's `targetFeed` and idle `hopIfQueued`,
  // plus pair's two);
  // the idle effect itself stays HERE, because its deps are this render's values
  // (`hopQueued`, `st.running`, `shown.length`) — that is the whole mechanism
  // (D4), and moving it into the hook would make its trigger a callback's
  // identity instead of the render that made the session idle.
  const {
    hopRun,
    hopQueued,
    hopIfQueuedRef,
    requestHop,
    requestDetach,
    hopOriginRef,
    noteUserPrompt,
  } = useHop({
    sessionRef,
    stateRef,
    rowsRef,
    daemonQueueRef,
    switchingRef,
    startHopRef,
    hop,
    detach,
    // D1's table reads the place at CALL time: a hop that landed a moment ago
    // is already the daemon's, and `/detach` must leave, not hop again. Only a
    // `hop`-mode host (the local worker) has a `targetFeed`; the others are
    // `leave`/`refuse`, whose rows never read the place.
    place: () => targetView?.place ?? { kind: "local" },
    // D3: the quit path's own `exit`, behind no confirmation — a detach ends
    // nothing (`useQuitClear`'s dialog is for a quit that might).
    exitDetached: exit,
    permission,
    swapSession,
    pushNotice,
    flushNow,
    // OD6: the ONE way a turn starts without typing (the driver's `run`), so a
    // settled hop can continue the session by itself. `runRef` (not `run`) because
    // `useHop` is declared ABOVE the driver that assigns it. The driver prepends the
    // laptop's wake line and paints its own dim row (`hopWake`).
    sendWake: () => runRef.current?.(HOP_WAKE_TEXT, { hopWake: true }),
    wakeAfterHopRef,
  });
  // The two live facts `/pair`'s own guards read (remote-access-pair OD2/OD4):
  // assigned every render, read at call time by the stable `handleCommand`.
  hopBusyRef.current = hopRun !== null || hopQueued !== null;
  pairAvailableRef.current = pair !== undefined;
  // A `/move` that waited for a boundary (D4) starts at the first TRUE idle: the
  // own turn over, the daemon's queue empty. This ONE effect is the whole
  // mechanism — every fact D4 names is a dependency, so the render that makes
  // the session idle is the render that starts the hop (no second path to
  // disagree with it).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the BODY reads refs; these deps ARE the trigger
  useEffect(() => {
    hopIfQueuedRef.current?.();
  }, [hopQueued, st.running, shown.length]);

  // The hop's own status row (`null`: no hop runs — the normal bar paints).
  const hopRow = hopRun === null ? null : hopStatusRow(hopRun.target, hopRun.phase, columns);

  /**
   * The ONE way typed `/…` text becomes an effect: `dispatchCommand`
   * (commands/dispatch.ts) holds the shared guards and looks the command up in
   * the registry, and `commands/<name>.ts` holds each command's body
   * (docs/feat/app-decomposition.md S2). App only builds the context — the
   * ports below, one per capability, read through refs where the old code read
   * a ref, so two keys with no render between them behave as before (plan H3).
   */
  const handleCommand = useCallback(
    (raw: string, again = false): void => {
      dispatchCommand(
        {
          pushNotice,
          pushReply,
          echoCommand,
          restoreInput,
          historyRef,
          histIndexRef,
          draftRef,
          sessionRef,
          appsRef,
          previewsRef,
          schedulesRef,
          workflowsRef,
          workflowCatalogueRef,
          refreshCatalogue: askCatalogue,
          prefill: (text) => fieldSetRef.current(text),
          stateRef,
          busyCompacting: () => compactingRef.current,
          syncingRef,
          switchingRef,
          lastUserRef,
          lastHadImagesRef,
          skills,
          skillsSync,
          run,
          requestQuit,
          toggleVoiceConversation: voice.toggleConversation,
          voiceSettingsLine: () => voiceSettingsLine(voiceConfig) ?? undefined,
          startCompaction,
          requestClear,
          requestHop,
          requestDetach,
          pairAvailable: pairAvailableRef.current,
          hopBusy: () => hopBusyRef.current,
          requestPair,
          webGrants,
          pairedPhones: () => hop?.pairedPhones?.() ?? null,
          reResolve: (line: string) => handleCommandRef.current?.(line, true),
          exit,
          switchTo,
          sessions,
          openPanel,
          mcpStatus,
          toggleAgents,
          attachCommand,
          clipboard,
          onCopied,
          saveFile,
          cwd,
          shownModel,
          flushNow,
          setScrollOffset,
          askContext,
          capsRef,
          sendSwitch,
          browserStatusRef,
          modelSwitched: setSwitched,
          contextTokens,
          contextWindow: () => contextWindowRef.current,
        },
        raw,
        again,
      );
    },
    [
      askCatalogue,
      askContext,
      browserStatusRef,
      sendSwitch,
      attachCommand,
      clipboard,
      onCopied,
      contextTokens,
      cwd,
      echoCommand,
      exit,
      flushNow,
      mcpStatus,
      webGrants,
      hop,
      openPanel,
      pushNotice,
      pushReply,
      requestClear,
      requestDetach,
      requestHop,
      requestQuit,
      voice.toggleConversation,
      voiceConfig,
      restoreInput,
      run,
      saveFile,
      schedulesRef,
      workflowsRef,
      sessions,
      shownModel,
      skills,
      skillsSync,
      startCompaction,
      switchTo,
      toggleAgents,
    ],
  );
  handleCommandRef.current = handleCommand;

  // All line editing lives in `useLineEditor` (pure `editor.ts` ops), so no
  // control key — Ctrl+O, mouse reports, escapes — can ever be echoed into the
  // buffer, independent of input-handler ordering.

  // --- mouse text selection → clipboard ------------------------------------
  // The selection itself stays here: the JSX paints it and the scroll-anchor
  // effect above reads `selectionRef` (docs/feat/app-decomposition.md S4,
  // Fable M1/H1 — no use-site edit, no effect reorder). The mouse layer
  // (`useMouse`) drives it through this setter.
  const setSelection = useCallback((next: Selection | null) => {
    selectionRef.current = next;
    setSelectionState(next);
  }, []);

  // --- the mouse layer (S4) -------------------------------------------------
  // The chunk state machine and the per-report dispatch are `mouse-stream.ts`'s
  // (pure); this hook owns their state and executes the effects. The RENDER
  // SNAPSHOT each event reads is built at the call site in `useInput` below, so
  // a coalesced chunk's reports all see the frame they landed on (Fable M2).
  // A `present` header click opens through `runArtifact` (declared below, a plain
  // render-scope function): a ref-backed stable callback, so the hook's deps keep
  // their identities (Fable H2). Set where `runArtifact` is defined.
  const openArtifactRef = useRef<(artifact: ArtifactMeta) => void>(() => {});
  const openClickedArtifact = useCallback(
    (artifact: ArtifactMeta) => openArtifactRef.current(artifact),
    [],
  );
  // A click on a URL (docs/feat/tui-clickable-links.md): success is silent (a
  // notice would pull the view to the tail), everything else says why inline.
  const openLink = useCallback(
    (url: string): void => {
      const step = linkOpenStep(url, linkOpener);
      if (step.kind === "notice") {
        pushNotice(step.text);
        return;
      }
      void linkOpener
        ?.open(step.url)
        .catch((error: unknown) => pushNotice(warning(linkOpenError(step.url, error))));
    },
    [linkOpener, pushNotice],
  );
  const mouse = useMouse({
    panelRef,
    dockRef,
    selectionRef,
    setSelection,
    field,
    clipboard,
    pushNotice,
    onCopied,
    setScrollOffset,
    setPanel,
    setDock,
    setExpandedIds,
    dockIds,
    clickDock,
    panelClick,
    clampOffset,
    submit,
    openArtifact: openClickedArtifact,
    openLink,
  });
  // The hold's unmount cleanup keeps its place in App's ordered effect list
  // (Fable H1); the hook itself declares no effect.
  const clearMouseHold = mouse.clearHold;
  useEffect(() => {
    return () => clearMouseHold();
  }, [clearMouseHold]);

  // --- bracketed-paste freeze recovery -------------------------------------
  const clearPasteTimeout = useCallback(() => {
    if (pasteTimerRef.current) {
      clearTimeout(pasteTimerRef.current);
      pasteTimerRef.current = null;
    }
  }, []);
  const armPasteTimeout = useCallback(() => {
    clearPasteTimeout();
    pasteTimerRef.current = setTimeout(() => {
      pasteTimerRef.current = null;
      const buf = pasteBufRef.current;
      pasteBufRef.current = null;
      if (buf !== null) {
        const clean = sanitizePasted(buf);
        // WHERE it lands is `pastePlan`'s rule (S13 + feat/tui-clipboard-image):
        // an open reply field takes text, never the hidden main field; a panel
        // swallows it; an EMPTY main-input paste is the clipboard image.
        const plan = pastePlan({
          clean,
          replyOpen: readReplyMode().mode === "reply",
          panelOpen: panelRef.current !== null,
        });
        if (plan.kind === "text") {
          if (plan.target === "reply") {
            insertIntoReply(clean);
          } else {
            routeAttachRef.current(clean);
          }
        } else if (plan.kind === "image") {
          pasteClipboardImage();
        }
      }
    }, PASTE_TIMEOUT_MS);
  }, [clearPasteTimeout, insertIntoReply, pasteClipboardImage, readReplyMode]);
  useEffect(() => {
    return () => clearPasteTimeout();
  }, [clearPasteTimeout]);

  /**
   * Carry out one artifact decision (`artifactStep`, pure — docs/feat/model-artifacts.md
   * D8): a notice, the confirm line, or a verified read handed to the runtime's
   * OS opener. The origin is the RUNTIME's (`shownInPod`), never the meta's. No
   * byte is read before the decision says go: a pod's confirm reads only on `y`.
   */
  const runArtifact = (artifact: ArtifactMeta, step: ArtifactStep): void => {
    if (step.kind === "notice") {
      pushNotice(step.text);
      return;
    }
    if (step.kind === "confirm") {
      setArtifactConfirm({ text: step.text, meta: artifact, plan: step.plan });
      return;
    }
    const session = sessionRef.current;
    if (artifactOpener === undefined || session?.readArtifact === undefined) {
      pushNotice(NO_ARTIFACT_OPENER);
      return;
    }
    const opener = artifactOpener;
    void session
      .readArtifact(artifact)
      .then((bytes) =>
        step.kind === "open"
          ? opener.open(step.plan, bytes)
          : opener
              .save({ name: step.name, wrap: step.wrap }, bytes)
              .then((path) => pushNotice(info(`Saved "${artifact.title}" to ${path}`))),
      )
      .catch((error: unknown) => pushNotice(warning(artifactOpenError(artifact, error))));
  };
  const artifactOrigin = shownInPod ? "pod" : "local";
  // A `present` header click: the SAME decision as `^X^O` / `/artifacts` Enter.
  openArtifactRef.current = (artifact) =>
    runArtifact(artifact, artifactStep(artifact, artifactOrigin, "open"));

  /**
   * `Ctrl+X Ctrl+O` on a scene (docs/feat/scene3d-tui-browser.md): assemble OUR
   * committed page + the re-validated canonical scene, write it in the cache dir,
   * open it. No browser ⇒ the row says where the file is (the phone can open it).
   * `confirm` (pod-supplied args, AGENTS §7) fills the shared confirm slot;
   * `open`/`save-only` run now. The model never writes HTML and the data block
   * never reaches a browser unvalidated.
   */
  const runScene = (callId: string, args: string, step: SceneOpenStep): void => {
    if (step.kind === "confirm") {
      setArtifactConfirm({ kind: "scene", text: step.text, callId, args });
      return;
    }
    if (sceneOpener === undefined) {
      pushNotice(NO_SCENE_OPENER);
      return;
    }
    const payload = scenePayload(args);
    if (payload === undefined) {
      pushNotice(warning("Couldn't open the scene · this build can't draw its spec"));
      return;
    }
    const opener = sceneOpener;
    let html: string;
    let name: string;
    try {
      html = sceneHtml({
        page: SCENE3D_PAGE,
        scene: payload.canonical,
        locale: "en",
        background: SCENE_PAGE_BACKGROUND,
      });
      name = sceneFileName(payload.canonical, SCENE3D_PAGE);
    } catch (error: unknown) {
      pushNotice(warning(sceneOpenError("write", error)));
      return;
    }
    void (async () => {
      let path: string;
      try {
        path = await opener.write(name, html);
      } catch (error: unknown) {
        pushNotice(warning(sceneOpenError("write", error)));
        return;
      }
      if (step.kind === "open") {
        try {
          await opener.open(path);
          return;
        } catch (error: unknown) {
          // A missing/broken OS opener converges to the saved state, exactly as
          // `browserAvailable() === false` does: the row keeps a copyable path.
          const why = error instanceof Error ? error.message : String(error);
          pushNotice(
            warning(
              `Couldn't open the browser · the scene is saved at ${path} · ${why.slice(0, 160)}`,
            ),
          );
        }
      }
      setSceneSaved((prev) => {
        const next = new Map(prev);
        next.set(callId, path);
        return next;
      });
      pushNotice(info(`Scene saved to ${path} · open it on the phone`));
    })();
  };

  // --- /pair (docs/feat/remote-access-pair.md S1) --------------------------
  // The SAS question's resolver and the run handle live here (below
  // `frameLayout`, which only needs the STATE, declared above it). NOTHING here
  // writes to the terminal: `pair`'s output arrives through the feed's sink as
  // data (P1), so a stray `process.stdout.write` cannot corrupt an Ink frame.
  /** `/pair`: open one window. `pair` is absent where this TUI is not the host. */
  const pairViewRef = useRef<PairWindowView | null>(null);
  const pairRunRef = useRef<PairRun | null>(null);
  const pairAnswerRef = useRef<((yes: boolean) => void) | null>(null);
  const requestPair = useCallback(() => {
    if (pair === undefined || pairRunRef.current !== null) {
      return;
    }
    pairViewRef.current = null;
    setPairState({ kind: "opening" });
    const run = pair.start({
      show: (view) => {
        pairViewRef.current = view;
        setPairState({ kind: "showing", view });
      },
      // `pair`'s one-liners (an error, the outcome, the offline hint) are
      // notices: they reach Ink's state, never `err` (P1).
      line: (text) => pushNoticeRef.current(info(oneLine(text))),
      ask: (prompt) =>
        new Promise<boolean>((resolve) => {
          pairAnswerRef.current = resolve;
          const showing = pairViewRef.current;
          if (showing !== null) {
            setPairState({ kind: "asking", view: showing, prompt });
          }
        }),
    });
    pairRunRef.current = run;
    void run.done.then(() => {
      // The run is over whatever the outcome: the outcome itself was a `line`.
      pairRunRef.current = null;
      pairAnswerRef.current = null;
      pairViewRef.current = null;
      setPairState(null);
    });
  }, [pair, setPairState]);
  /** `y` / `n` (or Enter, Esc) on the SAS question: only a key on THIS computer. */
  const answerPair = useCallback(
    (yes: boolean) => {
      const resolve = pairAnswerRef.current;
      pairAnswerRef.current = null;
      const showing = pairViewRef.current;
      if (showing !== null) {
        setPairState({ kind: "showing", view: showing });
      }
      resolve?.(yes);
    },
    [setPairState],
  );
  /** Esc before a claim: the window is cancelled, nothing is paired. */
  const cancelPair = useCallback(() => {
    pairAnswerRef.current = null;
    pairRunRef.current?.cancel();
  }, []);
  /** `c`: copy the paste line — an Ink-wrapped line copies with hard newlines. */
  const copyPairLine = useCallback(() => {
    const shown = pairViewRef.current;
    if (shown === null) {
      return;
    }
    void clipboard(shown.payload).then(
      () => flashCopied("Copied · pairing line"),
      () => pushNoticeRef.current(warning("Couldn't copy", "no clipboard here")),
    );
  }, [clipboard, flashCopied]);
  // Never leave a window open behind the TUI (failure mode S1): the unmount
  // cancels the run, and the feed's `exit` hook is the net if the process
  // leaves before `done` settles.
  useEffect(() => () => pairRunRef.current?.cancel(), []);

  // `tentacle --remote-control` / `--pair` (remote-access-pair OD5/OD6): the
  // queue's head goes through the SAME `handleCommand` a typed line does (P3),
  // and only when `nextStartup` says so — `/pair` after the hop settles. The
  // tick re-runs this effect after each dispatch, so a command that changed no
  // state (a refused `/remote-control`) does not stall the queue.
  const startupQueueRef = useRef<string[]>([...(initialCommands ?? [])]);
  const [startupTick, setStartupTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the BODY reads refs; these deps ARE the trigger
  useEffect(() => {
    const next = nextStartup(startupQueueRef.current, {
      hopBusy: hopBusyRef.current,
      pairOpen: pairStateRef.current !== null,
    });
    if (next === null) {
      return;
    }
    startupQueueRef.current = startupQueueRef.current.slice(1);
    handleCommandRef.current?.(next);
    setStartupTick((t) => t + 1);
  }, [hopRun, hopQueued, pairState, startupTick]);

  // A real end is named for a minute (feat/desktop-whole-pc P1): then the row is
  // computed again from the same notice, by itself.
  useEffect(() => {
    const until = desktopWatchUntil(watching);
    if (until === undefined) return;
    const timer = setTimeout(
      () => setWatching(desktopWatch(desktopNoticeRef.current, Date.now())),
      Math.max(0, until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [watching]);

  // --- the key router's executor port (S3) ---------------------------------
  // The ONE place a routing decision becomes a call into the App. Every field is
  // an existing stable callback (the App's own `useCallback`s) or a decision
  // another pure module still owns — so this object needs no `useMemo`, and its
  // fields' identities are exactly the ones the App already has (Fable H2).
  const keyHost: KeyHost = {
    toggleAutoApprove: permission.toggleAutoApprove,
    setQuitConfirm,
    requestQuit,
    closeForAll: () => runQuit?.closeForAll(),
    setChord: (next) => {
      chordRef.current = next;
    },
    sendNow: () => {
      sendNow();
    },
    setPasteBuffer: (next) => {
      pasteBufRef.current = next;
    },
    armPasteTimeout,
    clearPasteTimeout,
    insertReply: (text) => insertIntoReply(text),
    setReplyMode: permission.setMode,
    approvalScroll: permission.setApprovalScroll,
    permissionSelect: permission.setSelected,
    permissionTyped: permission.typed,
    // A chosen row answers the ask.
    permissionAnswer: (response) => permission.answer(response),
    pairAnswer: answerPair,
    pairCancel: cancelPair,
    pairCopy: copyPairLine,
    permissionStop: () => {
      // "Stop everything", not "I refuse this command": no deny goes out (over RPC
      // it would race the cancel and show a false "denied" on every device); the
      // turn's cancel settles the request. With no turn shown here to cancel the
      // dialog stays — dismissing it would orphan the request (suspended, unseen)
      // until the TUI quits. A reply draft goes back to the input.
      if (abortRef.current) {
        permission.answer(DISMISSED);
        stoppedHereRef.current = true;
        abortRef.current.abort();
      }
    },
    pasteReply: () => {
      // Ctrl+V in the reply field: read the clipboard and insert it there.
      void paste().then(
        (text) => {
          const clean = sanitizePasted(text);
          if (clean) {
            insertIntoReply(clean);
          }
        },
        () => pushNotice(warning("Couldn't paste", "no clipboard here")),
      );
    },
    exit,
    stopTurn: () => {
      stoppedHereRef.current = true;
      abortRef.current?.abort();
    },
    routeAttach: (text) => routeAttachRef.current(text),
    fieldSet: (text) => field.set(text),
    fieldReset: () => field.reset(),
    cancelUpload: () => {
      const ctrl = uploadCtrlRef.current;
      uploadCtrlRef.current = null;
      setAttach((draft) => uploadDone(draft)); // the row goes now, not at the catch
      ctrl?.abort();
    },
    closePanel,
    panelApply,
    // Space in `/mcp` / `/skills` (docs/feat/session-capabilities.md S4): what it
    // flips is decided on the LIVE panel and switches (`panelSwitchOp`); the row
    // flips on the daemon's echo, never here.
    switchCapability: () => {
      const open = panelRef.current;
      const session = sessionRef.current;
      if (open === null) {
        return;
      }
      const phase = sessionCapsPhase(session, capsRef.current);
      const op = panelSwitchOp(open, columns, phase);
      if (op === null || !session?.setCapability) {
        const why = panelNoSwitchNotice(open, phase);
        if (why !== null) pushNotice(why);
        return;
      }
      sendSwitch(op);
    },
    setSessionsState,
    // `/artifacts`' Enter / `s` / `n`: the panel already decided WHICH version
    // (`artifactAt`); `artifactStep` decides what happens to it. Absent seam
    // (no opener or no read) says so, never a silent swallow.
    openArtifact: (artifact, intent) =>
      runArtifact(artifact, artifactStep(artifact, artifactOrigin, intent ?? "open")),
    openNewestArtifact: () => {
      const newest = newestOpenable(stateRef.current.items);
      if (newest === undefined) {
        pushNotice(info(NO_ARTIFACT_IN_TRANSCRIPT));
        return;
      }
      if (newest.kind === "artifact") {
        runArtifact(newest.meta, artifactStep(newest.meta, artifactOrigin, "open"));
        return;
      }
      const available = sceneOpener?.browserAvailable() ?? false;
      const payload = scenePayload(newest.args);
      if (payload === undefined) {
        pushNotice(info(NO_ARTIFACT_IN_TRANSCRIPT));
        return;
      }
      runScene(
        newest.callId,
        newest.args,
        sceneOpenStep(artifactOrigin, available, payload.view.title),
      );
    },
    // Enter on a CHART artifact in `/artifacts` (docs/feat/model-charts.md C8):
    // its bytes ARE the spec, so the panel draws them expanded instead of
    // handing a temp file to an OS browser. `null` is the preview's esc/q: it
    // closes the preview, not the panel (the tree is where they came from).
    previewArtifact: (artifact) => {
      // Every OPEN and every CLOSE claims the slot first, so a read that answers
      // after the person left it (esc) — or after a second `enter` replaced it —
      // is stale, even though the panel generation is unchanged (fix round 1, M1).
      const claim = claimArtifactsPreview();
      if (artifact === null) {
        setArtifactsPreview(panelGenRef.current, claim, null);
        return;
      }
      const read = sessionRef.current?.readArtifact;
      if (read === undefined) {
        pushNotice(NO_ARTIFACT_OPENER);
        return;
      }
      // The generation the key landed in: a read answering after the panel
      // closed (or another opened) is dropped, never painted elsewhere.
      const gen = panelGenRef.current;
      // The preview opens EMPTY and fills on the answer, so `esc` works at once
      // and a slow read is visible rather than a frozen tree.
      setArtifactsPreview(gen, claim, {});
      void read.call(sessionRef.current, artifact).then(
        (bytes) => {
          setArtifactsPreview(gen, claim, { bytes: new TextDecoder().decode(bytes) });
        },
        (error: unknown) => {
          setArtifactsPreview(gen, claim, { error: artifactOpenError(artifact, error) });
        },
      );
    },
    // `y` opens exactly what the line asked about, once; anything else drops it.
    answerArtifactConfirm: (yes) => {
      const asked = artifactConfirmRef.current;
      setArtifactConfirm(null);
      if (!yes || asked === null) {
        return;
      }
      if (!("meta" in asked)) {
        // A scene's y: the confirm IS the gate, so execute now (no second ask).
        const available = sceneOpener?.browserAvailable() ?? false;
        runScene(asked.callId, asked.args, available ? { kind: "open" } : { kind: "save-only" });
        return;
      }
      runArtifact(asked.meta, { kind: "open", plan: asked.plan });
    },
    setSchedulesState,
    workflowDetail: fetchWorkflowStep,
    workflowRerun: rerunWorkflowStep,
    unpublishApp,
    republishApp,
    stopAppSync,
    setAppsConfirm,
    copyPreviewLink,
    stopPreview,
    switchTo,
    // `/model` picker (docs/feat/model-providers-s2.md D5): its own state, and
    // Enter's switch — the same path as `/model <name>`; the panel closes on landing.
    setModelPanel: (state) => setPanel((open) => withModelState(open, state)),
    setModel: (pick) =>
      switchModel(
        {
          pushNotice,
          sessionRef,
          shownModel,
          modelSwitched: setSwitched,
          contextTokens,
        },
        pick,
        closePanel,
      ),
    // `/profile` (docs/feat/model-providers-s4.md D6): the same panel's Tab, and
    // the Profile tab's Enter — the same path as `/profile <name>`.
    setPickerTab: (tab) => setPanel((open) => withPickerTab(open, tab)),
    setProfile: (name, label) =>
      switchProfile(
        { pushNotice, sessionRef, modelSwitched: setSwitched },
        name,
        label,
        closePanel,
      ),
    sessionsDelete,
    // A wake's delete is the DOCK's when it comes from the dropdown, and the
    // PANEL's when it comes from `/schedule` (the generation gate: a reply that
    // lands after the panel closed is dropped). Both go out as the same method.
    deleteSchedule: (id) => {
      if (panel !== null && panel.kind === "schedule") {
        deleteScheduleInPanel(id, panelGenRef.current);
        return;
      }
      deleteSchedule(id);
    },
    killJob,
    killChild,
    setDock,
    toggleAgents,
    toggleExpandAll: () => setExpandAll((v) => !v),
    moveCommandSel: (step) => setCommandIndex((i) => paletteStep(i, paletteCommands.length, step)),
    runCommand: (name) => handleCommand(name),
    pushNotice,
    // --- the line-editing tail (S12): each one call, decided by `line-layer.ts`.
    fieldInsert: (text) => field.insert(text),
    fieldDeleteBack: () => field.deleteBack(),
    fieldDeleteForward: () => field.deleteForward(),
    fieldDeleteWord: (dir) => field.deleteWord(dir),
    fieldMoveCursor: (delta, extend) => field.moveCursor(delta, extend),
    fieldMoveWord: (dir, extend) => field.moveWord(dir, extend),
    fieldMoveLine: (edge, extend) => field.moveLine(edge, extend),
    fieldMoveVertical: (dir, extend) => field.moveVertical(dir, extend),
    setHistoryCursor: (index, draft) => {
      histIndexRef.current = index;
      draftRef.current = draft;
    },
    dockDown: () => setDock((prev) => downToDock(prev, dockIds())),
    scroll: (dir) => setScrollOffset((o) => applyScroll(o, dir, total, viewport)),
    pasteClipboard: () => {
      // Ctrl+V: read the OS clipboard and insert at the cursor. (The terminal's
      // own paste — Cmd+V on macOS — never reaches us as a key; it arrives as a
      // text chunk, routed to an "insert" action instead.)
      void paste().then(
        (text) => {
          const clean = flattenPasted(text);
          const panelOpen = panelRef.current !== null;
          // An EMPTY text read is the image-only clipboard (WT sends the empty
          // bracketed paste instead, but a terminal that passes Ctrl+V through
          // lands here). A panel still vetoes it: no hidden-input edit.
          if (clean === "") {
            if (pastePlan({ clean, replyOpen: false, panelOpen }).kind === "image") {
              pasteClipboardImage();
            }
            return;
          }
          // `pasteTarget`'s rule again (S13), with no reply to consider: this
          // path is the MAIN input's Ctrl+V — the dialog layer already turned a
          // reply-field Ctrl+V into `pasteReply`, so only the panel can veto it.
          if (pasteTarget({ clean, replyOpen: false, panelOpen }) === "attach") {
            routeAttachRef.current(clean);
          }
        },
        () => pushNotice(warning("Couldn't paste", "no clipboard here")),
      );
    },
    pasteClipboardImage,
    submit: (text) => submit(text),
    removeLastChip: () => setAttach((draft) => removeLastChip(draft)),
    // ↑ on an empty input (docs/feat/queue-unqueue.md): what the answer does is
    // `afterUnqueue`'s; here only the call and its writes.
    // One unqueue in flight per id: a second ↑ (autorepeat, double press) before
    // the answer sends nothing, so the text comes back once (review F2/R2-1).
    pullBackQueued: (id, text) => {
      const session = sessionRef.current;
      if (session?.unqueue === undefined || pullingRef.current.has(id)) return;
      pullingRef.current.add(id);
      session.unqueue([id]).then(
        (answer) => {
          pullingRef.current.delete(id);
          const res = afterUnqueue(rowsRef.current, { id, text }, answer);
          setRows(() => res.rows);
          const back = res.text;
          if (back !== null) {
            // Taken back: its chips are in the composer, the memory needs none.
            chipMemoryRef.current = forgetChips(chipMemoryRef.current, [id]);
            field.update((draft) => withRestored(draft, back));
            restoreChips(res.chips.images);
            restoreDocuments(res.chips.documents);
          }
          if (res.notice !== null) pushNotice(res.notice);
        },
        (error: unknown) => {
          pullingRef.current.delete(id);
          pushNotice(
            warning(
              "Couldn't take it back",
              error instanceof Error ? error.message : String(error),
            ),
          );
        },
      );
    },
    // Voice dictation (docs/feat/voice-dictation.md): the hook owns the child and
    // the reducer; the layer only decided WHICH intent this chunk was.
    // The voice key: ONE press dictates (V1), two in one chunk or a second within
    // the window turn the conversation mode on, one press while on turns it off
    // (`foldPress`, decision 4). The raw chunk's press count was taken by the
    // prepended stdin listener above.
    voiceToggle: () => {
      const verdict = foldPress(pressStateRef.current, {
        presses: Math.max(1, chunkPressesRef.current),
        atMs: Date.now(),
        dictating: voicePhaseRef.current !== "idle" && voicePhaseRef.current !== "off",
        conversationOn: voice.conversation.model.state !== "off",
      });
      pressStateRef.current = verdict.state;
      if (verdict.verdict === "dictationToggle") voice.toggle();
      else if (verdict.verdict === "conversationToggle" || verdict.verdict === "conversationOff") {
        voice.toggleConversation();
      } else if (verdict.verdict === "upgrade") {
        voice.cancel();
        voice.toggleConversation();
      }
    },
    voiceConversationToggle: voice.toggleConversation,
    voiceFinish: voice.finish,
    voiceCancel: voice.cancel,
    voiceStopSpeech: voice.stopSpeech,
  };

  useInput((char, key) => {
    noteInput(); // input stays immediate: drop the adaptive repaint stretch
    // ── the key router (S3 — docs/feat/app-decomposition.md) ────────────────
    // ONE `useInput` for the whole App: Ink calls EVERY active listener for one
    // chunk (`ink/build/hooks/use-input.js:89` — `handleData` returns nothing
    // anyone consumes, so there is no stop-propagation), which is why precedence
    // can only be ONE ordered decision inside one handler. `routeKey` walks the
    // 16 pure layers of `keys/layers.ts` in precedence order, collecting every
    // passing layer's effects and stopping at the first `consumed`;
    // `executeEffects` then applies them through the narrow port below. The
    // SNAPSHOT is built here, at the event, so a chunk's decision reads the frame
    // it landed on — and every field keeps the source it had inline (live refs
    // are getters, render values are values: the table in `keys/snapshot.ts`).
    const routed = routeKey(
      {
        char,
        key,
        quitConfirm: () => quitConfirmRef.current,
        artifactConfirm: () => artifactConfirmRef.current,
        dock: () => dockRef.current,
        chord: () => chordRef.current,
        running: () => stateRef.current.running,
        compacting: () => compactingRef.current,
        pasteBuffer: () => pasteBufRef.current,
        replyMaxChars: replyMax,
        dockIds,
        othersOnSession: () => runQuit?.othersOnSession() ?? 0,
        sessionId: () => sessionRef.current?.sessionId ?? null,
        switching: () => switchingRef.current,
        panelGen: () => panelGenRef.current,
        abortable: () => abortRef.current !== null,
        uploadInFlight: () => uploadCtrlRef.current !== null,
        exitPending: () => exitPendingRef.current,
        subagents: () => subagentsRef.current ?? [],
        jobRows: () => jobRowsRef.current ?? [],
        panel,
        paletteOpen,
        paletteNames: paletteCommands.map((c: { readonly name: string }) => c.name),
        commandSel,
        fieldValue: field.value,
        permission: {
          pending: permission.pending,
          menu: permission.menu,
          selected: permission.selected,
          mode: () => permission.readMode(),
          quietSince: () => permission.quietSince(),
          approvalScroll: () => permission.approvalScroll(),
        },
        columns,
        platform,
        sessions,
        detachOnQuit,
        // Live reads: the phase can move between two chunks in one tick.
        voice: () => voicePhaseRef.current,
        voiceSpeaking: () => voiceSpeakingRef.current,
        voiceKey: () => voiceConfig.key,
        voiceConversationKey: () => voiceConfig.conversationKey,
        pair: () => pairStateRef.current,
      },
      PURE_LAYERS,
    );
    executeEffects(routed.effects, keyHost);
    if (routed.verdict === "consumed") {
      return;
    }
    // The MOUSE layer (14th, S4): the ONE layer that is not pure data. Its chunk
    // state machine and per-report dispatch ARE pure (`mouse-stream.ts`); the
    // hook holds their state and applies its effects as it decides. It therefore
    // runs here — after the key path's effects, exactly where the inline handler
    // had its mouse block — and only when nothing above consumed the chunk.
    const mouseStep = mouse.handleChunk(char, key, {
      listView,
      panelOpen: panel !== null,
      columns,
      panelBodyTop,
      dockTop,
      dockView,
      statusRow: statusRowRef.current,
      laid: layout.laid,
      win,
      total,
      viewport,
      visibleCount: visible.length,
      expandAll,
      // By call id: the laid frame's items are `st.items` projected (same ids).
      artifactOf: (id) => artifactOfCall(st.items, id),
    });
    if (mouseStep === "consumed") {
      return;
    }

    // The LINE-EDITING tail (S12): the terminal consumer, reached only when the
    // 16 pure layers and the mouse layer all passed. Its decisions (history
    // recall and its no-op guard, DOWN's walk into the dock, Backspace's chip
    // rule) are `keys/line-layer.ts`'s, pure; here we only read the sources the
    // inline tail read, at the same moment, and execute them through the port.
    executeEffects(
      resolveLineEffects({
        char,
        key,
        value: field.value,
        cursor: field.cursor,
        platform,
        history: {
          items: historyRef.current,
          index: histIndexRef.current,
          draft: draftRef.current,
        },
        paletteOpen,
        dockVisible: dockVisible(),
        dockFocus: dockRef.current.focus,
        chipCount: attachRef.current.chips.length,
        pullBack: sessionRef.current?.unqueue ? pullBackTarget(rowsRef.current) : null,
      }),
      keyHost,
    );
  });

  // --- the frame (S10) ------------------------------------------------------
  // The tree itself left `App.tsx` for `AppView.tsx` — a verbatim move (the
  // plan's M3: "no prop re-plumbing"), so `git diff --color-moved` shows an
  // unchanged tree. Everything it paints is the view-model computed above; the
  // App still owns the state, the effects and the one `useInput` behind it.
  // What Enter does while a child is open lives on the INPUT RULE
  // (`→ sa-1 · enter sends · esc back`), never in the status bar: the bar's
  // right slot is `auto-accept`'s, and a hint there replaced it (round 3 M1).
  return (
    <AppView
      model={{
        ...frame,
        st,
        field,
        permission,
        dock,
        drawerJob,
        linkView,
        shownModel,
        shownTarget,
        ...(desktopControl === true ? { desktopControl: true } : {}),
        guarded: guardedState(
          permission.autoMode,
          guardState,
          sessionRef.current?.hostGuards?.() === true,
        ),
        wholePc,
        noAppQuestions: linkIsUp && (unasked ?? desktopUnasked === true),
        cwd: shownCwd,
        contextWindow: meterWindow(contextWindow, contextOpen?.window),
        expandAll,
        selection,
        copiedNote,
        quitConfirm,
        artifactConfirm,
        hopRow,
        loading,
        compacting,
        ...(rateAtRef.current === null ? {} : { rateAt: rateAtRef.current }),
        win,
        visible,
        scrolledUp,
        hiddenAbove,
        onPillRange: (range: { readonly start: number; readonly end: number } | null) => {
          // The row the bar paints on: the frame's own rows, derived exactly as
          // the tree lays them out (the transcript viewport, the spacer, the
          // running rows, the dock, the input box), plus the bar's own one. The
          // arithmetic is `app-layout.ts`'s (`statusRowY`), so the row a click
          // is matched against and the rows the viewport reserved cannot drift
          // apart (S0b's pill-click pins are the behavioural half).
          statusRowRef.current = { y: frame.statusRowY, pill: range };
        },
      }}
    />
  );
}
