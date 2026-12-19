/**
 * D4 on the toolset (docs/feat/desktop-control-d4.md O6/O7): the live lease's
 * thumbnail and the ask's preview, through the ONE checked capture.
 */
import { describe, expect, test } from "bun:test";
import {
  type DesktopAction,
  type DesktopContext,
  type PermissionRequest,
  type PermissionRequester,
  type ToolContext,
  decideDesktopAction,
} from "@tentacle/core";
import { DesktopLeases } from "../src/desktop-leases.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

// 1×1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const notes = {
  id: "w1",
  app: "Notes",
  title: "Scratch",
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  focused: true,
  minimized: false,
};
const shotOf = (over: Record<string, unknown> = {}) => ({
  window: "w1",
  app: "Notes",
  data: PNG,
  width: 1,
  height: 1,
  ...over,
});

function harness(neverCapture: readonly string[] = []) {
  const clock = { t: 10_000 };
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const asked: PermissionRequest[] = [];
  const reply: { shot: () => unknown } = { shot: () => shotOf() };
  const listeners = new Set<(sessionId: string) => void>();
  const leases = new DesktopLeases({
    now: () => clock.t,
    arm: async () => {},
    disarm: () => {},
    schedule: () => 1,
    unschedule: () => {},
    labelOf: () => "proj · s1",
    onChange: (id) => {
      for (const listener of listeners) listener(id);
    },
  });
  const set = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        if (op === "windows") return { windows: [notes], displays: [] };
        if (op === "shot") return reply.shot();
        return {};
      },
    },
    neverCapture,
    leases,
    actions: true,
    now: () => clock.t,
    captureTimeoutMs: 20,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const open = async (app = "Notes") => {
    const action: DesktopAction = { op: "type", window: { app, id: "w1", title: "Scratch" } };
    const ctx: DesktopContext = { sessionId: "s1", turnId: "t1", now: clock.t, neverCapture: [] };
    const record = await leases.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease");
    return record;
  };
  const shots = () => calls.filter((c) => c.op === "shot").map((c) => c.args);
  return { clock, calls, asked, reply, leases, set, open, shots };
}

describe("the live thumbnail", () => {
  test("is the leased window's checked shot at 320 px, at most one per 3 s", async () => {
    const h = harness();
    const lease = await h.open();
    const first = await h.set.thumbnail("s1", lease.id);
    expect(first).toMatchObject({ ok: true, data: PNG, mimeType: "image/png", width: 1 });
    expect(h.shots()).toEqual([{ window: "w1", maxEdge: 320 }]);
    h.clock.t += 2_999;
    expect(await h.set.thumbnail("s1", lease.id)).toEqual(first);
    expect(h.shots().length).toBe(1);
    h.clock.t += 1;
    await h.set.thumbnail("s1", lease.id);
    expect(h.shots().length).toBe(2);
  });

  test("two viewers at once share one capture", async () => {
    const h = harness();
    const lease = await h.open();
    await Promise.all([h.set.thumbnail("s1", lease.id), h.set.thumbnail("s1", lease.id)]);
    expect(h.shots().length).toBe(1);
  });

  test("`have` = the frame's hash → unchanged, no bytes", async () => {
    const h = harness();
    const lease = await h.open();
    const first = await h.set.thumbnail("s1", lease.id);
    if (!first.ok || !("hash" in first)) throw new Error("no frame");
    expect(await h.set.thumbnail("s1", lease.id, first.hash)).toEqual({
      ok: true,
      unchanged: true,
    });
  });

  test("another app on that window id is refused and nothing is cached", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.thumbnail("s1", lease.id);
    h.clock.t += 3_000;
    h.reply.shot = () => shotOf({ app: "1Password" });
    expect(await h.set.thumbnail("s1", lease.id)).toEqual({ ok: false, reason: "window changed" });
    // The earlier frame is dropped too: inside the 3 s nothing is served.
    expect(await h.set.thumbnail("s1", lease.id)).toEqual({ ok: false, reason: "window changed" });
    expect(h.shots().length).toBe(2);
  });

  test("a neverCapture app is never served, even for the leased window", async () => {
    const h = harness(["Notes"]);
    // Rule 1 refuses this lease in real life: opened by hand to pin the capture's
    // own check (the leak test).
    const lease = await h.open("Notes");
    expect(await h.set.thumbnail("s1", lease.id)).toEqual({ ok: false, reason: "window changed" });
  });

  test("no lease, a wrong id or an expired one → gone, and no capture is taken", async () => {
    const h = harness();
    expect(await h.set.thumbnail("s1", "x")).toEqual({ ok: false, reason: "gone" });
    const lease = await h.open();
    expect(await h.set.thumbnail("s1", "x")).toEqual({ ok: false, reason: "gone" });
    h.clock.t = lease.lease.expiresAt;
    expect(await h.set.thumbnail("s1", lease.id)).toEqual({ ok: false, reason: "gone" });
    expect(h.shots()).toEqual([]);
  });

  test("a lease stopped while the capture runs serves nothing", async () => {
    const h = harness();
    const lease = await h.open();
    const gate = Promise.withResolvers<unknown>();
    h.reply.shot = () => gate.promise;
    const pending = h.set.thumbnail("s1", lease.id);
    h.leases.stop("s1", lease.id);
    gate.resolve(shotOf());
    expect(await pending).toEqual({ ok: false, reason: "gone" });
  });

  test("a slow helper → the last frame, or busy when there is none", async () => {
    const h = harness();
    const lease = await h.open();
    h.reply.shot = () => new Promise(() => {});
    expect(await h.set.thumbnail("s1", lease.id)).toEqual({ ok: false, reason: "busy" });
    h.clock.t += 3_000;
    h.reply.shot = () => shotOf();
    const frame = await h.set.thumbnail("s1", lease.id);
    h.clock.t += 3_000;
    h.reply.shot = () => new Promise(() => {});
    expect(await h.set.thumbnail("s1", lease.id)).toEqual(frame);
  });
});

describe("the banner's state", () => {
  test("holder, window, time left and the extension count; then why it ended", async () => {
    const h = harness();
    expect(h.set.leaseView("s1")).toEqual({});
    const lease = await h.open();
    h.clock.t += 60_000;
    expect(h.set.leaseView("s1")).toEqual({
      lease: {
        leaseId: lease.id,
        holder: "proj · s1",
        app: "Notes",
        title: "Scratch",
        windowId: "w1",
        expiresInMs: 540_000,
        extensions: 0,
      },
    });
    expect(h.set.stop("s1", lease.id)).toBe(true);
    // feat/desktop-whole-pc P1: a person's Stop is a real end, named with its age.
    expect(h.set.leaseView("s1")).toEqual({ ended: "stop", stopped: { by: "stop", agoMs: 0 } });
  });
});

describe("the ask's preview (O6)", () => {
  const toolRun = async (
    h: ReturnType<typeof harness>,
    name: string,
    input: Record<string, unknown>,
  ) => {
    const ask: PermissionRequester = async (request) => {
      h.asked.push(request);
      return { allowed: false };
    };
    const tool = h.set
      .tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask })
      .find((t) => t.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.execute(
      input as never,
      {
        sessionId: "s1",
        turnId: "t1",
        signal: new AbortController().signal,
        env: {},
        toolCallId: "c1",
        images: {},
      } as unknown as ToolContext,
    );
  };

  test("a window ask carries a picture of that window", async () => {
    const h = harness();
    await toolRun(h, "desktop_type", { window: "w1", text: "hi" });
    expect(h.shots()).toEqual([{ window: "w1", maxEdge: 320 }]);
    expect(h.asked[0]?.preview).toMatchObject({ mimeType: "image/png", width: 1, height: 1 });
    expect(h.asked[0]?.preview?.data).toEqual(Uint8Array.from(Buffer.from(PNG, "base64")));
  });

  test("an ask that names no window has none, and takes no capture", async () => {
    const h = harness();
    await toolRun(h, "desktop_clipboard", { action: "read" });
    expect(h.asked.length).toBe(1);
    expect(h.asked[0]?.preview).toBeUndefined();
    expect(h.shots()).toEqual([]);
  });

  for (const [label, shot] of [
    ["the capture throws", () => Promise.reject(new Error("nope"))],
    ["the capture hangs", () => new Promise(() => {})],
    ["the picture is another app's", () => shotOf({ app: "1Password" })],
    ["the picture is not an image", () => shotOf({ data: "aGk=" })],
  ] as const) {
    test(`${label} → the ask still goes out, without a preview`, async () => {
      const h = harness();
      h.reply.shot = shot;
      await toolRun(h, "desktop_type", { window: "w1", text: "hi" });
      expect(h.asked.length).toBe(1);
      expect(h.asked[0]?.preview).toBeUndefined();
    });
  }

  test("a neverCapture window is refused before any ask or capture", async () => {
    const h = harness(["Notes"]);
    await toolRun(h, "desktop_type", { window: "w1", text: "hi" });
    expect(h.asked).toEqual([]);
    expect(h.shots()).toEqual([]);
  });
});
