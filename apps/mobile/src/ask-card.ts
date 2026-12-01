/**
 * The view-model of THE ask component (docs/fix/mobile-ask-surfaces.md D3), the
 * same card in the session sheet and on the workflow run screen. Pure: it maps
 * the sheet's `asking` state plus the origin to what `AskCard.tsx` draws; the
 * component owns colours, glyph art and spacing only.
 *
 * Trust: `origin` words are pod-supplied display text. The glyph comes from the
 * origin's `kind`, never from the text.
 */
import { type AskOrigin, originWords } from "@tentacle/client";
import { LEASE_DEFAULT_MINUTES, parseLeaseMinutes } from "@tentacle/core";
import { type CommandPreview, commandPreview } from "./command-preview.ts";
import type { SheetOptionId, SheetState } from "./permission-sheet.ts";

export type AskGlyph =
  | "mascot"
  | "arrow.triangle.branch"
  | "point.topleft.down.to.point.bottomright.curvepath";

export interface AskCtx {
  readonly origin: AskOrigin;
  /** Monospace columns that fit the command box. */
  readonly cols: number;
  /** Milliseconds since the ask appeared; null when unknown. */
  readonly ageMs: number | null;
  /** The session's auto-accept link exists (offer the toggle in the menu). */
  readonly hasAutoAccept: boolean;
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
  readonly id: "allow_always" | "reply" | "auto_accept";
  readonly label: string;
}

export type AskCardView =
  | {
      readonly kind: "asking";
      readonly origin: {
        readonly glyph: AskGlyph;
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

export function glyphFor(origin: AskOrigin): AskGlyph {
  switch (origin.kind) {
    case "main":
      return "mascot";
    case "subagent":
      return "arrow.triangle.branch";
    case "workflow":
      return "point.topleft.down.to.point.bottomright.curvepath";
  }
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
  if (has("reply") && !question) {
    menu.push({ id: "reply", label: label("reply", "") });
  }
  if (ctx.hasAutoAccept) {
    menu.push({ id: "auto_accept", label: "Auto-accept" });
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
      glyph: glyphFor(ctx.origin),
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
