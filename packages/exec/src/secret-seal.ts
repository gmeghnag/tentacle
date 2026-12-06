/**
 * Secrets at rest on Windows (docs/feat/windows-secrets.md D2, D4): a secret
 * file's text is sealed by DPAPI (bound to the Windows user) into a one-line
 * self-describing envelope. PURE: the DPAPI binding (`Dpapi`) and the file
 * system (`MigrateFs`) are injected, so macOS/Linux CI exercises every branch
 * with a fake. Off win32 nothing is ever sealed and the bytes are unchanged.
 *
 * Plain secrets are JSON (`{`) or base64url (no `:`), so the envelope prefix is
 * unambiguous. A sealed file that cannot be opened is REFUSED, never replaced.
 */

/** The DPAPI primitive (fixed entropy inside the binding). Throws `DpapiError`. */
export interface Dpapi {
  protect(data: Uint8Array): Uint8Array;
  unprotect(data: Uint8Array): Uint8Array;
}

export class DpapiError extends Error {
  readonly op: string;
  readonly code: number;
  constructor(op: string, code: number, message?: string) {
    super(message ?? `DPAPI ${op} failed (code ${code})`);
    this.name = "DpapiError";
    this.op = op;
    this.code = code;
  }
}

export interface SecretDeps {
  readonly platform: NodeJS.Platform;
  readonly dpapi: Dpapi;
}

export const SEAL_PREFIX = "tentacle-dpapi:";
export const SEAL_VERSION = "1";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** Strict base64url: the canonical re-encoding must match, so junk never decodes. */
function b64urlDecode(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) {
    return undefined;
  }
  const bytes = new Uint8Array(Buffer.from(text, "base64url"));
  return b64urlEncode(bytes) === text ? bytes : undefined;
}

/** True iff `content` is one of our envelopes (of any version). */
export function isSealed(content: string): boolean {
  return content.startsWith(SEAL_PREFIX);
}

export type SealResult =
  | { content: string; sealed: true }
  | { content: string; sealed: false; why?: string };

/**
 * Seal `text` for the platform. Non-win32 → `text` unchanged (no notice). win32
 * with DPAPI failing → `text` plain, with `why` (the explicit fallback, D5).
 */
export function sealSecret(text: string, deps: SecretDeps): SealResult {
  if (deps.platform !== "win32") {
    return { content: text, sealed: false };
  }
  try {
    const blob = deps.dpapi.protect(enc.encode(text));
    return { content: `${SEAL_PREFIX}${SEAL_VERSION}:${b64urlEncode(blob)}\n`, sealed: true };
  } catch (e) {
    return { content: text, sealed: false, why: e instanceof Error ? e.message : String(e) };
  }
}

export type OpenResult = { ok: true; text: string; sealed: boolean } | { ok: false; why: string };

/** Open a file's content: an envelope is unsealed, anything else is returned as is. */
export function openSecret(content: string, deps: SecretDeps): OpenResult {
  if (!isSealed(content)) {
    return { ok: true, text: content, sealed: false };
  }
  const rest = content.slice(SEAL_PREFIX.length).replace(/\r?\n$/, "");
  const colon = rest.indexOf(":");
  const version = colon < 0 ? rest : rest.slice(0, colon);
  if (version !== SEAL_VERSION) {
    return {
      ok: false,
      why: `sealed with an unknown format version (${JSON.stringify(version.slice(0, 16))}) — not replaced`,
    };
  }
  if (deps.platform !== "win32") {
    return {
      ok: false,
      why: "sealed by Windows DPAPI; it cannot be opened on this system — not replaced",
    };
  }
  const blob = colon < 0 ? undefined : b64urlDecode(rest.slice(colon + 1));
  if (blob === undefined) {
    return { ok: false, why: "sealed secret is damaged (bad encoding) — not replaced" };
  }
  try {
    return { ok: true, text: dec.decode(deps.dpapi.unprotect(blob)), sealed: true };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      why: `DPAPI could not open it (${detail}): sealed for another Windows user or machine, or damaged — not replaced`,
    };
  }
}

/** True iff `content` unseals to exactly `text` (a write verified by read-back). */
export function sealedRoundTrips(content: string, text: string, deps: SecretDeps): boolean {
  const opened = openSecret(content, deps);
  return opened.ok && opened.sealed && opened.text === text;
}

/** The file operations a migration needs (sync: the secrets are tiny). */
export interface MigrateFs {
  /** Create `path` with `content`; throws if it exists (`wx`, mode 0600). */
  writeNew(path: string, content: string): void;
  read(path: string): string;
  rename(from: string, to: string): void;
  remove(path: string): void;
  /** Names (not paths) in `dir`. */
  list(dir: string): string[];
  /** Milliseconds since `path` was last modified. */
  ageMs(path: string): number;
}

export type MigrateResult = { migrated: true } | { migrated: false; why: string };

const STALE_MS = 60_000;

function splitPath(path: string): { dir: string; base: string; sep: string } {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return {
    dir: i < 0 ? "." : path.slice(0, i),
    base: path.slice(i + 1),
    sep: i < 0 ? "/" : (path[i] ?? "/"),
  };
}

/**
 * Replace the plain file `path` (whose text is `plain`) by a sealed copy, in an
 * order where the plain bytes disappear only after the protected copy read back
 * (D4): write a sibling tmp, read it back + unprotect + compare, re-read `path`
 * (another process may have migrated or replaced it: theirs wins), atomic
 * rename. A failure keeps the plain file and reports; never throws.
 */
export function migrateToSealed(
  path: string,
  plain: string,
  deps: SecretDeps,
  fs: MigrateFs,
  tag = `${process.pid}.${Math.random().toString(36).slice(2, 10)}`,
): MigrateResult {
  if (deps.platform !== "win32") {
    return { migrated: false, why: "not Windows" };
  }
  const { dir, base, sep } = splitPath(path);
  try {
    for (const name of fs.list(dir)) {
      if (name.startsWith(`${base}.`) && name.endsWith(".seal")) {
        const stale = `${dir}${sep}${name}`;
        try {
          if (fs.ageMs(stale) > STALE_MS) {
            fs.remove(stale);
          }
        } catch {
          // best effort
        }
      }
    }
  } catch {
    // listing is best effort
  }
  const tmp = `${path}.${tag}.seal`;
  const drop = () => {
    try {
      fs.remove(tmp);
    } catch {
      // already gone
    }
  };
  const sealed = sealSecret(plain, deps);
  if (!sealed.sealed) {
    return { migrated: false, why: sealed.why ?? "DPAPI unavailable" };
  }
  try {
    fs.writeNew(tmp, sealed.content);
    if (!sealedRoundTrips(fs.read(tmp), plain, deps)) {
      drop();
      return { migrated: false, why: "the sealed copy did not read back identical" };
    }
    if (fs.read(path) !== plain) {
      drop();
      return {
        migrated: false,
        why: "the file changed meanwhile; left as the other writer made it",
      };
    }
    fs.rename(tmp, path);
    return { migrated: true };
  } catch (e) {
    drop();
    return { migrated: false, why: e instanceof Error ? e.message : String(e) };
  }
}
