/**
 * The relay's outbound-buffer ACCOUNTING, as a pure module — no sockets, no Bun
 * (AGENTS §7 "logic lives in pure modules"). `server.ts` records a leg's buffered
 * bytes after every forward and applies the verdict here.
 *
 * Why account at all: Bun cannot pause reading a server socket (probe on 1.4.3:
 * `ServerWebSocket` has no `pause`/`resume`), so the relay cannot turn a slow
 * reader into TCP backpressure on the sender. The only tools are the buffered
 * amount, `send`'s return code, `drain` and closing — so the budget keeps no queue
 * of its own, it MEASURES what Bun already queues and closes the offending stream
 * before the total reaches the unit's `MemoryMax` (fix/relay-resource-bounds D1-D5).
 *
 * Three bounds, checked in this order: the leg itself, everything ONE client's legs
 * hold, then the relay's total. On a total overrun the LARGEST buffering leg is
 * closed, not the one whose frame crossed the line: a stream whose reader keeps up
 * buffers ~nothing and must not be the one to die while a stuck one exists (D5).
 *
 * A leg's recorded value is ABSOLUTE (a re-read of the same leg replaces it, never
 * adds), so a re-read from the sweep corrects a stale-high figure. A leg is chosen
 * for closing at most ONCE (`closing`): `closeBoth` reaches the `close` handlers a
 * turn later, and its bytes stay counted until then.
 */

export type BufferVerdict =
  | { readonly ok: true }
  /** A budget was crossed: close this leg (the caller closes its stream). */
  | { readonly ok: false; readonly scope: "leg" | "client" | "global"; readonly close: string };

export interface BufferLimits {
  /** Bytes one leg may have buffered outbound. */
  readonly legBytes: number;
  /** Bytes one client's legs may have buffered in total. */
  readonly clientBytes: number;
  /** Bytes every leg of the relay may have buffered in total. */
  readonly globalBytes: number;
}

interface LegEntry {
  /** The limiter key of the leg's own peer (the reader that is not reading, D4). */
  readonly client: string;
  bytes: number;
}

export class BufferBudget {
  private readonly limits: BufferLimits;
  private readonly legs = new Map<string, LegEntry>();
  /** Per-client sums: deleted at 0, so the map follows live legs only. */
  private readonly clients = new Map<string, number>();
  /** Legs already chosen for closing: never chosen twice, still counted. */
  private readonly closing = new Set<string>();
  private total = 0;

  constructor(limits: BufferLimits) {
    this.limits = limits;
  }

  /** Every leg's buffered bytes, summed (for `/__status`). */
  get totalBytes(): number {
    return this.total;
  }

  /** The legs holding bytes: what the sweep re-reads (a `drain` may have been missed). */
  legsWithBytes(): string[] {
    const legs: string[] = [];
    for (const [leg, entry] of this.legs) {
      if (entry.bytes > 0) {
        legs.push(leg);
      }
    }
    return legs;
  }

  /**
   * Record one leg's CURRENT outbound buffer (absolute bytes, from
   * `getBufferedAmount`) and answer whether a bound is now crossed.
   */
  observe(leg: string, client: string, bytes: number): BufferVerdict {
    const value = bytes > 0 ? bytes : 0;
    const previous = this.legs.get(leg);
    if (previous === undefined) {
      this.legs.set(leg, { client, bytes: value });
      this.addClient(client, value);
      this.total += value;
    } else {
      if (previous.client !== client) {
        // A leg's key never legitimately changes; if it did, move the bytes.
        this.addClient(previous.client, -previous.bytes);
        this.addClient(client, value);
        this.total += value - previous.bytes;
        this.legs.set(leg, { client, bytes: value });
      } else {
        this.addClient(client, value - previous.bytes);
        this.total += value - previous.bytes;
        previous.bytes = value;
      }
    }
    if (this.closing.has(leg)) {
      // Already on its way out: its close was decided, and it must not be re-chosen.
      return { ok: true };
    }
    if (value > this.limits.legBytes) {
      return this.refuse("leg", leg);
    }
    if ((this.clients.get(client) ?? 0) > this.limits.clientBytes) {
      return this.refuse("client", leg);
    }
    if (this.total > this.limits.globalBytes) {
      const largest = this.largestLeg(leg);
      if (largest === undefined) {
        // Every leg with bytes is already closing: nothing left to pick.
        return { ok: true };
      }
      return this.refuse("global", largest);
    }
    return { ok: true };
  }

  /** The leg closed: its bytes leave the leg, its client and the total alike. */
  release(leg: string): void {
    this.closing.delete(leg);
    const entry = this.legs.get(leg);
    if (entry === undefined) {
      return;
    }
    this.legs.delete(leg);
    this.addClient(entry.client, -entry.bytes);
    this.total -= entry.bytes;
  }

  private refuse(scope: "leg" | "client" | "global", leg: string): BufferVerdict {
    this.closing.add(leg);
    return { ok: false, scope, close: leg };
  }

  /** A client's sum moves and is DELETED at 0 (never below: a stale subtract cannot go negative). */
  private addClient(client: string, delta: number): void {
    if (delta === 0) {
      return;
    }
    const next = (this.clients.get(client) ?? 0) + delta;
    if (next <= 0) {
      this.clients.delete(client);
      return;
    }
    this.clients.set(client, next);
  }

  /**
   * The leg holding the most bytes among those not already closing; a tie goes to
   * `prefer` (the leg whose frame crossed the line).
   */
  private largestLeg(prefer: string): string | undefined {
    let best: string | undefined;
    let bestBytes = 0;
    for (const [leg, entry] of this.legs) {
      if (this.closing.has(leg) || entry.bytes <= 0) {
        continue;
      }
      if (entry.bytes > bestBytes || (entry.bytes === bestBytes && leg === prefer)) {
        best = leg;
        bestBytes = entry.bytes;
      }
    }
    return best;
  }
}
