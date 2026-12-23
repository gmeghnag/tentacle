/**
 * Forward compatibility of the config file (docs/fix/config-unknown-keys-forward-compat.md).
 *
 * The schema stays `.strict()` — that is how zod finds an unknown key and its
 * exact path. This module classifies those `unrecognized_keys` issues:
 *
 *  - a likely TYPO of a sibling key, a REMOVED key (`cwd`) and a MISPLACED root
 *    key under a profile stay errors, with a message that says why;
 *  - a RETIRED key ({@link RETIRED_KEYS}) is stripped and reported with why
 *    it went (never honoured, never a refusal to start);
 *  - any other unknown key is most likely one a NEWER tentacle added: it is
 *    stripped from a copy of the file's value before anything uses it, and
 *    reported (`IgnoredConfigKey`) for a start-up notice and `config list`.
 *
 * Known keys keep full validation: the stripped copy is parsed again.
 * Project hooks files and package manifests are NOT tolerant (they carry
 * executable hooks; a broken one is skipped, never fatal).
 */
import { objectKeysAt, typoOf } from "./config-keys.ts";
import { type FileConfig, FileConfigSchema } from "./schema.ts";

/** An unknown config key that was ignored. */
export interface IgnoredConfigKey {
  /** Dotted path; an array index as `hooks[0].futureH`. */
  readonly path: string;
  /** Under a security-relevant section ({@link SECURITY_CONFIG_SECTIONS}). */
  readonly security: boolean;
  /** A key an older tentacle had: why it went ({@link RETIRED_KEYS}). */
  readonly retired?: string;
  /** The retired key is DEPRECATED (still accepted, ignored) rather than removed. */
  readonly deprecated?: true;
}

/** Why a key went; `deprecated`: still accepted and ignored, said in other words. */
export interface RetiredKey {
  readonly why: string;
  readonly deprecated?: true;
}

/**
 * Keys an older tentacle had, by section → key → why it went (root, or under
 * `profiles.<name>.`). Per KEY: the section itself stays (it may hold live keys,
 * `browser.neverCaptureOrigins` beside the retired `browser.autoApprove`). Their
 * value is ignored, the key stripped and said once; `config set` of one refuses
 * with the same words.
 */
export const RETIRED_KEYS: Readonly<Record<string, Readonly<Record<string, RetiredKey>>>> = {
  // docs/feat/browser-asks-simplify.md D8.
  browser: { autoApprove: { why: "/auto-accept now covers the browser" } },
  // docs/feat/browser-asks-simplify.md R2-4 (owner: deprecate it, move nothing).
  desktop: {
    neverCaptureOrigins: {
      why: "the desktop no longer reads sites. Sites for the browser plugin go in browser.neverCaptureOrigins (the password-vault sites are always in).",
      deprecated: true,
    },
  },
};

/** The one sentence for a retired key, at start-up and from `config set`. */
export const retiredKeyText = (path: string, key: RetiredKey): string =>
  key.deprecated === true
    ? `${path} is deprecated and ignored: ${key.why}`
    : `\`${path}\` was removed: ${key.why} (its value is ignored)`;

/** The retired key a config path names (`browser.autoApprove`, a profile's too), or none. */
export function retiredKeyOf(
  segments: readonly string[],
): ({ readonly path: string } & RetiredKey) | undefined {
  const at = segments[0] === "profiles" && segments.length > 2 ? 2 : 0;
  const section = segments[at];
  const key = segments[at + 1];
  if (section === undefined || key === undefined) return undefined;
  const retired = RETIRED_KEYS[section]?.[key];
  return retired !== undefined
    ? { path: [...segments.slice(0, at), section, key].join("."), ...retired }
    : undefined;
}

/** The retired entry for an unknown `key` met in the object at `path`, or none. */
function retiredAt(path: readonly (string | number)[], key: string): RetiredKey | undefined {
  const at = path.length === 3 && path[0] === "profiles" ? 2 : 0;
  if (path.length !== at + 1) return undefined;
  const section = path[at];
  return typeof section === "string" ? RETIRED_KEYS[section]?.[key] : undefined;
}

/**
 * The first segment (after an optional `profiles.<name>.`) that makes an ignored
 * key security-relevant: it may restrict something this version cannot enforce.
 */
export const SECURITY_CONFIG_SECTIONS: readonly string[] = [
  "desktop",
  "tools",
  "mount",
  "apps",
  "mcpServers",
  "hooks",
  "harnesses",
  "relay",
  "packages",
  "providers",
  "model",
  "models",
];

/** The issue shape the loader and `config set` read (a subset of zod's). */
export interface ConfigIssue {
  readonly code: string;
  readonly path: readonly (string | number)[];
  readonly message: string;
  readonly [extra: string]: unknown;
}

export type TolerantParse =
  | {
      readonly ok: true;
      readonly config: FileConfig;
      readonly ignored: readonly IgnoredConfigKey[];
    }
  | {
      readonly ok: false;
      readonly issues: readonly ConfigIssue[];
      /** What was ignored before the file failed for another reason. */
      readonly ignored: readonly IgnoredConfigKey[];
    };

/** Zod's issue paths may hold symbols; the config issue shape does not. */
function toIssue(issue: {
  readonly code: string;
  readonly path: readonly PropertyKey[];
  readonly message: string;
}): ConfigIssue {
  return {
    ...issue,
    path: issue.path.map((p) => (typeof p === "symbol" ? String(p) : p)),
  };
}

const MAX_ROUNDS = 4;
const REMOVED_CWD_HINT = " — `cwd` was removed: tentacle works in the folder it is launched from";

/** `a.b[0].c`. */
export function dottedPath(path: readonly (string | number)[]): string {
  return path.reduce<string>(
    (out, segment) =>
      typeof segment === "number"
        ? `${out}[${segment}]`
        : out === ""
          ? segment
          : `${out}.${segment}`,
    "",
  );
}

const isProfileEntry = (path: readonly (string | number)[]): boolean =>
  path.length === 2 && path[0] === "profiles";

type Verdict = { readonly keep: true; readonly message: string } | { readonly keep: false };

/** Inside one hook entry (`hooks[N]…`, root or profile): a shell command that must run as written. */
const isHookEntry = (path: readonly (string | number)[]): boolean => {
  const at = isProfileEntry(path.slice(0, 2)) ? 2 : 0;
  return path[at] === "hooks" && typeof path[at + 1] === "number";
};

function judge(path: readonly (string | number)[], key: string): Verdict {
  const at = dottedPath([...path, key]);
  if (isHookEntry(path)) {
    return {
      keep: true,
      message: `${at}: unknown hook field — a hook runs a shell command, and ignoring a field (e.g. a newer narrowing matcher) would run it more broadly than written`,
    };
  }
  const siblings = objectKeysAt(path);
  if (siblings === undefined) {
    return { keep: true, message: `Unrecognized key(s) in object: '${key}'` };
  }
  if (key === "cwd" && (path.length === 0 || isProfileEntry(path))) {
    return { keep: true, message: `Unrecognized key(s) in object: 'cwd'${REMOVED_CWD_HINT}` };
  }
  if (isProfileEntry(path) && (objectKeysAt([]) ?? []).includes(key)) {
    return {
      keep: true,
      message: `${at}: only valid at the top level of the file, not in a profile`,
    };
  }
  const near = typoOf(key, siblings);
  if (near !== undefined) {
    return { keep: true, message: `${at}: unknown key — did you mean ${near}?` };
  }
  return { keep: false };
}

function isSecurity(path: readonly (string | number)[]): boolean {
  const first = isProfileEntry(path.slice(0, 2)) && path.length > 2 ? path[2] : path[0];
  return typeof first === "string" && SECURITY_CONFIG_SECTIONS.includes(first);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Delete `key` from the object at `path` of `root` (a copy). False when it is not there. */
function strip(root: unknown, path: readonly (string | number)[], key: string): boolean {
  let node: unknown = root;
  for (const segment of path) {
    node = Array.isArray(node)
      ? node[segment as number]
      : isRecord(node)
        ? node[segment as string]
        : undefined;
  }
  if (!isRecord(node) || !Object.hasOwn(node, key)) {
    return false;
  }
  delete node[key];
  return true;
}

/**
 * A deep copy that keeps each object's prototype: the JSONC parser ASSIGNS a
 * `"__proto__"` key (swapping the map's prototype), and `schema.ts` refuses that
 * by name — a JSON round-trip or `structuredClone` would erase the evidence.
 */
function cloneKeepingPrototypes(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneKeepingPrototypes);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const copy = Object.create(Object.getPrototypeOf(value));
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {
      value: cloneKeepingPrototypes((value as Record<string, unknown>)[key]),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

/**
 * Parse a config file's value, ignoring (and reporting) the unknown keys that
 * are not typos/removed/misplaced. The input is never mutated.
 */
export function parseConfigTolerant(raw: unknown): TolerantParse {
  const value = cloneKeepingPrototypes(raw);
  const ignored: IgnoredConfigKey[] = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const parsed = FileConfigSchema.safeParse(value);
    if (parsed.success) {
      return { ok: true, config: parsed.data, ignored };
    }
    let stripped = false;
    const issues: ConfigIssue[] = [];
    for (const issue of parsed.error.issues) {
      if (issue.code !== "unrecognized_keys") {
        issues.push(toIssue(issue));
        continue;
      }
      for (const key of issue.keys) {
        const path = issue.path.map((p) => (typeof p === "symbol" ? String(p) : p));
        const retired = retiredAt(path, key);
        if (retired !== undefined && strip(value, path, key)) {
          stripped = true;
          ignored.push({
            path: dottedPath([...path, key]),
            security: isSecurity(path),
            retired: retired.why,
            ...(retired.deprecated === true ? { deprecated: true as const } : {}),
          });
          continue;
        }
        const verdict = judge(issue.path, key);
        if (verdict.keep) {
          issues.push({ ...toIssue(issue), keys: [key], message: verdict.message });
        } else if (strip(value, issue.path, key)) {
          stripped = true;
          ignored.push({
            path: dottedPath([...issue.path, key]),
            security: isSecurity(issue.path),
          });
        } else {
          issues.push(toIssue(issue));
        }
      }
    }
    if (!stripped) {
      return { ok: false, issues, ignored };
    }
  }
  const last = FileConfigSchema.safeParse(value);
  return last.success
    ? { ok: true, config: last.data, ignored }
    : { ok: false, issues: last.error.issues.map(toIssue), ignored };
}

/** The keys of a raw value that would be ignored (also when it fails for another reason). */
export function ignoredKeysOf(raw: unknown): readonly IgnoredConfigKey[] {
  return parseConfigTolerant(raw).ignored;
}

const LISTED = 5;

const listPaths = (keys: readonly IgnoredConfigKey[]): string => {
  const shown = keys.slice(0, LISTED).map((key) => key.path);
  const more = keys.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? `, +${more} more` : ""}`;
};

/** The start-up lines for ignored keys: up to two, one each (never one per key). */
export function ignoredKeyNotices(ignored: readonly IgnoredConfigKey[]): string[] {
  const retired = ignored.filter((key) => key.retired !== undefined);
  const plain = ignored.filter((key) => key.retired === undefined && !key.security);
  const security = ignored.filter((key) => key.retired === undefined && key.security);
  return [
    // One line per retired key: each says why it went.
    ...retired.map((key) =>
      retiredKeyText(key.path, {
        why: key.retired ?? "",
        ...(key.deprecated === true ? { deprecated: true as const } : {}),
      }),
    ),
    ...(plain.length > 0
      ? [
          `○ Ignored config keys this version does not know: ${listPaths(plain)} (written for a newer tentacle?)`,
        ]
      : []),
    ...(security.length > 0
      ? [
          `⚠ Ignored SECURITY config keys this version does not know: ${listPaths(security)} — NOT applied; update tentacle if they restrict something`,
        ]
      : []),
  ];
}
