/**
 * The web mailbox's policy (docs/feat/web-relay-mailbox.md §3), pure: which
 * receiver may open `/w/<rv>`, which deposit is delivered, when a mailbox is
 * spent and when it expires. `server.ts` applies what this decides.
 *
 * **It takes and stores no payload.** No method here has a byte parameter: a
 * deposit is decided on `{ip, rv}` alone and the server forwards the sealed
 * text it already holds. The relay is not trusted (AGENTS §7) and the seal
 * (HPKE PSK keyed by the QR's secret) makes the text opaque to it anyway; this
 * shape makes "the relay keeps no message" structural too (decision 2).
 *
 * Single use: ONE receiver ever per `rv` (spent at its close, a tombstone
 * until expiry), at most `WEB_MAILBOX_MAX_DEPOSITS` deliveries, everything gone
 * at the TTL. A reopened `rv` after expiry is a new, empty mailbox: harmless,
 * because a message for it needs the QR's secret and the browser's private key,
 * both rotated with the QR.
 */
import { WEB_MAILBOX_CLOSE_EXPIRED, WEB_MAILBOX_MAX_DEPOSITS } from "@tentacle/protocol";
import { RELAY_LIMITS, type RelayLimits, type Window, chargeWindow } from "./relay-core.ts";

export type MailboxLimits = Pick<
  RelayLimits,
  | "mailboxOpensPerMinutePerIp"
  | "mailboxesPerIp"
  | "mailboxes"
  | "mailboxDepositsPerMinutePerIp"
  | "mailboxTtlMs"
  | "maxTrackedIps"
>;

export interface MailboxCoreOptions {
  readonly now?: () => number;
  readonly limits?: Partial<MailboxLimits>;
}

/** Why a receiver was refused. */
export type MailboxOpenRefusal = "rate" | "busy" | "taken" | "spent";
/** Why a deposit was refused. */
export type MailboxDepositRefusal = "unknown" | "spent" | "rate";

export type MailboxOpenDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: MailboxOpenRefusal };

export type MailboxDepositDecision =
  | {
      readonly ok: true;
      /** The receiver's socket key: the server sends the deposit there. */
      readonly deliver: string;
      /** The last delivery this mailbox makes: the server closes the receiver 1000 after it. */
      readonly last: boolean;
    }
  | { readonly ok: false; readonly reason: MailboxDepositRefusal };

/** A close the server applies (an expired live receiver). */
export interface MailboxClose {
  readonly socket: string;
  readonly code: number;
}

interface Entry {
  /** The live receiver's socket key; `undefined` once it closed (the entry is then a tombstone). */
  receiver: string | undefined;
  readonly ip: string;
  readonly expiresAt: number;
  deposits: number;
  spent: boolean;
}

interface MailboxRates {
  opens: Window;
  deposits: Window;
}

/** What a test may read: counts and flags, never anything a deposit carried. */
export interface MailboxSnapshot {
  readonly entries: number;
  readonly live: number;
  readonly mailboxes: readonly {
    readonly live: boolean;
    readonly deposits: number;
    readonly spent: boolean;
    readonly expiresAt: number;
  }[];
}

export class MailboxCore {
  private readonly now: () => number;
  private readonly limits: MailboxLimits;
  private readonly entries = new Map<string, Entry>();
  /** Receiver socket → its `rv`. */
  private readonly receivers = new Map<string, string>();
  /** Live receivers per address: a gauge, never evicted, deleted at 0. */
  private readonly livePerIp = new Map<string, number>();
  /** Rate windows per address: bounded by `maxTrackedIps` (a fairness reset, never a bypass). */
  private readonly rates = new Map<string, MailboxRates>();
  /** Live receivers whose entry an `open`/`deposit` dropped at expiry (the tick lags): the next sweep closes them. */
  private expiredReceivers: string[] = [];

  constructor(options: MailboxCoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.limits = { ...RELAY_LIMITS, ...options.limits };
  }

  /** A browser's receiver leg on `/w/<rv>`. */
  open(input: {
    readonly socket: string;
    readonly ip: string;
    readonly rv: string;
  }): MailboxOpenDecision {
    const at = this.now();
    if (
      chargeWindow(this.rateState(input.ip, at).opens, at) > this.limits.mailboxOpensPerMinutePerIp
    ) {
      return { ok: false, reason: "rate" };
    }
    const existing = this.liveEntry(input.rv, at);
    if (existing !== undefined) {
      return { ok: false, reason: existing.receiver !== undefined ? "taken" : "spent" };
    }
    if (
      (this.livePerIp.get(input.ip) ?? 0) >= this.limits.mailboxesPerIp ||
      this.entries.size >= this.limits.mailboxes
    ) {
      return { ok: false, reason: "busy" };
    }
    this.entries.set(input.rv, {
      receiver: input.socket,
      ip: input.ip,
      expiresAt: at + this.limits.mailboxTtlMs,
      deposits: 0,
      spent: false,
    });
    this.receivers.set(input.socket, input.rv);
    this.livePerIp.set(input.ip, (this.livePerIp.get(input.ip) ?? 0) + 1);
    return { ok: true };
  }

  /** A phone's deposit to `rv`. Charged before anything is looked up, so probing is rate-limited too. */
  deposit(input: { readonly ip: string; readonly rv: string }): MailboxDepositDecision {
    const at = this.now();
    if (
      chargeWindow(this.rateState(input.ip, at).deposits, at) >
      this.limits.mailboxDepositsPerMinutePerIp
    ) {
      return { ok: false, reason: "rate" };
    }
    const entry = this.liveEntry(input.rv, at);
    if (entry === undefined) {
      return { ok: false, reason: "unknown" };
    }
    if (entry.spent || entry.receiver === undefined) {
      return { ok: false, reason: "spent" };
    }
    entry.deposits += 1;
    const last = entry.deposits >= WEB_MAILBOX_MAX_DEPOSITS;
    if (last) {
      entry.spent = true;
    }
    return { ok: true, deliver: entry.receiver, last };
  }

  /** A receiver's socket closed (any reason): its mailbox is spent — one receiver EVER per `rv`. */
  receiverClosed(socket: string): void {
    const rv = this.receivers.get(socket);
    if (rv === undefined) {
      return;
    }
    this.receivers.delete(socket);
    const entry = this.entries.get(rv);
    if (entry === undefined || entry.receiver !== socket) {
      return;
    }
    entry.receiver = undefined;
    entry.spent = true;
    this.releaseLive(entry.ip);
  }

  /** Past their TTL: live receivers are closed `4410`, every such entry dropped. */
  sweep(): MailboxClose[] {
    const at = this.now();
    const closes: MailboxClose[] = this.expiredReceivers.map((socket) => ({
      socket,
      code: WEB_MAILBOX_CLOSE_EXPIRED,
    }));
    this.expiredReceivers = [];
    for (const [rv, entry] of this.entries) {
      if (at < entry.expiresAt) {
        continue;
      }
      this.drop(rv, entry);
      if (entry.receiver !== undefined) {
        closes.push({ socket: entry.receiver, code: WEB_MAILBOX_CLOSE_EXPIRED });
      }
    }
    return closes;
  }

  /** Counts and flags only (a test's view; never the wire). */
  snapshot(): MailboxSnapshot {
    let live = 0;
    const mailboxes = [...this.entries.values()].map((entry) => {
      if (entry.receiver !== undefined) {
        live += 1;
      }
      return {
        live: entry.receiver !== undefined,
        deposits: entry.deposits,
        spent: entry.spent,
        expiresAt: entry.expiresAt,
      };
    });
    return { entries: this.entries.size, live, mailboxes };
  }

  /** The entry for `rv` if it has not expired; an expired one is dropped here (the sweep may lag a tick). */
  private liveEntry(rv: string, at: number): Entry | undefined {
    const entry = this.entries.get(rv);
    if (entry === undefined) {
      return undefined;
    }
    if (at >= entry.expiresAt) {
      // Its live receiver (if any) is still closed `4410` by the sweep: the
      // socket stays mapped until then, only the entry goes.
      this.entries.delete(rv);
      if (entry.receiver !== undefined) {
        this.receivers.delete(entry.receiver);
        this.releaseLive(entry.ip);
        this.expiredReceivers.push(entry.receiver);
      }
      return undefined;
    }
    return entry;
  }

  private drop(rv: string, entry: Entry): void {
    this.entries.delete(rv);
    if (entry.receiver !== undefined) {
      this.receivers.delete(entry.receiver);
      this.releaseLive(entry.ip);
    }
  }

  private releaseLive(ip: string): void {
    const count = (this.livePerIp.get(ip) ?? 0) - 1;
    if (count <= 0) {
      this.livePerIp.delete(ip);
    } else {
      this.livePerIp.set(ip, count);
    }
  }

  private rateState(ip: string, at: number): MailboxRates {
    const existing = this.rates.get(ip);
    if (existing !== undefined) {
      return existing;
    }
    const state: MailboxRates = {
      opens: { count: 0, since: at },
      deposits: { count: 0, since: at },
    };
    this.rates.set(ip, state);
    if (this.rates.size > this.limits.maxTrackedIps) {
      const oldest = this.rates.keys().next();
      if (!oldest.done) {
        this.rates.delete(oldest.value);
      }
    }
    return state;
  }
}
