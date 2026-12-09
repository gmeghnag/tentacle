/**
 * An end-to-end encrypted `DuplexChannel`: a decorator that runs
 * `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256` over another channel and
 * resolves only once the handshake is confirmed, so whatever is built on it
 * (`RpcPeer`, `Connection`, `RemoteClient`) never sees a byte before
 * authentication and needs no change (docs/feat/e2e-channel.md,
 * docs/feat/e2e-pq-kex.md). Reached only through the subpath
 * `@tentacle/transport/noise`, so existing importers load no crypto.
 *
 * Three flights: → IKhfs message 1 plus the initiator's ML-KEM encapsulation
 * key, its payload the initiator's ML-DSA-65 key and signature over `h1`
 * (replayable, so it carries nothing secret); ← message 2 carrying an
 * authenticated status byte (allow or deny, decided by
 * `authorize(remoteStatic, remotePqId)`), the ML-KEM ciphertext and the
 * responder's ML-DSA-65 key and signature over `h2` (E2E v4,
 * docs/feat/pq-identity.md); → a confirm, the first transport message. The
 * responder resolves only on the confirm: a replayed message 1 gets an answer
 * but never a channel.
 *
 * Any violation — a failed decrypt, a replay, a gap, a malformed frame, an
 * unknown type, the size cap — closes the raw channel, discards partial
 * reassembly, reports through `onViolation` and delivers nothing. Never drops.
 */
import {
  type ByteCarrier,
  type CarrierFrame,
  type DuplexChannel,
  checkBytesFrame,
} from "./channel.ts";
import {
  type ReassembledFrame,
  Reassembler,
  TYPE_CONFIRM,
  binaryFrame,
  chunk,
  chunkBytes,
  readVersioned,
  withVersion,
} from "./noise-frame.ts";
import {
  type CipherState,
  IkHfsInitiator,
  IkHfsResponder,
  NoiseError,
  publicKeyOf,
} from "./noise.ts";
import {
  CTX_INITIATOR_BYTES,
  CTX_RESPONDER_BYTES,
  encodeInitiatorPayload,
  encodeResponderPayload,
  parseInitiatorPayload,
  parseResponderPayload,
  pqIdOf,
  samePqId,
} from "./pq-identity.ts";
import { type KemKeyHandle, type PqKem, kemFailureMessage } from "./pq-native.ts";

export { NoiseError, type NoiseErrorKind, publicKeyOf } from "./noise.ts";
/** The hybrid identity's fingerprint and contexts (E2E v4). */
export {
  CTX_INITIATOR,
  CTX_RESPONDER,
  PQ_ID_BYTES,
  PQ_ID_PREFIX,
  pqIdOf,
  samePqId,
} from "./pq-identity.ts";
/** The pairing compare code rides the same subpath: a client that pairs loads this crypto once. */
export {
  PAIRING_SAS_DIGITS,
  PAIRING_SAS_PREFIX,
  formatPairingSas,
  pairingSas,
} from "./pairing-sas.ts";
/** The browser compare code (web grants, S3): the same subpath, its own prefix. */
export { WEB_SAS_PREFIX, webSas } from "./web-sas.ts";
/** The relay mailbox seal (web client S4): the browser opens, the phone seals — same subpath. */
export {
  WEB_MAILBOX_INFO,
  WEB_MAILBOX_PSK_ID,
  type WebMailboxOpenKey,
  type WebMailboxOpenResult,
  type WebMailboxRefusal,
  type WebMailboxSealKey,
  openWebMailbox,
  sealWebMailbox,
} from "./web-mailbox-seal.ts";

/** This channel's own version, bound in the prologue (not `PROTOCOL_VERSION`: a skew stays a clean `VersionMismatch`). v3: `IKhfs`, hybrid X25519 + ML-KEM-768. v4: plus an ML-DSA-65 signature from each end (docs/feat/pq-identity.md). */
export const E2E_CHANNEL_VERSION = 4;
export const PROLOGUE: Uint8Array = new TextEncoder().encode(`tentacle-e2e/${E2E_CHANNEL_VERSION}`);

/** Below the client's 15 s dial deadline, so the error stays specific. */
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
/** Above the 24 MiB a worst-case 8 MiB-unit frame needs in UTF-8: the peer's own size answer keeps working. */
export const RESPONDER_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
/** The client has no frame limit today and snapshots are unbounded; the daemon is pinned. */
export const INITIATOR_MAX_MESSAGE_BYTES = 256 * 1024 * 1024;

const STATUS_ALLOW = 0x00;
const STATUS_DENY = 0x01;
const EMPTY = new Uint8Array(0);

/** A signer that throws or returns garbage fails the handshake by name, never with key material. */
async function signStep(identity: PqIdentity, h: Uint8Array, ctx: Uint8Array): Promise<Uint8Array> {
  let signature: Uint8Array;
  try {
    signature = await identity.sign(h, ctx);
  } catch {
    throw new NoiseError("handshake-failed", "ml-dsa signing failed");
  }
  if (!(signature instanceof Uint8Array)) {
    throw new NoiseError("handshake-failed", "ml-dsa signing returned no signature");
  }
  return signature;
}

/** `false` and a throw are the same answer: the peer is not who it claims. */
async function verifyStep(
  verify: PqVerify,
  publicKey: Uint8Array,
  h: Uint8Array,
  signature: Uint8Array,
  ctx: Uint8Array,
  who: string,
): Promise<void> {
  let ok = false;
  try {
    ok = (await verify(publicKey, h, signature, ctx)) === true;
  } catch {
    ok = false;
  }
  if (!ok) throw new NoiseError("handshake-failed", `the ${who}'s ml-dsa signature did not verify`);
}

/** `n` cryptographically random bytes. Required: there is no silent fallback. */
export type Random = (length: number) => Uint8Array;

/** WebCrypto randomness (Bun). The app passes its own (`expo-crypto`). */
export const systemRandom: Random = (length) => crypto.getRandomValues(new Uint8Array(length));

export interface HandshakeTimer {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemTimer: HandshakeTimer = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface PqIdentity {
  /** The ML-DSA-65 public key (1952 bytes) sent in this side's payload. */
  readonly publicKey: Uint8Array;
  sign(message: Uint8Array, context: Uint8Array): Promise<Uint8Array>;
}

export type PqVerify = (
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
  context: Uint8Array,
) => Promise<boolean>;

export interface NoiseChannelOptions {
  /** This side's X25519 private key (32 bytes). */
  readonly staticKey: Uint8Array;
  readonly random: Random;
  /**
   * The ML-KEM backend. REQUIRED, like `random`: the transport has no silent
   * fallback, because "which implementation guards the channel" is a security
   * property and a default would hide it (docs/feat/pq-native-computer.md O2).
   * The computer passes `bunPq`, the phone its native backend (CryptoKit or aws-lc).
   */
  readonly kem: PqKem;
  /**
   * This side's ML-DSA-65 identity (E2E v4, docs/feat/pq-identity.md O1):
   * REQUIRED, no default, for the reason `kem` is. `sign` gets the transcript
   * hash and this role's FIPS 204 context; the key stays wherever it lives
   * (a seed on the computer, a Keychain/Secure Enclave key on the phone).
   */
  readonly identity: PqIdentity;
  /** ML-DSA-65 verification of the PEER's signature. REQUIRED, no default. */
  readonly verify: PqVerify;
  readonly handshakeTimeoutMs?: number;
  /** Cap on one reassembled frame, and on frames queued before the handlers exist. */
  readonly maxMessageBytes?: number;
  /** Every failure the peer (or the path) caused; for an audit line. Never writes anywhere itself. */
  readonly onViolation?: (error: NoiseError) => void;
  readonly timer?: HandshakeTimer;
}

export interface InitiatorOptions extends NoiseChannelOptions {
  /** The responder's pinned static public key. */
  readonly remoteStatic: Uint8Array;
  /** The responder's pinned ML-DSA fingerprint (`pqIdOf`, 32 bytes). */
  readonly remotePqId: Uint8Array;
}

/**
 * What `authorize` decided, when it allows: an unknown-but-admitted peer (a
 * pairing window) gets a MUCH smaller reassembly cap than a paired device, and
 * the cap has to be known before the channel exists — `Secured` fixes it at
 * construction, and the responder reads its own default before the key is
 * known (`docs/feat/device-pairing.md` P1).
 */
export interface AuthorizeAllow {
  readonly allow: true;
  /** Reassembled-frame cap for this peer, in bytes. Missing = the responder default. */
  readonly maxMessageBytes: number;
}

export type AuthorizeVerdict = boolean | AuthorizeAllow;

export interface ResponderOptions extends NoiseChannelOptions {
  /**
   * Is this initiator's static key allowed? A throw or a rejection fails closed.
   * `boolean` as before; an `AuthorizeAllow` allows AND caps this peer.
   */
  readonly authorize: (
    remoteStatic: Uint8Array,
    remotePqId: Uint8Array,
  ) => AuthorizeVerdict | Promise<AuthorizeVerdict>;
}

/** A confirmed channel, the peer's authenticated static key and its ML-DSA fingerprint. */
export interface SecureChannel extends DuplexChannel {
  readonly remoteStatic: Uint8Array;
  /** `pqIdOf` of the peer's ML-DSA-65 key, whose signature over the transcript was verified. */
  readonly remotePqId: Uint8Array;
}

export interface StaticKeypair {
  readonly privateKey: Uint8Array;
  readonly publicKey: Uint8Array;
}

function draw(random: Random | undefined, length: number): Uint8Array {
  if (typeof random !== "function") {
    throw new NoiseError("handshake-failed", "no randomness source");
  }
  const out = random(length);
  if (!(out instanceof Uint8Array) || out.length !== length) {
    throw new NoiseError("handshake-failed", `randomness source did not return ${length} bytes`);
  }
  return out;
}

export function generateStaticKeypair(random: Random): StaticKeypair {
  const privateKey = draw(random, 32);
  return { privateKey, publicKey: publicKeyOf(privateKey) };
}

const asNoise = (error: unknown, kind: NoiseError["kind"] = "handshake-failed"): NoiseError =>
  error instanceof NoiseError
    ? error
    : new NoiseError(kind, error instanceof Error ? error.message : String(error));

/**
 * What a verdict means: allowed or not, and the cap to build with. Anything the
 * responder does not understand — `null`, a wrong shape, a cap that is not a
 * positive integer — FAILS CLOSED: a caller's bug must never widen access.
 */
function readVerdict(
  verdict: AuthorizeVerdict,
  fallback: number,
): { readonly allowed: boolean; readonly maxMessageBytes: number } {
  if (typeof verdict === "boolean") {
    return { allowed: verdict, maxMessageBytes: fallback };
  }
  if (typeof verdict === "object" && verdict !== null && verdict.allow === true) {
    const cap = verdict.maxMessageBytes;
    if (typeof cap !== "number" || !Number.isSafeInteger(cap) || cap <= 0) {
      return { allowed: false, maxMessageBytes: fallback };
    }
    return { allowed: true, maxMessageBytes: cap };
  }
  return { allowed: false, maxMessageBytes: fallback };
}

/** The channel once the keys are split: sealing, chunking, reassembly, the pre-handler queue. */
class Secured implements SecureChannel {
  private closed = false;
  private onMessage: ((data: string) => void) | undefined;
  private onBytes: ((data: Uint8Array) => void) | undefined;
  private onClose: (() => void) | undefined;
  private readonly queue: ReassembledFrame[] = [];
  private queuedUnits = 0;
  private closePending = false;
  private closeDelivered = false;
  private flushScheduled = false;
  private reassembler: Reassembler;

  constructor(
    private readonly raw: ByteCarrier,
    private readonly tx: CipherState,
    private readonly rx: CipherState,
    readonly remoteStatic: Uint8Array,
    readonly remotePqId: Uint8Array,
    private readonly maxMessageBytes: number,
    private readonly report: ((error: NoiseError) => void) | undefined,
  ) {
    this.reassembler = new Reassembler(maxMessageBytes);
  }

  send(data: string): void {
    if (this.closed) return;
    for (const plaintext of chunk(data)) {
      if (!this.emit(plaintext)) return;
    }
  }

  sendBytes(data: Uint8Array): void {
    checkBytesFrame(data);
    if (this.closed) return;
    for (const plaintext of chunkBytes(data)) {
      if (!this.emit(plaintext)) return;
    }
  }

  /** Seal one plaintext and send it. The nonce is consumed before the raw send. */
  emit(plaintext: Uint8Array): boolean {
    if (this.closed) return false;
    try {
      const message = this.tx.encryptWithAd(EMPTY, plaintext);
      this.raw.send(message);
      return true;
    } catch (error) {
      this.violate(asNoise(error, "closed"));
      return false;
    }
  }

  close(): void {
    // Our own close: nothing more is delivered (as `createChannelPair`); only the close.
    // Cleared even if the peer or a violation closed first (`closed` already set).
    this.queue.length = 0;
    this.queuedUnits = 0;
    if (this.closed) return;
    this.closed = true;
    this.reassembler = new Reassembler(this.maxMessageBytes);
    this.raw.close();
  }

  setOnMessage(handler: (data: string) => void): void {
    this.onMessage = handler;
    this.scheduleFlush();
  }

  setOnBytes(handler: (data: Uint8Array) => void): void {
    this.onBytes = handler;
    this.scheduleFlush();
  }

  setOnClose(handler: () => void): void {
    this.onClose = handler;
    this.scheduleFlush();
  }

  /** The responder's third flight: exactly one confirm, nothing else. Throws on anything else. */
  readConfirm(frame: CarrierFrame): void {
    const message = binaryFrame(frame); // a malformed frame stays `bad-frame`
    let plaintext: Uint8Array;
    try {
      plaintext = this.rx.decryptWithAd(EMPTY, message);
    } catch {
      throw new NoiseError("handshake-failed", "handshake confirmation failed to decrypt");
    }
    if (plaintext.length !== 1 || plaintext[0] !== TYPE_CONFIRM) {
      throw new NoiseError("handshake-failed", "expected the handshake confirmation");
    }
  }

  receive(frame: CarrierFrame): void {
    if (this.closed) return;
    let whole: ReassembledFrame | null;
    try {
      whole = this.reassembler.push(this.rx.decryptWithAd(EMPTY, binaryFrame(frame)));
    } catch (error) {
      this.violate(asNoise(error, "bad-frame"));
      return;
    }
    if (whole !== null) this.deliver(whole);
  }

  rawClosed(): void {
    if (this.closePending) return;
    this.closed = true;
    this.reassembler = new Reassembler(this.maxMessageBytes);
    this.closePending = true;
    this.flush();
  }

  private deliver(frame: ReassembledFrame): void {
    if (this.queue.length === 0) {
      if (frame.kind === "text" && this.onMessage) {
        this.onMessage(frame.data);
        return;
      }
      if (frame.kind === "bytes" && this.onBytes) {
        this.onBytes(frame.data);
        return;
      }
    }
    // Before the handlers exist (`RpcPeer` sets both right after the resolve).
    this.queuedUnits += frameUnits(frame);
    if (this.queuedUnits > this.maxMessageBytes) {
      this.violate(new NoiseError("bad-frame", "undelivered frames exceed the message cap"));
      return;
    }
    this.queue.push(frame);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flush();
    });
  }

  /** Frames first (in arrival order, each kind to its own handler), then the close. */
  private flush(): void {
    while (this.queue.length > 0) {
      const frame = this.queue[0];
      if (frame === undefined) return;
      if (frame.kind === "text") {
        if (!this.onMessage) return; // held until the owner sets the handler
      } else if (!this.onBytes) {
        // D4: a byte frame nobody owns closes the channel, never a silent drop.
        this.queue.length = 0;
        this.queuedUnits = 0;
        this.violate(new NoiseError("bad-frame", "a byte frame with no bytes handler"));
        break;
      }
      this.queue.shift();
      this.queuedUnits -= frameUnits(frame);
      if (frame.kind === "text") this.onMessage?.(frame.data);
      else this.onBytes?.(frame.data);
    }
    if (this.queue.length === 0 && this.closePending && this.onClose && !this.closeDelivered) {
      this.closeDelivered = true;
      this.onClose();
    }
  }

  private violate(error: NoiseError): void {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    this.queuedUnits = 0;
    this.reassembler = new Reassembler(this.maxMessageBytes);
    this.raw.close();
    this.report?.(error);
  }
}

/** How much of `queuedUnits` one held frame costs (its payload, either kind). */
function frameUnits(frame: ReassembledFrame): number {
  return frame.data.length;
}

type Phase =
  | "await-msg1"
  | "authorizing"
  | "denied"
  | "refused"
  | "await-confirm"
  | "await-msg2"
  | "open"
  | "failed";

/** The raw channel's handlers and the handshake timer, shared by both roles. */
function handshake(
  raw: ByteCarrier,
  options: NoiseChannelOptions,
  role: "initiator" | "responder",
  start: (ctx: {
    readonly fail: (error: NoiseError, report: boolean) => void;
    readonly open: (secured: Secured) => void;
    /** A version refusal was sent: reported now, rejected on the close (or the timer), as a deny. */
    readonly refuse: (error: NoiseError) => void;
    phase(): Phase;
    setPhase(phase: Phase): void;
    setStep(step: (frame: CarrierFrame) => void): void;
  }) => void,
): Promise<SecureChannel> {
  return new Promise((resolve, reject) => {
    const timer = options.timer ?? systemTimer;
    const timeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    let phase: Phase = role === "initiator" ? "await-msg2" : "await-msg1";
    let secured: Secured | null = null;
    let refusal: NoiseError | null = null;
    let step: (frame: CarrierFrame) => void = () => {};
    let handle: unknown;
    const stopTimer = (): void => {
      if (handle !== undefined) timer.clearTimeout(handle);
      handle = undefined;
    };
    const fail = (error: NoiseError, report: boolean): void => {
      if (phase === "failed" || phase === "open") return;
      phase = "failed";
      stopTimer();
      raw.close();
      if (report) options.onViolation?.(error);
      reject(error);
    };
    const open = (s: Secured): void => {
      if (phase === "failed" || phase === "open") return;
      phase = "open";
      secured = s;
      stopTimer();
      resolve(s);
    };

    const refuse = (error: NoiseError): void => {
      if (phase === "failed" || phase === "open") return;
      phase = "refused";
      refusal = error;
      options.onViolation?.(error);
    };

    raw.setOnMessage((frame) => {
      if (phase === "open") {
        secured?.receive(frame);
        return;
      }
      if (phase === "failed") return;
      if (phase === "refused" && refusal) {
        fail(refusal, false);
        return;
      }
      try {
        step(frame);
      } catch (error) {
        fail(asNoise(error), true);
      }
    });
    raw.setOnClose(() => {
      if (phase === "open") {
        secured?.rawClosed();
        return;
      }
      if (phase === "refused" && refusal) {
        fail(refusal, false);
        return;
      }
      if (phase === "denied") {
        fail(new NoiseError("denied", "the device was refused"), false);
        return;
      }
      fail(
        new NoiseError(
          "closed",
          role === "initiator"
            ? "the connection closed during the secure handshake (is the pinned daemon key right?)"
            : "the connection closed during the secure handshake",
        ),
        false,
      );
    });
    handle = timer.setTimeout(() => {
      handle = undefined;
      if (phase === "denied") fail(new NoiseError("denied", "the device was refused"), false);
      else if (phase === "refused" && refusal) fail(refusal, false);
      else fail(new NoiseError("timeout", `no secure handshake after ${timeoutMs} ms`), true);
    }, timeoutMs);

    try {
      start({
        fail,
        open,
        refuse,
        phase: () => phase,
        setPhase: (p) => {
          if (phase !== "failed" && phase !== "open") phase = p;
        },
        setStep: (s) => {
          step = s;
        },
      });
    } catch (error) {
      // Before anything was sent (bad keys, no randomness): loud, no weak key.
      fail(asNoise(error), false);
    }
  });
}

/** The client side: pins the responder's key, resolves once the responder allowed it. */
export function noiseInitiator(
  raw: ByteCarrier,
  options: InitiatorOptions,
): Promise<SecureChannel> {
  const max = options.maxMessageBytes ?? INITIATOR_MAX_MESSAGE_BYTES;
  return handshake(raw, options, "initiator", ({ fail, open, phase, setStep }) => {
    if (!(options.remotePqId instanceof Uint8Array) || options.remotePqId.length !== 32) {
      throw new NoiseError(
        "handshake-failed",
        "the responder's ml-dsa fingerprint must be 32 bytes",
      );
    }
    const hs = new IkHfsInitiator({
      staticKey: options.staticKey,
      ephemeralKey: draw(options.random, 32),
      remoteStatic: options.remoteStatic,
      prologue: PROLOGUE,
    });
    let decapsulationKey: KemKeyHandle | null = null;
    /** Which KEM operation is in flight: a frame meanwhile fails closed, never queues. */
    let busy: "keygen" | "decaps" | null = null;
    const pending = (): never => {
      throw new NoiseError("handshake-failed", "unexpected frame during the handshake");
    };

    /** Message 2 read, ciphertext decapsulated: the rest of the transcript, then the confirm. */
    const decapsulate = async (key: KemKeyHandle, ct: Uint8Array): Promise<void> => {
      let sharedSecret: Uint8Array;
      try {
        sharedSecret = await options.kem.kemDecaps(key, ct);
      } catch (error) {
        fail(new NoiseError("handshake-failed", kemFailureMessage(error, "decapsulation")), true);
        return;
      }
      // Closed or timed out while the KEM ran: build nothing, send nothing.
      if (phase() !== "await-msg2") return;
      try {
        const { payload, h2 } = hs.finishMessage2(sharedSecret);
        const reply = parseResponderPayload(payload);
        // O2: the fingerprint FIRST (a hash), then the signature — on allow AND
        // deny, so a forged deny is never shown as "denied".
        if (!samePqId(pqIdOf(reply.publicKey), options.remotePqId)) {
          throw new NoiseError(
            "handshake-failed",
            "the responder's ml-dsa key is not the pinned one",
          );
        }
        await verifyStep(
          options.verify,
          reply.publicKey,
          h2,
          reply.signature,
          CTX_RESPONDER_BYTES,
          "responder",
        );
        if (phase() !== "await-msg2") return; // closed or timed out while verifying
        busy = null;
        if (reply.status === STATUS_DENY) {
          // Authenticated: the responder's static key AND its ML-DSA key said it.
          fail(new NoiseError("denied", "the daemon refused this device"), false);
          return;
        }
        if (reply.status !== STATUS_ALLOW) {
          throw new NoiseError("handshake-failed", "unknown handshake status");
        }
        const t = hs.split();
        const secured = new Secured(
          raw,
          t.send,
          t.recv,
          options.remoteStatic,
          Uint8Array.from(options.remotePqId),
          max,
          options.onViolation,
        );
        open(secured);
        secured.emit(Uint8Array.of(TYPE_CONFIRM));
      } catch (error) {
        fail(asNoise(error), true);
      }
    };

    // The keypair is async (Bun's native ML-KEM has no sync op): until message 1
    // exists, a frame is a protocol violation, not a no-op (the window `:391` left).
    busy = "keygen";
    setStep(pending);
    const start = async (): Promise<void> => {
      let pair: { ek: Uint8Array; dk: KemKeyHandle };
      try {
        pair = await options.kem.kemKeygen();
      } catch (error) {
        fail(new NoiseError("handshake-failed", kemFailureMessage(error, "key generation")), false);
        return;
      }
      if (phase() !== "await-msg2") return; // closed or timed out while generating
      let message1: Uint8Array;
      try {
        const h1 = hs.beginMessage1(pair.ek);
        const signature = await signStep(options.identity, h1, CTX_INITIATOR_BYTES);
        if (phase() !== "await-msg2") return; // closed or timed out while signing
        message1 = hs.finishMessage1(
          encodeInitiatorPayload({ publicKey: options.identity.publicKey, signature }),
        );
      } catch (error) {
        fail(asNoise(error), false);
        return;
      }
      decapsulationKey = pair.dk;
      busy = null;
      setStep((frame) => {
        if (busy) pending();
        // The version byte (or a lone refusal byte) is read before any crypto.
        const ct = hs.readMessage2(readVersioned(frame, E2E_CHANNEL_VERSION));
        const key = decapsulationKey;
        decapsulationKey = null; // dropped on use, as the sync handshake did
        if (!key) throw new NoiseError("handshake-failed", "message 1 not written yet");
        busy = "decaps";
        void decapsulate(key, ct);
      });
      raw.send(withVersion(E2E_CHANNEL_VERSION, message1));
    };
    void start();
  });
}

/** The daemon side: learns the initiator's key, asks `authorize`, resolves on the confirm. */
export function noiseResponder(
  raw: ByteCarrier,
  options: ResponderOptions,
): Promise<SecureChannel> {
  const max = options.maxMessageBytes ?? RESPONDER_MAX_MESSAGE_BYTES;
  return handshake(raw, options, "responder", (ctx) => {
    const { fail, open, phase, setPhase, setStep } = ctx;
    const hs = new IkHfsResponder({
      staticKey: options.staticKey,
      ephemeralKey: draw(options.random, 32),
      prologue: PROLOGUE,
    });
    let secured: Secured | null = null;
    setStep((frame) => {
      if (phase() === "await-msg1") {
        let message1: Uint8Array;
        try {
          message1 = readVersioned(frame, E2E_CHANNEL_VERSION);
        } catch (error) {
          // A binary flight of another version gets our version back (a v1 text peer cannot
          // read one): it closes on reading it, the timer covers one that never does.
          if (
            error instanceof NoiseError &&
            error.kind === "version-mismatch" &&
            typeof frame !== "string"
          ) {
            ctx.refuse(error);
            raw.send(Uint8Array.of(E2E_CHANNEL_VERSION));
            return;
          }
          throw error;
        }
        // Its exact length is checked by the handshake; the payload's own length here.
        const { payload, h1 } = hs.readMessage1(message1);
        const claimed = parseInitiatorPayload(payload);
        const remoteStatic = hs.remoteStatic;
        // O2: a fingerprint is a hash, no verify — `authorize` decides on it, and the
        // signature is verified only for a peer it allows (a stranger costs no verify).
        const remotePqId = pqIdOf(claimed.publicKey);
        setPhase("authorizing");
        let verdict: AuthorizeVerdict | Promise<AuthorizeVerdict>;
        try {
          verdict = options.authorize(remoteStatic, remotePqId);
        } catch (error) {
          fail(
            new NoiseError("handshake-failed", `authorize failed: ${asNoise(error).message}`),
            true,
          );
          return;
        }
        Promise.resolve(verdict).then(
          async (ok) => {
            if (phase() !== "authorizing") return; // closed or failed meanwhile: build nothing
            let decided: ReturnType<typeof readVerdict>;
            try {
              decided = readVerdict(ok, max);
            } catch (error) {
              fail(
                new NoiseError("handshake-failed", `authorize failed: ${asNoise(error).message}`),
                true,
              );
              return;
            }
            if (decided.allowed) {
              // Allowed: the initiator must prove it holds the ML-DSA key it named.
              try {
                await verifyStep(
                  options.verify,
                  claimed.publicKey,
                  h1,
                  claimed.signature,
                  CTX_INITIATOR_BYTES,
                  "initiator",
                );
              } catch (error) {
                if (phase() !== "authorizing") return;
                fail(asNoise(error), true);
                return;
              }
              if (phase() !== "authorizing") return; // closed or timed out while verifying
            }
            // Authorize FIRST, encapsulate second — the order the sync handshake had
            // (the encapsulation used to run inside `writeMessage2`, after the verdict).
            let sent: { readonly ct: Uint8Array; readonly ss: Uint8Array };
            try {
              sent = await options.kem.kemEncaps(hs.encapsulationKey);
            } catch (error) {
              // A frame meanwhile already threw on its own: report this one only if we own the phase.
              if (phase() !== "authorizing") return;
              fail(
                new NoiseError("handshake-failed", kemFailureMessage(error, "encapsulation")),
                true,
              );
              return;
            }
            if (phase() !== "authorizing") return; // closed or timed out while encapsulating
            try {
              // Allow and deny are both signed: a deny is as authenticated as an allow.
              const h2 = hs.beginMessage2(sent);
              const signature = await signStep(options.identity, h2, CTX_RESPONDER_BYTES);
              if (phase() !== "authorizing") return; // closed or timed out while signing
              const id = { publicKey: options.identity.publicKey, signature };
              if (!decided.allowed) {
                const message2 = hs.finishMessage2(encodeResponderPayload(STATUS_DENY, id));
                // Not closed here: the initiator closes on reading it (no send-then-close loss); the timer covers one that never does.
                setPhase("denied");
                raw.send(withVersion(E2E_CHANNEL_VERSION, message2));
                return;
              }
              const message2 = hs.finishMessage2(encodeResponderPayload(STATUS_ALLOW, id));
              const t = hs.split();
              // The verdict's cap, when it gave one (P1): an admitted stranger is
              // bounded far below a paired device's default.
              secured = new Secured(
                raw,
                t.send,
                t.recv,
                remoteStatic,
                remotePqId,
                decided.maxMessageBytes,
                options.onViolation,
              );
              setPhase("await-confirm");
              raw.send(withVersion(E2E_CHANNEL_VERSION, message2));
            } catch (error) {
              fail(asNoise(error), true);
            }
          },
          (error: unknown) => {
            if (phase() !== "authorizing") return;
            fail(
              new NoiseError("handshake-failed", `authorize failed: ${asNoise(error).message}`),
              true,
            );
          },
        );
        return;
      }
      if (phase() === "await-confirm" && secured) {
        secured.readConfirm(frame);
        open(secured);
        return;
      }
      if (phase() === "denied") {
        fail(new NoiseError("denied", "the device was refused"), false);
        return;
      }
      throw new NoiseError("handshake-failed", "unexpected frame during the handshake");
    });
  });
}
