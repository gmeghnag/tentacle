/**
 * The DACL of a path, through `bun:ffi` (docs/feat/windows-secrets.md D6).
 * `advapi32!GetNamedSecurityInfoW` returns a pointer into a security descriptor;
 * we copy the ACL bytes out (its header says its size), free the descriptor with
 * `LocalFree`, and hand the bytes to the pure `parseAcl`. Lazy and win32-only
 * like `win-job.ts`; NEVER throws — a failure is `{kind:"error"}`.
 */
import { type Pointer, dlopen, ptr, read, toArrayBuffer } from "bun:ffi";
import { lstatSync } from "node:fs";
import { type AclFacts, type PrivateVerdict, judgePrivate, parseAcl } from "./private-path.ts";

const SE_FILE_OBJECT = 1;
const DACL_SECURITY_INFORMATION = 0x4;
const POINTER_BYTES = 8;

interface AclLibs {
  GetNamedSecurityInfoW(...a: unknown[]): number;
  LocalFree(p: unknown): unknown;
}

let libs: AclLibs | null | undefined;

function load(): AclLibs | null {
  if (libs === undefined) {
    libs = null;
    if (process.platform === "win32") {
      try {
        const adv = dlopen("advapi32.dll", {
          GetNamedSecurityInfoW: {
            args: ["ptr", "i32", "u32", "ptr", "ptr", "ptr", "ptr", "ptr"],
            returns: "u32",
          },
        });
        const k32 = dlopen("kernel32.dll", { LocalFree: { args: ["ptr"], returns: "ptr" } });
        libs = { ...adv.symbols, ...k32.symbols } as unknown as AclLibs;
      } catch {
        libs = null;
      }
    }
  }
  return libs;
}

/** The DACL of `path` (a file or directory), never throwing. */
export function readAcl(path: string): AclFacts {
  const l = load();
  if (l === null) {
    return { kind: "error", why: "advapi32 unavailable" };
  }
  try {
    const wide = new Uint8Array((path.length + 1) * 2);
    const wideView = new DataView(wide.buffer);
    for (let i = 0; i < path.length; i++) {
      wideView.setUint16(i * 2, path.charCodeAt(i), true);
    }
    const daclOut = new Uint8Array(POINTER_BYTES);
    const sdOut = new Uint8Array(POINTER_BYTES);
    const status = l.GetNamedSecurityInfoW(
      ptr(wide),
      SE_FILE_OBJECT,
      DACL_SECURITY_INFORMATION,
      null,
      null,
      ptr(daclOut),
      null,
      ptr(sdOut),
    );
    if (status !== 0) {
      return { kind: "error", why: `GetNamedSecurityInfoW returned ${status}` };
    }
    const sd = read.ptr(ptr(sdOut), 0) as Pointer;
    try {
      const dacl = read.ptr(ptr(daclOut), 0) as Pointer;
      if (!dacl) {
        return { kind: "null-dacl" };
      }
      const size = read.u16(dacl, 2);
      return parseAcl(new Uint8Array(toArrayBuffer(dacl, 0, size)).slice());
    } finally {
      l.LocalFree(sd);
    }
  } catch (e) {
    return { kind: "error", why: e instanceof Error ? e.message : String(e) };
  }
}

/** Real-world verdict for `path` on this host (win32); `private: true` elsewhere. */
export function judgePathPrivate(path: string, profile: string): PrivateVerdict {
  if (process.platform !== "win32") {
    return { private: true };
  }
  let reparsePoint = false;
  try {
    reparsePoint = lstatSync(path).isSymbolicLink();
  } catch {
    // the ACL read reports a missing path
  }
  return judgePrivate(readAcl(path), { path, profile, platform: "win32", reparsePoint });
}
