/**
 * What a slash command may touch: the ports App hands it, one capability each
 * (docs/feat/app-decomposition.md S2). `dispatchCommand` receives the whole
 * object; every `commands/<name>.ts` declares a `Pick<>` of exactly the fields
 * it uses, so a new command that needs an existing capability edits NOTHING
 * shared — and one that needs a new capability edits this file and App's
 * construction of it (stated, not hidden; plan H4(3)).
 *
 * Two field kinds, and the difference is a SAFETY property (plan H3):
 * - a plain value/callback keeps the identity rule it has in App today (a
 *   `useCallback` keeps its dep array, a prop keeps being a prop);
 * - a `Live<T>` is a ref: it is read AT COMMAND TIME, never at render time, so
 *   two keys delivered with no render between them behave as they always did.
 * A getter (`() => boolean`) is a ref read too, for a fact the command layer may
 * ask about but must not own.
 *
 * Nothing here is React, and nothing here is a snapshot of a render.
 */
import type { Notice } from "@tentacle/core";
import type { AppRow, BrowserStatusResult, PreviewRow, WorkflowRow } from "@tentacle/protocol";
import type {
  AppProps,
  SessionController,
  SettingsNoticeLine,
  WebGrantsAccess,
} from "../app-types.ts";
import type { CapOp, CapsView } from "../capability-toggles.ts";
import type { SlashSkill } from "../commands.ts";
import type { SwitchedModel } from "../model-switch.ts";
import type { OpenPanel } from "../panel.ts";
import type { HopCommandKind } from "../remote-control-view.ts";
import type { ScheduleDockRow } from "../schedule-view.ts";
import type { SkillsSync } from "../skills-sync.ts";
import type { DisplayState } from "../state.ts";
import type { CatalogueView } from "../workflow-view.ts";

/** A ref, read when the command runs (never a value captured at render). */
export interface Live<T> {
  current: T;
}

export interface CommandContext {
  /** Append a system line (scrolls to the bottom and flushes the frame). */
  /** A system line (`○`); a command's multi-line answer goes through `pushReply`. */
  readonly pushNotice: (notice: Notice) => void;
  /** A command's multi-line ANSWER, drawn like the model's text. */
  readonly pushReply: (text: string) => void;
  /** Put `text` back in the input after any draft, and say why. */
  readonly restoreInput: (text: string, why: Notice) => void;
  /** The PROMPT's input line: its history, the recall index, and the draft. */
  readonly historyRef: Live<string[]>;
  readonly histIndexRef: Live<number>;
  readonly draftRef: Live<string>;
  /** The current session — read at command time. */
  readonly sessionRef: Live<SessionController | null>;
  /** The session's published apps, as last reported: `/apps` opens on them. */
  readonly appsRef: Live<readonly AppRow[] | undefined>;
  /** The session's container previews, as last reported: `/previews` opens on them. */
  readonly previewsRef: Live<readonly PreviewRow[] | undefined>;
  /**
   * The session's armed scheduled wakes, as this TUI last reported them
   * (docs/feat/cron-tool.md S5): `/schedule` opens on them, and the panel's
   * delete is the daemon's echo, never a local edit.
   */
  readonly schedulesRef: Live<readonly ScheduleDockRow[] | undefined>;
  /**
   * The session's workflow runs, as this TUI last reported them
   * (docs/feat/workflows-ui.md D3): `/workflow` opens on them and picks the run
   * `stop`/`resume` act on. `undefined` = no run feed (never "no run").
   */
  readonly workflowsRef: Live<readonly WorkflowRow[] | undefined>;
  /**
   * The project's workflows as the last catalogue read answered (slice 2b / D8):
   * `/workflow` paints them, `run <name>` takes the hash the user saw, and the
   * section's own facts (the folder, the `not versioned` sentence) come from it.
   */
  readonly workflowCatalogueRef: Live<CatalogueView>;
  /**
   * Ask for a fresh catalogue read (coalesced). `/workflow` calls it: an editor
   * outside tentacle is seen at the next of D8's moments, and this is one.
   */
  readonly refreshCatalogue: () => void;
  /**
   * Put a prepared command in the input (a catalogue row that needs inputs, D8):
   * `/workflow run <name> <req>=` filled in, with the panel closed.
   */
  readonly prefill: (text: string) => void;
  /** The display state (`running`, the transcript rows, the token totals). */
  readonly stateRef: Live<DisplayState>;
  /**
   * A compaction holds the session right now (`/compact`'s own latch, or
   * another device's). A read, not the machinery: the refs behind a compaction
   * stay App-side, in `startCompaction` (plan M5).
   */
  readonly busyCompacting: () => boolean;
  /** The session a `/settings sync` is in flight on. */
  readonly syncingRef: Live<SessionController | null>;
  /** A session switch is latched (`switchingRefusal` refuses meanwhile). */
  readonly switchingRef: Live<boolean>;
  /** The last prompt sent, for `/retry`; and whether it named images. */
  readonly lastUserRef: Live<string | null>;
  readonly lastHadImagesRef: Live<boolean>;
  /** The merged built-in + skill vocabulary, as the palette and `/help` show it. */
  readonly skills: () => readonly SlashSkill[];
  /** The skill cache: `/help` and `/skills` settle/refresh it; the unknown path asks if it is stale. */
  readonly skillsSync: SkillsSync;
  /** Start a turn with `text` (a skill activation or a `/retry`). */
  readonly run: (text: string, opts?: { readonly skill?: string }) => Promise<void>;
  /** `/quit`'s decision and its confirmation (`quitCommandStep`). */
  readonly requestQuit: (confirmed: boolean) => void;
  /** `/voice`: the voice conversation mode on or off (the notice when unavailable). */
  readonly toggleVoiceConversation: () => void;
  /**
   * `/settings`'s ONE local voice line (docs/feat/voice-tui-conversation.md,
   * decision 6): `undefined` while the mode is off. Local, never synced.
   */
  readonly voiceSettingsLine?: () => SettingsNoticeLine | undefined;
  /** `/compact`'s machinery: an App-level driver (it owns the compaction refs, plan M5). */
  readonly startCompaction: () => void;
  /** `/clear`'s machinery: an App-level driver (it owns the clear refs, plan M5). */
  readonly requestClear: () => void;
  /** `/move`'s machinery: an App-level driver (it owns the hop's turn-boundary refs). */
  readonly requestHop: (raw: string, kind?: HopCommandKind) => void;
  /**
   * `/detach`'s machinery (docs/feat/tui-detach.md D1): the same hop, asked for
   * as "leave this session working"; its table is `detachStep`'s (pure), the
   * driver is `useHop.ts`'s.
   */
  readonly requestDetach: (raw: string) => void;
  /**
   * `/pair` (docs/feat/remote-access-pair.md S1.2/OD2): a `PairFeed` exists on
   * THIS TUI. Absent on `connect` and on a pod place, where pairing here would
   * pair this machine — the command says where the real one runs instead.
   */
  readonly pairAvailable: boolean;
  /** A hop is in flight or queued (OD4: `/pair` waits — an offline window holds the lock). */
  readonly hopBusy: () => boolean;
  /** `/pair`'s machinery: an App-level driver (it owns the window's state and refs). */
  readonly requestPair: () => void;
  /**
   * `/devices` (docs/feat/devices-web-grants.md D4): the host's reach to this
   * project's daemon. Absent on `connect` and pod runs.
   */
  readonly webGrants: WebGrantsAccess | undefined;
  /** The host's paired-phone count (`HopFeed.pairedPhones`); `null` = unknown. */
  readonly pairedPhones: () => number | null;
  /**
   * The `› /cmd` echo (docs/feat/remote-access-ra5.md OD2/OD3): every command the
   * person runs leaves one prompt-like row, BEFORE its outcome. Display only —
   * never a `user` item, so `/retry` and the turn scope never see it.
   */
  readonly echoCommand: (raw: string) => void;
  /** Resolve `raw` once more, after the skill list was asked again. */
  readonly reResolve: (raw: string) => void;
  /** Quit the TUI (Ink's `useApp().exit`). */
  readonly exit: () => void;
  /** Switch this view to session `id` — the SAME port as Enter in `/sessions`. */
  readonly switchTo: (id: string, reopen: boolean) => void;
  /** The `'sessions'` directory, when the runtime has one. */
  readonly sessions: AppProps["sessions"];
  /** Open a list panel: its loading state, then whatever the load resolves to. */
  readonly openPanel: (
    initial: OpenPanel,
    load: () => Promise<OpenPanel>,
    describe: (error: unknown) => Notice,
  ) => void;
  /** The MCP servers' status, when the runtime reports it. */
  readonly mcpStatus: AppProps["mcpStatus"];
  /** The dock's Ctrl+T toggle (`/agents`: the key and the command cannot disagree). */
  readonly toggleAgents: () => void;
  /** `/attachment <path>`'s body (the attachments own it). */
  readonly attachCommand: (raw: string) => void;
  /** Write a text to the clipboard. */
  readonly clipboard: (text: string) => Promise<void>;
  /** Say a copy of N characters succeeded (the status bar, not the transcript). */
  readonly onCopied?: (chars: number) => void;
  /** Save a file (the host's or Bun's). */
  readonly saveFile: (path: string, content: string) => Promise<void>;
  /** The project directory `/save` writes under. */
  readonly cwd: string;
  /** The model label the status bar shows (`/model`). */
  readonly shownModel: string;
  /** A `/model` switch landed: the label and ctx window follow it, on that session. */
  readonly modelSwitched: (switched: SwitchedModel) => void;
  /** The ctx count the status bar shows now (null: none yet). */
  readonly contextTokens: () => number | null;
  /** The context window the view shows now (`/context`'s fallback with an older daemon). */
  readonly contextWindow: () => number;
  /** Take the frame now (a notice was written straight into `stateRef`). */
  readonly flushNow: () => void;
  /** Back to the bottom of the transcript. */
  readonly setScrollOffset: (offset: number) => void;
  /** Ask the daemon for the session's open context figure. */
  readonly askContext: (session: SessionController | null) => void;
  /** The session's switches as the daemon last reported them (`/browser`). */
  readonly capsRef: Live<CapsView | undefined>;
  /** Send one switch: the SAME path as Space in a panel (its own echo is not news). */
  readonly sendSwitch: (op: CapOp) => void;
  /** The last `browser/status` read of this session (null: none, or it failed). */
  readonly browserStatusRef: Live<BrowserStatusResult | null>;
}
