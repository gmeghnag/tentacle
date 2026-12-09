/**
 * The `/model` picker (docs/feat/model-providers-s2.md D5, variant A): the
 * rows, the cursor, the type-to-filter and what Enter picks. Pure — the panel
 * descriptor (`panels/model.ts`) turns a decision into effects and `ListPanel`
 * draws the rows. Grouping, filtering, collapsing, the current mark and the
 * pick are `@tentacle/client`'s `model-catalogue.ts` (one rule for TUI and phone).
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
import { type Notice, warning } from "@tentacle/core";
import type { ModelsResult } from "@tentacle/protocol";
import { formatTokens } from "./format.ts";
import { glyphs } from "./glyphs.ts";
import type { PanelView, PanelViewRow } from "./tree-panel.ts";

export interface ModelPickerState {
  /** Index into the selectable rows (`pickerItems`); heads and notes are skipped. */
  readonly cursor: number;
  readonly filter: string;
}

export const MODEL_PICKER_START: ModelPickerState = { cursor: 0, filter: "" };

export const MODEL_PICKER_HINT = "↑↓ select · enter use · type to filter · esc close";

/** One row Enter can use. */
export interface PickerItem {
  readonly group: CatalogueGroup;
  readonly row: CatalogueRow;
}

type Line =
  | { readonly kind: "head"; readonly text: string }
  | { readonly kind: "note"; readonly text: string }
  | { readonly kind: "item"; readonly item: PickerItem; readonly index: number };

/** The shown lines, in order: group heads, model rows, `+ N more`, hints. */
function lines(data: ModelsResult, filter: string): Line[] {
  const shown = collapse(filterGroups(catalogueGroups(data), filter), filter, data);
  const out: Line[] = [];
  let index = 0;
  for (const { group, rows, more } of shown) {
    const words = stateWords(group);
    out.push({
      kind: "head",
      text: `${displayLine(group.provider)}${words !== undefined ? ` · ${words}` : ""}`,
    });
    if (group.hint !== undefined) {
      out.push({ kind: "note", text: `    ${displayLine(group.hint)}` });
    }
    for (const row of rows) {
      out.push({ kind: "item", item: { group, row }, index });
      index += 1;
    }
    if (more > 0) {
      out.push({ kind: "note", text: `    + ${more} more · type to filter` });
    }
  }
  return out;
}

/** The rows Enter can use, in the order the cursor walks them. */
export function pickerItems(data: ModelsResult | null, filter: string): readonly PickerItem[] {
  if (data === null) {
    return [];
  }
  return lines(data, filter).flatMap((line) => (line.kind === "item" ? [line.item] : []));
}

/** `✓ alias  id  32k · image · description · current` — the in-use mark in text too. */
export function modelRowText(item: PickerItem, data: ModelsResult): string {
  const { group, row } = item;
  const current = isCurrent(group, row, data);
  const facts = [
    row.contextWindow !== undefined ? formatTokens(row.contextWindow) : undefined,
    row.images === true ? "image" : undefined,
    row.description !== undefined ? displayLine(row.description) : undefined,
    current ? "current" : undefined,
  ].filter((part): part is string => part !== undefined);
  const name =
    row.alias !== undefined
      ? `${displayLine(row.alias)}  ${displayLine(row.id)}`
      : displayLine(row.id);
  return `${current ? "✓" : " "} ${name}${facts.length > 0 ? `  ${facts.join(" · ")}` : ""}`;
}

const cut = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;

/** The title: `Model`, or the filter being typed (`Model · filter: qw▏`). */
export function modelPickerTitle(filter: string): string {
  return filter === ""
    ? "Model — this session only"
    : `Model · filter: ${displayLine(filter)}▏ — this session only`;
}

/** The title after the «Model ─ Profile» tabs: the tab already says `Model` (S4 D6). */
export function modelTabTitle(filter: string): string {
  return filter === ""
    ? "this session only"
    : `filter: ${displayLine(filter)}▏ — this session only`;
}

export function modelPickerView(
  data: ModelsResult | null,
  state: ModelPickerState,
  width: number,
  maxBody: number,
): PanelView {
  const title = modelPickerTitle(state.filter);
  if (data === null) {
    return {
      title,
      rows: [{ kind: "note", text: "  asking…", selected: false }],
      hint: MODEL_PICKER_HINT,
      start: 0,
    };
  }
  const all = lines(data, state.filter);
  if (all.length === 0) {
    return {
      title,
      rows: [
        {
          kind: "note",
          text: cut(`  no model matches ${JSON.stringify(state.filter)}`, width),
          selected: false,
        },
      ],
      hint: MODEL_PICKER_HINT,
      start: 0,
    };
  }
  const rows: PanelViewRow[] = all.map((line) => {
    if (line.kind !== "item") {
      return { kind: line.kind, text: cut(line.text, width), selected: false };
    }
    const selected = line.index === state.cursor;
    return {
      kind: "child",
      text: cut(`${selected ? glyphs().pointer : " "} ${modelRowText(line.item, data)}`, width),
      selected,
    };
  });
  // Keep the cursor's row in view.
  const budget = Math.max(1, maxBody);
  const at = rows.findIndex((row) => row.selected);
  const start =
    rows.length <= budget
      ? 0
      : Math.min(Math.max(0, (at < 0 ? 0 : at) - Math.floor(budget / 2)), rows.length - budget);
  return { title, rows: rows.slice(start, start + budget), hint: MODEL_PICKER_HINT, start };
}

export type ModelPickerAction =
  | { readonly kind: "close" }
  | { readonly kind: "up" }
  | { readonly kind: "down" }
  | { readonly kind: "choose" }
  /** Reserved for the «Model | Profile» control (S4): consumed, does nothing. */
  | { readonly kind: "tab" }
  | { readonly kind: "back" }
  | { readonly kind: "type"; readonly text: string }
  | { readonly kind: "none" };

/** The keys the picker claims. Letters (even `q`) are the filter: only Esc closes. */
export function modelPickerKey(
  input: string,
  key: {
    readonly escape?: boolean;
    readonly upArrow?: boolean;
    readonly downArrow?: boolean;
    readonly return?: boolean;
    readonly tab?: boolean;
    /** → goes to the Profile tab (the tab on the right); owner 2026-12-09. */
    readonly rightArrow?: boolean;
    readonly backspace?: boolean;
    readonly delete?: boolean;
    readonly ctrl?: boolean;
    readonly meta?: boolean;
  },
): ModelPickerAction {
  if (key.escape) {
    return { kind: "close" };
  }
  if (key.upArrow) {
    return { kind: "up" };
  }
  if (key.downArrow) {
    return { kind: "down" };
  }
  if (key.return) {
    return { kind: "choose" };
  }
  if (key.tab || key.rightArrow) {
    return { kind: "tab" };
  }
  if (key.backspace || key.delete) {
    return { kind: "back" };
  }
  if (key.ctrl || key.meta || input === "") {
    return { kind: "none" };
  }
  // Printable only: a pasted control character never reaches the filter.
  const text = displayLine(input);
  return text === "" ? { kind: "none" } : { kind: "type", text };
}

/** The state after a move or an edit; a filter edit puts the cursor on the first match. */
export function modelPickerNext(
  data: ModelsResult | null,
  state: ModelPickerState,
  action: ModelPickerAction,
): ModelPickerState {
  const count = pickerItems(data, state.filter).length;
  switch (action.kind) {
    case "up":
      return count === 0 ? state : { ...state, cursor: (state.cursor - 1 + count) % count };
    case "down":
      return count === 0 ? state : { ...state, cursor: (state.cursor + 1) % count };
    case "type":
      return { cursor: 0, filter: `${state.filter}${action.text}`.slice(0, 64) };
    case "back":
      return { cursor: 0, filter: state.filter.slice(0, -1) };
    default:
      return state;
  }
}

/** The model row at shown line `line` (a click), or undefined for a head or a note. */
export function itemAtLine(
  data: ModelsResult | null,
  filter: string,
  line: number,
): number | undefined {
  if (data === null) {
    return undefined;
  }
  const at = lines(data, filter)[line];
  return at?.kind === "item" ? at.index : undefined;
}

/**
 * Enter while a turn or a compaction runs: refused here, with the words `/model`
 * uses (`model-switch.ts`), and nothing is queued (P10c). The daemon refuses too.
 */
export function modelPickerBusy(running: boolean, compacting: boolean): Notice | undefined {
  if (running) {
    return warning(
      "Model not switched",
      "a turn is running — switch the model after it ends (Esc stops it)",
    );
  }
  return compacting
    ? warning("Model not switched", "a compaction is running — switch the model after it ends")
    : undefined;
}

/** The cursor on the row in use (the picker opens there). */
export function modelPickerOpenAt(data: ModelsResult): ModelPickerState {
  const items = pickerItems(data, "");
  const at = items.findIndex((item) => isCurrent(item.group, item.row, data));
  return { cursor: at < 0 ? 0 : at, filter: "" };
}

/** What Enter sends, or undefined (nothing selectable). */
export function modelPickerChoice(
  data: ModelsResult | null,
  state: ModelPickerState,
): { readonly pick: ModelPick; readonly current: boolean } | undefined {
  if (data === null) {
    return undefined;
  }
  const item = pickerItems(data, state.filter)[state.cursor];
  return item === undefined
    ? undefined
    : { pick: pickFor(item.group, item.row, data), current: isCurrent(item.group, item.row, data) };
}
