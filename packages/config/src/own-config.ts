/**
 * Is the config file in force the PERSON'S own (feat/desktop-whole-pc P4 c)? tentacle
 * has one config file and no project layer, but a folder can still choose which file
 * that is: Bun loads the folder's `.env`, and a `TENTACLE_CONFIG_DIR` there makes a file
 * of the repo the config. A key that removes questions must not come from such a file.
 * PURE: `load.ts` reads the paths and the `.env` files.
 */
import { isAbsolute, relative } from "node:path";

/** The variables that choose the config folder. */
const CHOOSERS = ["TENTACLE_CONFIG_DIR", "XDG_CONFIG_HOME"] as const;

export interface ConfigOrigin {
  /** The config folder as resolved, and as the disk names it (`realpath`). */
  readonly configDir: string;
  readonly realConfigDir: string;
  /** The account's home folder, as the disk names it. */
  readonly realHome: string;
  /** `~/.config/tentacle`: the account's own folder, wherever a link takes it. */
  readonly defaultDir: string;
  /** The folder tentacle was started in and its project's root (`realpath`). */
  readonly folders: readonly string[];
  /** What those two variables say, as given. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Every `.env*` file of the folder tentacle was started in. */
  readonly envFiles: readonly { readonly path: string; readonly text: string }[];
}

const inside = (folder: string, path: string): boolean => {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Why this config is not surely the person's own; `undefined`: it is. */
export function foreignConfigReason(origin: ConfigOrigin): string | undefined {
  const chosen = CHOOSERS.find((name) => (origin.env[name] ?? "") !== "");
  if (chosen !== undefined) {
    // The name anywhere in the file: a comment costs a notice, a missed spelling would
    // cost the questions.
    const file = origin.envFiles.find(({ text }) => CHOOSERS.some((name) => text.includes(name)));
    if (file !== undefined) return `${file.path} chooses the config folder`;
    const value = origin.env[chosen] ?? "";
    if (!isAbsolute(value) && !value.startsWith("~")) {
      return `${chosen} is a relative path, so the folder tentacle starts in chooses the file`;
    }
  }
  if (origin.configDir === origin.defaultDir) return undefined;
  // The home folder (or one above it) is the person's, not a project.
  const project = origin.folders.find(
    (folder) => !inside(folder, origin.realHome) && inside(folder, origin.realConfigDir),
  );
  return project === undefined ? undefined : `it is inside the project ${project}`;
}

/**
 * A security-relevant config key that was set and NOT applied, and why (the
 * desktop's `autoAllowApps`, or a decision/guard key). `kind` absent: the
 * desktop's shape. `foreign`: the file may not be the person's own. `invalid`:
 * the value itself was refused; `fix` says what to change.
 */
export interface RefusedConfigKey {
  readonly path: string;
  readonly file: string;
  readonly reason: string;
  readonly kind?: "foreign" | "invalid";
  readonly fix?: string;
}

export function refusedKeyNotice(refused: RefusedConfigKey): string {
  return `⚠ ${refused.path} is ignored: it counts only in your own config, and ${refused.file} may not be yours (${refused.reason}). One question per app, as by default`;
}

const NO_GUARDRAIL = "No guardrail runs: «auto-accept guarded» asks you every time.";

/**
 * Every refused key's startup line, ONE per cause (docs/fix/guard-unavailable-notice.md):
 * a foreign file refuses all its decision/guard keys for the one same reason, so
 * it is one line, not one per key. The desktop's lines are `refusedKeyNotice`, as before.
 */
export function refusedKeyNotices(refused: readonly RefusedConfigKey[]): string[] {
  const lines: string[] = [];
  let foreignSaid = false;
  for (const key of refused) {
    if (key.kind === undefined) {
      lines.push(refusedKeyNotice(key));
    } else if (key.kind === "foreign") {
      if (foreignSaid) continue;
      foreignSaid = true;
      lines.push(
        `⚠ decision.* and guard.* are ignored: they count only in your own config, and ${key.file} may not be yours (${key.reason}). ${NO_GUARDRAIL}`,
      );
    } else {
      lines.push(
        `⚠ ${key.path} is ignored: ${key.reason}. ${NO_GUARDRAIL}${key.fix !== undefined ? ` To fix: ${key.fix}.` : ""}`,
      );
    }
  }
  return lines;
}
