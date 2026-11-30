/**
 * The control-lease STORE (docs/feat/desktop-control-d3.md, O1/O3): at most one
 * lease per session, the helper token that carries it, and the end of both.
 *
 * Stateful by design, and the ONLY stateful part of D3's lease story: every
 * DECISION stays in the pure `core/src/desktop-lease.ts` (`decideDesktopAction`,
 * `leaseStatus`, `extendLease`). This file only remembers, arms and disarms,
 * with an injected clock, timers and transport, so a test owns time and sees
 * every op (no real input outside the opt-in contract test).
 *
 * Who ends a lease: its turn ending (O1), its expiry, the helper's `stopped`
 * event (the kill switch, the person's own input, focus lost, the window
 * closed), the helper exiting, or a detach. Who EXTENDS it: one person's click
 * on the indicator, which arrives as an `extend` event — no tool path reaches
 * extending code, which is what makes "never by the model" structural.
 */
import { randomUUID } from "node:crypto";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopDecision,
  type DesktopLease,
  type DesktopWindow,
  type LeaseEndReason,
  type PersonOrigin,
  endLease,
  extendLease,
  grantLease,
} from "@tentacle/core";
import type { DesktopHelperEvent } from "./desktop-wire.ts";

/** What one `arm` puts on the helper. Built here, never by a tool. */
export interface DesktopArm {
  readonly token: string;
  /** The window the token may act on; absent for `launch`/clipboard. */
  readonly window?: string;
  readonly app: string;
  readonly title: string;
  /** The indicator's label, and whose token it is (`busy` compares it). */
  readonly session: string;
  readonly kind: "lease" | "once";
  readonly expiresInMs: number;
}

/** One session's live lease and its armed token. */
export interface DesktopLeaseRecord {
  readonly lease: DesktopLease;
  readonly token: string;
}

export interface DesktopLeaseStoreOptions {
  /** The clock the lease compares (injected: tests own time). */
  readonly now: () => number;
  /** Send `arm`. A grant AWAITS it: the action that follows needs the token. */
  readonly arm: (arm: DesktopArm) => Promise<unknown>;
  /** Send `disarm`. Never awaited: a lease also ends from a timer or an event. */
  readonly disarm: (token: string) => void;
  /** The indicator's session label ("project · the session's title"). */
  readonly labelOf?: (sessionId: string) => string;
  /** The token's source (injected so a test can name it). */
  readonly token?: () => string;
  readonly schedule?: (run: () => void, ms: number) => unknown;
  readonly unschedule?: (handle: unknown) => void;
}

/** The ONLY person that can extend a lease in D3: a click on the indicator. */
const INDICATOR: PersonOrigin = { kind: "indicator" };

/** A helper stop reason → why the lease ended (the first reason recorded wins). */
const STOP_REASONS: Readonly<Record<string, LeaseEndReason>> = {
  hotkey: "stop",
  menu: "stop",
  // O13 (d3b): the OS disabled the event tap, so the helper cleared every token.
  "controls-lost": "stop",
  "user-input": "user-input",
  "focus-lost": "focus-lost",
  "window-closed": "window-closed",
  expired: "expiry",
};

interface Held {
  lease: DesktopLease;
  readonly token: string;
  timer?: unknown;
}

export class DesktopLeases {
  private readonly options: DesktopLeaseStoreOptions;
  private readonly held = new Map<string, Held>();
  /** Why each session's last lease ended (D4's banner reads it; tests assert it). */
  private readonly endedBy = new Map<
    string,
    { readonly reason: LeaseEndReason; readonly at: number }
  >();

  constructor(options: DesktopLeaseStoreOptions) {
    this.options = options;
  }

  /** The session's lease, live or not — the toolset's `lease` seam. */
  lookup(sessionId: string): DesktopLease | null {
    return this.held.get(sessionId)?.lease ?? null;
  }

  /** The armed token that carries the session's lease (absent if it holds none). */
  tokenOf(sessionId: string): string | null {
    return this.held.get(sessionId)?.token ?? null;
  }

  /** Why the session's last lease ended (`null` if none ever has). */
  lastEnd(sessionId: string): { readonly reason: LeaseEndReason; readonly at: number } | null {
    return this.endedBy.get(sessionId) ?? null;
  }

  /** Every live lease (the indicator's view; D4's phone banner reads it too). */
  active(): readonly DesktopLeaseRecord[] {
    return [...this.held.values()].map((h) => ({ lease: h.lease, token: h.token }));
  }

  /**
   * An approved grant ask: remember the lease and ARM it on the helper. Returns
   * `null` when this decision opens no lease (`grants: false`, no window).
   *
   * The arm is awaited BEFORE the caller acts: a refusal (another session,
   * `busy`) propagates and NOTHING is stored, so nothing is ever acted on.
   */
  async open(
    decision: DesktopDecision,
    action: DesktopAction,
    ctx: DesktopContext,
  ): Promise<DesktopLeaseRecord | null> {
    const lease = grantLease(decision, action, ctx);
    if (lease === null) return null;
    const token = this.mint();
    try {
      await this.options.arm(this.armOf(lease, token, "lease"));
    } catch (e) {
      // A half-open lease is worse than none: the token is not armed, so nothing
      // could act anyway — do not remember it.
      this.options.disarm(token);
      throw e;
    }
    const existing = this.held.get(lease.sessionId);
    if (existing !== undefined) {
      // A dead lease an earlier turn left behind (its turn-end was missed).
      this.close(lease.sessionId, "turn-end");
    }
    const row: Held = { lease, token };
    this.held.set(lease.sessionId, row);
    this.scheduleExpiry(row);
    return { lease, token };
  }

  /**
   * Arm a ONE-SHOT token for a hard op (launch, close, clipboard): asked every
   * time, so it is armed for one op and disarmed right after it — it never
   * becomes a lease and is never remembered as one.
   */
  async armOnce(
    sessionId: string,
    target: DesktopWindow | undefined,
    expiresInMs: number,
  ): Promise<string> {
    const token = this.mint();
    await this.options.arm({
      token,
      ...(target !== undefined ? { window: target.id } : {}),
      app: target?.app ?? "",
      title: target?.title ?? "",
      session: this.labelOf(sessionId),
      kind: "once",
      expiresInMs,
    });
    return token;
  }

  /** Disarm a one-shot token (idempotent: the helper drops unknown tokens). */
  disarm(token: string): void {
    this.options.disarm(token);
  }

  /**
   * End the session's lease. Idempotent, and the FIRST reason wins
   * (`endLease`): a Stop then a window close still reports "stop".
   */
  close(sessionId: string, reason: LeaseEndReason): void {
    const row = this.held.get(sessionId);
    if (row === undefined) return;
    this.held.delete(sessionId);
    this.recordEnd(row.lease, reason);
    this.release(row);
  }

  /**
   * The turn is over (normal end, an error, an abort). A lease lives at most one
   * turn, so it dies here — and so does a lease an earlier turn left behind, so
   * that no token stays armed on the helper.
   */
  turnFinished(sessionId: string, _turnId: string): void {
    this.close(sessionId, "turn-end");
  }

  /** The helper exited (a crash, or the daemon went away): every lease is over. */
  helperExited(): void {
    for (const sessionId of [...this.held.keys()]) {
      this.close(sessionId, "stop");
    }
  }

  /**
   * The helper's own news. `stopped`: that token is gone — end the lease it
   * belongs to (an unknown token is a one-shot's, and nothing is held for it).
   * `extend`: a person's click on the indicator, validated here (a stale token
   * is ignored and disarmed; the helper never extends by itself).
   */
  onHelperEvent(event: DesktopHelperEvent): void {
    const row = this.rowOfToken(event.token);
    if (row === undefined) return;
    if (event.event === "stopped") {
      const reason = STOP_REASONS[event.reason ?? ""] ?? "stop";
      this.close(row.lease.sessionId, reason);
      return;
    }
    const extended = extendLease(row.lease, INDICATOR, this.contextOf(row.lease));
    if (!extended.ok) {
      // Stale: the lease is over (expired or already ended). Nothing extends it.
      this.close(row.lease.sessionId, "expiry");
      return;
    }
    row.lease = extended.lease;
    const remaining = Math.max(1, extended.lease.expiresAt - this.now());
    void this.options
      .arm(this.armOf(extended.lease, row.token, "lease"))
      .catch(() => this.close(row.lease.sessionId, "stop"));
    this.clearTimer(row);
    this.scheduleExpiry(row, remaining);
  }

  // ---- private ---------------------------------------------------------------

  private now(): number {
    return this.options.now();
  }

  private labelOf(sessionId: string): string {
    return this.options.labelOf?.(sessionId) ?? sessionId;
  }

  private mint(): string {
    return (this.options.token ?? randomUUID)();
  }

  private armOf(lease: DesktopLease, token: string, kind: "lease" | "once"): DesktopArm {
    return {
      token,
      window: lease.window.id,
      app: lease.window.app,
      title: lease.window.title,
      session: this.labelOf(lease.sessionId),
      kind,
      expiresInMs: Math.max(1, lease.expiresAt - this.now()),
    };
  }

  /** A lease's own context: judged by TIME here, so its turn is its own. */
  private contextOf(lease: DesktopLease): DesktopContext {
    return {
      sessionId: lease.sessionId,
      turnId: lease.turnId,
      now: this.now(),
      neverCapture: [],
    };
  }

  private rowOfToken(token: string): Held | undefined {
    for (const row of this.held.values()) {
      if (row.token === token) return row;
    }
    return undefined;
  }

  /** End a held row: its timer stops, the helper drops the token. */
  private release(row: Held): void {
    this.clearTimer(row);
    this.options.disarm(row.token);
  }

  /** The pure module owns the stamp: the FIRST reason recorded wins. */
  private recordEnd(lease: DesktopLease, reason: LeaseEndReason): void {
    const ended = endLease(lease, reason, this.now()).ended;
    if (ended !== undefined) this.endedBy.set(lease.sessionId, ended);
  }

  private scheduleExpiry(row: Held, ms?: number): void {
    const delay = ms ?? Math.max(1, row.lease.expiresAt - this.now());
    const schedule = this.options.schedule ?? ((run, at) => setTimeout(run, at));
    row.timer = schedule(() => {
      // The helper has its own monotonic backstop; this is the TS half of it.
      this.close(row.lease.sessionId, "expiry");
    }, delay);
  }

  private clearTimer(row: Held): void {
    if (row.timer === undefined) return;
    const unschedule = this.options.unschedule ?? ((handle) => clearTimeout(handle as never));
    unschedule(row.timer);
    row.timer = undefined;
  }
}
