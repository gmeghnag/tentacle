/**
 * The browser's side of linking to a computer through the paired phone
 * (docs/feat/web-relay-mailbox.md §4; docs/eval/web-client.md D4 steps 1, 3-5),
 * as PURE logic: S5's page renders it and performs the effects.
 *
 *  1. `newWebLinkCode` — fresh X25519 `Bx`, the ML-DSA identity S1 generated,
 *     `rv` (16 B) and the seal secret `s` (32 B); the QR text and the receiver
 *     URL. The mailbox is on the official relay only (decision 4).
 *  2. `webLinkStep` — the state machine: open the receiver leg, THEN show the
 *     QR; rotate every 60 s until a card arrives; a card → the SAS to compare;
 *     a `granted` for the card's computer → linked.
 *
 * Imports only `@tentacle/protocol` and `@tentacle/transport/noise`, so the
 * browser bundle does not pull the agent or the daemon.
 */
import {
  WEB_MAILBOX_RELAY_URL,
  WEB_MAILBOX_TTL_MS,
  WEB_QR_ROTATE_MS,
  WEB_RENDEZVOUS_BYTES,
  WEB_SECRET_BYTES,
  type WebMailboxCard,
  type WebMailboxGranted,
  decodeBase64Url,
  encodeBase64Url,
  formatWebPayload,
  webMailboxUrls,
} from "@tentacle/protocol";
import {
  type PqIdentity,
  type Random,
  type StaticKeypair,
  formatPairingSas,
  generateStaticKeypair,
  openWebMailbox,
  pqIdOf,
  webSas,
} from "@tentacle/transport/noise";

/** One QR's worth of keys and secrets. Rotated whole: nothing survives a rotation. */
export interface WebLinkCode {
  /** The rendezvous, base64url (the relay path segment). */
  readonly rv: string;
  readonly rvBytes: Uint8Array;
  /** The seal secret `s` (never sent to the relay). */
  readonly secret: Uint8Array;
  readonly browserKey: Uint8Array;
  readonly browserPrivate: Uint8Array;
  readonly identity: PqIdentity;
  /** `fp(Bq)`, in the QR and in the SAS. */
  readonly pqId: Uint8Array;
  /** The QR's text. */
  readonly qr: string;
  /** The receiver leg's URL (`wss://<relay>/w/<rv>`). */
  readonly receiveUrl: string;
  readonly createdAt: number;
}

export interface NewWebLinkCodeInput {
  readonly random: Random;
  /** A fresh ML-DSA-65 identity (S1 `webCryptoPq(...).generateIdentity()`). */
  readonly identity: PqIdentity;
  readonly origin: string;
  readonly label: string;
  readonly now: number;
  /** Default {@link WEB_MAILBOX_RELAY_URL}; a test passes a local relay. */
  readonly relayUrl?: string;
  /** Default `generateStaticKeypair(random)`. */
  readonly x25519Keypair?: () => StaticKeypair;
}

/** A fresh code. Pure given its injected randomness; a bad origin/label throws (caller bug). */
export function newWebLinkCode(input: NewWebLinkCodeInput): WebLinkCode {
  const keypair = input.x25519Keypair?.() ?? generateStaticKeypair(input.random);
  const rvBytes = input.random(WEB_RENDEZVOUS_BYTES);
  const secret = input.random(WEB_SECRET_BYTES);
  const pqId = pqIdOf(input.identity.publicKey);
  const rv = encodeBase64Url(rvBytes);
  const qr = formatWebPayload({
    key: keypair.publicKey,
    pqId,
    rendezvous: rvBytes,
    secret,
    origin: input.origin,
    label: input.label,
  });
  return {
    rv,
    rvBytes,
    secret,
    browserKey: keypair.publicKey,
    browserPrivate: keypair.privateKey,
    identity: input.identity,
    pqId,
    qr,
    receiveUrl: webMailboxUrls(input.relayUrl ?? WEB_MAILBOX_RELAY_URL, rv).receive,
    createdAt: input.now,
  };
}

/** The 6-digit compare code the browser shows for a card: the phone shows the same one. */
export function browserSasOf(code: WebLinkCode, card: WebMailboxCard): string {
  const computerKey = decodeBase64Url(card.computerKey);
  const computerPqId = decodeBase64Url(card.computerPqId);
  if (computerKey === undefined || computerPqId === undefined) {
    // Unreachable: the schema admitted 43 base64url characters.
    throw new Error("browserSasOf: malformed card");
  }
  return formatPairingSas(webSas(computerKey, computerPqId, code.browserKey, code.pqId));
}

/** What the browser hands S5's dialer: the CARD's key is the IK responder key, so a swapped relay cannot MITM. */
export type WebLinkGranted = Omit<WebMailboxGranted, "t">;

export type WebLinkState =
  /** Waiting for a code (`code` absent) or for its receiver leg to open (`code` present). */
  | { readonly kind: "starting"; readonly code?: WebLinkCode }
  /** The QR is on screen. `ignored` counts deposits that did not open (not from this QR's holder). */
  | {
      readonly kind: "showing";
      readonly code: WebLinkCode;
      readonly shownAt: number;
      readonly ignored: number;
    }
  /** A card arrived: the SAS is on screen; rotation stopped. */
  | {
      readonly kind: "comparing";
      readonly code: WebLinkCode;
      readonly card: WebMailboxCard;
      readonly sas: string;
      readonly ignored: number;
    }
  | {
      readonly kind: "linked";
      readonly code: WebLinkCode;
      readonly card: WebMailboxCard;
      readonly granted: WebLinkGranted;
    }
  | { readonly kind: "refused"; readonly reason: string }
  /** The mailbox is gone while comparing (or never opened): the page offers "start again". */
  | { readonly kind: "expired" };

export type WebLinkEvent =
  | { readonly kind: "code-ready"; readonly code: WebLinkCode }
  /** `rv` names the leg (its code's rendezvous): a retired leg's late events are ignored. */
  | { readonly kind: "opened"; readonly rv: string; readonly now: number }
  | { readonly kind: "tick"; readonly now: number }
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "closed"; readonly rv: string; readonly code: number };

export type WebLinkEffect =
  /** Make a fresh code (new identity included) and send `code-ready`. */
  | { readonly kind: "new-code" }
  | { readonly kind: "open-mailbox"; readonly url: string }
  | { readonly kind: "close-mailbox" };

export interface WebLinkStep {
  readonly state: WebLinkState;
  readonly effects: readonly WebLinkEffect[];
}

/** The first step: no code yet, ask for one. */
export function webLinkStart(): WebLinkStep {
  return { state: { kind: "starting" }, effects: [{ kind: "new-code" }] };
}

const stay = (state: WebLinkState): WebLinkStep => ({ state, effects: [] });
const rotate = (closeLeg: boolean): WebLinkStep => ({
  state: { kind: "starting" },
  effects: closeLeg ? [{ kind: "close-mailbox" }, { kind: "new-code" }] : [{ kind: "new-code" }],
});

export function webLinkStep(state: WebLinkState, event: WebLinkEvent): WebLinkStep {
  if ((event.kind === "opened" || event.kind === "closed") && event.rv !== currentRv(state)) {
    // Not the current leg (e.g. the close of the leg a rotation retired): never ours.
    return stay(state);
  }
  switch (state.kind) {
    case "starting":
      return stepStarting(state, event);
    case "showing":
      return stepShowing(state, event);
    case "comparing":
      return stepComparing(state, event);
    default:
      // linked / refused / expired are final: a new attempt starts a new machine.
      return stay(state);
  }
}

function stepStarting(
  state: Extract<WebLinkState, { kind: "starting" }>,
  event: WebLinkEvent,
): WebLinkStep {
  if (event.kind === "code-ready" && state.code === undefined) {
    return {
      state: { kind: "starting", code: event.code },
      effects: [{ kind: "open-mailbox", url: event.code.receiveUrl }],
    };
  }
  if (event.kind === "opened" && state.code !== undefined) {
    // Only now is the QR shown: a phone can never scan a code whose mailbox is not there.
    return stay({ kind: "showing", code: state.code, shownAt: event.now, ignored: 0 });
  }
  if (event.kind === "closed" && state.code !== undefined) {
    // The leg never opened (relay down, refused): no retry loop here — the page offers one.
    return stay({ kind: "expired" });
  }
  return stay(state);
}

function stepShowing(
  state: Extract<WebLinkState, { kind: "showing" }>,
  event: WebLinkEvent,
): WebLinkStep {
  if (event.kind === "tick") {
    return event.now - state.shownAt >= WEB_QR_ROTATE_MS ? rotate(true) : stay(state);
  }
  if (event.kind === "closed") {
    // Expired, relay restart, last delivery without a card: a fresh code.
    return rotate(false);
  }
  if (event.kind !== "message") {
    return stay(state);
  }
  const opened = openWith(state.code, event.text);
  if (opened === undefined) {
    return stay({ ...state, ignored: state.ignored + 1 });
  }
  if (opened.t === "card") {
    return stay({
      kind: "comparing",
      code: state.code,
      card: opened,
      sas: browserSasOf(state.code, opened),
      ignored: state.ignored,
    });
  }
  if (opened.t === "refused") {
    return {
      state: { kind: "refused", reason: opened.reason },
      effects: [{ kind: "close-mailbox" }],
    };
  }
  // A `granted` before any card: there is no computer on screen to check it against.
  return stay({ ...state, ignored: state.ignored + 1 });
}

function stepComparing(
  state: Extract<WebLinkState, { kind: "comparing" }>,
  event: WebLinkEvent,
): WebLinkStep {
  if (event.kind === "tick") {
    return event.now - state.code.createdAt >= WEB_MAILBOX_TTL_MS
      ? { state: { kind: "expired" }, effects: [{ kind: "close-mailbox" }] }
      : stay(state);
  }
  if (event.kind === "closed") {
    return stay({ kind: "expired" });
  }
  if (event.kind !== "message") {
    return stay(state);
  }
  const opened = openWith(state.code, event.text);
  if (opened === undefined) {
    return stay({ ...state, ignored: state.ignored + 1 });
  }
  if (opened.t === "card") {
    // The person switched computer on the phone: the new card replaces the SAS.
    return stay({ ...state, card: opened, sas: browserSasOf(state.code, opened) });
  }
  if (opened.t === "refused") {
    return {
      state: { kind: "refused", reason: opened.reason },
      effects: [{ kind: "close-mailbox" }],
    };
  }
  if (
    opened.computerKey !== state.card.computerKey ||
    opened.computerPqId !== state.card.computerPqId
  ) {
    // Not the computer whose SAS the person compared: never linked to.
    return stay({ ...state, ignored: state.ignored + 1 });
  }
  const { t: _t, ...granted } = opened;
  return {
    state: { kind: "linked", code: state.code, card: state.card, granted },
    effects: [{ kind: "close-mailbox" }],
  };
}

function currentRv(state: WebLinkState): string | undefined {
  return "code" in state ? state.code?.rv : undefined;
}

function openWith(code: WebLinkCode, text: string) {
  const opened = openWebMailbox(text, {
    browserPrivate: code.browserPrivate,
    secret: code.secret,
    rv: code.rvBytes,
  });
  return opened.ok ? opened.message : undefined;
}
