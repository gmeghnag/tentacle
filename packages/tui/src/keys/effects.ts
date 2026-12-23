/**
 * What the key router decides the App must DO (docs/feat/app-decomposition.md
 * S3): the effects are DATA, never closures, so every layer stays a pure
 * function of `KeySnapshot` and the whole precedence order is unit-testable
 * without React or Ink. `execute.ts` is the only place that touches the App.
 *
 * A pure module may read the SAME source it always read (Fable H3): a ref
 * getter stays a live read, a render closure value stays a render value. The
 * effects below therefore carry *decided* values (a new `DockState`, an answer)
 * or a *decision* another pure module still applies (`applyPanel`), never the
 * state that decided them.
 */
import type { ModelPick } from "@tentacle/client";
import type { Notice, PermissionResponse } from "@tentacle/core";
import type { ArtifactMeta, PreviewRow } from "@tentacle/protocol";
import type { ApprovalScroll } from "../approval-scroll.ts";
import type { AppsConfirm } from "../apps-view.ts";
import type { ArtifactIntent } from "../artifact-open.ts";
import type { DockState } from "../background-focus.ts";
import type { ChordState } from "../chord.ts";
import type { QuitConfirmFacts } from "../commands.ts";
import type { ModelPickerState } from "../model-picker.ts";
import type { ReplyMode } from "../permission-reply.ts";
import type { PickerTab } from "../profile-picker.ts";
import type { SchedulesState } from "../schedule-view.ts";
import type { SessionsState } from "../sessions-panel.ts";
import type { TreeAction } from "../tree-panel.ts";

/** The permission answer's "stop everything" (`App` aborts, no deny goes out). */
export type KeyEffect =
  /** Shift+Tab: auto-accept on/off (granting the ask already on screen). */
  /** `c` in a `/pair` window: copy the paste line to the clipboard. */
  | { readonly kind: "pairCopy" }
  /** The SAS question was answered (`pair` writes the decline or the registry). */
  | { readonly kind: "pairAnswer"; readonly yes: boolean }
  /** Esc before any claim: the window is closed, nothing is paired. */
  | { readonly kind: "pairCancel" }
  | { readonly kind: "toggleAutoAccept" }
  /** Raise or drop the `/quit` confirmation dialog. */
  | { readonly kind: "setQuitConfirm"; readonly facts: QuitConfirmFacts | null }
  /** Close for good (`closeForAll` skips attach-run's re-check). */
  | { readonly kind: "quit"; readonly closeForAll: boolean }
  /** Write the send-now chord's carry-over state. */
  | { readonly kind: "setChord"; readonly state: ChordState }
  /** The chord completed: send the queued messages now. */
  | { readonly kind: "sendNow" }
  /** The bracketed-paste carry-over buffer (null when not inside a paste). */
  | { readonly kind: "setPasteBuffer"; readonly buffer: string | null }
  | { readonly kind: "armPasteTimeout" }
  | { readonly kind: "clearPasteTimeout" }
  /** Insert text into the OPEN REPLY field, never the hidden main one. */
  | { readonly kind: "insertReply"; readonly text: string }
  | { readonly kind: "setReplyMode"; readonly mode: ReplyMode }
  | { readonly kind: "permissionSelect"; readonly index: number }
  /** A key typed for something else while the question is open: its wait starts again. */
  | { readonly kind: "permissionTyped"; readonly at: number }
  /** Write the `workflow_approve` dialog's own scroll (docs/fix/workflow-approve-detail.md D2). */
  | { readonly kind: "approvalScroll"; readonly scroll: ApprovalScroll }
  | { readonly kind: "permissionAnswer"; readonly response: PermissionResponse }
  /** Ctrl+C on the dialog: dismiss + abort the shown turn (no deny goes out). */
  | { readonly kind: "permissionStop" }
  /** Ctrl+V in the reply field: read the clipboard into it. */
  | { readonly kind: "pasteReply" }
  /** Leave the TUI (Ink unmounts). */
  | { readonly kind: "exit" }
  /** Ctrl+C's leaving press: the SAME path as a typed `/quit` (ends the session, same questions). */
  | { readonly kind: "quitRequest" }
  /** Abort the running turn, marking it stopped here (`stoppedHereRef`). */
  | { readonly kind: "abortTurn" }
  /** Route text through `routeAttach` (prose → insert, image paths → chips). */
  | { readonly kind: "routeAttach"; readonly text: string }
  /**
   * An EMPTY bracketed paste (Windows Terminal sends one for an image-only
   * clipboard): read the clipboard image and attach it, or say there is none.
   */
  | { readonly kind: "pasteClipboardImage" }
  | { readonly kind: "closePanel" }
  /** Apply a panel action to the LIVE panel (`applyPanel`, functional read). */
  | { readonly kind: "applyPanel"; readonly action: TreeAction }
  /**
   * Space in `/mcp` / `/skills`: flip the selected row's on/off switch
   * (docs/feat/session-capabilities.md S4). What it flips is decided on the
   * LIVE panel and switches (`panelSwitchOp`), like `applyPanel`.
   */
  | { readonly kind: "switchCapability" }
  /** Write the sessions panel's state (`sessionsDelete`'s arm/answer). */
  | { readonly kind: "setSessionsState"; readonly state: SessionsState }
  /**
   * Enter in `/artifacts`: open the version the panel's cursor is on
   * (docs/feat/model-artifacts.md D8). The META is the panel's own decision
   * (`artifactAt`), never an index the App resolves again.
   */
  | {
      readonly kind: "openArtifact";
      readonly artifact: ArtifactMeta;
      /** `n` (with the network) or `s` (save a copy); absent: a plain open. */
      readonly intent?: ArtifactIntent;
    }
  /** `Ctrl+X Ctrl+O`: open the newest artifact in the transcript (D8). */
  | { readonly kind: "openNewestArtifact" }
  /**
   * Enter on a CHART artifact in `/artifacts` (docs/feat/model-charts.md C8):
   * read its spec bytes and draw them expanded in the panel's place. `null`
   * returns to the tree (the preview's `esc`/`q`). Never an OS opener: the bytes
   * are a spec, and the panel draws it.
   */
  | { readonly kind: "previewArtifact"; readonly artifact: ArtifactMeta | null }
  /** The artifact open confirm (a pod's bytes, or the network) was answered. */
  | { readonly kind: "answerArtifactConfirm"; readonly yes: boolean }
  /** Write the `/schedule` panel's own state (its arm/answer, cron-tool S5). */
  | { readonly kind: "setSchedulesState"; readonly state: SchedulesState }
  /**
   * `o` in `/workflow`: read ONE step execution's prompt/report from the log
   * (docs/feat/workflows-ui.md D3/D1). The identity is the PANEL's decision and
   * the generation is the one the key landed in — the answer is dropped when the
   * panel closed or another opened meanwhile.
   */
  | {
      readonly kind: "workflowDetail";
      readonly runId: string;
      readonly stepId: string;
      readonly startedGen: number;
    }
  /** `r` in `/workflow`: re-run the selected step (`rerun_step`). */
  | {
      readonly kind: "workflowRerun";
      readonly runId: string;
      readonly stepId: string;
      readonly startedGen: number;
    }
  /** Switch to another session (the panel already closed). */
  | { readonly kind: "switchTo"; readonly id: string; readonly reopen: boolean }
  /** Write the `/model` picker's own state (its cursor and filter). */
  | { readonly kind: "setModelPanel"; readonly state: ModelPickerState }
  /** `/model`'s Enter: switch this session's model; the panel closes when it lands. */
  | { readonly kind: "setModel"; readonly pick: ModelPick }
  /** Tab in the «Model | Profile» picker (docs/feat/model-providers-s4.md D6). */
  | { readonly kind: "setPickerTab"; readonly tab: PickerTab }
  /** The Profile tab's Enter: switch this session's profile; the panel closes when it lands. */
  | { readonly kind: "setProfile"; readonly name: string | null; readonly label: string }
  /** Delete a session, then refresh the panel if it is still the same one. */
  | {
      readonly kind: "sessionsDelete";
      readonly id: string;
      /** The panel generation when the key landed: a newer one means "closed". */
      readonly startedGen: number;
    }
  | { readonly kind: "killJob"; readonly id: string }
  | { readonly kind: "killChild"; readonly id: string }
  /** Drop one scheduled wake (`session/schedule_delete`, cron-tool S5): the dock's `x`. */
  | { readonly kind: "deleteSchedule"; readonly id: string }
  /** `s` in `/apps`: take one app offline (`session/app_unpublish`). */
  | { readonly kind: "unpublishApp"; readonly app: string }
  /** `y` in `/apps`: publish an offline app again (`session/app_republish`). */
  | { readonly kind: "republishApp"; readonly app: string }
  /** `u` in `/apps`: stop keeping an app updated (`session/app_sync`). */
  | { readonly kind: "stopAppSync"; readonly app: string }
  /** The `/apps` question: asked (`confirm`), or answered / dropped (absent). */
  | { readonly kind: "setAppsConfirm"; readonly confirm?: AppsConfirm }
  /** `c` in `/previews`: copy a shared one's link (`session/preview_link`). */
  | { readonly kind: "copyPreviewLink"; readonly row: PreviewRow }
  /** `s` in `/previews`: take one down (`session/preview_stop`). */
  | { readonly kind: "stopPreview"; readonly row: PreviewRow }
  | { readonly kind: "setDock"; readonly state: DockState }
  | { readonly kind: "fieldSet"; readonly text: string }
  | { readonly kind: "fieldReset" }
  /** Ctrl+T from the input: the same toggle `/agents` runs. */
  | { readonly kind: "toggleAgents" }
  /** Esc with an upload in flight: abort it, the chips stay. */
  | { readonly kind: "cancelUpload" }
  | { readonly kind: "toggleExpandAll" }
  /** Palette Up/Down: move the highlight by `step` rows (wrapping). */
  | { readonly kind: "moveCommandSel"; readonly step: -1 | 1 }
  /** Run the highlighted palette command by NAME (the App resolves it). */
  | { readonly kind: "runCommand"; readonly name: string }
  | { readonly kind: "pushNotice"; readonly text: Notice }
  // --- the line-editing tail (S12, `line-layer.ts`): what a chunk every layer
  // above passed does to the input line. Each is one call on the line editor
  // or one App setter; the decision (which one, with what) is already taken.
  | { readonly kind: "fieldInsert"; readonly text: string }
  | { readonly kind: "fieldDeleteBack" }
  | { readonly kind: "fieldDeleteForward" }
  | { readonly kind: "fieldDeleteWord"; readonly dir: -1 | 1 }
  | { readonly kind: "fieldMoveCursor"; readonly delta: -1 | 1; readonly extend: boolean }
  | { readonly kind: "fieldMoveWord"; readonly dir: -1 | 1; readonly extend: boolean }
  | { readonly kind: "fieldMoveLine"; readonly edge: "start" | "end"; readonly extend: boolean }
  | { readonly kind: "fieldMoveVertical"; readonly dir: -1 | 1; readonly extend: boolean }
  /** Write the history walk's position and saved draft (the App's refs). */
  | { readonly kind: "setHistoryCursor"; readonly index: number; readonly draft: string }
  /** DOWN at the draft slot: onto the pill / back into the list (`downToDock`). */
  | { readonly kind: "dockDown" }
  /** PgUp / PgDn: scroll the transcript (`applyScroll` on the live offset). */
  | { readonly kind: "scroll"; readonly dir: "pageUp" | "pageDown" }
  /** Ctrl+V in the main input: read the clipboard, route it as an attachment. */
  | { readonly kind: "pasteClipboard" }
  | { readonly kind: "submit"; readonly text: string }
  /** Backspace on an empty input with chips: drop the last chip. */
  | { readonly kind: "removeLastChip" }
  /** ↑ on an empty input: take this queued row back to edit (docs/feat/queue-unqueue.md). */
  | { readonly kind: "pullBackQueued"; readonly id: string; readonly text: string }
  // --- voice dictation (docs/feat/voice-dictation.md). The key layer only
  // DECIDES; `useVoice` owns the child and the reducer does the rest.
  /** Start a dictation, or finish the running one (one key, two meanings). */
  | { readonly kind: "voiceToggle" }
  /** Enter while dictating: transcribe and insert. Never sends. */
  | { readonly kind: "voiceFinish" }
  /** Esc while dictating: discard it and leave the agent's turn alone. */
  | { readonly kind: "voiceCancel" }
  /** Esc while the conversation mode speaks: stop the speech only, never the turn. */
  | { readonly kind: "voiceStopSpeech" }
  /** The direct conversation key (`voice.conversationKey`): the mode on or off. */
  | { readonly kind: "voiceConversationToggle" };
