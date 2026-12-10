/**
 * The ONE acceptor of the scene3d viewer page's replies
 * (docs/feat/scene3d-phone-viewer.md): the WebView's `onMessage` is untrusted
 * text, so a reply counts only when it has EXACTLY a known shape, answers an id
 * we are waiting for, and — for a poster — is a real, bounded PNG. Anything else
 * is dropped (the request then times out into the failure state).
 */
import {
  SCENE3D_FAIL_CODES,
  SCENE3D_PHYSICS_STATES,
  type Scene3dFailCode,
  type Scene3dPhysicsState,
} from "@tentacle/core";

/** A poster's decoded cap: 4 MiB. */
export const SCENE3D_POSTER_MAX_BYTES = 4 * 1024 * 1024;
/** A poster's pixel cap, each side. */
export const SCENE3D_POSTER_MAX_SIDE = 4096;

const PNG_PREFIX = "data:image/png;base64,";
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export type Scene3dAccepted =
  | { readonly t: "poster"; readonly id: string; readonly png: string; readonly bytes: Uint8Array }
  | { readonly t: "ready"; readonly id: string }
  | { readonly t: "moved"; readonly id: string }
  | { readonly t: "failed"; readonly id: string; readonly code: Scene3dFailCode }
  /** A shown physics scene's run state, on each change (docs/feat/scene3d-physics.md OD7). */
  | { readonly t: "physics"; readonly id: string; readonly state: Scene3dPhysicsState };

/** Strict base64 → bytes, or null (bad alphabet, bad length, misplaced padding). */
export function decodeBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !B64.test(text)) return null;
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n =
      (ALPHABET.indexOf(text.charAt(i)) << 18) |
      (ALPHABET.indexOf(text.charAt(i + 1)) << 12) |
      ((text.charAt(i + 2) === "=" ? 0 : ALPHABET.indexOf(text.charAt(i + 2))) << 6) |
      (text.charAt(i + 3) === "=" ? 0 : ALPHABET.indexOf(text.charAt(i + 3)));
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

const u32 = (b: Uint8Array, at: number): number =>
  ((b[at] ?? 0) * 0x1000000 +
    ((b[at + 1] ?? 0) << 16) +
    ((b[at + 2] ?? 0) << 8) +
    (b[at + 3] ?? 0)) >>>
  0;

/** A PNG whose first chunk is an IHDR within the side cap. */
export function isBoundedPng(b: Uint8Array): boolean {
  if (b.length < 33) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) if (b[i] !== PNG_SIGNATURE[i]) return false;
  const ihdr = String.fromCharCode(b[12] ?? 0, b[13] ?? 0, b[14] ?? 0, b[15] ?? 0);
  if (u32(b, 8) !== 13 || ihdr !== "IHDR") return false;
  const w = u32(b, 16);
  const h = u32(b, 20);
  return w > 0 && h > 0 && w <= SCENE3D_POSTER_MAX_SIDE && h <= SCENE3D_POSTER_MAX_SIDE;
}

const hasExactly = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(o, k));
};

/** The reply when it is one we accept, else null. `pending`: the ids we asked. */
export function parseScene3dReply(
  raw: unknown,
  pending: ReadonlySet<string>,
): Scene3dAccepted | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !pending.has(o.id)) return null;
  const id = o.id;
  switch (o.t) {
    case "ready":
      return hasExactly(o, ["t", "id"]) ? { t: "ready", id } : null;
    case "moved":
      return hasExactly(o, ["t", "id"]) ? { t: "moved", id } : null;
    case "failed":
      return hasExactly(o, ["t", "id", "code"]) &&
        (SCENE3D_FAIL_CODES as readonly unknown[]).includes(o.code)
        ? { t: "failed", id, code: o.code as Scene3dFailCode }
        : null;
    case "physics":
      return hasExactly(o, ["t", "id", "state"]) &&
        (SCENE3D_PHYSICS_STATES as readonly unknown[]).includes(o.state)
        ? { t: "physics", id, state: o.state as Scene3dPhysicsState }
        : null;
    case "poster": {
      if (!hasExactly(o, ["t", "id", "png"]) || typeof o.png !== "string") return null;
      if (!o.png.startsWith(PNG_PREFIX)) return null;
      const b64 = o.png.slice(PNG_PREFIX.length);
      // Reject before decoding: the encoded length bounds the decoded one.
      if ((b64.length / 4) * 3 > SCENE3D_POSTER_MAX_BYTES + 2) return null;
      const bytes = decodeBase64(b64);
      if (bytes === null || bytes.length > SCENE3D_POSTER_MAX_BYTES || !isBoundedPng(bytes)) {
        return null;
      }
      return { t: "poster", id, png: o.png, bytes };
    }
    default:
      return null;
  }
}

/** `onMessage` data (a JSON string) through the acceptor. */
export function parseScene3dMessage(
  data: string,
  pending: ReadonlySet<string>,
): Scene3dAccepted | null {
  try {
    return parseScene3dReply(JSON.parse(data), pending);
  } catch {
    return null;
  }
}
