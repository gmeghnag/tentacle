/**
 * A test publisher: real Ed25519 (WebCrypto) and ML-DSA-65 (Bun, via pq-bun)
 * keys that sign API requests with the composite signature, plus knobs that
 * build the bad variants a host must refuse.
 */
import { createHash } from "node:crypto";
import {
  APPS_HEADERS,
  APPS_PQ_CONTEXT,
  appsOwnerKeyMaterial,
  appsSigningPayload,
  encodeBase64Url,
} from "@tentacle/protocol";
import { bunPq } from "@tentacle/transport/pq-bun";

export interface SignInput {
  readonly method: string;
  readonly path: string;
  readonly domain: string;
  readonly date: number;
  readonly body?: Uint8Array;
  readonly nonce?: string;
}

/** Ways to sign wrong, for the refusal tests. */
export interface SignKnobs {
  /** Replace the Ed25519 half with 64 zero bytes. */
  readonly zeroEd?: boolean;
  /** Replace the ML-DSA half with 3309 zero bytes. */
  readonly zeroPq?: boolean;
  /** Send the ML-DSA half first (same total length). */
  readonly swapped?: boolean;
  /** Send only the 64-byte Ed25519 signature (the v1 layout). */
  readonly edOnly?: boolean;
  /** The ML-DSA context (default `APPS_PQ_CONTEXT`). */
  readonly context?: string;
  /** Rewrite the payload before BOTH halves sign it. */
  readonly payload?: (payload: string) => string;
}

export interface Publisher {
  /** The owner key the host derives (and keys ownership, limits, takedowns on). */
  readonly key: string;
  /** The Ed25519 public key as `Tentacle-Key` carries it. */
  readonly edKey: string;
  /** The ML-DSA-65 public key as `Tentacle-Key-PQ` carries it. */
  readonly pqKey: string;
  readonly edPrivate: CryptoKey;
  readonly pqSeed: Uint8Array;
  headers(input: SignInput, knobs?: SignKnobs): Promise<Record<string, string>>;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function freshNonce(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

/** The owner key of a key pair, computed here independently of the host. */
export function ownerKeyOf(edKey: Uint8Array, pqKey: Uint8Array): string {
  return encodeBase64Url(
    new Uint8Array(createHash("sha256").update(appsOwnerKeyMaterial(edKey, pqKey)).digest()),
  );
}

/** A fresh publisher; `share` reuses one half of another (the mixed-key cases). */
export async function createPublisher(
  share: { readonly ed?: Publisher; readonly pq?: Publisher } = {},
): Promise<Publisher> {
  let edPrivate: CryptoKey;
  let edRaw: Uint8Array;
  if (share.ed === undefined) {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as { publicKey: CryptoKey; privateKey: CryptoKey };
    edPrivate = pair.privateKey;
    edRaw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  } else {
    edPrivate = share.ed.edPrivate;
    edRaw = new Uint8Array(Buffer.from(share.ed.edKey, "base64url"));
  }
  let pqSeed: Uint8Array;
  let pqRaw: Uint8Array;
  if (share.pq === undefined) {
    const pair = await bunPq.sigKeygen();
    pqSeed = pair.seed;
    pqRaw = pair.pk;
  } else {
    pqSeed = share.pq.pqSeed;
    pqRaw = await bunPq.sigPublicKey(pqSeed);
  }
  const edKey = encodeBase64Url(edRaw);
  const pqKey = encodeBase64Url(pqRaw);
  return {
    key: ownerKeyOf(edRaw, pqRaw),
    edKey,
    pqKey,
    edPrivate,
    pqSeed,
    async headers(input, knobs = {}) {
      const nonce = input.nonce ?? freshNonce();
      const date = String(input.date);
      const signed = appsSigningPayload({
        method: input.method,
        domain: input.domain,
        path: input.path,
        date,
        nonce,
        bodySha256Hex: await sha256Hex(input.body ?? new Uint8Array()),
      });
      const payload = new TextEncoder().encode(knobs.payload?.(signed) ?? signed);
      const ed = knobs.zeroEd
        ? new Uint8Array(64)
        : new Uint8Array(await crypto.subtle.sign("Ed25519", edPrivate, payload));
      const pq = knobs.zeroPq
        ? new Uint8Array(3309)
        : await bunPq.sigSign(
            pqSeed,
            payload,
            new TextEncoder().encode(knobs.context ?? APPS_PQ_CONTEXT),
          );
      const halves = knobs.edOnly ? [ed] : knobs.swapped ? [pq, ed] : [ed, pq];
      const signature = new Uint8Array(halves.reduce((n, h) => n + h.length, 0));
      let at = 0;
      for (const half of halves) {
        signature.set(half, at);
        at += half.length;
      }
      return {
        [APPS_HEADERS.key]: edKey,
        [APPS_HEADERS.keyPq]: pqKey,
        [APPS_HEADERS.date]: date,
        [APPS_HEADERS.nonce]: nonce,
        [APPS_HEADERS.signature]: encodeBase64Url(signature),
      };
    },
  };
}
