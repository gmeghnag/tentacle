/**
 * The secure channel's framing, pure (docs/feat/e2e-channel.md, Framing;
 * docs/feat/noise-binary-carrier.md). E2E v3: a wire frame is ONE binary
 * WebSocket message — handshake flights 1 and 2 are `[version] ‖ noise
 * message`, the confirm and every transport message the raw Noise message, a
 * version refusal exactly `[version]`. A message's plaintext is one type byte
 * + up to `MAX_CHUNK` bytes of the UTF-8 encoded RPC frame: bytes are split,
 * never characters, and the type byte is inside the AEAD.
 */
import { MAX_BYTES_FRAME } from "@tentacle/protocol";
import type { CarrierFrame } from "./channel.ts";
import { MAX_NOISE_MESSAGE, NoiseError, TAGLEN } from "./noise.ts";

/** E2E v1's text-frame tag: a text frame that starts with it is a v1 peer. */
export const LEGACY_TEXT_TAG = "t1:";
/** Content bytes per transport message: the Noise maximum less the tag and the type byte. */
export const MAX_CHUNK = MAX_NOISE_MESSAGE - TAGLEN - 1;

export const TYPE_CONTINUATION = 0x00;
export const TYPE_FINAL = 0x01;
/** The handshake's third flight; never valid once the channel is up. */
export const TYPE_CONFIRM = 0x02;
/** A byte frame's plaintext types (BF3): the same split as text, one kind each. */
export const TYPE_BYTES_CONTINUATION = 0x03;
export const TYPE_BYTES_FINAL = 0x04;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) LOOKUP[ALPHABET.charCodeAt(i)] = i;

const encoder = new TextEncoder();
/** `ignoreBOM`: a leading U+FEFF is content, not a marker; the channel is transparent. */
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** RFC 4648 base64 with padding, dependency-free (no `Buffer`: the app's Hermes has none). */
export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let line = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    line +=
      ALPHABET.charAt(n >> 18) +
      ALPHABET.charAt((n >> 12) & 63) +
      ALPHABET.charAt((n >> 6) & 63) +
      ALPHABET.charAt(n & 63);
    if (line.length >= 8192) {
      parts.push(line);
      line = "";
    }
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = (bytes[i] ?? 0) << 16;
    line += `${ALPHABET.charAt(n >> 18)}${ALPHABET.charAt((n >> 12) & 63)}==`;
  } else if (rest === 2) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8);
    line += `${ALPHABET.charAt(n >> 18)}${ALPHABET.charAt((n >> 12) & 63)}${ALPHABET.charAt((n >> 6) & 63)}=`;
  }
  parts.push(line);
  return parts.join("");
}

function sextet(text: string, at: number): number {
  const code = text.charCodeAt(at);
  const v = code < 128 ? (LOOKUP[code] ?? -1) : -1;
  if (v < 0) throw new NoiseError("bad-frame", "invalid base64 character");
  return v;
}

/** Strict decode: only the canonical encoding of some byte string is accepted. */
export function decodeBase64(text: string): Uint8Array {
  if (text.length % 4 !== 0) throw new NoiseError("bad-frame", "base64 length not a multiple of 4");
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  const full = text.length - (pad > 0 ? 4 : 0);
  for (let i = 0; i < full; i += 4) {
    const n =
      (sextet(text, i) << 18) |
      (sextet(text, i + 1) << 12) |
      (sextet(text, i + 2) << 6) |
      sextet(text, i + 3);
    out[o++] = n >> 16;
    out[o++] = (n >> 8) & 0xff;
    out[o++] = n & 0xff;
  }
  if (pad > 0) {
    const a = sextet(text, full);
    const b = sextet(text, full + 1);
    if (pad === 2) {
      // The unused low 4 bits must be zero, or two texts would mean one byte.
      if ((b & 0x0f) !== 0) throw new NoiseError("bad-frame", "non-canonical base64");
      out[o++] = (a << 2) | (b >> 4);
    } else {
      const c = sextet(text, full + 2);
      if ((c & 0x03) !== 0) throw new NoiseError("bad-frame", "non-canonical base64");
      out[o++] = (a << 2) | (b >> 4);
      out[o++] = ((b & 0x0f) << 4) | (c >> 2);
    }
  }
  return out;
}

/**
 * One carrier frame → one Noise message, once the handshake's versioned flights
 * are past (the confirm, every transport message). Checked before any decrypt:
 * a text frame, an empty one, or one over `MAX_NOISE_MESSAGE` is `bad-frame`.
 */
export function binaryFrame(frame: CarrierFrame, max = MAX_NOISE_MESSAGE): Uint8Array {
  if (typeof frame === "string") {
    throw new NoiseError("bad-frame", "text frame on the e2e channel");
  }
  if (frame.length === 0) throw new NoiseError("bad-frame", "empty frame");
  if (frame.length > max) {
    throw new NoiseError("bad-frame", `frame too long (${frame.length} bytes)`);
  }
  return frame;
}

/** `[version] ‖ message`: handshake flights 1 and 2 (the byte is cleartext; the prologue binds it). */
export function withVersion(version: number, message: Uint8Array): Uint8Array {
  const out = new Uint8Array(message.length + 1);
  out[0] = version;
  out.set(message, 1);
  return out;
}

/** Why the peer's version is not ours, with the side that is older. */
function mismatch(remote: number, local: number): NoiseError {
  const older = remote > local ? "this side is older" : "the other side is older";
  return new NoiseError(
    "version-mismatch",
    `e2e channel version mismatch: the other side speaks v${remote}, this side v${local} (${older})`,
    remote,
  );
}

/**
 * A handshake flight (1 or 2) → its Noise message, checking the version byte
 * BEFORE any crypto. A v1 peer's `t1:` text frame is `version-mismatch` v1; a
 * lone byte `[v]` is a refusal (`version-mismatch` v, or `bad-frame` when it
 * names our own version); a foreign leading byte is `version-mismatch`.
 */
export function readVersioned(frame: CarrierFrame, local: number): Uint8Array {
  if (typeof frame === "string") {
    if (frame.startsWith(LEGACY_TEXT_TAG)) throw mismatch(1, local);
    throw new NoiseError("bad-frame", "text frame on the e2e channel");
  }
  const bytes = binaryFrame(frame, MAX_NOISE_MESSAGE + 1);
  const version = bytes[0] ?? 0;
  if (version !== local) throw mismatch(version, local);
  if (bytes.length === 1)
    throw new NoiseError("bad-frame", "a lone version byte of our own version");
  return bytes.subarray(1);
}

/** One frame of either kind, once its last plaintext arrived. */
export type ReassembledFrame =
  | { readonly kind: "text"; readonly data: string }
  | { readonly kind: "bytes"; readonly data: Uint8Array };

/** `bytes` split into one typed plaintext per transport message (a tail is `final`). */
function split(bytes: Uint8Array, continuation: number, final: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  let at = 0;
  do {
    const part = bytes.subarray(at, at + MAX_CHUNK);
    at += part.length;
    const plaintext = new Uint8Array(part.length + 1);
    plaintext[0] = at >= bytes.length ? final : continuation;
    plaintext.set(part, 1);
    out.push(plaintext);
  } while (at < bytes.length);
  return out;
}

/** One RPC frame → the plaintexts of its transport messages (type byte + content). */
export function chunk(data: string): Uint8Array[] {
  return split(encoder.encode(data), TYPE_CONTINUATION, TYPE_FINAL);
}

/** One byte frame → the plaintexts of its transport messages (bytes split, never characters). */
export function chunkBytes(data: Uint8Array): Uint8Array[] {
  return split(data, TYPE_BYTES_CONTINUATION, TYPE_BYTES_FINAL);
}

/**
 * Transport plaintexts → whole frames, of either kind. Bytes are concatenated
 * before the UTF-8 decode (a character split across chunks survives); text is
 * capped at `maxMessageBytes`, a byte frame at `MAX_BYTES_FRAME`. Switching
 * kind mid-frame is a violation: a frame is one kind from end to end.
 */
export class Reassembler {
  private parts: Uint8Array[] = [];
  private size = 0;
  private kind: "text" | "bytes" | null = null;
  constructor(
    private readonly maxMessageBytes: number,
    private readonly maxBytesFrame: number = MAX_BYTES_FRAME,
  ) {}

  /** The whole frame on a `final`, else null. Throws `bad-frame` on a violation. */
  push(plaintext: Uint8Array): ReassembledFrame | null {
    const type = plaintext[0];
    const text = type === TYPE_CONTINUATION || type === TYPE_FINAL;
    const bytes = type === TYPE_BYTES_CONTINUATION || type === TYPE_BYTES_FINAL;
    if (!text && !bytes) {
      throw new NoiseError("bad-frame", `unexpected message type ${String(type)}`);
    }
    const kind = text ? "text" : "bytes";
    if (this.kind !== null && this.kind !== kind) {
      throw new NoiseError("bad-frame", "the message kind changed mid-frame");
    }
    const content = plaintext.subarray(1);
    const cap = bytes ? this.maxBytesFrame : this.maxMessageBytes;
    if (this.size + content.length > cap) {
      throw new NoiseError("bad-frame", `message exceeds ${cap} bytes`);
    }
    this.kind = kind;
    this.parts.push(content);
    this.size += content.length;
    const done = text ? type === TYPE_FINAL : type === TYPE_BYTES_FINAL;
    if (!done) return null;
    const whole = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) {
      whole.set(p, at);
      at += p.length;
    }
    this.parts = [];
    this.size = 0;
    this.kind = null;
    return text ? { kind: "text", data: decoder.decode(whole) } : { kind: "bytes", data: whole };
  }
}
