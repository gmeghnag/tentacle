import { describe, expect, test } from "bun:test";
import {
  type ChatRequest,
  type ModelProvider,
  ModelYieldError,
  type StreamEvent,
} from "@tentacle/core";
import { RetryingModelProvider, createModelProvider, withLocalGate } from "../src/index.ts";

const LOCAL = "http://127.0.0.1:11434/v1";

async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) {
      throw new Error("until: timed out");
    }
    await new Promise((r) => setTimeout(r, 1));
  }
}

function req(name: string, extra: Partial<ChatRequest> = {}): ChatRequest {
  return { messages: [{ role: "user", content: name }], ...extra };
}

interface Fake {
  readonly provider: ModelProvider;
  open: number;
  max: number;
  readonly started: string[];
  /** Let request `name` finish. */
  finish(name: string): void;
}

/**
 * A provider whose request `name` runs until the test finishes it (or its
 * signal aborts). `ignoreAbort` ends quietly on abort instead of throwing.
 */
function fake(opts: { ignoreAbort?: boolean; failFirst?: unknown } = {}): Fake {
  const gates = new Map<string, () => void>();
  let failures = opts.failFirst;
  const state: Fake = {
    open: 0,
    max: 0,
    started: [],
    finish: (name) => gates.get(name)?.(),
    provider: {
      id: "fake:m",
      async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
        const name = String(request.messages[0]?.content);
        if (failures !== undefined) {
          const error = failures;
          failures = undefined;
          throw error;
        }
        state.open += 1;
        let opened = true;
        state.max = Math.max(state.max, state.open);
        state.started.push(name);
        try {
          await new Promise<void>((resolve, reject) => {
            gates.set(name, resolve);
            request.signal?.addEventListener("abort", () => {
              if (opts.ignoreAbort === true) {
                resolve();
              } else {
                reject(request.signal?.reason);
              }
            });
          });
          // "Open" = waiting on the server; a reader paused at `yield` is not.
          state.open -= 1;
          opened = false;
          yield { type: "text", delta: name };
          yield { type: "done" };
        } finally {
          if (opened) {
            state.open -= 1;
          }
        }
      },
    },
  };
  return state;
}

async function drain(stream: AsyncIterable<StreamEvent>): Promise<string> {
  let text = "";
  for await (const event of stream) {
    if (event.type === "text") {
      text += event.delta;
    }
  }
  return text;
}

describe("local gate (one request at a time per local server)", () => {
  test("three requests: at most one open, first come first served", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const runs = ["a", "b", "c"].map((n) => drain(p.stream(req(n))));
    await until(() => f.started.length === 1);
    f.finish("a");
    await until(() => f.started.length === 2);
    f.finish("b");
    await until(() => f.started.length === 3);
    f.finish("c");
    expect(await Promise.all(runs)).toEqual(["a", "b", "c"]);
    expect(f.started).toEqual(["a", "b", "c"]);
    expect(f.max).toBe(1);
  });

  test("another port, and a cloud address, do not share the line", async () => {
    const f = fake();
    const a = withLocalGate(f.provider, "http://127.0.0.1:11434/v1");
    const b = withLocalGate(f.provider, "http://127.0.0.1:8080/v1");
    const cloud = withLocalGate(f.provider, "https://api.openai.com/v1");
    const runs = [
      drain(a.stream(req("a"))),
      drain(b.stream(req("b"))),
      drain(cloud.stream(req("c"))),
      drain(cloud.stream(req("d"))),
    ];
    await until(() => f.started.length === 4);
    for (const n of ["a", "b", "c", "d"]) {
      f.finish(n);
    }
    await Promise.all(runs);
    expect(f.max).toBe(4);
  });

  test("localhost and 127.0.0.1 on one port are the same server", async () => {
    const f = fake();
    const a = withLocalGate(f.provider, "http://localhost:11434/v1");
    const b = withLocalGate(f.provider, "http://127.0.0.1:11434/v1");
    const c = withLocalGate(f.provider, "http://[::1]:11434/v1");
    const runs = [drain(a.stream(req("a"))), drain(b.stream(req("b"))), drain(c.stream(req("c")))];
    await until(() => f.started.length === 1);
    f.finish("a");
    await until(() => f.started.length === 2);
    f.finish("b");
    await until(() => f.started.length === 3);
    f.finish("c");
    await Promise.all(runs);
    expect(f.max).toBe(1);
  });

  test("abort while waiting leaves the line at once, with the signal's reason", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const first = drain(p.stream(req("a")));
    await until(() => f.started.length === 1);
    const ctl = new AbortController();
    const waiting = drain(p.stream(req("b", { signal: ctl.signal })));
    const third = drain(p.stream(req("c")));
    const reason = new Error("cancelled");
    ctl.abort(reason);
    expect(await waiting.catch((e) => e)).toBe(reason);
    f.finish("a");
    await first;
    await until(() => f.started.length === 2);
    expect(f.started).toEqual(["a", "c"]);
    f.finish("c");
    await third;
  });

  test("an already aborted request never joins the line", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const ctl = new AbortController();
    ctl.abort(new Error("gone"));
    await expect(drain(p.stream(req("a", { signal: ctl.signal })))).rejects.toThrow("gone");
    expect(f.started).toEqual([]);
  });

  test("abort with a PAUSED reader frees the slot (no finally needed)", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const ctl = new AbortController();
    const it = p.stream(req("a", { signal: ctl.signal }))[Symbol.asyncIterator]();
    const first = it.next();
    await until(() => f.started.length === 1);
    f.finish("a");
    expect((await first).done).toBe(false); // paused at `yield`, never read on
    const next = drain(p.stream(req("b")));
    await new Promise((r) => setTimeout(r, 20));
    expect(f.started).toEqual(["a"]);
    ctl.abort(new Error("stop"));
    await until(() => f.started.length === 2);
    f.finish("b");
    await next;
  });

  test("a slot freed twice (abort, then the reader closes) never lets two run", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const ctl = new AbortController();
    const it = p.stream(req("a", { signal: ctl.signal }))[Symbol.asyncIterator]();
    const first = it.next();
    await until(() => f.started.length === 1);
    f.finish("a");
    await first;
    const b = drain(p.stream(req("b")));
    const c = drain(p.stream(req("c")));
    ctl.abort(new Error("stop"));
    await until(() => f.started.length === 2);
    await it.return?.(undefined); // second free of a's slot
    await new Promise((r) => setTimeout(r, 20));
    expect(f.started).toEqual(["a", "b"]);
    f.finish("b");
    await b;
    await until(() => f.started.length === 3);
    f.finish("c");
    await c;
    expect(f.max).toBe(1);
  });

  test("a throw and an early break each free the slot", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const thrower = (async () => {
      for await (const _ of p.stream(req("a"))) {
        throw new Error("reader failed");
      }
    })();
    await until(() => f.started.length === 1);
    f.finish("a");
    await expect(thrower).rejects.toThrow("reader failed");
    const breaker = (async () => {
      for await (const _ of p.stream(req("b"))) {
        break;
      }
    })();
    await until(() => f.started.length === 2);
    f.finish("b");
    await breaker;
    const last = drain(p.stream(req("c")));
    await until(() => f.started.length === 3);
    f.finish("c");
    await last;
    expect(f.max).toBe(1);
  });

  test("a retry wait holds no slot (the line is inside the retry wrapper)", async () => {
    const f = fake({
      failFirst: Object.assign(new TypeError("ECONNRESET"), { code: "ECONNRESET" }),
    });
    let wake: () => void = () => {};
    const sleeping = new Promise<void>((resolve) => {
      wake = resolve;
    });
    let slept = false;
    const retrying = new RetryingModelProvider(withLocalGate(f.provider, LOCAL), {
      sleep: async () => {
        slept = true;
        await sleeping;
      },
    });
    const a = drain(retrying.stream(req("a")));
    await until(() => slept);
    const other = withLocalGate(f.provider, LOCAL);
    const b = drain(other.stream(req("b")));
    await until(() => f.started.includes("b")); // got through during a's backoff
    f.finish("b");
    await b;
    wake();
    await until(() => f.started.includes("a"));
    f.finish("a");
    expect(await a).toBe("a");
  });

  test("createModelProvider: a retrying request lets another through during its backoff", async () => {
    const calls: string[] = [];
    let failed = false;
    let retried = false;
    let gate: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      gate = resolve;
    });
    const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
      const who = String(init?.body).includes('"ra"') ? "ra" : "rb";
      calls.push(who);
      if (who === "ra" && !failed) {
        failed = true;
        throw Object.assign(new TypeError("ECONNRESET"), { code: "ECONNRESET" });
      }
      await hold;
      return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const p = createModelProvider({
      baseURL: LOCAL,
      model: "m",
      fetch: fakeFetch,
      onRetry: () => {
        retried = true;
      },
    });
    const a = drain(p.stream(req("ra")));
    await until(() => retried);
    const b = drain(p.stream(req("rb")));
    await until(() => calls.includes("rb")); // b ran while a was backing off
    expect(calls).toEqual(["ra", "rb"]);
    gate();
    await Promise.all([a, b]);
    expect(calls).toEqual(["ra", "rb", "ra"]);
  });

  test("createModelProvider queues a local address and not a cloud one", async () => {
    for (const [baseURL, expected] of [
      [LOCAL, 1],
      ["https://api.example.com/v1", 3],
    ] as const) {
      let open = 0;
      let gate: () => void = () => {};
      const hold = new Promise<void>((resolve) => {
        gate = resolve;
      });
      const fakeFetch = (async () => {
        open += 1;
        await hold;
        return new Response("data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      }) as unknown as typeof fetch;
      const p = createModelProvider({ baseURL, model: "m", fetch: fakeFetch });
      const runs = [1, 2, 3].map((n) => drain(p.stream(req(`r${n}`))));
      await until(() => open >= 1);
      await new Promise((r) => setTimeout(r, 30));
      expect(open).toBe(expected);
      gate();
      await Promise.all(runs);
    }
  });
});

describe("local gate: titles are low priority", () => {
  test("a normal request cancels a running title and runs next", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const title = drain(p.stream(req("t", { priority: "low" })));
    const titleResult = title.catch((e) => e);
    await until(() => f.started.length === 1);
    const normal = drain(p.stream(req("n")));
    await until(() => f.started.includes("n"));
    expect(await titleResult).toBeInstanceOf(ModelYieldError);
    f.finish("n");
    await normal;
  });

  test("a low request waits behind normal ones", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const a = drain(p.stream(req("a")));
    await until(() => f.started.length === 1);
    const t = drain(p.stream(req("t", { priority: "low" })));
    const b = drain(p.stream(req("b")));
    f.finish("a");
    await a;
    await until(() => f.started.length === 2);
    expect(f.started).toEqual(["a", "b"]);
    f.finish("b");
    await b;
    await until(() => f.started.length === 3);
    f.finish("t");
    await t;
  });

  test("a title aborted before it got a slot gives way, not fails", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const a = drain(p.stream(req("a")));
    await until(() => f.started.length === 1);
    const ctl = new AbortController();
    const title = drain(p.stream(req("t", { priority: "low", signal: ctl.signal })));
    ctl.abort(new Error("timeout"));
    await expect(title).rejects.toBeInstanceOf(ModelYieldError);
    f.finish("a");
    await a;
  });

  test("a stream that ends quietly after the cancel still gives way", async () => {
    const f = fake({ ignoreAbort: true });
    const p = withLocalGate(f.provider, LOCAL);
    const title = drain(p.stream(req("t", { priority: "low" }))).catch((e) => e);
    await until(() => f.started.length === 1);
    const normal = drain(p.stream(req("n")));
    expect(await title).toBeInstanceOf(ModelYieldError);
    await until(() => f.started.includes("n"));
    f.finish("n");
    await normal;
  });

  test("a real caller abort of a running title is not a yield", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const ctl = new AbortController();
    const title = drain(p.stream(req("t", { priority: "low", signal: ctl.signal }))).catch(
      (e) => e,
    );
    await until(() => f.started.length === 1);
    const reason = new Error("closed");
    ctl.abort(reason);
    expect(await title).toBe(reason);
  });
});

describe("local gate: safety lines pinned (review round 1, F3)", () => {
  test("onSlot fires once the request has the slot, after its wait (F2)", async () => {
    const f = fake();
    const p = withLocalGate(f.provider, LOCAL);
    const a = drain(p.stream(req("a")));
    await until(() => f.started.length === 1);
    let slotted = 0;
    const b = drain(p.stream(req("b", { onSlot: () => slotted++ })));
    await new Promise((r) => setTimeout(r, 20));
    expect(slotted).toBe(0);
    f.finish("a");
    await a;
    await until(() => slotted === 1);
    f.finish("b");
    await b;
    expect(slotted).toBe(1);
  });

  /** `a` holds until its signal aborts; every other request records whether its signal was already aborted, then ends. */
  function holdA(): { provider: ModelProvider; seen: Map<string, boolean> } {
    const seen = new Map<string, boolean>();
    return {
      seen,
      provider: {
        id: "rec:m",
        async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
          const name = String(request.messages[0]?.content);
          seen.set(name, request.signal?.aborted === true);
          if (name === "a") {
            await new Promise<void>((resolve) => {
              request.signal?.addEventListener("abort", () => resolve());
            });
            return;
          }
          yield { type: "text", delta: name };
          yield { type: "done" };
        },
      },
    };
  }

  test("a normal request arriving the moment a title is granted the slot makes it give way before it starts (yieldRequested)", async () => {
    // Mutation: drop `yieldRequested` (set or read) -> the title starts and holds the slot; `n` never runs.
    const rec = holdA();
    const p = withLocalGate(rec.provider, LOCAL);
    const ctl = new AbortController();
    const a = drain(p.stream(req("a", { signal: ctl.signal }))).catch((e) => e);
    await until(() => rec.seen.has("a"));
    const title = drain(p.stream(req("t", { priority: "low" }))).catch((e) => e);
    // The abort frees `a` synchronously and grants the title; `n` joins in the same stretch,
    // before the title's continuation has set its yield hook.
    ctl.abort(new Error("stop a"));
    const normal = drain(p.stream(req("n")));
    expect(await title).toBeInstanceOf(ModelYieldError);
    expect(await normal).toBe("n");
    // The title's inner call (if any) saw an already-cancelled signal: it never ran live.
    expect(rec.seen.get("t")).not.toBe(false);
    await a;
  });

  test("a request aborted the moment it is granted the slot never runs live and frees the line (late grant)", async () => {
    // Mutation: drop the second `outer?.aborted` check in `stream` -> the inner request runs with a LIVE signal.
    const rec = holdA();
    const p = withLocalGate(rec.provider, LOCAL);
    const ctlA = new AbortController();
    const a = drain(p.stream(req("a", { signal: ctlA.signal }))).catch((e) => e);
    await until(() => rec.seen.has("a"));
    const ctlB = new AbortController();
    const b = drain(p.stream(req("b", { signal: ctlB.signal }))).catch((e) => e);
    const c = drain(p.stream(req("c")));
    // `a` frees, `b` is granted, and `b` is aborted before its continuation runs.
    ctlA.abort(new Error("stop a"));
    ctlB.abort(new Error("stop b"));
    await b;
    expect(await c).toBe("c");
    expect(rec.seen.get("b")).not.toBe(false);
    await a;
  });
});
