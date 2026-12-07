/**
 * The model picker's ONE rule, shared by the TUI and the phone
 * (docs/feat/model-providers-s2.md D4): which groups and rows a
 * `session/models` answer shows, what a filter keeps, how a long group
 * collapses, which row is in use, and what choosing a row sends. Pure: no
 * React, no RPC — each screen maps this to its own look.
 */
import type { ModelsResult } from "@tentacle/protocol";
import type { ModelPick } from "./remote-client.ts";

export type CatalogueGroup = NonNullable<ModelsResult["groups"]>[number];
export type CatalogueRow = CatalogueGroup["models"][number];

/**
 * A server-supplied name as ONE display line: control characters and runs of
 * whitespace become a space; bidi overrides and zero-width characters (which
 * can make an id look like another) are dropped. Display only — the pick keeps
 * the id as the daemon sent it.
 */
export function displayLine(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: replacing them is the point
      .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ")
      .replace(/[​-‏‪-‮⁠-⁩﻿]/g, "")
      .trim()
  );
}

/** At most this many discovered ids per group, unfiltered (S2-OD7). */
export const COLLAPSED_IDS = 5;

/** The group name an older daemon's (or an old-shape file's) one list goes under. */
export const FALLBACK_GROUP = "models";

/**
 * The answer's groups. An older daemon sends none: ONE `models` group from
 * today's fields, the start model first, so the picker still works.
 */
export function catalogueGroups(result: ModelsResult): readonly CatalogueGroup[] {
  if (result.groups !== undefined) {
    return result.groups;
  }
  const entry = result.start.entry;
  return [
    {
      provider: FALLBACK_GROUP,
      local: false,
      state: "ok",
      models: [
        entry !== undefined
          ? { alias: entry, id: result.start.model, contextWindow: result.start.contextWindow }
          : { id: result.start.model, contextWindow: result.start.contextWindow },
        ...result.entries
          .filter((row) => row.name !== entry)
          .map((row) => ({ alias: row.name, id: row.model, contextWindow: row.contextWindow })),
      ],
    },
  ];
}

/** Case-insensitive: the alias, the id or the description holds the text. */
function matches(row: CatalogueRow, needle: string): boolean {
  return [row.alias, row.id, row.description].some(
    (field) => field?.toLowerCase().includes(needle) === true,
  );
}

/** Only the rows the filter keeps; a group left with none is dropped. Blank = all. */
export function filterGroups(
  groups: readonly CatalogueGroup[],
  text: string,
): readonly CatalogueGroup[] {
  const needle = text.trim().toLowerCase();
  if (needle === "") {
    return groups;
  }
  return groups.flatMap((group) => {
    const models = group.models.filter((row) => matches(row, needle));
    return models.length > 0 ? [{ ...group, models }] : [];
  });
}

/** A group as shown: its rows, and how many discovered ids are hidden. */
export interface ShownGroup {
  readonly group: CatalogueGroup;
  readonly rows: readonly CatalogueRow[];
  /** Hidden discovered ids (`+ N more · type to filter`); 0 = none. */
  readonly more: number;
}

/**
 * S2-OD7: unfiltered, a group shows all its aliases plus at most 5 discovered
 * ids; with a filter every match shows. The row in use is never hidden.
 */
export function collapse(
  groups: readonly CatalogueGroup[],
  filter: string,
  result?: ModelsResult,
): readonly ShownGroup[] {
  const filtered = filter.trim() !== "";
  return groups.map((group) => {
    if (filtered) {
      return { group, rows: group.models, more: 0 };
    }
    let ids = 0;
    let more = 0;
    const rows = group.models.filter((row) => {
      if (row.alias !== undefined) {
        return true;
      }
      if (ids < COLLAPSED_IDS || (result !== undefined && isCurrent(group, row, result))) {
        ids += 1;
        return true;
      }
      more += 1;
      return false;
    });
    return { group, rows, more };
  });
}

/**
 * The row is the run's start model (`/model default`). The daemon names it
 * (`startTarget`) so two servers listing one id cannot both be marked (review
 * round 1); an answer without one marks the start only when ONE group is shown
 * (an older daemon, or an old-shape file) — never a guess across servers.
 */
function isStart(group: CatalogueGroup, row: CatalogueRow, result: ModelsResult): boolean {
  const entry = result.start.entry;
  if (entry !== undefined) {
    return row.alias === entry;
  }
  const target = result.startTarget;
  if (target !== undefined) {
    return target.provider === group.provider && target.id === row.id;
  }
  // A start with no entry and no target (a provider name or a plain id): its
  // first row by id, only where there is no second group to confuse it with.
  return catalogueGroups(result).length === 1 && firstById(group, result.start.model) === row;
}

function firstById(group: CatalogueGroup, id: string): CatalogueRow | undefined {
  return group.models.find((row) => row.id === id);
}

/**
 * The row in use: the discovered pair when there is one, else the selected
 * alias, else the start model. An older daemon sends `active` = the id for a
 * discovered pick and no `activeTarget`; that marks no alias row wrongly.
 */
export function isCurrent(group: CatalogueGroup, row: CatalogueRow, result: ModelsResult): boolean {
  const target = result.activeTarget;
  if (target !== undefined) {
    return target.provider === group.provider && target.id === row.id && row.alias === undefined;
  }
  if (result.active !== null) {
    return row.alias === result.active;
  }
  return isStart(group, row, result);
}

/**
 * What choosing the row sends to `session/set_model`: an alias by name, the
 * start model as null, a discovered id as its `{provider, id}` pair.
 */
export function pickFor(group: CatalogueGroup, row: CatalogueRow, result: ModelsResult): ModelPick {
  if (row.alias !== undefined) {
    return row.alias === result.start.entry ? null : row.alias;
  }
  if (group.provider === FALLBACK_GROUP && result.groups === undefined) {
    return null;
  }
  if (result.start.entry === undefined && isStart(group, row, result)) {
    return null;
  }
  return { provider: group.provider, id: row.id };
}

/** `/model <word>` (S2-OD9): what the typed word names. */
export type TypedPick =
  | { readonly kind: "pick"; readonly pick: ModelPick }
  | { readonly kind: "ambiguous"; readonly providers: readonly string[] }
  | { readonly kind: "unknown" };

/**
 * An alias wins; else the id when exactly one group lists it; two groups →
 * ambiguous (use the picker); none → unknown.
 */
export function resolveTyped(result: ModelsResult, text: string): TypedPick {
  const word = text.trim();
  const groups = catalogueGroups(result);
  if (result.entries.some((entry) => entry.name === word)) {
    return { kind: "pick", pick: word === result.start.entry ? null : word };
  }
  const listing = groups.flatMap((group) => {
    const row = group.models.find((candidate) => candidate.id === word);
    return row === undefined ? [] : [{ group, row }];
  });
  const [only, ...rest] = listing;
  if (only === undefined) {
    return { kind: "unknown" };
  }
  if (rest.length > 0) {
    return { kind: "ambiguous", providers: listing.map((hit) => hit.group.provider) };
  }
  return { kind: "pick", pick: pickFor(only.group, only.row, result) };
}

/**
 * The words a group head adds after its name — state never by colour (P10c).
 * `undefined` for a group that answered.
 */
export function stateWords(group: CatalogueGroup): string | undefined {
  switch (group.state) {
    case "asking":
      return "asking…";
    case "no-key":
      return group.keyVariable !== undefined
        ? `no key, not asked — set ${group.keyVariable}`
        : "no key, not asked";
    case "unreachable":
      return "not reachable — its aliases stay listed";
    default:
      return undefined;
  }
}
