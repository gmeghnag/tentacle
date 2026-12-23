import { isApprovalScrollKey, stepApprovalScroll } from "../approval-scroll.ts";
import { backgroundCount } from "../background-view.ts";
import { ctrlCQuitStep } from "../commands.ts";
import { pastePlan, sanitizePasted, stepPaste } from "../paste.ts";
import { isArmed, isTyping, stepPermissionKey } from "../permission-reply.ts";
import { permissionView } from "../permission-ui.ts";
/**
 * The dialog layers (docs/feat/app-decomposition.md S3): the permission prompt,
 * Ctrl+C, and bracketed paste — in that precedence order, which is load-bearing:
 *
 * - **permission** — while the dialog is up, keys drive IT and nothing else.
 *   Inside the reply field a bracketed paste goes to the field (never the hidden
 *   main input, never read as `y`/`n`). Everything else is
 *   `stepPermissionKey`'s decision (`permission-reply.ts`); this only maps it to
 *   effects. Ctrl+C there is "stop the turn", not "deny".
 * - **ctrlC** — `ctrlCQuitStep` (`commands.ts`): an idle Ctrl+C with background
 *   children or jobs asks before losing them. It reads the LIVE refs (a child
 *   that finished this tick is not lost by a stale frame).
 * - **paste** — bracketed paste is captured BEFORE the escape-abort layers,
 *   because a paste's leading ESC can look like Escape. Runs idle or mid-turn,
 *   so text can be pasted into a queued task too.
 */
import type { KeyLayer, LayerStep } from "./contract.ts";
import { consumed } from "./contract.ts";
import type { KeyEffect } from "./effects.ts";

/** 4. The permission dialog owns every key while it is up. */
export const permissionLayer: KeyLayer = {
  name: "permission",
  step: (snap): LayerStep => {
    if (snap.permission.pending === null) {
      return { effects: [], verdict: "pass", carry: "" };
    }
    const mode = snap.permission.mode();
    // The open reply field takes a bracketed paste (sanitized, clipped), never
    // the hidden main field, and never read as y/n keys.
    if (mode.mode === "reply") {
      const paste = stepPaste(snap.pasteBuffer(), snap.char);
      if (paste.consumed) {
        const effects: KeyEffect[] = [
          { kind: "setPasteBuffer", buffer: paste.buffer },
          paste.buffer !== null ? { kind: "armPasteTimeout" } : { kind: "clearPasteTimeout" },
        ];
        if (paste.text !== undefined) {
          const clean = sanitizePasted(paste.text);
          if (clean !== "") {
            // The App inserts through `insertReply` (it clips to the request's
            // `maxChars`); the pure layer only decides WHAT text and WHERE.
            effects.push({ kind: "insertReply", text: clean });
          }
        }
        return { effects, verdict: "consumed", carry: "" };
      }
    }
    // The danger step's word is TYPED: a paste is consumed and dropped.
    if (mode.mode === "danger") {
      const paste = stepPaste(snap.pasteBuffer(), snap.char);
      if (paste.consumed) {
        return {
          effects: [
            { kind: "setPasteBuffer", buffer: paste.buffer },
            paste.buffer !== null ? { kind: "armPasteTimeout" } : { kind: "clearPasteTimeout" },
          ],
          verdict: "consumed",
          carry: "",
        };
      }
    }
    const now = Date.now();
    const step = stepPermissionKey(mode, snap.char, snap.key, {
      menu: snap.permission.menu,
      now,
      selected: snap.permission.selected,
      maxChars: snap.replyMaxChars,
      // The arming window (docs/fix/quit-enter-ask.md): a key typed for the main
      // input as the dialog appeared must not approve the call. Real time, read
      // here (the router has no clock seam): the stamp is a live ref.
      armed: isArmed(snap.permission.quietSince(), now),
      platform: snap.platform,
    });
    const { state, action } = step;
    const effects: KeyEffect[] = [];
    // A `workflow_approve` list taller than the dialog is SCROLLED here, before
    // the key reaches the menu (docs/fix/workflow-approve-detail.md D2): the
    // list is never cut, so the person reads it a window at a time. Only in menu
    // mode (in the reply field those keys are text), and Space/PgUp/PgDn take no
    // other meaning there. Nothing gates the answer: Yes is always allowed (the
    // owner's decision), so the scroll decides what is on screen only.
    if (
      mode.mode === "menu" &&
      snap.permission.pending?.kind === "workflow_approve" &&
      isApprovalScrollKey(snap.char, snap.key)
    ) {
      const view = permissionView(
        snap.permission.pending,
        null,
        snap.columns,
        snap.permission.approvalScroll(),
      );
      const step = stepApprovalScroll(
        snap.permission.approvalScroll(),
        snap.char,
        snap.key,
        view.detailTotal,
        view.detailWindow,
      );
      if (step.taken) {
        if (step.scroll !== snap.permission.approvalScroll()) {
          effects.push({ kind: "approvalScroll", scroll: step.scroll });
        }
        return { effects, verdict: "consumed", carry: "" };
      }
    }
    if (isTyping(mode, step, snap.char, snap.key)) {
      effects.push({ kind: "permissionTyped", at: now });
    }
    if (state !== mode) {
      effects.push({ kind: "setReplyMode", mode: state });
    }
    switch (action.kind) {
      case "stop":
        // "Stop everything", not "I refuse this command": no deny goes out (over
        // RPC it would race the cancel and show a false "denied" on every device).
        effects.push({ kind: "permissionStop" });
        break;
      case "select":
        effects.push({ kind: "permissionSelect", index: action.index });
        break;
      case "answer":
        effects.push({ kind: "permissionAnswer", response: action.response });
        break;
      case "pasteClipboard":
        effects.push({ kind: "pasteReply" });
        break;
      default:
        break;
    }
    return { effects, verdict: "consumed", carry: "" };
  },
};

/** 5. Ctrl+C: one decision (`ctrlCQuitStep`), read from the live refs. */
export const ctrlCLayer: KeyLayer = {
  name: "ctrlC",
  step: (snap): LayerStep => {
    if (!(snap.key.ctrl && snap.char === "c")) {
      return { effects: [], verdict: "pass", carry: "" };
    }
    const agents = backgroundCount(snap.subagents());
    const others = snap.othersOnSession();
    const jobs = snap.detachOnQuit ? 0 : snap.jobRows().length;
    const step = ctrlCQuitStep({
      running: snap.running(),
      exitPending: snap.exitPending(),
      detaches: snap.detachOnQuit,
      others,
      agents,
      jobs,
    });
    if (step === "confirm") {
      // The dialog is NOT built here: it must name EVERY reason, the other
      // clients on the session included, and only `othersOnSession` can tell
      // how many there are now (a phone may have attached since the last probe).
      // `quitRequest` is the ONE entry point that probes first and then asks
      // (`useQuitClear`), so the `y` closes what the question actually named.
      // No dialog over a running turn (`ctrlCQuitStep`'s "stop" branch), and a
      // RUN TUI with others still leaves at once (below).
      return consumed({ kind: "quitRequest" });
    }
    // No abort handle (the turn is already settling) → nothing to stop: quit.
    if (step === "exit" || !snap.abortable()) {
      // With another terminal attached a Ctrl+C only DETACHES: no dialog, and
      // never a close-for-all (the typed `/quit` path would ask).
      return consumed({ kind: others > 0 ? "exit" : "quitRequest" });
    }
    return consumed({ kind: "abortTurn" });
  },
};

/** 6. Bracketed paste, before the escape-abort layers (a paste's ESC is not Esc). */
export const pasteLayer: KeyLayer = {
  name: "paste",
  step: (snap): LayerStep => {
    const paste = stepPaste(snap.pasteBuffer(), snap.char);
    if (!paste.consumed) {
      return { effects: [], verdict: "pass", carry: "" };
    }
    const effects: KeyEffect[] = [
      { kind: "setPasteBuffer", buffer: paste.buffer },
      // Still inside a paste → arm the recovery timer; finished → disarm it.
      paste.buffer !== null ? { kind: "armPasteTimeout" } : { kind: "clearPasteTimeout" },
    ];
    if (paste.text !== undefined) {
      const clean = sanitizePasted(paste.text);
      // An open reply field takes it, never the hidden main field; behind a
      // panel the (hidden) input takes nothing. An EMPTY paste is what Windows
      // Terminal sends for an image-only clipboard: ask for the image.
      const plan = pastePlan({
        clean,
        replyOpen: false,
        panelOpen: snap.panel !== null,
      });
      if (plan.kind === "text") {
        effects.push({ kind: "routeAttach", text: clean });
      } else if (plan.kind === "image") {
        effects.push({ kind: "pasteClipboardImage" });
      }
    }
    return { effects, verdict: "consumed", carry: "" };
  },
};
