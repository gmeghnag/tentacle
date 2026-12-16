/**
 * docs/feat/desktop-latency-trace.md: the real toolset over a fake helper, with
 * a trace sink. Spans hold only a phase, a time and a byte count.
 */
import { describe, expect, test } from "bun:test";
import type {
  PermissionRequester,
  Tool,
  ToolContext,
  ToolImagePut,
  ToolImageStore,
  TraceSpan,
} from "@tentacle/core";
import { DesktopLeases } from "../src/desktop-leases.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

// 1×1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const bounds = { x: 0, y: 0, w: 800, h: 600 };
const win = {
  id: "w-notes",
  app: "Notes",
  title: "Notes — scratch",
  bounds,
  focused: true,
  minimized: false,
};
const shot = { window: "w-notes", app: "Notes", data: PNG, width: 1, height: 1 };

const ask: PermissionRequester = async () => ({ allowed: true }) as never;

function store() {
  const puts: ToolImagePut[] = [];
  const s: ToolImageStore = {
    putTool: async (input) => {
      puts.push(input);
      const v = {
        ref: { id: "ab".repeat(32), mimeType: input.mimeType, size: 1, name: input.label },
        width: 1,
        height: 1,
      };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
  return s;
}

const ctx = (images?: ToolImageStore): ToolContext =>
  ({
    sessionId: "session-1",
    turnId: "t1",
    signal: new AbortController().signal,
    env: {},
    toolCallId: "call-1",
    ...(images ? { images } : {}),
  }) as unknown as ToolContext;

function build(opts: { trace?: (s: TraceSpan) => void; fail?: Error; actions?: boolean }) {
  let tick = 0;
  const calls: DesktopHelperOp[] = [];
  const set = createDesktopToolset({
    backend: {
      call: async (op) => {
        calls.push(op);
        if (opts.fail && op !== "windows") throw opts.fail;
        if (op === "windows") return { windows: [win], displays: [] };
        if (op === "shot") return shot;
        return {};
      },
    },
    neverCapture: [],
    now: () => {
      tick += 5;
      return tick;
    },
    ...(opts.trace ? { trace: opts.trace } : {}),
    ...(opts.actions
      ? {
          actions: true as const,
          leases: new DesktopLeases({
            now: () => 0,
            arm: async () => ({}),
            disarm: () => {},
            token: () => "tok-1",
            schedule: () => 1,
            unschedule: () => {},
          }),
        }
      : {}),
  });
  const tools = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask });
  const by = (name: string): Tool<never> => {
    const t = tools.find((x) => x.name === name);
    if (t === undefined) throw new Error(`no tool ${name}`);
    return t as Tool<never>;
  };
  return { by, calls };
}

describe("desktop latency trace", () => {
  // Mutation: delete the `timeSpan` wrap on `backend.call` → no helper:* span → red.
  test("a shot yields helper:windows, helper:shot then store (with bytes)", async () => {
    const spans: TraceSpan[] = [];
    const { by } = build({ trace: (s) => spans.push(s) });
    const r = await by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store()));
    expect(r?.isError).not.toBe(true);
    const phases = spans.map((s) => s.phase);
    expect(phases).toContain("helper:shot");
    const shotAt = phases.indexOf("helper:shot");
    const storeAt = phases.indexOf("store");
    expect(shotAt).toBeGreaterThanOrEqual(0);
    expect(storeAt).toBeGreaterThan(shotAt);
    const stored = spans[storeAt];
    expect(stored?.ok).toBe(true);
    expect(stored?.bytes).toBe(Buffer.from(PNG, "base64").length);
    expect(spans.every((s) => s.ms === 5)).toBe(true);
  });

  test("a span's key set is only phase, ms, ok (and bytes): no app name", async () => {
    const spans: TraceSpan[] = [];
    const { by } = build({ trace: (s) => spans.push(s) });
    await by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store()));
    const allowed = new Set(["phase", "ms", "ok", "bytes"]);
    for (const span of spans) {
      for (const key of Object.keys(span)) expect(allowed.has(key)).toBe(true);
      expect(JSON.stringify(span)).not.toContain("Notes");
    }
  });

  test("an act yields a helper:input span", async () => {
    const spans: TraceSpan[] = [];
    const { by, calls } = build({ trace: (s) => spans.push(s), actions: true });
    const r = await by("desktop_type").execute(
      { window: "w-notes", text: "hi" } as never,
      ctx(store()),
    );
    expect(r?.isError).toBeUndefined();
    expect(calls).toContain("input");
    expect(spans.map((s) => s.phase)).toContain("helper:input");
  });

  test("a helper error is ok:false and the same error reaches the tool", async () => {
    const spans: TraceSpan[] = [];
    const err = new Error("helper exploded");
    const traced = build({ trace: (s) => spans.push(s), fail: err });
    const plain = build({ fail: err });
    const a = await traced.by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store()));
    const b = await plain.by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store()));
    expect(a).toEqual(b);
    const failed = spans.find((s) => s.phase === "helper:shot");
    expect(failed?.ok).toBe(false);
  });

  test("a throwing sink never fails the tool", async () => {
    const { by } = build({
      trace: () => {
        throw new Error("disk full");
      },
    });
    const r = await by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store()));
    expect(r?.isError).not.toBe(true);
  });

  test("without a trace option the result is identical", async () => {
    const spans: TraceSpan[] = [];
    const on = build({ trace: (s) => spans.push(s) });
    const off = build({});
    const a = await on.by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store()));
    const b = await off.by("desktop_shot").execute({ window: "w-notes" } as never, ctx(store()));
    expect(a).toEqual(b);
    expect(on.calls).toEqual(off.calls);
  });
});
