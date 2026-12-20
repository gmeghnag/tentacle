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
  DESKTOP_WHOLE_PC_LIMITS,
  type PermissionRequest,
  REPLY_COPY,
  browserHardWords,
  parseFieldValue,
} from "@tentacle/core";
import type { SessionCapabilitiesWire } from "@tentacle/protocol";
import { DANGER_HOLD_MS, DANGER_LINES, type LayoutBand, askLayout } from "./ask-options.ts";
import { browserAutoSwitch } from "./browser-view.ts";
import { type CommandPreview, commandPreview } from "./command-preview.ts";
import { sanitizeDisplay } from "./display-text.ts";
import { type SheetState, fieldOf } from "./permission-sheet.ts";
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
  /** The daemon's option id, opaque: it keys the button and names the answer. */
  readonly optionId: string;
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

export type AskMenuItem =
  | { readonly kind: "option"; readonly optionId: string; readonly label: string }
  | { readonly kind: "auto_accept" | "browser_auto"; readonly label: string };

/** A danger option's row in step 1. */
export interface AskDangerRow {
  readonly optionId: string;
  readonly label: string;
  readonly risk: string;
}

/** The open second step of a danger option (generic-ask D7). */
export interface AskDangerStep {
  readonly optionId: string;
  readonly label: string;
  readonly risk: string;
  readonly lines: readonly string[];
  readonly confirm: string;
  readonly holdMs: number;
  /** A hold that starts now counts. */
  readonly armed: boolean;
}

/**
 * Widening beyond the ask, a gesture of its own (feat/desktop-whole-pc D9, the
 * owner's phone variant B): the scope, its limits, the lengths in view, one button.
 */
export interface AskBand {
  readonly optionId: string;
  readonly title: string;
  readonly detail: string | null;
  readonly choices: readonly {
    readonly value: number;
    /** Carries a ✓ when selected: never told by colour alone. */
    readonly label: string;
    readonly selected: boolean;
  }[];
  /** The button names the scope AND the length it would send. */
  readonly action: string;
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
      /** The capsules, in `askLayout`'s order: the quick deny first, the accent last. */
      readonly actions: readonly AskAction[];
      /** The danger options, each on its own row under a separator. */
      readonly danger: readonly AskDangerRow[];
      /** The open second step; null while the person is on step 1. */
      readonly dangerStep: AskDangerStep | null;
      /** «N more options need a newer tentacle», or null. */
      readonly undrawnNote: string | null;
      /** No allow or deny can be drawn: the card says to answer elsewhere. */
      readonly nothingDrawable: string | null;
      /** The reply field's words. */
      readonly reply: { readonly placeholder: string; readonly send: string };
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
      /** The option whose number is picked, under the answers; null when none is offered. */
      readonly band: AskBand | null;
      /** The rare options behind `…`; null when there are none (no `…`). */
      readonly menu: readonly AskMenuItem[] | null;
      readonly alsoAsked: string | null;
    }
  | { readonly kind: "returned"; readonly text: string; readonly notice: string };

/** `15 min`, `1 hour`, `2 hours`; another unit as it is. */
export function lengthWords(value: number, unit: string): string {
  if (unit !== "min" || value < 60 || value % 60 !== 0) {
    return `${value} ${unit}`;
  }
  return value === 60 ? "1 hour" : `${value / 60} hours`;
}

const WHOLE_PC_GLYPH = "▣";

function bandOf(
  band: LayoutBand | undefined,
  picked: number | undefined,
  kind: PermissionRequest["kind"],
): AskBand | null {
  if (band === undefined || picked === undefined) {
    return null;
  }
  const limits = `${DESKTOP_WHOLE_PC_LIMITS.charAt(0).toUpperCase()}${DESKTOP_WHOLE_PC_LIMITS.slice(1)}.`;
  return {
    optionId: band.optionId,
    title: `${WHOLE_PC_GLYPH} Or: ${band.name.charAt(0).toLowerCase()}${band.name.slice(1)}`,
    detail:
      kind === "desktop_action"
        ? `Every app without asking, while you are at the computer. ${limits}`
        : null,
    choices: band.choices.map((value) => ({
      value,
      label: `${value === picked ? "✓ " : ""}${lengthWords(value, band.unit)}`,
      selected: value === picked,
    })),
    action: `${WHOLE_PC_GLYPH} ${band.name} for ${lengthWords(picked, band.unit)}`,
  };
}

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
  const fieldText = state.leaseMinutes;
  const layout = askLayout(state.options, {
    leaseField: fieldText !== undefined,
    band: state.picked !== undefined,
  });
  const menu: AskMenuItem[] = layout.menu.map((o) => ({
    kind: "option",
    optionId: o.optionId,
    label: o.label,
  }));
  const switchRow = askSwitchRow(state.request, ctx.switches);
  if (switchRow?.menu != null) {
    menu.push({ kind: switchRow.menu.id, label: switchRow.menu.label });
  }
  const words = originWords(ctx.origin);
  const detail = state.request.detail;
  // d4c OD5: with the field, the lease row spells the typed number (always as
  // text — the owner is colour-blind) and is disabled while it is not 1..240.
  const field = fieldOf(state.options);
  const unit = sanitizeDisplay(field?.unit ?? "").slice(0, 16);
  const fieldMinutes =
    fieldText === undefined || field === undefined ? null : parseFieldValue(field, fieldText);
  const leaseField =
    fieldText === undefined ? null : { text: fieldText, valid: fieldMinutes !== null };
  const actions: AskAction[] = layout.capsules.map((capsule) => ({
    optionId: capsule.optionId,
    primary: capsule.accent,
    label:
      capsule.field && leaseField !== null
        ? `Allow ${leaseField.text === "" ? "…" : leaseField.text} ${unit}`
        : capsule.label,
    ...(capsule.field && leaseField !== null && !leaseField.valid
      ? { disabled: true as const }
      : {}),
  }));
  const lends = state.request.kind === "desktop_action" ? field : undefined;
  const open = state.dangerStep;
  const opened =
    open === undefined ? undefined : layout.danger.find((d) => d.optionId === open.optionId);
  const bound = (text: string | undefined, fallback: string): string =>
    sanitizeDisplay(text ?? "").slice(0, 80) || fallback;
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
    danger: layout.danger.map((d) => ({ optionId: d.optionId, label: d.label, risk: d.risk })),
    dangerStep:
      open === undefined || opened === undefined
        ? null
        : {
            optionId: opened.optionId,
            label: opened.label,
            risk: opened.risk,
            lines: DANGER_LINES,
            confirm: opened.confirm,
            holdMs: DANGER_HOLD_MS,
            armed: open.armed,
          },
    undrawnNote: layout.undrawnNote,
    nothingDrawable: layout.nothingDrawable ? "Answer this on another device" : null,
    reply: {
      placeholder: bound(state.options.reply?.placeholder, REPLY_COPY.placeholder),
      send: bound(state.options.reply?.send, REPLY_COPY.send),
    },
    // The owner's own words for 1b (d4b D4): the phone HAS a Stop, so this one
    // says «from here». Only when the lease row is really there.
    caption:
      lends === undefined
        ? null
        : leaseField !== null && !leaseField.valid
          ? `Type ${lends.min}–${lends.max} ${unit}.`
          : `${fieldMinutes ?? lends.default} ${unit} = only this window, only this turn. Stop it from here or the PC.`,
    leaseField,
    band: bandOf(layout.band, state.picked, state.request.kind),
    menu: menu.length > 0 ? menu : null,
    alsoAsked: state.alsoAsked.length > 0 ? `Also asked on ${state.alsoAsked.join(", ")}` : null,
  };
}
