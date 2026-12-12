import { describe, expect, test } from "bun:test";
import { HubOp } from "@tentacle/browser";
import type { ToolContext, ToolImagePut, ToolImageStore, ToolResult } from "@tentacle/core";
import { type BrowserBackend, createBrowserToolset } from "../src/browser.ts";

// docs/fix/browser-click-coords.md: `browser_click` x,y are pixels of the tab's
// latest `browser_shot` image, mapped to CSS pixels by the daemon from measured
// numbers (the image size and the page's view), never a constant.

type Reply = (op: HubOp) => unknown;

function fakeBackend(reply: Reply) {
  const ops: HubOp[] = [];
  const backend: BrowserBackend = {
    call: async (op) => {
      ops.push(op);
      if (op.op === "claim") return {};
      return reply(op);
    },
  };
  return { backend, ops };
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let i = 0; i < 8; i += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG header (signature + IHDR with a real CRC + IEND) of `w`×`h`, base64. */
function png(w: number, h: number): string {
  const be32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const chunk = (type: string, data: number[]) => [
    ...be32(data.length),
    ...ascii(type),
    ...data,
    ...be32(crc32(Uint8Array.from([...ascii(type), ...data]))),
  ];
  const ihdr = [...be32(w), ...be32(h), 8, 2, 0, 0, 0];
  const bytes = Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk("IHDR", ihdr),
    ...chunk("IEND", []),
  ]);
  return Buffer.from(bytes).toString("base64");
}

function fakeStore(): ToolImageStore {
  return {
    putTool: async (input: ToolImagePut) => {
      const v = {
        ref: { id: "ab".repeat(32), mimeType: input.mimeType, size: 1, name: input.label },
        width: input.variants.high.width,
        height: input.variants.high.height,
      };
      return { high: v, low: v, label: input.label } as never;
    },
    resolve: () => ({ kind: "none" }),
    holds: () => true,
    read: async () => null,
  };
}

const ctx = (): ToolContext =>
  ({
    sessionId: "session-1",
    signal: new AbortController().signal,
    env: {},
    toolCallId: "call-1",
    images: fakeStore(),
  }) as unknown as ToolContext;

function tools(backend: BrowserBackend) {
  const set = createBrowserToolset({ backend, launchPollMs: 1 });
  const list = set.tools({
    maxEdge: 1568,
    maxImageBytes: 5_000_000,
    ask: async () => ({ allowed: true, scope: "once" }),
  });
  const exec = (name: string, input: unknown): Promise<ToolResult> => {
    const t = list.find((x) => x.name === name);
    if (t === undefined) throw new Error(`no ${name}`);
    return t.execute(t.inputSchema.parse(input) as never, ctx());
  };
  return { exec };
}

/** `"old"` = an extension that sends no `view` at all. */
type View = Record<string, unknown> | null | "old";

/** A hub whose `shot` is an image of `img` px with the given `view` (undefined = old extension). */
function hub(img: { w: number; h: number }, view: View) {
  const state = { img, view };
  const f = fakeBackend((op) => {
    if (op.op === "shot") {
      return {
        mimeType: "image/png",
        data: png(state.img.w, state.img.h),
        via: "visible",
        ...(state.view !== "old" ? { view: state.view } : {}),
      };
    }
    if (op.op === "click" && op.probe === true) return { facts: { tag: "button", name: "X" } };
    if (op.op === "click") return { facts: { tag: "button", name: "X" }, clicked: true };
    return {};
  });
  return { ...f, state };
}

const viewOf = (w: number, h: number, extra: Record<string, unknown> = {}) => ({
  doc: "n1",
  w,
  h,
  sx: 0,
  sy: 120,
  dpr: 1,
  vv: 1,
  ...extra,
});

const clicks = (ops: HubOp[]) =>
  ops.filter((o): o is Extract<HubOp, { op: "click" }> => o.op === "click");

describe("screenshot-space clicks: the mapping", () => {
  test("the REPORT case: a 768-px shot of a 1919×902 viewport maps (608,337) to (1520,843)", async () => {
    const { backend, ops } = hub({ w: 768, h: 361 }, viewOf(1919, 902));
    const t = tools(backend);
    const shot = await t.exec("browser_shot", { tab: 5 });
    expect(shot.content).toContain("screenshot s1 of tab 5 · 768×361 px");
    expect(shot.content).toContain("viewport 1919×902 CSS px");
    const r = await t.exec("browser_click", { tab: 5, x: 608, y: 337 });
    expect(r.isError).toBeUndefined();
    const sent = clicks(ops);
    expect(sent).toHaveLength(2);
    for (const op of sent) {
      expect(op.x).toBe(1520);
      expect(op.y).toBe(843);
      // The view survives the hub's own parse (strip schema).
      expect(HubOp.parse(op)).toMatchObject({ view: { doc: "n1", w: 1919, h: 902, sy: 120 } });
    }
    expect(r.content).toContain("at (608,337) in s1 → CSS (1520,843)");
  });

  test("matrix: viewport × DPR × detail — an image pixel lands on its own CSS cell", async () => {
    const viewports = [
      [375, 667],
      [768, 1024],
      [1280, 720],
      [1919, 902],
      [2560, 1440],
    ] as const;
    for (const [w, h] of viewports) {
      for (const dpr of [1, 2, 3]) {
        for (const [detail, edge] of [
          ["low", 768],
          ["high", 1568],
        ] as const) {
          const k = Math.min(1, edge / Math.max(w * dpr, h * dpr));
          const img = {
            w: Math.max(1, Math.round(w * dpr * k)),
            h: Math.max(1, Math.round(h * dpr * k)),
          };
          const { backend, ops } = hub(img, viewOf(w, h, { dpr }));
          const t = tools(backend);
          const shot = await t.exec("browser_shot", { tab: 5, detail });
          expect(shot.content).toContain(`${img.w}×${img.h} px`);
          const kx = w / img.w;
          const ky = h / img.h;
          const tol = (k2: number) => Math.max(1, k2 / 2 + 0.5);
          for (const [px, py] of [
            [w * 0.37, h * 0.61],
            [w * 0.9, h * 0.05],
            [3, 3],
          ] as const) {
            // The image pixel that holds the CSS point P.
            const ix = Math.min(img.w - 1, Math.floor(px / kx));
            const iy = Math.min(img.h - 1, Math.floor(py / ky));
            ops.length = 0;
            await t.exec("browser_click", { tab: 5, x: ix, y: iy });
            const act = clicks(ops).at(-1);
            const label = `${w}×${h}@${dpr} ${detail} P=(${px},${py})`;
            expect({ label, dx: Math.abs((act?.x ?? -999) - px) <= tol(kx) }).toEqual({
              label,
              dx: true,
            });
            expect({ label, dy: Math.abs((act?.y ?? -999) - py) <= tol(ky) }).toEqual({
              label,
              dy: true,
            });
          }
          // The corners stay inside the viewport.
          for (const [cx, cy] of [
            [0, 0],
            [img.w - 1, img.h - 1],
          ] as const) {
            ops.length = 0;
            await t.exec("browser_click", { tab: 5, x: cx, y: cy });
            const act = clicks(ops).at(-1);
            expect(act?.x ?? -1).toBeGreaterThanOrEqual(0);
            expect(act?.x ?? w).toBeLessThanOrEqual(w - 1);
            expect(act?.y ?? -1).toBeGreaterThanOrEqual(0);
            expect(act?.y ?? h).toBeLessThanOrEqual(h - 1);
          }
        }
      }
    }
  });
});

describe("screenshot-space clicks: refusals send no click op", () => {
  async function refused(
    setup: (t: ReturnType<typeof tools>, h: ReturnType<typeof hub>) => Promise<void>,
    input: Record<string, unknown>,
    view: View = viewOf(1919, 902),
    img = { w: 768, h: 361 },
  ): Promise<string> {
    const h = hub(img, view);
    const t = tools(h.backend);
    await setup(t, h);
    const r = await t.exec("browser_click", { tab: 5, ...input });
    expect(r.isError).toBe(true);
    expect(clicks(h.ops)).toHaveLength(0);
    return String(r.content);
  }
  const shoot = async (t: ReturnType<typeof tools>) => {
    await t.exec("browser_shot", { tab: 5 });
  };

  test("no shot taken: take one first, or pass a ref", async () => {
    const msg = await refused(async () => {}, { x: 10, y: 10 });
    expect(msg).toContain("pixels of a browser_shot image");
    expect(msg).toContain("ref");
  });

  test("a shot id that is not the tab's latest is stale", async () => {
    const msg = await refused(
      async (t) => {
        await shoot(t);
        await shoot(t);
      },
      { x: 10, y: 10, shot: "s1" },
    );
    expect(msg).toContain("s1");
    expect(msg).toContain("s2");
  });

  test("out of the image: refused with the image size", async () => {
    const msg = await refused(shoot, { x: 768, y: 10 });
    expect(msg).toContain("768×361");
    const neg = await refused(shoot, { x: 5, y: -1 });
    expect(neg).toContain("768×361");
  });

  test("F2: x and y ratios disagree — coordinates unavailable for that shot", async () => {
    const h = hub({ w: 768, h: 200 }, viewOf(1919, 902));
    const t = tools(h.backend);
    const shot = await t.exec("browser_shot", { tab: 5 });
    expect(shot.content).toContain("coordinates unavailable for this shot");
    const r = await t.exec("browser_click", { tab: 5, x: 10, y: 10 });
    expect(r.isError).toBe(true);
    expect(clicks(h.ops)).toHaveLength(0);
  });

  test("F3: pinch-zoom (vv ≠ 1) is refused", async () => {
    const msg = await refused(shoot, { x: 10, y: 10 }, viewOf(1919, 902, { vv: 1.5 }));
    expect(msg).toContain("zoom");
  });

  test("F5: the page moved during the capture (view null)", async () => {
    const msg = await refused(shoot, { x: 10, y: 10 }, null);
    expect(msg).toContain("take a new browser_shot");
  });

  test("F1: an extension that does not measure the view says to update it", async () => {
    const msg = await refused(shoot, { x: 10, y: 10 }, "old");
    expect(msg).toContain("tentacle browser setup");
  });

  test("a ref click still works with no shot at all", async () => {
    const h = hub({ w: 768, h: 361 }, viewOf(1919, 902));
    const r = await tools(h.backend).exec("browser_click", { tab: 5, ref: "e3" });
    expect(r.isError).toBeUndefined();
    expect(clicks(h.ops).every((o) => o.x === undefined && o.view === undefined)).toBe(true);
  });

  // Review round 1 #2: an inner-panel scroll leaves window.scrollY alone, so the
  // page's view check cannot see it — the daemon's own browser_scroll must.
  test("a browser_scroll of the tab invalidates its shot; another tab's does not", async () => {
    const h = hub({ w: 768, h: 361 }, viewOf(1919, 902));
    const t = tools(h.backend);
    await t.exec("browser_shot", { tab: 5 });
    await t.exec("browser_shot", { tab: 6 });
    await t.exec("browser_scroll", { tab: 5, ref: "e7" });
    const r = await t.exec("browser_click", { tab: 5, x: 608, y: 337 });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("s1");
    expect(r.content).toContain("browser_scroll");
    expect(r.content).toContain("take a new browser_shot");
    expect(clicks(h.ops).filter((o) => o.tab === 5)).toHaveLength(0);
    const other = await t.exec("browser_click", { tab: 6, x: 608, y: 337 });
    expect(other.isError).toBeUndefined();
    expect(clicks(h.ops).filter((o) => o.tab === 6)).toHaveLength(2);
  });
});

describe("scroll hint, navigated line, outline cursor", () => {
  test("moved 0 at the bottom of a scrollable page says «already at bottom», not «pass a ref»", async () => {
    const { backend } = fakeBackend((op) =>
      op.op === "scroll" ? { y: 4400, maxY: 4400, moved: 0, atTop: false, atBottom: true } : {},
    );
    const r = await tools(backend).exec("browser_scroll", { tab: 9, to: "down" });
    expect(r.content).toContain("already at bottom");
    expect(r.content).not.toContain("pass a `ref`");
    const { backend: b2 } = fakeBackend((op) =>
      op.op === "scroll" ? { y: 0, maxY: 4400, moved: 0, atTop: true, atBottom: false } : {},
    );
    const up = await tools(b2).exec("browser_scroll", { tab: 9, to: "up" });
    expect(up.content).toContain("already at top");
  });

  test("a click that navigated says the old refs are gone", async () => {
    const { backend } = fakeBackend((op) => {
      if (op.op === "click" && op.probe === true) return { facts: { tag: "a", name: "Go" } };
      if (op.op === "click") {
        return {
          facts: { tag: "a", name: "Go" },
          clicked: true,
          outcomes: [{ kind: "navigated", url: "https://a.test/2", title: "Two", loading: false }],
        };
      }
      return {};
    });
    const r = await tools(backend).exec("browser_click", { tab: 5, ref: "e1" });
    expect(r.content).toContain("refs from before are gone");
  });

  test("read passes `cursor` (outline only) through the hub schema", async () => {
    const { backend, ops } = fakeBackend((op) =>
      op.op === "read"
        ? {
            url: "https://a.test/",
            title: "A",
            text: '[outline: elements 401–800 of 950; 150 more — pass cursor "n.h.800"]',
            outline: { from: 401, to: 800, total: 950, next: "n.h.800" },
          }
        : {},
    );
    const t = tools(backend);
    await t.exec("browser_read", { tab: 1, mode: "outline", cursor: "n.h.400" });
    const read = ops.find((o) => o.op === "read");
    expect(HubOp.parse(read)).toMatchObject({ mode: "outline", cursor: "n.h.400" });
    const text = await t.exec("browser_read", { tab: 1, mode: "text", cursor: "n.h.400" });
    expect(ops.filter((o) => o.op === "read").at(-1)).not.toHaveProperty("cursor");
    expect(text.content).toContain("cursor");
  });

  test("an extension that cannot page the outline says to update it", async () => {
    const { backend } = fakeBackend((op) =>
      op.op === "read" ? { url: "https://a.test/", title: "A", text: 'e1 button "x"' } : {},
    );
    const r = await tools(backend).exec("browser_read", {
      tab: 1,
      mode: "outline",
      cursor: "n.h.400",
    });
    expect(r.content).toContain("cannot page the outline");
  });
});
