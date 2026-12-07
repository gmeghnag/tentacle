/**
 * The Profile segment of the phone's Model sheet (docs/feat/model-providers-s4.md
 * D7, mockup `profile-b` / variant 3 «Albero»). Pure and React-free (AGENTS §7):
 * it maps a `session/profiles` answer to rows (name, `model … · restart to
 * apply: …`, `✓ in use` — state never by colour alone) and decides when a tap
 * may switch. `ModelSheet.tsx` only draws it; the controller sends the name.
 */
import { displayLine } from "@tentacle/client";
import type { ProfilesResult } from "@tentacle/protocol";
import { modelRefusal } from "./model-picker.ts";

/** The segment's own state, held inside the Model sheet's. */
export interface ProfileSheetState {
  /** The daemon's answer; `null` while the first one is on its way. */
  readonly result: ProfilesResult | null;
  /** A switch was sent and has not answered. */
  readonly choosing: boolean;
  /** The last failure (the read, or a refused switch), shown inline; null = none. */
  readonly error: string | null;
}

export const PROFILE_SHEET_START: ProfileSheetState = {
  result: null,
  choosing: false,
  error: null,
};

export interface ProfileSheetRow {
  readonly key: string;
  readonly title: string;
  /** `model qwen3:8b · restart to apply: hooks`. */
  readonly subtitle: string;
  readonly inUse: boolean;
}

export interface ProfileSheetView {
  readonly rows: readonly ProfileSheetRow[];
  /** Why no row may be tapped now (every row dimmed), or null. */
  readonly refusal: string | null;
  readonly asking: boolean;
  readonly enabled: boolean;
  readonly error: string | null;
  /** The inline line in place of a choice (old config, no profiles), or null. */
  readonly empty: string | null;
}

export const PROFILES_MIGRATE_LINE =
  "Profiles need the new config format — tentacle config migrate";
export const PROFILES_NONE_LINE = "No profiles in config.jsonc — tentacle config docs";

/** A failed read or a refused switch, as one inline line. */
export function profileErrorText(error: unknown, action: "read" | "switch"): string {
  const line = displayLine(error instanceof Error ? error.message : String(error));
  const lead = action === "read" ? "Could not list the profiles" : "The switch was refused";
  return line === "" ? `${lead}.` : `${lead}: ${line}`;
}

const rowKey = (name: string | null): string => (name === null ? "base" : `p:${name}`);

export function profileSheetView(input: {
  readonly state: ProfileSheetState;
  readonly link: "up" | "down";
  readonly turnRunning: boolean;
  readonly ended: boolean;
}): ProfileSheetView {
  const { state } = input;
  const refusal = modelRefusal(input);
  const result = state.result;
  if (result === null) {
    return { rows: [], refusal, asking: true, enabled: false, error: state.error, empty: null };
  }
  if (result.migrate === true) {
    return {
      rows: [],
      refusal,
      asking: false,
      enabled: false,
      error: state.error,
      empty: PROFILES_MIGRATE_LINE,
    };
  }
  const rows = result.profiles.map((row) => {
    const model =
      row.model !== undefined
        ? displayLine(row.model)
        : row.modelState === "unreachable"
          ? "unreachable"
          : "asking…";
    const restart =
      row.restart.length > 0
        ? ` · restart to apply: ${row.restart.map(displayLine).join(", ")}`
        : "";
    return {
      key: rowKey(row.name),
      title: displayLine(row.label),
      subtitle: `model ${model}${restart}`,
      inUse: row.name === result.active,
    };
  });
  return {
    rows,
    refusal,
    asking: false,
    enabled: refusal === null && !state.choosing,
    error: state.error,
    empty: result.profiles.length <= 1 ? PROFILES_NONE_LINE : null,
  };
}

/**
 * The profile a tap on the row `key` sends (`null` = the base file), or
 * `undefined` when the tap does nothing (refused, in flight, the row in use —
 * S4-OD11 — or gone). By KEY, never position, like `pickForKey`.
 */
export function profileForKey(
  view: ProfileSheetView,
  result: ProfilesResult | null,
  key: string,
): { readonly name: string | null } | undefined {
  if (!view.enabled || result === null) {
    return undefined;
  }
  const row = result.profiles.find((candidate) => rowKey(candidate.name) === key);
  if (row === undefined || row.name === result.active) {
    return undefined;
  }
  return { name: row.name };
}
