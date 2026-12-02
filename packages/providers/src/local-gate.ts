/**
 * One request at a time to a local model server (model-providers D9, S3-B).
 *
 * A local server (Ollama, llama.cpp, LM Studio...) serves one request well and
 * many badly, so the requests of ONE JavaScript thread to ONE server wait in a
 * line. `localhost`, `127/8` and `::1` on one port are the same server. A cloud
 * provider is never queued. The line is per thread (S3-OD5): two tentacle
 * processes are not queued together.
 *
 * A slot is freed ONCE, at the first of: end, error, early stop by the reader, or
 * ABORT. The abort listener frees it directly, because a reader paused at `yield`
 * never reaches `finally`. A `priority: "low"` request (a session title) goes
 * last, and gives way (`ModelYieldError`) to a normal request that arrives while
 * it runs.
 */
import {
  type ChatRequest,
  type ModelProvider,
  ModelYieldError,
  type StreamEvent,
  localServerKey,
} from "@tentacle/core";

interface Slot {
  readonly low: boolean;
  /** Frees the slot; any call after the first is a no-op. */
  release(): void;
  /** Set by the holder: cancels its request so a normal one can run. */
  onYield?: () => void;
  /** A normal request arrived before `onYield` was set: the holder yields at once. */
  yieldRequested?: boolean;
}

interface Waiter {
  readonly low: boolean;
  readonly grant: (slot: Slot) => void;
}

class Gate {
  private holder: Slot | undefined;
  private readonly waiters: Waiter[] = [];

  constructor(private readonly onIdle: () => void) {}

  /** Take the slot now, or `undefined` when someone holds it or waits. */
  tryAcquire(low: boolean): Slot | undefined {
    if (this.holder !== undefined || this.waiters.length > 0) {
      return undefined;
    }
    return this.make(low);
  }

  /** Join the line; the returned `cancel` leaves it. A normal arrival wakes a running title. */
  enqueue(low: boolean): { readonly slot: Promise<Slot>; readonly cancel: () => void } {
    let waiter: Waiter | undefined;
    const slot = new Promise<Slot>((resolve) => {
      waiter = { low, grant: (granted) => resolve(granted) };
    });
    const entry = waiter;
    if (entry === undefined) {
      throw new Error("unreachable: promise executor runs synchronously");
    }
    this.waiters.push(entry);
    if (!low && this.holder?.low === true) {
      if (this.holder.onYield !== undefined) {
        this.holder.onYield();
      } else {
        this.holder.yieldRequested = true;
      }
    }
    this.pump();
    return {
      slot,
      cancel: () => {
        const at = this.waiters.indexOf(entry);
        if (at >= 0) {
          this.waiters.splice(at, 1);
          this.pump();
          this.settle();
        }
      },
    };
  }

  private make(low: boolean): Slot {
    let freed = false;
    const slot: Slot = {
      low,
      release: () => {
        if (freed) {
          return;
        }
        freed = true;
        if (this.holder === slot) {
          this.holder = undefined;
        }
        this.pump();
        this.settle();
      },
    };
    this.holder = slot;
    return slot;
  }

  /** Hand the free slot to the first normal waiter, else the first low one. */
  private pump(): void {
    if (this.holder !== undefined) {
      return;
    }
    let at = this.waiters.findIndex((w) => !w.low);
    if (at < 0) {
      at = this.waiters.length > 0 ? 0 : -1;
    }
    if (at < 0) {
      return;
    }
    const [next] = this.waiters.splice(at, 1);
    if (next !== undefined) {
      next.grant(this.make(next.low));
    }
  }

  private settle(): void {
    if (this.holder === undefined && this.waiters.length === 0) {
      this.onIdle();
    }
  }
}

const gates = new Map<string, Gate>();

function gateFor(key: string): Gate {
  let gate = gates.get(key);
  if (gate === undefined) {
    const created: Gate = new Gate(() => {
      if (gates.get(key) === created) {
        gates.delete(key);
      }
    });
    gates.set(key, created);
    gate = created;
  }
  return gate;
}

/** Wait for the slot. Abort leaves the line at once; a title that never ran gives way. */
async function acquire(gate: Gate, low: boolean, signal: AbortSignal | undefined): Promise<Slot> {
  const abortError = (): unknown => (low ? new ModelYieldError() : signal?.reason);
  if (signal?.aborted) {
    throw abortError();
  }
  const now = gate.tryAcquire(low);
  if (now !== undefined) {
    return now;
  }
  const queued = gate.enqueue(low);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      queued.cancel();
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([queued.slot, aborted]);
  } finally {
    if (onAbort !== undefined) {
      signal?.removeEventListener("abort", onAbort);
    }
    // Granted after an abort won the race: give the slot back.
    void queued.slot.then((slot) => {
      if (signal?.aborted) {
        slot.release();
      }
    });
  }
}

export class LocalGateProvider implements ModelProvider {
  readonly id: string;

  constructor(
    private readonly inner: ModelProvider,
    private readonly key: string,
  ) {
    this.id = inner.id;
  }

  async countTokens(request: ChatRequest): Promise<number | undefined> {
    return this.inner.countTokens?.(request);
  }

  get maxOutputTokens(): number | undefined {
    return this.inner.maxOutputTokens;
  }

  async serverContextWindow(): Promise<number | undefined> {
    return this.inner.serverContextWindow?.();
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const low = request.priority === "low";
    const outer = request.signal;
    const slot = await acquire(gateFor(this.key), low, outer);
    const own = new AbortController();
    let yielded = false;
    const giveWay = (): void => {
      yielded = true;
      own.abort(new ModelYieldError());
      slot.release();
    };
    slot.onYield = giveWay;
    if (slot.yieldRequested === true) {
      giveWay();
    }
    const onAbort = (): void => {
      own.abort(outer?.reason);
      slot.release();
    };
    outer?.addEventListener("abort", onAbort, { once: true });
    if (outer?.aborted) {
      onAbort();
    }
    try {
      for await (const event of this.inner.stream({ ...request, signal: own.signal })) {
        yield event;
      }
      if (yielded && outer?.aborted !== true) {
        throw new ModelYieldError();
      }
    } catch (error) {
      if (yielded && outer?.aborted !== true) {
        throw new ModelYieldError();
      }
      throw error;
    } finally {
      outer?.removeEventListener("abort", onAbort);
      slot.release();
    }
  }
}

/** `provider` behind the line for its server; unchanged for a non-local address. */
export function withLocalGate(provider: ModelProvider, baseURL: string): ModelProvider {
  const key = localServerKey(baseURL);
  return key === undefined ? provider : new LocalGateProvider(provider, key);
}
