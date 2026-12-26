/**
 * The pure rules of `bun run release <version>` (docs/feat/release-script.md,
 * D7): which versions are allowed and how each released file is rewritten.
 * No I/O; `release.ts` runs git, the gate and the writes around it.
 *
 * Every rewrite is a targeted text edit (never a JSON re-serialize), so the
 * files keep their exact formatting and Biome stays clean.
 */
import { compareVersions } from "../packages/cli/src/update-plan.ts";

/** A refusal: the script prints it and exits 1. */
export class ReleaseError extends Error {
  override readonly name = "ReleaseError";
}

/** The first version a release may have (pre-0.1.0 builds carry no version marker). */
export const MIN_RELEASE_VERSION = "0.1.0";

/** semver.org's official 2.0.0 regex (no leading zeros, non-empty identifiers). */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/**
 * Validate the requested version: strict semver given WITHOUT the `v` (the
 * script adds it to the tag), ≥ 0.1.0, > `current`, and `v<version>` not
 * already in `tags`.
 */
export function parseReleaseVersion(
  input: string,
  current: string,
  tags: readonly string[],
): { version: string; tag: string } {
  if (/^v\d/.test(input)) {
    throw new ReleaseError(
      `give the version without the "v" (${input.slice(1)}): the tag gets the "v" itself`,
    );
  }
  if (!SEMVER.test(input)) {
    throw new ReleaseError(`${JSON.stringify(input)} is not a semver version (e.g. 0.1.0)`);
  }
  if (compareVersions(input, MIN_RELEASE_VERSION) < 0) {
    throw new ReleaseError(`a release must be ${MIN_RELEASE_VERSION} or later (got ${input})`);
  }
  if (compareVersions(input, current) <= 0) {
    throw new ReleaseError(`${input} must be greater than the current ${current}`);
  }
  const tag = `v${input}`;
  if (tags.includes(tag)) {
    throw new ReleaseError(`tag ${tag} already exists`);
  }
  return { version: input, tag };
}

/** Replace the top-level (2-space indented) `"version"` value, exactly once. */
export function bumpPackageJson(text: string, to: string): string {
  const line = /^ {2}"version": "[^"]*"(,?)$/gm;
  const hits = text.match(line)?.length ?? 0;
  if (hits !== 1) {
    throw new ReleaseError(`no top-level "version" line to bump (found ${hits})`);
  }
  return text.replace(line, (_m, comma: string) => `  "version": "${to}"${comma}`);
}

/**
 * Bump the workspace versions in `bun.lock`. `bun install --frozen-lockfile`
 * passes without it, but a plain `bun install` rewrites these entries, which
 * would dirty the tree right after the release; so the lock moves with the
 * package.json files in the release commit.
 * Only the `"workspaces"` block is touched, and it must hold exactly
 * `expected` entries at `from`.
 */
export function bumpBunLock(text: string, from: string, to: string, expected: number): string {
  const split = text.indexOf('\n  "packages": {');
  const head = split < 0 ? text : text.slice(0, split);
  const tail = split < 0 ? "" : text.slice(split);
  let count = 0;
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bumped = head.replace(new RegExp(`^( {6}"version": )"${escaped}",$`, "gm"), (_m, key) => {
    count += 1;
    return `${key}"${to}",`;
  });
  if (count !== expected) {
    throw new ReleaseError(
      `bun.lock: found ${count} workspace versions at ${from}, expected ${expected}`,
    );
  }
  return bumped + tail;
}

/**
 * Refuse a `CHANGELOG.md` whose `## [Unreleased]` holds content. The release
 * assembles the new section from `changelog.d/` (`changelog.ts`), so an entry
 * here has no place to land — and accepting it would restore the shared append
 * point (and the silent mis-filing into a released version) this replaced.
 */
export function refuseUnreleasedEntries(text: string): void {
  const heading = /^## \[Unreleased\][ \t]*$/m.exec(text);
  if (!heading) {
    throw new ReleaseError('CHANGELOG.md has no "## [Unreleased]" section');
  }
  const rest = text.slice(heading.index + heading[0].length);
  const end = rest.search(/^(## |\[[^\]]+\]: )/m);
  const body = end < 0 ? rest : rest.slice(0, end);
  if (body.trim() !== "") {
    throw new ReleaseError(
      "CHANGELOG.md: [Unreleased] has entries; they belong in changelog.d/<slug>.<category>.md",
    );
  }
}

// --- N-1: the protocol window a release ships (docs/feat/protocol-n-minus-1.md D10) ---

/** The registry of every app build sent to the App Store (repo-relative). */
export const STORE_BUILDS_PATH = "apps/mobile/store-builds.json";

/**
 * `in_review` (submitted) · `live` (approved) · `removed` (the owner decided it
 * needs no serving — a SUPERSEDED build is still installed on phones that do not
 * auto-update, so it is not `removed`).
 */
export const STORE_BUILD_STATES = ["in_review", "live", "removed"] as const;
export type StoreBuildState = (typeof STORE_BUILD_STATES)[number];

export interface StoreBuild {
  readonly build: number;
  readonly protocol: number;
  readonly state: StoreBuildState;
  readonly date: string;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/** Strict: an unknown key or state is a REFUSAL, never read as «removed». */
export function parseStoreBuilds(text: string): StoreBuild[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ReleaseError(`${STORE_BUILDS_PATH}: not JSON`);
  }
  if (!Array.isArray(raw)) {
    throw new ReleaseError(`${STORE_BUILDS_PATH}: expected an array of builds`);
  }
  return raw.map((row: unknown, i): StoreBuild => {
    const r = row as Record<string, unknown> | null;
    const where = `${STORE_BUILDS_PATH}[${i}]`;
    if (r === null || typeof r !== "object" || Array.isArray(r)) {
      throw new ReleaseError(`${where}: expected an object`);
    }
    const extra = Object.keys(r).filter((k) => !["build", "protocol", "state", "date"].includes(k));
    if (extra.length > 0) throw new ReleaseError(`${where}: unknown field ${extra.join(", ")}`);
    if (!isInt(r.build)) throw new ReleaseError(`${where}: build must be a positive integer`);
    if (!isInt(r.protocol)) throw new ReleaseError(`${where}: protocol must be a positive integer`);
    if (!(STORE_BUILD_STATES as readonly unknown[]).includes(r.state)) {
      throw new ReleaseError(
        `${where}: state must be one of ${STORE_BUILD_STATES.join(", ")} (got ${JSON.stringify(r.state)})`,
      );
    }
    if (typeof r.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) {
      throw new ReleaseError(`${where}: date must be YYYY-MM-DD`);
    }
    return {
      build: r.build,
      protocol: r.protocol,
      state: r.state as StoreBuildState,
      date: r.date,
    };
  });
}

/** `MIN_PROTOCOL_VERSION` / `PROTOCOL_VERSION` from `version.ts`'s text. */
export function readProtocolWindow(versionText: string): { min: number; current: number } {
  const one = (name: string): number => versionConstant(versionText, name);
  return { min: one("MIN_PROTOCOL_VERSION"), current: one("PROTOCOL_VERSION") };
}

/**
 * `PROTOCOL_VERSION` only — for a released tag's `version.ts`, which may predate
 * `MIN_PROTOCOL_VERSION` (v0.16.0 has none).
 */
export function readProtocolVersion(versionText: string): number {
  return versionConstant(versionText, "PROTOCOL_VERSION");
}

function versionConstant(versionText: string, name: string): number {
  const hits = [
    ...versionText.matchAll(new RegExp(`^export const ${name} = (\\d+) as const;$`, "gm")),
  ];
  if (hits.length !== 1) {
    throw new ReleaseError(`version.ts: expected exactly one ${name} line (found ${hits.length})`);
  }
  return Number(hits[0]?.[1]);
}

/** The numbers registered in `compat/steps.ts` (between its markers). */
export function readStepNumbers(stepsText: string): number[] {
  return [...stepsText.matchAll(/^ {2}(\d+): step\d+,$/gm)].map((m) => Number(m[1]));
}

export interface ProtocolWindowInput {
  readonly min: number;
  readonly current: number;
  /** `PROTOCOL_VERSION` at the last released `v*` tag; undefined = no release yet. */
  readonly lastTagProtocol: number | undefined;
  readonly builds: readonly StoreBuild[];
  readonly steps: readonly number[];
  /** The owner's `--drop-protocol <n>`: stop serving protocols up to `n`. */
  readonly dropProtocol?: number;
}

/**
 * Refuse a release that would break an app still served (D10). Bounds:
 * 1. `MIN ≤ min(protocol of every non-removed store build)` (an empty set is a
 *    refusal: the registry is wrong);
 * 2. `MIN ≤ PROTOCOL_VERSION@<last v* tag>`;
 * and the registry covers `(MIN, PROTOCOL_VERSION]` with nothing at or below
 * MIN left to prune. Only the owner's `--drop-protocol <n>` passes a bound, for
 * protocols `≤ n`; the release then records a `removed` changelog entry.
 */
export function protocolWindowGate(input: ProtocolWindowInput): { readonly dropped?: number } {
  const { min, current, dropProtocol } = input;
  if (min > current) {
    throw new ReleaseError(`MIN_PROTOCOL_VERSION ${min} is above PROTOCOL_VERSION ${current}`);
  }
  const missing: number[] = [];
  for (let n = min + 1; n <= current; n += 1) if (!input.steps.includes(n)) missing.push(n);
  if (missing.length > 0) {
    throw new ReleaseError(
      `packages/protocol/src/compat/steps.ts has no step into ${missing.join(", ")}: protocol ${min} cannot be served`,
    );
  }
  const stale = input.steps.filter((n) => n <= min);
  if (stale.length > 0) {
    throw new ReleaseError(
      `compat steps ${stale.join(", ")} are at or below MIN_PROTOCOL_VERSION ${min}: prune them (and their vendored snapshot) first`,
    );
  }
  const allowed = (protocol: number) => dropProtocol !== undefined && protocol <= dropProtocol;
  const served = input.builds.filter((b) => b.state !== "removed");
  if (served.length === 0) {
    throw new ReleaseError(
      `${STORE_BUILDS_PATH}: no build is live or in review — the registry is wrong`,
    );
  }
  const dropped = served.filter((b) => b.protocol < min && !allowed(b.protocol));
  if (dropped.length > 0) {
    const builds = dropped.map((b) => `${b.build} (${b.state}, protocol ${b.protocol})`);
    throw new ReleaseError(
      `MIN_PROTOCOL_VERSION ${min} would drop app build ${builds.join(", ")}: only the owner's --drop-protocol ${min - 1} passes`,
    );
  }
  const tag = input.lastTagProtocol;
  if (tag !== undefined && min > tag && !allowed(tag)) {
    throw new ReleaseError(
      `MIN_PROTOCOL_VERSION ${min} is above the last release's protocol ${tag}: the app it shipped with would break (--drop-protocol ${tag} to override)`,
    );
  }
  return dropProtocol !== undefined ? { dropped: dropProtocol } : {};
}

/** The changelog line an owner's `--drop-protocol <n>` writes into the release. */
export function droppedProtocolEntry(n: number): string {
  return `- **The daemon no longer serves protocol ${n} or older.** An iPhone app build that speaks it must be updated from the App Store.`;
}

// --- The Chrome Web Store copy of the extension never falls behind silently ---

/** The last extension version uploaded to the Chrome Web Store (repo-relative). */
export const EXTENSION_STORE_PATH = "apps/browser-extension/store-version.json";
export const EXTENSION_MANIFEST_PATH = "apps/browser-extension/manifest.json";
export const EXTENSION_STORE_STATES = ["review", "live"] as const;
export type ExtensionStoreState = (typeof EXTENSION_STORE_STATES)[number];

export interface ExtensionStore {
  readonly version: string;
  readonly state: ExtensionStoreState;
  readonly date: string;
}

/** Strict, like `parseStoreBuilds`: an unknown key or state is a refusal. */
export function parseExtensionStore(text: string): ExtensionStore {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ReleaseError(`${EXTENSION_STORE_PATH}: not JSON`);
  }
  const r = raw as Record<string, unknown> | null;
  if (r === null || typeof r !== "object" || Array.isArray(r)) {
    throw new ReleaseError(`${EXTENSION_STORE_PATH}: expected an object`);
  }
  const extra = Object.keys(r).filter((k) => !["version", "state", "date"].includes(k));
  if (extra.length > 0) {
    throw new ReleaseError(`${EXTENSION_STORE_PATH}: unknown key ${extra.join(", ")}`);
  }
  if (typeof r.version !== "string" || !/^\d+\.\d+\.\d+$/.test(r.version)) {
    throw new ReleaseError(`${EXTENSION_STORE_PATH}: version must be x.y.z`);
  }
  if (!EXTENSION_STORE_STATES.includes(r.state as ExtensionStoreState)) {
    throw new ReleaseError(
      `${EXTENSION_STORE_PATH}: state must be one of ${EXTENSION_STORE_STATES.join(" | ")}`,
    );
  }
  if (typeof r.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) {
    throw new ReleaseError(`${EXTENSION_STORE_PATH}: date must be YYYY-MM-DD`);
  }
  return { version: r.version, state: r.state as ExtensionStoreState, date: r.date };
}

/** The manifest's `version`, read from its JSON text. */
export function readExtensionVersion(manifestText: string): string {
  let v: unknown;
  try {
    v = (JSON.parse(manifestText) as { version?: unknown }).version;
  } catch {
    throw new ReleaseError(`${EXTENSION_MANIFEST_PATH}: not JSON`);
  }
  if (typeof v !== "string") throw new ReleaseError(`${EXTENSION_MANIFEST_PATH}: no version`);
  return v;
}

/**
 * REFUSES a release whose extension (manifest version) is not the one recorded
 * as uploaded to the store: the store copy would silently fall behind. WARNS
 * (returns a note) while the recorded upload is still in review.
 */
export function extensionStoreGate(input: {
  readonly manifestVersion: string;
  readonly store: ExtensionStore;
}): { readonly warnings: string[] } {
  const { manifestVersion, store } = input;
  if (manifestVersion !== store.version) {
    throw new ReleaseError(
      `the extension is ${manifestVersion} but the Chrome Web Store copy recorded in ${EXTENSION_STORE_PATH} is ${store.version}: upload dist/tentacle-browser-extension-${manifestVersion}.zip (built by scripts/browser-extension-pack.ts), then record it in ${EXTENSION_STORE_PATH}`,
    );
  }
  return {
    warnings:
      store.state === "review"
        ? [
            `warning: the extension ${store.version} is still in review at the Chrome Web Store (${EXTENSION_STORE_PATH}, ${store.date}); the store copy may be older until it is approved\n`,
          ]
        : [],
  };
}
