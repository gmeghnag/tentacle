/**
 * The view-model of THE ask component (docs/fix/mobile-ask-surfaces.md D3), the
 * same card in the session sheet and on the workflow run screen. Pure: it maps
 * the sheet's `asking` state plus the origin to what `AskCard.tsx` draws; the
 * component owns colours and spacing only.
 *
 * Trust: `origin` words are pod-supplied display text, shown as words only (no
 * glyph, no colour decision). The asker line comes from the origin's `kind`,
 * never from the text (docs/feat/ask-asker-line.md).
 */
import { type AskOrigin, askerLine, originWords } from "@tentacle/client";
import {
  LEASE_DEFAULT_MINUTES,
  type PermissionRequest,
  browserHardWords,
  parseLeaseMinutes,
} from "@tentacle/core";
import type { SessionCapabilitiesWire } from "@tentacle/protocol";
import { browserAutoSwitch } from "./browser-view.ts";
import { type CommandPreview, commandPreview } from "./command-preview.ts";
import { sanitizeDisplay } from "./display-text.ts";
import type { SheetOptionId, SheetState } from "./permission-sheet.ts";
import { couldnt } from "./phone-wording.ts";
import type { SwitchPhase } from "./session-info.ts";

export interface AskCtx {
  readonly origin: AskOrigin;
  /**
   * Another asker exists in this session (a sub-agent row, a workflow run):
   * only then does a main-agent ask name itself (ask-asker-line's rule).
   */
  readonly othersExist: boolean;
  /** Monospace columns that fit the command box. */
  readonly cols: number;
  /** Milliseconds since the ask appeared; null when unknown. */
  readonly ageMs: number | null;
  /** The session's switches, read live (the ask's own row and its `…` menu). */
  readonly switches: AskSwitchCtx;
}

/** What the ask's switch row reads (docs/feat/browser-ask-switch.md D2). */
export interface AskSwitchCtx {
  /** The daemon's live switches, or undefined (none reported). */
  readonly caps: SessionCapabilitiesWire | undefined;
  readonly phase: SwitchPhase;
  /** The session's shared auto-accept link exists. */
  readonly hasAutoAccept: boolean;
  /** ...and is shared by this computer (else it is a ghost). */
  readonly autoAcceptShared: boolean;
  /** ...and is on now. */
  readonly autoAcceptOn: boolean;
  /** A refused browser switch, from the session's info controller. */
  readonly error: string | null;
}

/**
 * The ask's ONE trailing switch (docs/feat/browser-ask-switch.md D2): the
 * generic auto-accept for every other ask, and for a `browser_action` the
 * browser's own — because the generic switch never answers one. `null`: no row.
 */
export interface AskSwitchRow {
  readonly kind: "generic" | "browser";
  readonly text: string;
  readonly on: boolean;
  /** A flip can send; false draws a disabled switch (a hard ask, a locked one). */
  readonly interactive: boolean;
  /** The `…` entry that flips it, when one is offered. */
  readonly menu: { readonly id: "auto_accept" | "browser_auto"; readonly label: string } | null;
}

/**
 * The ask's trailing switch, by the ask's kind and the session's live switches.
 * A hard browser ask says WHY it always asks, and its switch is a ghost — the
 * owner's rule: the browser switch never answers a payment or a secret.
 */
export function askSwitchRow(
  req: Pick<PermissionRequest, "kind" | "browserHard">,
  ctx: AskSwitchCtx,
): AskSwitchRow | null {
  if (req.kind !== "browser_action") {
    if (!ctx.hasAutoAccept) {
      return null;
    }
    return {
      kind: "generic",
      text: ctx.autoAcceptShared
        ? "Auto-accept · this session, on every device · includes desktop control"
        : "Auto-accept · not shared by this computer — update tentacle",
      on: ctx.autoAcceptOn,
      interactive: ctx.autoAcceptShared,
      menu: { id: "auto_accept", label: "Auto-accept" },
    };
  }
  const auto = browserAutoSwitch(ctx.caps, ctx.phase);
  if (auto === null) {
    // No browser on this host (an old daemon): the generic switch never answers
    // a browser ask, so no row is drawn at all rather than a switch that lies.
    return null;
  }
  const words = browserHardWords(req.browserHard);
  if (words !== null) {
    return {
      kind: "browser",
      text: `Browser · always asks: ${words} — the switch never answers it`,
      on: auto.on,
      interactive: false,
      menu: null,
    };
  }
  return {
    kind: "browser",
    text:
      ctx.error === null
        ? "Browser · act without asking · this session"
        : couldnt("switch", sanitizeDisplay(ctx.error)),
    on: auto.on,
    interactive: auto.interactive,
    menu: auto.interactive ? { id: "browser_auto", label: "Browser · act without asking" } : null,
  };
}

export interface AskAction {
  /**
   * `reply` only for a remote question, whose answer IS the reply (a2a-client C10);
   * `desktop_lease` for a desktop action that may lend its window for 10 minutes
   * (docs/feat/desktop-control-d4b.md).
   */
  readonly optionId: "reject_once" | "allow_once" | "desktop_lease" | "reply";
  readonly label: string;
  /**
   * The accent capsule — the LAST action, never Deny/Skip. The view-model decides
   * it here rather than the component guessing from an option id (d4b: a third,
   * equally approving action means "not the deny one" no longer picks one out).
   */
  readonly primary: boolean;
  /**
   * The lease's minutes field is invalid or empty (docs/feat/desktop-control-d4c.md
   * OD5): the button is drawn disabled, and the caption says why in words.
   */
  readonly disabled?: true;
}

export interface AskMenuItem {
  readonly id: "allow_always" | "reply" | "auto_accept" | "browser_auto" | "desktop_whole_pc";
  readonly label: string;
}

export type AskCardView =
  | {
      readonly kind: "asking";
      readonly origin: {
        /** The asker line in words, or null when it says nothing (a lone main). */
        readonly asker: string | null;
        /** The one-word label a queue row uses (never the header's line). */
        readonly lead: string;
        readonly rest: string;
        readonly age: string | null;
      };
      readonly title: string;
      readonly preview: CommandPreview | null;
      readonly armed: boolean;
      /**
       * Deny first, Allow once last (Deny is never the primary look). A remote
       * question: Skip, then «Answer…» when a reply is bound (else Skip alone).
       * A desktop action that offers the lease: Deny · Allow once · Allow 10 min
       * (the owner's 1b order).
       */
      readonly actions: readonly AskAction[];
      /**
       * One dim line under the actions (a desktop ask's lease, d4b); `null` when
       * there is nothing to explain. Never for a hard ask (its title says
       * «asked every time»).
       */
      readonly caption: string | null;
      /**
       * The lease's MINUTES field (d4c OD5) beside «Allow n min»: its text and
       * whether it is a lease length. `null` when the ask offers no field (a
       * pod's ask, a hard ask, any other kind) — the fixed «Allow 10 min».
       */
      readonly leaseField: { readonly text: string; readonly valid: boolean } | null;
      /** The rare options behind `…`; null when there are none (no `…`). */
      readonly menu: readonly AskMenuItem[] | null;
      readonly alsoAsked: string | null;
    }
  | { readonly kind: "returned"; readonly text: string; readonly notice: string };

/** `12s` / `3m` / `1h`. */
export function askAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) {
    return `${s}s`;
  }
  if (s < 3600) {
    return `${Math.floor(s / 60)}m`;
  }
  return `${Math.floor(s / 3600)}h`;
}

export function askCard(state: SheetState, ctx: AskCtx): AskCardView | null {
  if (state.kind === "idle") {
    return null;
  }
  if (state.kind === "returned") {
    return { kind: "returned", text: state.text, notice: state.notice };
  }
  const label = (id: SheetOptionId, fallback: string): string =>
    state.options.find((o) => o.optionId === id)?.label ?? fallback;
  const has = (id: SheetOptionId): boolean => state.options.some((o) => o.optionId === id);
  // A remote agent's question (docs/feat/a2a-client.md C10) is never an
  // approval: its answer is the reply, so «Answer…» takes the allow capsule's
  // place and leaves the `…` menu.
  const question = state.request.kind === "question";
  const menu: AskMenuItem[] = [];
  if (has("allow_always")) {
    menu.push({ id: "allow_always", label: label("allow_always", "") });
  }
  // feat/desktop-whole-pc D6: it widens the scope, so it is a deliberate menu
  // pick, never a capsule (and never the Live Activity's Approve).
  if (has("desktop_whole_pc")) {
    menu.push({ id: "desktop_whole_pc", label: label("desktop_whole_pc", "") });
  }
  if (has("reply") && !question) {
    menu.push({ id: "reply", label: label("reply", "") });
  }
  const switchRow = askSwitchRow(state.request, ctx.switches);
  if (switchRow?.menu != null) {
    menu.push(switchRow.menu);
  }
  const words = originWords(ctx.origin);
  const detail = state.request.detail;
  // The actions, then ONE primary (the last: the approving one, or a question's
  // «Answer…») — decided here, so the component never guesses.
  const rawActions: readonly Omit<AskAction, "primary">[] = question
    ? [
        { optionId: "reject_once", label: label("reject_once", "Skip") },
        ...(has("reply") ? [{ optionId: "reply" as const, label: label("reply", "Answer…") }] : []),
      ]
    : [
        { optionId: "reject_once", label: label("reject_once", "Deny") },
        { optionId: "allow_once", label: label("allow_once", "Allow once") },
        ...(has("desktop_lease")
          ? [{ optionId: "desktop_lease" as const, label: label("desktop_lease", "Allow 10 min") }]
          : []),
      ];
  // d4c OD5: with the field, the lease row spells the typed number (always as
  // text — the owner is colour-blind) and is disabled while it is not 1..240.
  const fieldText = has("desktop_lease") ? state.leaseMinutes : undefined;
  const fieldMinutes = fieldText === undefined ? null : parseLeaseMinutes(fieldText);
  const leaseField =
    fieldText === undefined ? null : { text: fieldText, valid: fieldMinutes !== null };
  const actions: AskAction[] = rawActions.map((action, i) => ({
    ...action,
    ...(action.optionId === "desktop_lease" && leaseField !== null
      ? {
          label: `Allow ${leaseField.text === "" ? "…" : leaseField.text} min`,
          ...(leaseField.valid ? {} : { disabled: true as const }),
        }
      : {}),
    primary: i === rawActions.length - 1,
  }));
  return {
    kind: "asking",
    origin: {
      asker: askerLine(ctx.origin, ctx.othersExist),
      lead: words.lead,
      rest: words.rest,
      age: ctx.ageMs === null ? null : askAge(ctx.ageMs),
    },
    title: state.request.title,
    preview:
      detail === undefined || detail === "" ? null : commandPreview(detail, { cols: ctx.cols }),
    armed: state.armed,
    actions,
    // The owner's own words for 1b (d4b D4): the phone HAS a Stop, so this one
    // says «from here». Only when the lease row is really there.
    caption: has("desktop_lease")
      ? leaseField !== null && !leaseField.valid
        ? "Type 1–240 min."
        : `${fieldMinutes ?? LEASE_DEFAULT_MINUTES} min = only this window, only this turn. Stop it from here or the PC.`
      : null,
    leaseField,
    menu: menu.length > 0 ? menu : null,
    alsoAsked: state.alsoAsked.length > 0 ? `Also asked on ${state.alsoAsked.join(", ")}` : null,
  };
}
