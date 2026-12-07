/**
 * Publisher authentication: a request signed with Ed25519 AND ML-DSA-65 (both
 * must verify), with a date and a nonce (docs/feat/session-apps-host.md D2/D3,
 * docs/feat/apps-pq-publisher.md). Two stages, so the server can refuse on the
 * headers alone before it reads a body: `checkSignedHeaders` (shape, clock),
 * then `verifySignedBody` (hash, both signatures, nonce).
 */
import { createHash } from "node:crypto";
import {
  APPS_ED25519_SIGNATURE_BYTES,
  APPS_HEADERS,
  APPS_KEY_BYTES,
  APPS_NONCE_BYTES,
  APPS_PQ_CONTEXT,
  APPS_PQ_KEY_BYTES,
  APPS_SIGNATURE_BYTES,
  type AppsErrorCode,
  appsOwnerKeyMaterial,
  appsSigningPayload,
  decodeBase64Url,
  encodeBase64Url,
} from "@tentacle/protocol";
import { bunPq } from "@tentacle/transport/pq-bun";

export type Refusal = {
  readonly ok: false;
  readonly error: AppsErrorCode;
  readonly message: string;
  readonly serverTime?: number;
};

/** What is read of a request's headers (structural: Bun's and Node's types differ). */
export interface HeaderReader {
  get(name: string): string | null;
}

export interface SignedHeaders {
  /**
   * The owner key, base64url(SHA-256(label ‖ Ed25519 key ‖ ML-DSA key)): the
   * publisher's identity (ownership, limits, nonces, takedowns).
   */
  readonly key: string;
  readonly edKey: Uint8Array;
  readonly pqKey: Uint8Array;
  readonly edSignature: Uint8Array;
  readonly pqSignature: Uint8Array;
  /** The date header's own text (it is what was signed). */
  readonly date: string;
  readonly dateMs: number;
  readonly nonce: string;
}

const PQ_CONTEXT = new TextEncoder().encode(APPS_PQ_CONTEXT);

const UPDATE_TENTACLE =
  "this apps host needs a post-quantum publisher key: update tentacle on this computer";

const refuse = (error: AppsErrorCode, message: string): Refusal => ({
  ok: false,
  error,
  message,
});

/** A canonical base64url value of exactly `bytes` bytes. */
function binary(value: string | null, bytes: number): Uint8Array | undefined {
  const length = Math.ceil((bytes * 4) / 3);
  if (value === null || value.length !== length) {
    return undefined;
  }
  const decoded = decodeBase64Url(value);
  return decoded?.length === bytes ? decoded : undefined;
}

export function checkSignedHeaders(
  headers: HeaderReader,
  clock: { readonly now: number; readonly startedAt: number; readonly skewMs: number },
): { readonly ok: true; readonly request: SignedHeaders } | Refusal {
  // An older publisher (Ed25519 only) sends no ML-DSA key: tell it what to do.
  if (headers.get(APPS_HEADERS.keyPq) === null) {
    return refuse("bad_request", UPDATE_TENTACLE);
  }
  const date = headers.get(APPS_HEADERS.date);
  const nonce = headers.get(APPS_HEADERS.nonce);
  // Exact lengths first: an oversize value is refused before any decode or crypto.
  const edKey = binary(headers.get(APPS_HEADERS.key), APPS_KEY_BYTES);
  const pqKey = binary(headers.get(APPS_HEADERS.keyPq), APPS_PQ_KEY_BYTES);
  const signature = binary(headers.get(APPS_HEADERS.signature), APPS_SIGNATURE_BYTES);
  if (
    edKey === undefined ||
    pqKey === undefined ||
    signature === undefined ||
    nonce === null ||
    binary(nonce, APPS_NONCE_BYTES) === undefined ||
    date === null ||
    !/^[1-9][0-9]{0,15}$/.test(date) ||
    !Number.isSafeInteger(Number(date))
  ) {
    return refuse("bad_request", "missing or malformed signature headers");
  }
  const dateMs = Number(date);
  if (Math.abs(clock.now - dateMs) > clock.skewMs) {
    return {
      ...refuse("clock_skew", "the request date is too far from the host's clock"),
      serverTime: clock.now,
    };
  }
  // The nonce cache is memory-only: whatever was signed before this process
  // started may already have been used.
  if (dateMs < clock.startedAt) {
    return refuse("replay", "the request was signed before the host started");
  }
  return {
    ok: true,
    request: {
      key: ownerKeyOf(edKey, pqKey),
      edKey,
      pqKey,
      edSignature: signature.subarray(0, APPS_ED25519_SIGNATURE_BYTES),
      pqSignature: signature.subarray(APPS_ED25519_SIGNATURE_BYTES),
      date,
      dateMs,
      nonce,
    },
  };
}

/** base64url(SHA-256(label ‖ Ed25519 key ‖ ML-DSA key)), 43 chars; sync. */
function ownerKeyOf(edKey: Uint8Array, pqKey: Uint8Array): string {
  const digest = createHash("sha256").update(appsOwnerKeyMaterial(edKey, pqKey)).digest();
  return encodeBase64Url(new Uint8Array(digest));
}

/**
 * The owner key the headers CLAIM (nothing verified yet), or `""` when either
 * key header is malformed: the pre-crypto renewal priority reads it.
 */
export function claimKeyOf(headers: HeaderReader): string {
  const edKey = binary(headers.get(APPS_HEADERS.key), APPS_KEY_BYTES);
  const pqKey = binary(headers.get(APPS_HEADERS.keyPq), APPS_PQ_KEY_BYTES);
  return edKey === undefined || pqKey === undefined ? "" : ownerKeyOf(edKey, pqKey);
}

/**
 * Run once before listening: ML-DSA-65 with a context must work in THIS binary
 * (keygen → sign → verify, and a wrong context must not verify). `false` (or a
 * throw, reported as `false`) = do not serve with a broken verifier.
 */
export async function pqSelfTest(): Promise<boolean> {
  try {
    const { pk, seed } = await bunPq.sigKeygen();
    const message = new TextEncoder().encode("tentacle apps-host self-test");
    const signature = await bunPq.sigSign(seed, message, PQ_CONTEXT);
    const good = await bunPq.sigVerify(pk, message, signature, PQ_CONTEXT);
    const wrongContext = await bunPq.sigVerify(
      pk,
      message,
      signature,
      new TextEncoder().encode("tentacle-apps/1"),
    );
    return good && !wrongContext;
  } catch {
    return false;
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Ed25519 first, then ML-DSA-65 with the apps context: BOTH must verify. */
async function verifies(request: SignedHeaders, payload: string): Promise<boolean> {
  const bytes = new TextEncoder().encode(payload);
  let ed: boolean;
  try {
    const key = await crypto.subtle.importKey("raw", request.edKey, { name: "Ed25519" }, false, [
      "verify",
    ]);
    ed = await crypto.subtle.verify("Ed25519", key, request.edSignature, bytes);
  } catch {
    // 32 bytes that are not a curve point: nobody's key.
    return false;
  }
  if (!ed) {
    return false;
  }
  // A predicate: a malformed key or signature answers false.
  return bunPq.sigVerify(request.pqKey, bytes, request.pqSignature, PQ_CONTEXT);
}

interface SeenNonce {
  readonly expiry: number;
  /** The app whose reserve it came out of (the cache was full). */
  readonly reservedFor?: string;
}

/**
 * The nonces of verified requests, remembered for as long as their date would
 * still be accepted. Full = refuse: evicting an in-window nonce would reopen
 * replay. A `reserveFor` app (a live app being renewed by its owner) may still
 * add `reservePerApp` of them to a full cache, so a flood lets no lease lapse.
 */
export class NonceGuard {
  private readonly seen = new Map<string, SeenNonce>();
  /** How many of each app's reserve are held. */
  private readonly reserved = new Map<string, number>();
  /** The earliest expiry held, so a full cache is not rescanned for nothing. */
  private earliest = Number.POSITIVE_INFINITY;

  constructor(
    private readonly options: {
      readonly max: number;
      readonly skewMs: number;
      readonly reservePerApp?: number;
    },
  ) {}

  get size(): number {
    return this.seen.size;
  }

  use(
    key: string,
    nonce: string,
    dateMs: number,
    now: number,
    reserveFor?: string,
  ): "ok" | "replay" | "busy" {
    const entry = `${key}:${nonce}`;
    const known = this.seen.get(entry);
    if (known !== undefined) {
      if (known.expiry >= now) {
        return "replay";
      }
      this.forget(entry, known);
    }
    if (this.seen.size >= this.options.max) {
      this.prune(now);
    }
    let reservedFor: string | undefined;
    if (this.seen.size >= this.options.max) {
      const held = reserveFor === undefined ? 0 : (this.reserved.get(reserveFor) ?? 0);
      if (reserveFor === undefined || held >= (this.options.reservePerApp ?? 0)) {
        return "busy";
      }
      this.reserved.set(reserveFor, held + 1);
      reservedFor = reserveFor;
    }
    const expiry = dateMs + this.options.skewMs;
    this.seen.set(entry, { expiry, ...(reservedFor === undefined ? {} : { reservedFor }) });
    this.earliest = Math.min(this.earliest, expiry);
    return "ok";
  }

  private forget(entry: string, { reservedFor }: SeenNonce): void {
    this.seen.delete(entry);
    if (reservedFor === undefined) {
      return;
    }
    const left = (this.reserved.get(reservedFor) ?? 1) - 1;
    if (left === 0) {
      this.reserved.delete(reservedFor);
    } else {
      this.reserved.set(reservedFor, left);
    }
  }

  /** Forget the nonces whose request could no longer be accepted anyway. */
  prune(now: number): void {
    if (now <= this.earliest) {
      return;
    }
    let earliest = Number.POSITIVE_INFINITY;
    for (const [entry, nonce] of this.seen) {
      if (nonce.expiry < now) {
        this.forget(entry, nonce);
      } else {
        earliest = Math.min(earliest, nonce.expiry);
      }
    }
    this.earliest = earliest;
  }
}

/** Verify the signature over what actually arrived, then burn the nonce. */
export async function verifySignedBody(
  request: SignedHeaders,
  input: {
    readonly method: string;
    readonly path: string;
    readonly domain: string;
    readonly body: Uint8Array;
    readonly nonces: NonceGuard;
    readonly now: number;
    /** The live app this request renews for its owner (see `NonceGuard`). */
    readonly reserveFor?: string;
  },
): Promise<{ readonly ok: true } | Refusal> {
  const payload = appsSigningPayload({
    method: input.method,
    domain: input.domain,
    path: input.path,
    date: request.date,
    nonce: request.nonce,
    bodySha256Hex: await sha256Hex(input.body),
  });
  if (!(await verifies(request, payload))) {
    return refuse("bad_signature", "the signature does not match the request");
  }
  const used = input.nonces.use(
    request.key,
    request.nonce,
    request.dateMs,
    input.now,
    input.reserveFor,
  );
  if (used === "replay") {
    return refuse("replay", "this request was already received");
  }
  if (used === "busy") {
    return refuse("busy", "the host is busy; retry shortly");
  }
  return { ok: true };
}
