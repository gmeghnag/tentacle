/**
 * Is a path private to its owner on Windows? (docs/feat/windows-secrets.md D6.)
 * PURE: the DACL bytes come from `win-acl.ts` (FFI), the parsing and the verdict
 * live here so macOS/Linux CI runs them over byte fixtures. SIDs, never names
 * (names are localised). POSIX callers keep their own mode checks.
 */

export interface Ace {
  /** ACE type (0 = ACCESS_ALLOWED). */
  readonly type: number;
  readonly flags: number;
  readonly mask: number;
  readonly sid: string;
}

export type AclFacts =
  | { readonly kind: "dacl"; readonly aces: readonly Ace[] }
  | { readonly kind: "null-dacl" }
  | { readonly kind: "error"; readonly why: string };

const ACCESS_ALLOWED_ACE_TYPE = 0;
const INHERIT_ONLY_ACE = 0x08;
/** FILE_READ_DATA | FILE_WRITE_DATA | FILE_APPEND_DATA | GENERIC_{ALL,WRITE,READ}. */
const BROAD_RIGHTS = 0x1 | 0x2 | 0x4 | 0x10000000 | 0x40000000 | 0x80000000;

/** Well-known groups whose access makes a secret not private. */
export const BROAD_SIDS: Readonly<Record<string, string>> = {
  "S-1-1-0": "Everyone",
  "S-1-5-11": "Authenticated Users",
  "S-1-5-32-545": "Users",
  "S-1-5-32-546": "Guests",
  "S-1-5-7": "Anonymous",
  "S-1-5-4": "Interactive",
};

/** `S-1-5-32-544`-style string of a binary SID, or `undefined` when truncated. */
export function sidToString(
  bytes: Uint8Array,
  offset = 0,
): { sid: string; length: number } | undefined {
  if (offset + 8 > bytes.length) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const revision = bytes[offset] ?? 0;
  const count = bytes[offset + 1] ?? 0;
  const length = 8 + 4 * count;
  if (offset + length > bytes.length) {
    return undefined;
  }
  // 48-bit big-endian identifier authority.
  const authority = view.getUint16(offset + 2, false) * 2 ** 32 + view.getUint32(offset + 4, false);
  let sid = `S-${revision}-${authority}`;
  for (let i = 0; i < count; i++) {
    sid += `-${view.getUint32(offset + 8 + 4 * i, true)}`;
  }
  return { sid, length };
}

/**
 * Parse an ACL (header: revision, pad, u16 size, u16 count, u16 pad; then the
 * ACEs, each `type, flags, u16 size, u32 mask, SID`). Never throws; a truncated
 * or odd ACL is `error`.
 */
export function parseAcl(bytes: Uint8Array): AclFacts {
  if (bytes.length < 8) {
    return { kind: "error", why: "ACL header truncated" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4, true);
  const aces: Ace[] = [];
  let at = 8;
  for (let i = 0; i < count; i++) {
    if (at + 8 > bytes.length) {
      return { kind: "error", why: "ACE truncated" };
    }
    const type = bytes[at] ?? 0;
    const flags = bytes[at + 1] ?? 0;
    const size = view.getUint16(at + 2, true);
    if (size < 8 || at + size > bytes.length) {
      return { kind: "error", why: "ACE size out of range" };
    }
    if (type === ACCESS_ALLOWED_ACE_TYPE) {
      const mask = view.getUint32(at + 4, true);
      const sid = sidToString(bytes, at + 8);
      if (sid === undefined) {
        return { kind: "error", why: "SID truncated" };
      }
      aces.push({ type, flags, mask, sid: sid.sid });
    } else {
      aces.push({ type, flags, mask: 0, sid: "" });
    }
    at += size;
  }
  return { kind: "dacl", aces };
}

export type PrivateVerdict =
  | { readonly private: true }
  | { readonly private: false; readonly why: string; readonly broad?: readonly string[] };

export interface JudgeInput {
  readonly path: string;
  /** `%USERPROFILE%` (`os.homedir()`); the private tree must live under it. */
  readonly profile: string;
  readonly platform: NodeJS.Platform;
  /** The path is a symlink / junction (reparse point). */
  readonly reparsePoint?: boolean;
}

function fold(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** `path` is `profile` or below it, case-folded, separator-insensitive. */
export function isUnderProfile(path: string, profile: string): boolean {
  const p = fold(path);
  const root = fold(profile);
  return root !== "" && (p === root || p.startsWith(`${root}/`));
}

/**
 * win32: private iff under the profile, not a reparse point, with a real DACL
 * and no ACCESS_ALLOWED ACE (not inherit-only) giving read/write to a broad
 * well-known group. Non-win32 → `private: true` (callers keep their mode checks).
 */
export function judgePrivate(facts: AclFacts, input: JudgeInput): PrivateVerdict {
  if (input.platform !== "win32") {
    return { private: true };
  }
  if (!isUnderProfile(input.path, input.profile)) {
    return { private: false, why: "outside the user profile" };
  }
  if (input.reparsePoint === true) {
    return { private: false, why: "a symlink or junction" };
  }
  if (facts.kind === "error") {
    return { private: false, why: `ACL unreadable: ${facts.why}` };
  }
  if (facts.kind === "null-dacl") {
    return { private: false, why: "no DACL (everyone has access)" };
  }
  const broad = new Set<string>();
  for (const ace of facts.aces) {
    if (
      ace.type === ACCESS_ALLOWED_ACE_TYPE &&
      (ace.flags & INHERIT_ONLY_ACE) === 0 &&
      (ace.mask & BROAD_RIGHTS) !== 0 &&
      BROAD_SIDS[ace.sid] !== undefined
    ) {
      broad.add(BROAD_SIDS[ace.sid] ?? ace.sid);
    }
  }
  return broad.size === 0
    ? { private: true }
    : { private: false, why: `readable by ${[...broad].join(", ")}`, broad: [...broad] };
}
