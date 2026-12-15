/**
 * The Profile tab of the «Model | Profile» picker (docs/feat/model-providers-s4.md
 * D6, mockup variant B): the rows, the cursor, what Enter picks, `/profile
 * <name>`'s lookup and every notice. Pure — `panels/model.ts` turns a decision
 * into effects, `ListPanel` draws the rows and the tabs.
 */
import { type Notice, info, warning } from "@tentacle/core";
import type { ProfilesResult, SetProfileResult } from "@tentacle/protocol";
import { oneLine } from "./commands.ts";
import { glyphs } from "./glyphs.ts";
import { COMPACT_IN_PROGRESS, TURN_IN_PROGRESS } from "./model-switch.ts";
import type { PanelView, PanelViewRow } from "./tree-panel.ts";

/** The picker's two tabs (P10b): one panel, Tab switches. */
export type PickerTab = "model" | "profile";

export const PICKER_TAB_LABELS = ["Model", "Profile"] as const;

/** The control in the title rule: both labels, the active one drawn reversed. */
export function pickerTabs(tab: PickerTab): NonNullable<PanelView["tabs"]> {
  return { labels: PICKER_TAB_LABELS, active: tab === "model" ? 0 : 1 };
}

export const PROFILE_PICKER_HINT = "↑↓ select · enter use · tab model · esc close";

/** The pod's refusal, as `RemoteSession` words it (it sends nothing). */
export const PROFILES_POD = "profiles can't be switched in a container session";

/** The Profile tab's own state (S4-OD10): kept while the Model tab is shown. */
export interface ProfileTabState {
  /** The last `session/profiles` answer; null while the first one is out. */
  readonly result: ProfilesResult | null;
  /** Why there is no list (an older daemon, a refusal): shown in place of rows. */
  readonly error?: string;
  /** Index into `result.profiles`. */
  readonly cursor: number;
}

export const PROFILE_TAB_START: ProfileTabState = { result: null, cursor: 0 };

/** The tab state on a fresh answer: the cursor opens on the session's profile. */
export function profileTabLoaded(result: ProfilesResult): ProfileTabState {
  const at = result.profiles.findIndex((row) => row.name === result.active);
  return { result, cursor: at < 0 ? 0 : at };
}

const cut = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;

type Row = ProfilesResult["profiles"][number];

const modelWords = (row: Row): string =>
  row.model !== undefined
    ? oneLine(row.model)
    : row.modelState === "unreachable"
      ? "unreachable"
      : "asking…";

/**
 * One row, frame PB: `✓ default   model sonnet   current` /
 * `  local   model qwen   restart to apply: mcpServers, hooks`. The in-use mark
 * is a glyph AND a word, never a colour alone.
 */
export function profileRowText(
  row: Row,
  result: ProfilesResult,
  widths: { readonly label: number; readonly model: number },
): string {
  const current = row.name === result.active;
  const label = oneLine(row.label).padEnd(widths.label);
  const model = `model ${modelWords(row)}`.padEnd(widths.model);
  const tail = current
    ? "current"
    : row.restart.length > 0
      ? `restart to apply: ${row.restart.map(oneLine).join(", ")}`
      : "";
  return `${current ? "✓" : " "} ${label}  ${model}  ${tail}`.trimEnd();
}

/** The Profile tab's body, in the same `PanelView` the Model tab draws with. */
export function profilePickerView(
  state: ProfileTabState,
  width: number,
  maxBody: number,
): PanelView {
  const title = "for this session";
  const note = (text: string): PanelViewRow => ({
    kind: "note",
    text: cut(text, width),
    selected: false,
  });
  if (state.result === null) {
    return {
      title,
      rows: [note(state.error !== undefined ? `  ${oneLine(state.error)}` : "  asking…")],
      hint: PROFILE_PICKER_HINT,
      start: 0,
    };
  }
  const result = state.result;
  if (result.migrate === true) {
    return {
      title,
      rows: [note("  /profile needs the new config format — tentacle config migrate")],
      hint: PROFILE_PICKER_HINT,
      start: 0,
    };
  }
  const widths = {
    label: Math.max(12, ...result.profiles.map((row) => oneLine(row.label).length)),
    model: Math.max(20, ...result.profiles.map((row) => `model ${modelWords(row)}`.length)),
  };
  const rows: PanelViewRow[] = result.profiles.map((row, index) => {
    const selected = index === state.cursor;
    return {
      kind: "child",
      text: cut(
        `${selected ? glyphs().pointer : " "} ${profileRowText(row, result, widths)}`,
        width,
      ),
      selected,
    };
  });
  if (result.profiles.length <= 1) {
    rows.push(note("  no profiles in config.jsonc — tentacle config docs"));
  }
  const budget = Math.max(1, maxBody);
  const start =
    rows.length <= budget
      ? 0
      : Math.min(Math.max(0, state.cursor - Math.floor(budget / 2)), rows.length - budget);
  return { title, rows: rows.slice(start, start + budget), hint: PROFILE_PICKER_HINT, start };
}

export type ProfilePickerAction =
  | { readonly kind: "close" }
  | { readonly kind: "up" }
  | { readonly kind: "down" }
  | { readonly kind: "choose" }
  | { readonly kind: "tab" }
  /** Any other key: consumed, nothing happens (never the composer's, S4-OD10). */
  | { readonly kind: "none" };

export function profilePickerKey(key: {
  readonly escape?: boolean;
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly return?: boolean;
  readonly tab?: boolean;
  /** ← goes back to the Model tab (the tab on the left); owner 2026-12-09. */
  readonly leftArrow?: boolean;
}): ProfilePickerAction {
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
  return key.tab || key.leftArrow ? { kind: "tab" } : { kind: "none" };
}

/** The cursor after a move (wraps, like the Model tab). */
export function profileCursorNext(state: ProfileTabState, dir: "up" | "down"): ProfileTabState {
  const count = state.result?.migrate === true ? 0 : (state.result?.profiles.length ?? 0);
  if (count === 0) {
    return state;
  }
  const step = dir === "up" ? -1 : 1;
  return { ...state, cursor: (state.cursor + step + count) % count };
}

/** What a profile choice carries: the wire name and the label the notices use. */
export interface ProfileChoice {
  readonly name: string | null;
  readonly label: string;
  readonly current: boolean;
}

/** What Enter picks, or undefined (nothing selectable). */
export function profilePickerChoice(state: ProfileTabState): ProfileChoice | undefined {
  const result = state.result;
  if (result === null || result.migrate === true) {
    return undefined;
  }
  const row = result.profiles[state.cursor];
  return row === undefined
    ? undefined
    : { name: row.name, label: row.label, current: row.name === result.active };
}

/**
 * `/profile <word>` (S4-OD1): a row's label or name. `default` is the profile
 * literally named so when one exists (its row's label is its name), else the
 * base row (labelled `default`). Unknown → the names to use.
 */
export function profileByWord(
  result: ProfilesResult,
  word: string,
):
  | { readonly kind: "found"; readonly choice: ProfileChoice }
  | { readonly kind: "unknown"; readonly notice: Notice } {
  const named = result.profiles.find((row) => row.name === word);
  const row = named ?? result.profiles.find((candidate) => candidate.label === word);
  if (row === undefined) {
    const names = result.profiles.map((candidate) => candidate.label).join(", ");
    return {
      kind: "unknown",
      notice: warning("Profile not switched", `no profile ${oneLine(word)} — use one of: ${names}`),
    };
  }
  return {
    kind: "found",
    choice: { name: row.name, label: row.label, current: row.name === result.active },
  };
}

/** Enter or `/profile <name>` while a turn or a compaction runs: refused, nothing queued (P10c). */
export function profileBusy(running: boolean, compacting: boolean): Notice | undefined {
  if (running) {
    return warning(
      "Profile not switched",
      "a turn is running — switch the profile after it ends (Esc stops it)",
    );
  }
  return compacting
    ? warning("Profile not switched", "a compaction is running — switch the profile after it ends")
    : undefined;
}

/** The grey line after a landed switch: `Profile local · model qwen3:8b`. */
export function profileSwitchedNotice(label: string, next: SetProfileResult): Notice {
  const kept =
    next.kept !== undefined && next.kept.length > 0
      ? ` · kept from the run's start in a container session: ${next.kept.map(oneLine).join(", ")}`
      : "";
  return info(`Profile ${oneLine(label)} · model ${oneLine(next.model)}${kept}`);
}

/** The settings the chosen profile names that only a restart applies (S4-OD5). */
export function profileRestartNotice(
  label: string,
  restart: readonly string[],
): Notice | undefined {
  if (restart.length === 0) {
    return undefined;
  }
  return warning(
    `Restart to apply: ${restart.map(oneLine).join(", ")}`,
    `profile ${oneLine(label)} sets them; they belong to the process, not the session. The rest (model, tools, skills, prompt) applies from the next message.`,
  );
}

/** The pod's notice (the client refused locally, nothing was sent). */
export function profilePodNotice(): Notice {
  return warning(
    PROFILES_POD,
    "The pod's model and settings are chosen on this laptop at start: tentacle run --profile <name>.",
  );
}

/** The old-shape notice: switching needs the new config format. */
export function profileMigrateNotice(): Notice {
  return warning("/profile needs the new config format", "tentacle config migrate");
}

const errorText = (error: unknown): string =>
  oneLine(error instanceof Error ? error.message : String(error));

/** A refused or failed `/profile`: the pod and the busy codes in their own words. */
export function profileFailedNotice(error: unknown, action: "switch" | "list" = "switch"): Notice {
  const text = errorText(error);
  if (text === PROFILES_POD) {
    return profilePodNotice();
  }
  if (text.includes("tentacle config migrate")) {
    return profileMigrateNotice();
  }
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const why =
    code === TURN_IN_PROGRESS
      ? "a turn is running — switch the profile after it ends (Esc stops it)"
      : code === COMPACT_IN_PROGRESS
        ? "a compaction is running — switch the profile after it ends"
        : text;
  return warning(action === "switch" ? "Profile not switched" : "Profiles not listed", why);
}

/** The Profile tab's line when its list could not be had (older daemon, refusal). */
export function profileTabError(error: unknown): string {
  return errorText(error);
}
