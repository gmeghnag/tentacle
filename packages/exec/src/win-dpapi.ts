/**
 * DPAPI through `bun:ffi` (docs/feat/windows-secrets.md D7): `crypt32!CryptProtectData`
 * / `CryptUnprotectData` with `CRYPTPROTECT_UI_FORBIDDEN` and a fixed entropy.
 * Loaded LAZILY on the first call, on win32 only — importing this on macOS/Linux
 * opens nothing. A load failure or a 0 return becomes a `DpapiError` (the caller
 * falls back or refuses); a corrupted blob or wrong entropy returns 0, never a crash.
 *
 * `DATA_BLOB` = u32 `cbData`, 4 bytes padding, pointer `pbData` at offset 8
 * (x64/arm64) — proven on the Windows test PC by the Step 0 probe.
 */
import { type Pointer, dlopen, ptr, read, toArrayBuffer } from "bun:ffi";
import { type Dpapi, DpapiError, type SecretDeps } from "./secret-seal.ts";

const UI_FORBIDDEN = 0x1;
const ENTROPY = new TextEncoder().encode("tentacle.secret.v1");
const BLOB_BYTES = 16;
const POINTER_OFFSET = 8;

interface Libs {
  crypt: {
    CryptProtectData(...a: unknown[]): number;
    CryptUnprotectData(...a: unknown[]): number;
  };
  kernel: { LocalFree(p: unknown): unknown; GetLastError(): number };
}

let libs: Libs | DpapiError | undefined;

function load(): Libs {
  if (libs === undefined) {
    if (process.platform !== "win32") {
      libs = new DpapiError("load", 0, "DPAPI exists on Windows only");
    } else {
      try {
        const crypt = dlopen("crypt32.dll", {
          CryptProtectData: {
            args: ["ptr", "ptr", "ptr", "ptr", "ptr", "u32", "ptr"],
            returns: "i32",
          },
          CryptUnprotectData: {
            args: ["ptr", "ptr", "ptr", "ptr", "ptr", "u32", "ptr"],
            returns: "i32",
          },
        });
        const kernel = dlopen("kernel32.dll", {
          LocalFree: { args: ["ptr"], returns: "ptr" },
          GetLastError: { args: [], returns: "u32" },
        });
        libs = { crypt: crypt.symbols, kernel: kernel.symbols } as unknown as Libs;
      } catch (e) {
        libs = new DpapiError(
          "load",
          0,
          `DPAPI could not be loaded: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
  }
  if (libs instanceof DpapiError) {
    throw libs;
  }
  return libs;
}

function blob(data: Uint8Array): { struct: Uint8Array; keep: Uint8Array } {
  const keep = new Uint8Array(Math.max(1, data.length));
  keep.set(data);
  const struct = new Uint8Array(BLOB_BYTES);
  const v = new DataView(struct.buffer);
  v.setUint32(0, data.length, true);
  v.setBigUint64(POINTER_OFFSET, BigInt(ptr(keep)), true);
  return { struct, keep };
}

function call(op: "CryptProtectData" | "CryptUnprotectData", data: Uint8Array): Uint8Array {
  const l = load();
  const input = blob(data);
  const entropy = blob(ENTROPY);
  const out = new Uint8Array(BLOB_BYTES);
  const ok = l.crypt[op](
    ptr(input.struct),
    null,
    ptr(entropy.struct),
    null,
    null,
    UI_FORBIDDEN,
    ptr(out),
  );
  if (!ok) {
    throw new DpapiError(
      op === "CryptProtectData" ? "protect" : "unprotect",
      l.kernel.GetLastError(),
    );
  }
  const len = read.u32(ptr(out), 0);
  const p = read.ptr(ptr(out), POINTER_OFFSET) as Pointer;
  try {
    return new Uint8Array(toArrayBuffer(p, 0, len)).slice();
  } finally {
    l.kernel.LocalFree(p);
  }
}

/** The real DPAPI binding; every call throws `DpapiError` on failure. */
export function lazyDpapi(): Dpapi {
  return {
    protect: (data) => call("CryptProtectData", data),
    unprotect: (data) => call("CryptUnprotectData", data),
  };
}

/** The deps production code uses; tests inject their own `platform` + fake. */
export function defaultSecretDeps(): SecretDeps {
  return { platform: process.platform, dpapi: lazyDpapi() };
}
