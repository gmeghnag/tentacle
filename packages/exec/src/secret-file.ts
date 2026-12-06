/**
 * The node:fs side of the secret seal (docs/feat/windows-secrets.md D3/D4): what
 * each secret store calls to read, write and verify its file. Thin on purpose —
 * the decisions live in `secret-seal.ts`. Off win32 every function is the
 * identity on the bytes (reads return the file text; `sealForWrite` the text).
 */
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  type MigrateFs,
  type SecretDeps,
  migrateToSealed,
  openSecret,
  sealSecret,
  sealedRoundTrips,
} from "./secret-seal.ts";

/** The real file operations for `migrateToSealed`. */
export const nodeMigrateFs: MigrateFs = {
  writeNew: (path, content) => writeFileSync(path, content, { flag: "wx", mode: 0o600 }),
  read: (path) => readFileSync(path, "utf8"),
  rename: (from, to) => renameSync(from, to),
  remove: (path) => unlinkSync(path),
  list: (dir) => readdirSync(dir),
  ageMs: (path) => Date.now() - statSync(path).mtimeMs,
};

/**
 * Where a secret store's one-line notice goes when it has no caller to return
 * it to (the daemon's stores, docs/feat/windows-secrets.md D5): the daemon
 * registers its own notice path at start; with none registered a notice is
 * dropped. Each distinct line is delivered once per process, so a record read
 * on every poll does not repeat itself.
 */
let noticeSink: ((line: string) => void) | undefined;
const delivered = new Set<string>();

export function setSecretNoticeSink(sink: ((line: string) => void) | undefined): void {
  noticeSink = sink;
  delivered.clear();
}

/** Hand `line` (if any) to the registered sink, once per distinct line. */
export function reportSecretNotice(line: string | undefined): void {
  if (line === undefined || noticeSink === undefined || delivered.has(line)) {
    return;
  }
  delivered.add(line);
  noticeSink(line);
}

export type SecretRead =
  | { readonly kind: "missing" }
  | {
      readonly kind: "present";
      /** The secret's own text (unsealed). */
      readonly text: string;
      /** The file on disk is a DPAPI envelope. */
      readonly sealed: boolean;
      /** One line to surface when a migration was attempted and failed. */
      readonly notice?: string;
    }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * Read a secret file: `missing` only for ENOENT (a permission problem is
 * `unreadable`, never "mint a new one"); a sealed file that cannot be opened is
 * `unreadable` (refused, untouched). A PLAIN file on win32 is migrated to a
 * sealed one (best effort: the text is returned either way) — but ONLY when
 * `usable(text)` says the store accepts it: a record the store refuses (garbled,
 * a newer version, a bad field) keeps its bytes (AGENTS §7 on-disk rule). A
 * throwing `usable` counts as false.
 */
export function readSecretFile(
  path: string,
  deps: SecretDeps,
  usable: (text: string) => boolean,
  fs: MigrateFs = nodeMigrateFs,
): SecretRead {
  let raw: string;
  try {
    raw = fs.read(path);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") {
      return { kind: "missing" };
    }
    return { kind: "unreadable", why: error instanceof Error ? error.message : String(error) };
  }
  const opened = openSecret(raw, deps);
  if (!opened.ok) {
    return { kind: "unreadable", why: opened.why };
  }
  if (opened.sealed || deps.platform !== "win32") {
    return { kind: "present", text: opened.text, sealed: opened.sealed };
  }
  let accepted = false;
  try {
    accepted = usable(opened.text);
  } catch {
    accepted = false;
  }
  if (!accepted) {
    return { kind: "present", text: opened.text, sealed: false };
  }
  const migrated = migrateToSealed(path, opened.text, deps, fs);
  return migrated.migrated
    ? { kind: "present", text: opened.text, sealed: true }
    : {
        kind: "present",
        text: opened.text,
        sealed: false,
        notice: `${path}: could not be sealed with DPAPI (${migrated.why}) — it stays a plain file in your profile`,
      };
}

export interface SealedWrite {
  /** What to hand to the store's own write primitive. */
  readonly content: string;
  readonly sealed: boolean;
  /** One line when win32 sealing failed and the write is plain (D5). */
  readonly notice?: string;
}

/** The bytes a store writes for `text`; on a DPAPI failure the plain text + a notice. */
export function sealForWrite(path: string, text: string, deps: SecretDeps): SealedWrite {
  const sealed = sealSecret(text, deps);
  if (sealed.sealed) {
    return { content: sealed.content, sealed: true };
  }
  return sealed.why === undefined
    ? { content: sealed.content, sealed: false }
    : {
        content: sealed.content,
        sealed: false,
        notice: `${path}: DPAPI unavailable (${sealed.why}) — stored as a plain file in your profile`,
      };
}

/**
 * After a write on win32, read `path` back and confirm it holds `text` (sealed
 * or, on the plain fallback, byte-equal). Off win32, or when the file is
 * absent, it is vacuously fine: only a mismatch on win32 is a failure.
 */
export function verifyWritten(
  path: string,
  text: string,
  expected: SealedWrite,
  deps: SecretDeps,
): boolean {
  if (deps.platform !== "win32") {
    return true;
  }
  if (!existsSync(path)) {
    return false;
  }
  try {
    const onDisk = readFileSync(path, "utf8");
    return expected.sealed ? sealedRoundTrips(onDisk, text, deps) : onDisk === expected.content;
  } catch {
    return false;
  }
}
