/**
 * The phone's Model sheet view-model (docs/feat/model-providers-s2.md D6,
 * variant 3 «Albero»). Pure and React-free (AGENTS §7): it maps a
 * `session/models` answer through the ONE shared rule (`@tentacle/client`
 * `model-catalogue.ts`, the TUI's too) to heads and rows, and decides when a
 * tap may switch. `ModelSheet.tsx` only draws it; the controller only sends
 * the pick of the row tapped.
 */
import {
  type CatalogueGroup,
  type CatalogueRow,
  type ModelPick,
  catalogueGroups,
  collapse,
  displayLine,
  filterGroups,
  isCurrent,
  pickFor,
  stateWords,
} from "@tentacle/client";
import type { ModelsResult } from "@tentacle/protocol";
import type { ProfileSheetState, ProfileSheetView } from "./profile-picker.ts";
import { NOT_CONNECTED, SESSION_ENDED, WAITS_FOR_TURN } from "./session-commands.ts";

/** The sheet's own state, held by the controller; `null` there = closed. */
export interface ModelSheetState {
  /** The daemon's answer; `null` while the first one is on its way. */
  readonly result: ModelsResult | null;
  readonly filter: string;
  /** A pick was sent and has not answered. */
  readonly choosing: boolean;
  /** The last failure (the read, or a refused switch), shown inline; null = none. */
  readonly error: string | null;
  /** The segment shown (docs/feat/model-providers-s4.md D7); absent = Model. */
  readonly tab?: "model" | "profile";
  /** The Profile segment's state; absent = this session has no Profile segment. */
  readonly profiles?: ProfileSheetState;
}

export interface ModelSheetInput {
  readonly state: ModelSheetState;
  readonly link: "up" | "down";
  readonly turnRunning: boolean;
  readonly ended: boolean;
}

export type ModelSheetItem =
  | {
      readonly kind: "head";
      readonly key: string;
      readonly name: string;
      readonly local: boolean;
      /** `local · 4 models`, or the state words (`asking…`, `no key, not asked — …`). */
      readonly footnote: string;
      readonly hint?: string;
    }
  | {
      readonly kind: "row";
      readonly key: string;
      /** Index into `ModelSheetView.picks`: what a tap on this row sends. */
      readonly index: number;
      readonly title: string;
      /** id (for an alias row) · window · images · description; "" = none. */
      readonly detail: string;
      readonly inUse: boolean;
      /** An alias row is two lines (its id under it). */
      readonly tall: boolean;
    }
  | { readonly kind: "more"; readonly key: string; readonly text: string };

export interface ModelSheetView {
  readonly items: readonly ModelSheetItem[];
  readonly picks: readonly ModelPick[];
  /** Why no row may be tapped now (every row dimmed), or null. */
  readonly refusal: string | null;
  /** The first answer has not come yet. */
  readonly asking: boolean;
  /** Rows answer a tap (no refusal, no pick in flight). */
  readonly enabled: boolean;
  readonly error: string | null;
  /** The filter field's text. */
  readonly filter: string;
  /** The segment shown, and the Profile segment's view (S4 D7); set by the controller. */
  readonly tab?: "model" | "profile";
  /** Absent = no Profile segment (the session cannot switch profiles). */
  readonly profiles?: ProfileSheetView;
}

export const MODELS_ASKING = "Asking…";

/** Why a pick cannot be sent now — the Commands sheet's turn-bound words, in their order. */
export function modelRefusal(input: Omit<ModelSheetInput, "state">): string | null {
  if (input.ended) {
    return SESSION_ENDED;
  }
  if (input.link === "down") {
    return NOT_CONNECTED;
  }
  if (input.turnRunning) {
    return WAITS_FOR_TURN;
  }
  return null;
}

function windowWord(tokens: number | undefined): string | undefined {
  if (tokens === undefined || tokens <= 0) {
    return undefined;
  }
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

function rowDetail(row: CatalogueRow): string {
  return [
    row.alias !== undefined ? displayLine(row.id) : undefined,
    windowWord(row.contextWindow),
    row.images === true ? "image" : undefined,
    row.description !== undefined ? displayLine(row.description) : undefined,
  ]
    .filter((part): part is string => part !== undefined && part !== "")
    .join(" · ");
}

function footnote(group: CatalogueGroup): string {
  const words = stateWords(group);
  if (words !== undefined) {
    return words;
  }
  const count = group.models.length;
  return `${group.local ? "local" : "cloud"} · ${count} ${count === 1 ? "model" : "models"}`;
}

export function modelSheetView(input: ModelSheetInput): ModelSheetView {
  const { state } = input;
  const refusal = modelRefusal(input);
  const enabled = refusal === null && !state.choosing && state.result !== null;
  const result = state.result;
  if (result === null) {
    return {
      items: [],
      picks: [],
      refusal,
      asking: true,
      enabled,
      error: state.error,
      filter: state.filter,
    };
  }
  const items: ModelSheetItem[] = [];
  const picks: ModelPick[] = [];
  const shown = collapse(filterGroups(catalogueGroups(result), state.filter), state.filter, result);
  for (const { group, rows, more } of shown) {
    const name = displayLine(group.provider);
    items.push({
      kind: "head",
      key: `head:${group.provider}`,
      name,
      local: group.local,
      footnote: footnote(group),
      ...(group.hint !== undefined ? { hint: displayLine(group.hint) } : {}),
    });
    // Aliases first, then the discovered ids (D6), each in the daemon's order.
    const ordered = [
      ...rows.filter((row) => row.alias !== undefined),
      ...rows.filter((row) => row.alias === undefined),
    ];
    for (const row of ordered) {
      const index = picks.length;
      picks.push(pickFor(group, row, result));
      items.push({
        kind: "row",
        key: `row:${group.provider}:${row.alias ?? ""}:${row.id}`,
        index,
        title: displayLine(row.alias ?? row.id),
        detail: rowDetail(row),
        inUse: isCurrent(group, row, result),
        tall: row.alias !== undefined,
      });
    }
    if (more > 0) {
      items.push({
        kind: "more",
        key: `more:${group.provider}`,
        text: `${more} more · type to filter`,
      });
    }
  }
  return {
    items,
    picks,
    refusal,
    asking: false,
    enabled,
    error: state.error,
    filter: state.filter,
  };
}

/**
 * The pick a tap on the row `key` sends, or `undefined` when the tap does
 * nothing. The ROW'S KEY, never its position: the waited answer (`wait: true`)
 * adds rows to a group between the render and the tap and shifts every later
 * row, so an index would send a different model than the one under the finger.
 */
export function pickForKey(view: ModelSheetView, key: string): ModelPick | undefined {
  if (!view.enabled) {
    return undefined;
  }
  const row = view.items.find((item) => item.kind === "row" && item.key === key);
  return row === undefined || row.kind !== "row" ? undefined : view.picks[row.index];
}

/** What a failed read or switch says (one line; never a stack). */
export function modelErrorText(error: unknown, action: "read" | "switch"): string {
  const message = error instanceof Error ? error.message : String(error);
  const line = displayLine(message);
  const lead = action === "read" ? "Could not list the models" : "The switch was refused";
  return line === "" ? `${lead}.` : `${lead}: ${line}`;
}
