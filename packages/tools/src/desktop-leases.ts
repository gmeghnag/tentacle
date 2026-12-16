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
 * event (the kill switch, the person's own input, the window closed — never a
 * mere focus change, fix/desktop-background-windows), the helper exiting, a paired device's Stop, or a detach. Who EXTENDS
 * it: one person — a click on the indicator (the helper's `extend` event) or a
 * tap on a paired device (D4's RPC, which names the device from the socket). No
 * tool path reaches extending code, which is what makes "never by the model"
 * structural.
 */
import { randomUUID } from "node:crypto";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopDecision,
  type DesktopGrants,
  type DesktopLease,
  type DesktopRemember,
  type DesktopWindow,
  type LeaseEndReason,
  type PersonOrigin,
  appKey,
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
  /** Minted per lease: what a client names. Never the helper token. */
  readonly id: string;
  readonly lease: DesktopLease;
  readonly token: string;
}

export type DesktopExtendResult =
  | { readonly ok: true; readonly record: DesktopLeaseRecord }
  | { readonly ok: false; readonly reason: "no-lease" | "stale" | "not-live" | "not-a-person" };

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
  /** After every open, extension and end (D4's banner). Its throw is swallowed. */
  readonly onChange?: (sessionId: string) => void;
}

/** The helper's `extend` event: a click on the indicator, on the computer. */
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

/**
 * The reasons that are a PERSON stopping (feat/desktop-auto-accept D5): after
 * one, that turn is not lent again — the next action asks. `expiry`,
 * `window-closed`, `moved` and `auto-off` are not, and neither is `focus-lost`
 * (fix/desktop-background-windows D3): a window that is merely not in front is
 * no one's «no» — the helpers bring it forward themselves and no longer send it.
 */
const PERSON_STOPS: ReadonlySet<LeaseEndReason> = new Set(["stop", "user-input"]);

/** A helper stop reason → the lease end it stands for (unknown: a stop, fail-closed). */
const stopReasonOf = (reason: string | undefined): LeaseEndReason =>
  STOP_REASONS[reason ?? ""] ?? "stop";

interface Held {
  readonly id: string;
  lease: DesktopLease;
  readonly token: string;
  timer?: unknown;
}

/** What one session's person allowed under auto-accept (feat/desktop-auto-accept). */
interface SessionGrants {
  readonly apps: Set<string>;
  display: boolean;
  clipboardRead: boolean;
}

const recordOf = (row: Held): DesktopLeaseRecord => ({
  id: row.id,
  lease: row.lease,
  token: row.token,
});

export class DesktopLeases {
  private readonly options: DesktopLeaseStoreOptions;
  private readonly held = new Map<string, Held>();
  /** Why each session's last lease ended (D4's banner reads it; tests assert it). */
  private readonly endedBy = new Map<
    string,
    { readonly reason: LeaseEndReason; readonly at: number }
  >();
  /**
   * Auto-accept's per-session lends (feat/desktop-auto-accept D1): the apps the
   * person allowed, and the two disclosures allowed once per session. Memory
   * only, never persisted, never on the wire — a restart asks again.
   */
  private readonly grants = new Map<string, SessionGrants>();
  /** `sessionId` → the turn a person's stop revoked (D5): that turn asks, always. */
  private readonly revoked = new Map<string, string>();
  /**
   * `sessionId` → the auto-accept generation its grants were recorded under
   * (feat/desktop-auto-accept D4, amend. 1): the switch moving voids them.
   */
  private readonly epochs = new Map<string, number>();
  /** A one-shot token → whose it is, so a stop on it revokes that turn (D5/T3b). */
  private readonly onceByToken = new Map<
    string,
    { readonly sessionId: string; readonly turnId: string; readonly app: string }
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
    return [...this.held.values()].map(recordOf);
  }

  /** The session's held lease with its id (`null`: none). */
  record(sessionId: string): DesktopLeaseRecord | null {
    const row = this.held.get(sessionId);
    return row === undefined ? null : recordOf(row);
  }

  /** The label the indicator shows for this session. */
  holderOf(sessionId: string): string {
    return this.labelOf(sessionId);
  }

  /** What this session's person already allowed under auto-accept (D1). */
  grantView(sessionId: string): DesktopGrants | undefined {
    const held = this.grants.get(sessionId);
    if (held === undefined) return undefined;
    return {
      ...(held.apps.size > 0 ? { apps: [...held.apps] } : {}),
      ...(held.display ? { display: true as const } : {}),
      ...(held.clipboardRead ? { clipboardRead: true as const } : {}),
    };
  }

  /**
   * An approval under auto-accept remembers what it allowed — the app (amend. 1)
   * or the once-per-session disclosure (amend. 2) — for the rest of the session.
   */
  remember(sessionId: string, what: DesktopRemember, app?: string): void {
    const held = this.grants.get(sessionId) ?? {
      apps: new Set<string>(),
      display: false,
      clipboardRead: false,
    };
    if (what === "app") {
      const key = appKey(app ?? "");
      if (key !== "") held.apps.add(key);
    } else if (what === "display") {
      held.display = true;
    } else {
      held.clipboardRead = true;
    }
    this.grants.set(sessionId, held);
  }

  /**
   * fix/desktop-background-windows D6: a launch by one spelling (a bundle id, a
   * path) started an app whose windows are listed under another (its running
   * name). The person's grant of `from` also covers `to` — but ONLY when `from`
   * is already a grant of this session: this never creates one from nothing.
   * The caller keeps never-capture and terminal names out. `true`: aliased.
   */
  aliasApp(sessionId: string, from: string, to: string): boolean {
    const held = this.grants.get(sessionId);
    if (held === undefined || !held.apps.has(appKey(from))) return false;
    const key = appKey(to);
    if (key === "") return false;
    held.apps.add(key);
    return true;
  }

  /** Auto-accept off (OD5): every lend of this session is void — the next action asks. */
  forgetGrants(sessionId: string): void {
    this.grants.delete(sessionId);
  }

  /**
   * The session's auto-accept switch has a generation (D4/amend. 1), and grants
   * made under another one are void: «auto-accept switched off → the next action
   * asks again», even when it is switched back on before any desktop action
   * happens — the store never sees the switch, only this value, so it is read on
   * every decision. A generation seen for the first time keeps whatever was
   * granted under it.
   */
  noteEpoch(sessionId: string, epoch: number): void {
    const seen = this.epochs.get(sessionId);
    if (seen === epoch) return;
    if (seen !== undefined) {
      // The switch moved at least once since: a LENT lease is over (auto-off) and
      // the app/display/clipboard grants are void, so this action is a first
      // contact again. A person-granted lease is theirs and is untouched.
      this.endImplicit(sessionId);
      this.grants.delete(sessionId);
    }
    this.epochs.set(sessionId, epoch);
  }

  /** Did a person's stop end this very turn (D5)? Then nothing is lent in it. */
  isRevoked(sessionId: string, turnId: string): boolean {
    return turnId !== "" && this.revoked.get(sessionId) === turnId;
  }

  /**
   * Auto-accept off mid-lease (OD5): a LEANT lease is over at once. A
   * person-granted one is untouched — it is theirs, not the switch's.
   */
  endImplicit(sessionId: string): void {
    if (this.held.get(sessionId)?.lease.implicit === true) {
      this.close(sessionId, "auto-off");
    }
  }

  /**
   * Open a lease with NO ask (feat/desktop-auto-accept D1): the session lends a
   * window whose app its person already allowed. A lease already held for
   * another window ends `moved` (never a person's stop, so the turn stays lent).
   */
  async openImplicit(
    action: DesktopAction,
    ctx: DesktopContext,
    minutes?: number,
  ): Promise<DesktopLeaseRecord | null> {
    const lease = grantLease({ verdict: "grant" }, action, ctx, minutes);
    if (lease === null) return null;
    return this.hold(lease, "moved");
  }

  /**
   * +10 min by ONE person (`by` is validated at runtime by `extendLease`), on
   * the lease named `leaseId`. `minutes` is the duration that person chose
   * (absent = the default 10, docs/feat/desktop-control-d4c.md); the pure
   * module caps it at 4 h ahead. `seen` is the extension count that person was
   * looking at: a replay, a double tap or a second phone is `stale`, so one tap
   * is one extend (D4 O4). Re-arms the helper with the new expiry.
   */
  extend(
    sessionId: string,
    leaseId: string,
    by: PersonOrigin,
    seen?: number,
    minutes?: number,
  ): DesktopExtendResult {
    const row = this.held.get(sessionId);
    if (row === undefined || row.id !== leaseId) return { ok: false, reason: "no-lease" };
    if (seen !== undefined && seen !== row.lease.extensions.length) {
      return { ok: false, reason: "stale" };
    }
    const extended = extendLease(row.lease, by, this.contextOf(row.lease), minutes);
    if (!extended.ok) {
      // Over (expired or already ended): nothing extends it. A caller that is
      // not a person ends nothing.
      if (extended.reason === "not-live") this.close(sessionId, "expiry");
      return { ok: false, reason: extended.reason };
    }
    row.lease = extended.lease;
    const remaining = Math.max(1, extended.lease.expiresAt - this.now());
    void this.options.arm(this.armOf(extended.lease, row.token, "lease")).catch(() => {
      if (this.held.get(sessionId) === row) this.close(sessionId, "stop");
    });
    this.clearTimer(row);
    this.scheduleExpiry(row, remaining);
    this.changed(sessionId);
    return { ok: true, record: recordOf(row) };
  }

  /** A person's Stop, naming the lease they saw. `false`: not that lease. */
  stop(sessionId: string, leaseId: string): boolean {
    if (this.held.get(sessionId)?.id !== leaseId) return false;
    this.close(sessionId, "stop");
    return true;
  }

  /**
   * An approved grant ask: remember the lease and ARM it on the helper. Returns
   * `null` when this decision opens no lease (`grants: false`, no window).
   * `minutes` is the duration the person chose (absent = the default 10,
   * docs/feat/desktop-control-d4c.md); `grantLease` clamps it again.
   *
   * The arm is awaited BEFORE the caller acts: a refusal (another session,
   * `busy`) propagates and NOTHING is stored, so nothing is ever acted on.
   */
  async open(
    decision: DesktopDecision,
    action: DesktopAction,
    ctx: DesktopContext,
    minutes?: number,
  ): Promise<DesktopLeaseRecord | null> {
    const lease = grantLease(decision, action, ctx, minutes);
    if (lease === null) return null;
    return this.hold(lease, "turn-end");
  }

  /**
   * Remember a lease and ARM it on the helper (the ONE place that does both, so
   * an ask-approved and a lent lease cannot diverge). `endedReason` is why a
   * lease already held for this session ends.
   *
   * The arm is awaited BEFORE the caller acts: a refusal (another session,
   * `busy`) propagates and NOTHING is stored, so nothing is ever acted on.
   */
  private async hold(
    lease: DesktopLease,
    endedReason: LeaseEndReason,
  ): Promise<DesktopLeaseRecord> {
    const token = this.mint();
    try {
      await this.options.arm(this.armOf(lease, token, "lease"));
    } catch (e) {
      // A half-open lease is worse than none: the token is not armed, so nothing
      // could act anyway — do not remember it.
      this.options.disarm(token);
      throw e;
    }
    if (this.held.get(lease.sessionId) !== undefined) {
      // A dead lease an earlier turn left behind (its turn-end was missed), or
      // one another window's lend replaces (D1 row 8).
      this.close(lease.sessionId, endedReason);
    }
    const row: Held = { id: randomUUID(), lease, token };
    this.held.set(lease.sessionId, row);
    this.scheduleExpiry(row);
    this.changed(lease.sessionId);
    return recordOf(row);
  }

  /**
   * Arm a ONE-SHOT token for a hard op or a lent one under auto-accept: it is
   * armed for one op and disarmed right after it — it never becomes a lease and
   * is never remembered as one. `turnId` (auto-accept only) remembers WHOSE it
   * is, so a stop on it revokes that turn (D5/T3b).
   */
  async armOnce(
    sessionId: string,
    target: DesktopWindow | undefined,
    expiresInMs: number,
    turnId?: string,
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
    if (turnId !== undefined && turnId !== "") {
      this.onceByToken.set(token, { sessionId, turnId, app: target?.app ?? "" });
    }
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
    // D5: a PERSON stopped it, so this turn is not lent again — and that app is
    // the one the person refused, so its per-session grant goes too (amend. 1).
    if (PERSON_STOPS.has(reason)) {
      this.revoke(row.lease.sessionId, row.lease.turnId);
      this.dropApp(row.lease.sessionId, row.lease.window.app);
    }
    this.recordEnd(row.lease, reason);
    this.release(row);
    this.changed(sessionId);
  }

  /**
   * The turn is over (normal end, an error, an abort). A lease lives at most one
   * turn, so it dies here — and so does a lease an earlier turn left behind, so
   * that no token stays armed on the helper.
   */
  turnFinished(sessionId: string, turnId: string): void {
    this.close(sessionId, "turn-end");
    // The revocation and the one-shot owners die WITH the turn: a new turn is a
    // new loan (D5). The per-app grants are the SESSION's: they stay.
    if (this.revoked.get(sessionId) === turnId) {
      this.revoked.delete(sessionId);
    }
    for (const [token, owner] of [...this.onceByToken]) {
      if (owner.sessionId === sessionId && owner.turnId === turnId) {
        this.onceByToken.delete(token);
      }
    }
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
    // A ONE-SHOT token's stop (D5/T3b): nothing is held for it, but when a
    // PERSON stopped it the turn it belonged to must ask again — that is their
    // own "no" for this turn. A closed window or an expiry is no one's "no"
    // (fix/desktop-background-windows D3), exactly as `close` judges a lease.
    const once = this.onceByToken.get(event.token);
    if (once !== undefined && event.event === "stopped") {
      this.onceByToken.delete(event.token);
      if (PERSON_STOPS.has(stopReasonOf(event.reason))) {
        this.revoke(once.sessionId, once.turnId);
        this.dropApp(once.sessionId, once.app);
      }
      return;
    }
    const row = this.rowOfToken(event.token);
    if (row === undefined) return;
    if (event.event === "stopped") {
      this.close(row.lease.sessionId, stopReasonOf(event.reason));
      return;
    }
    // Only a person's indicator click extends; any other kind (a `stream`
    // event, docs/feat/live-lv1c.md OD-C1) is never a lease event.
    if (event.event === "extend") {
      this.extend(row.lease.sessionId, row.id, INDICATOR);
    }
  }

  // ---- private ---------------------------------------------------------------

  /** A listener's failure is never the lease's: a stop must still stop. */
  private changed(sessionId: string): void {
    try {
      this.options.onChange?.(sessionId);
    } catch {
      // The banner misses one frame; the snapshot repairs it.
    }
  }

  private now(): number {
    return this.options.now();
  }

  /** D5: this turn is not lent again (an empty turn id is nothing to revoke). */
  private revoke(sessionId: string, turnId: string): void {
    if (turnId !== "") this.revoked.set(sessionId, turnId);
  }

  /** Amend. 1: a stop on an app takes back that app's lend for the session. */
  private dropApp(sessionId: string, app: string): void {
    const held = this.grants.get(sessionId);
    if (held === undefined) return;
    held.apps.delete(appKey(app));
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
