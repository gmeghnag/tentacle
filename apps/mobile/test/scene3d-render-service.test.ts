/** The scene3d poster service (docs/feat/scene3d-phone-viewer.md): queue, acceptor, timeout, termination, unavailable page. */
import { describe, expect, test } from "bun:test";
import { createScene3dCache, scene3dPosterPath } from "../src/scene3d-cache.ts";
import {
  type Scene3dFileStore,
  type Scene3dPosterJob,
  type Scene3dRenderService,
  type Scene3dRendererPort,
  createScene3dRenderService,
} from "../src/scene3d-render-service.ts";

function fakePort() {
  const injected: Record<string, unknown>[] = [];
  let reloads = 0;
  const port: Scene3dRendererPort = {
    inject(script) {
      const m = /^window\["__tentacleScene3d"\]\((.*)\);true;$/s.exec(script);
      if (m?.[1] === undefined) throw new Error(`unexpected script ${script}`);
      injected.push(JSON.parse(m[1]) as Record<string, unknown>);
    },
    reload() {
      reloads += 1;
    },
  };
  return { port, injected, reloads: () => reloads };
}

function fakeTimers() {
  const pending = new Map<number, () => void>();
  let n = 0;
  return {
    timers: {
      set: (fn: () => void) => {
        n += 1;
        pending.set(n, fn);
        return n;
      },
      clear: (h: unknown) => {
        pending.delete(h as number);
      },
    },
    fire() {
      const all = [...pending.values()];
      pending.clear();
      for (const fn of all) fn();
    },
    count: () => pending.size,
  };
}

function memFiles(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  let failWrites = false;
  const store: Scene3dFileStore = {
    read: async (p) => files.get(p) ?? null,
    write: async (p, bytes) => {
      if (failWrites) throw new Error("disk full");
      files.set(p, `file://${p}#${bytes.length}`);
      return `file://${p}#${bytes.length}`;
    },
  };
  return {
    store,
    files,
    failWrites: () => {
      failWrites = true;
    },
  };
}

const PNG = (() => {
  const b = Buffer.alloc(40);
  b.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(8, 16);
  b.writeUInt32BE(6, 20);
  return `data:image/png;base64,${b.toString("base64")}`;
})();

const job = (key: string): Scene3dPosterJob => ({
  key,
  canonical: `{"v":1,"title":"${key}","objects":[]}`,
  variant: null,
  width: 800,
  height: 600,
  background: "#ffffff",
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("scene3d render service", () => {
  test("serial: one poster in flight, the next injected after its answer", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const p = fakePort();
    s.attach(p.port, "stamp");
    s.request(job("a"));
    s.request(job("b"));
    await flush();
    expect(p.injected.map((r) => r.op)).toEqual(["poster"]);
    expect(p.injected[0]?.scene).toBe(job("a").canonical);
    s.receive(JSON.stringify({ t: "poster", id: p.injected[0]?.id, png: PNG }));
    await flush();
    expect(s.state("a")).toEqual({ status: "done", uri: PNG });
    expect(p.injected).toHaveLength(2);
    expect(p.injected[1]?.scene).toBe(job("b").canonical);
  });

  test("a forged, stale or wrong-id reply changes nothing", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const p = fakePort();
    s.attach(p.port, "stamp");
    s.request(job("a"));
    await flush();
    s.receive(JSON.stringify({ t: "poster", id: "other", png: PNG }));
    s.receive(
      JSON.stringify({ t: "poster", id: p.injected[0]?.id, png: "data:image/png;base64,AAAA" }),
    );
    s.receive("not json");
    expect(s.state("a")).toEqual({ status: "rendering" });
  });

  test("a moved or ready reply for the in-flight id does not end the poster job", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const p = fakePort();
    s.attach(p.port, "stamp");
    s.request(job("a"));
    await flush();
    s.receive(JSON.stringify({ t: "moved", id: p.injected[0]?.id }));
    s.receive(JSON.stringify({ t: "ready", id: p.injected[0]?.id }));
    expect(s.state("a")).toEqual({ status: "rendering" });
    s.receive(JSON.stringify({ t: "poster", id: p.injected[0]?.id, png: PNG }));
    expect(s.state("a")?.status).toBe("done");
  });

  test("no answer in time → failed (retryable) and the page reloads", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const p = fakePort();
    s.attach(p.port, "stamp");
    s.request(job("a"));
    await flush();
    t.fire();
    expect(s.state("a")).toEqual({ status: "failed", retry: true });
    expect(p.reloads()).toBe(1);
  });

  test("the page's failure code: invalid is final, webgl is retryable", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const p = fakePort();
    s.attach(p.port, "stamp");
    s.request(job("a"));
    s.request(job("b"));
    await flush();
    s.receive(JSON.stringify({ t: "failed", id: p.injected[0]?.id, code: "invalid" }));
    s.receive(JSON.stringify({ t: "failed", id: p.injected[1]?.id, code: "webgl" }));
    expect(s.state("a")).toEqual({ status: "failed", retry: false });
    expect(s.state("b")).toEqual({ status: "failed", retry: true });
  });

  test("a webgl failure reloads the page: the queue and the retry go to the fresh page, never the dead one", async () => {
    // The page's lost context is sticky (no `webglcontextrestored`): asking the
    // same page again would fail every later poster of the session.
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const p1 = fakePort();
    s.attach(p1.port, "stamp");
    s.request(job("b"));
    s.request(job("c"));
    await flush();
    s.receive(JSON.stringify({ t: "failed", id: p1.injected[0]?.id, code: "webgl" }));
    await flush();
    expect(s.state("b")).toEqual({ status: "failed", retry: true });
    expect(p1.reloads()).toBe(1);
    s.request(job("b"));
    await flush();
    expect(p1.injected.map((r) => r.scene)).toEqual([job("b").canonical]);
    const p2 = fakePort();
    s.attach(p2.port, "stamp");
    await flush();
    expect(p2.injected.map((r) => r.scene)).toEqual([job("c").canonical]);
    s.receive(JSON.stringify({ t: "poster", id: p2.injected[0]?.id, png: PNG }));
    await flush();
    expect(p2.injected.map((r) => r.scene)).toEqual([job("c").canonical, job("b").canonical]);
  });

  test("content process killed: requeued once on the reloaded page, then failed", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const slot = s.open();
    const p1 = fakePort();
    slot.attach(p1.port, "stamp");
    s.request(job("a"));
    await flush();
    slot.terminated();
    expect(p1.reloads()).toBe(1);
    expect(s.state("a")).toEqual({ status: "rendering" });
    const p2 = fakePort();
    slot.attach(p2.port, "stamp");
    await flush();
    expect(p2.injected.map((r) => r.scene)).toEqual([job("a").canonical]);
    slot.terminated();
    expect(s.state("a")).toEqual({ status: "failed", retry: true });
    expect(t.count()).toBe(0);
  });

  test("unavailable page: every pending poster fails, and new requests too until a page attaches", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const slot = s.open();
    s.request(job("a"));
    s.request(job("b"));
    expect(s.state("a")).toEqual({ status: "rendering" });
    slot.unavailable();
    expect(s.state("a")).toEqual({ status: "failed", retry: true });
    expect(s.state("b")).toEqual({ status: "failed", retry: true });
    s.request(job("c"));
    expect(s.state("c")).toEqual({ status: "failed", retry: true });
    const p = fakePort();
    s.attach(p.port, "stamp");
    s.request(job("c"));
    await flush();
    expect(p.injected).toHaveLength(1);
  });

  test("memory, then the stamped file, then the renderer; a poster is written back", async () => {
    const t = fakeTimers();
    const f = memFiles({ [scene3dPosterPath("stamp", "a")]: "file://cached-a" });
    const cache = createScene3dCache();
    const s = createScene3dRenderService({ cache, files: f.store, timers: t.timers });
    const p = fakePort();
    s.request(job("a"));
    s.request(job("b"));
    await flush();
    expect(s.state("a")).toEqual({ status: "rendering" }); // no stamp yet: no lookup
    s.attach(p.port, "stamp");
    await flush();
    expect(s.state("a")).toEqual({ status: "done", uri: "file://cached-a" });
    expect(p.injected.map((r) => r.scene)).toEqual([job("b").canonical]);
    s.receive(JSON.stringify({ t: "poster", id: p.injected[0]?.id, png: PNG }));
    await flush();
    expect(s.state("b")).toEqual({
      status: "done",
      uri: `file://${scene3dPosterPath("stamp", "b")}#40`,
    });
    expect(cache.get("b")).toBe(`file://${scene3dPosterPath("stamp", "b")}#40`);
  });

  test("a failed write still shows the poster", async () => {
    const t = fakeTimers();
    const f = memFiles();
    f.failWrites();
    const s = createScene3dRenderService({
      cache: createScene3dCache(),
      files: f.store,
      timers: t.timers,
    });
    const p = fakePort();
    s.attach(p.port, "stamp");
    s.request(job("a"));
    await flush();
    s.receive(JSON.stringify({ t: "poster", id: p.injected[0]?.id, png: PNG }));
    await flush();
    expect(s.state("a")).toEqual({ status: "done", uri: PNG });
  });
});

describe("a STACK of renderers: the gallery's over the session's (docs/feat/scene3d-gallery.md)", () => {
  const reply = (id: unknown) => JSON.stringify({ t: "poster", id, png: PNG });

  test("detaching the top moves the in-flight AND the pending jobs onto the lower port", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const low = fakePort();
    const top = fakePort();
    s.attach(low.port, "stamp");
    const detachTop = s.attach(top.port, "stamp");
    s.request(job("a"));
    s.request(job("b"));
    await flush();
    expect(top.injected.map((r) => r.scene)).toEqual([job("a").canonical]);
    expect(low.injected).toEqual([]);
    detachTop();
    await flush();
    expect(low.injected.map((r) => r.scene)).toEqual([job("a").canonical]);
    s.receive(reply(low.injected[0]?.id));
    await flush();
    expect(s.state("a")).toEqual({ status: "done", uri: PNG });
    expect(low.injected.map((r) => r.scene)).toEqual([job("a").canonical, job("b").canonical]);
    s.receive(reply(low.injected[1]?.id));
    await flush();
    expect(s.state("b")).toEqual({ status: "done", uri: PNG });
  });

  test("a request made with no page goes to the lower port's file lookup once the top leaves", async () => {
    const t = fakeTimers();
    const f = memFiles({ [scene3dPosterPath("low", "a")]: "file://cached-a" });
    const s = createScene3dRenderService({
      cache: createScene3dCache(),
      files: f.store,
      timers: t.timers,
    });
    const low = fakePort();
    const top = fakePort();
    s.attach(low.port, "low");
    const detachTop = s.attach(top.port, "top");
    detachTop();
    s.request(job("a"));
    s.request(job("b"));
    await flush();
    expect(s.state("a")).toEqual({ status: "done", uri: "file://cached-a" });
    expect(low.injected.map((r) => r.scene)).toEqual([job("b").canonical]);
  });

  test("detaching the lower while the top is active changes nothing", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const low = fakePort();
    const top = fakePort();
    const detachLow = s.attach(low.port, "stamp");
    s.attach(top.port, "stamp");
    s.request(job("a"));
    await flush();
    detachLow();
    await flush();
    expect(top.injected).toHaveLength(1);
    expect(s.state("a")).toEqual({ status: "rendering" });
    s.receive(reply(top.injected[0]?.id));
    await flush();
    expect(s.state("a")).toEqual({ status: "done", uri: PNG });
    expect(low.injected).toEqual([]);
  });

  test("a timeout on the top removes it: that page reloads, the queue moves down", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const low = fakePort();
    const top = fakePort();
    s.attach(low.port, "stamp");
    s.attach(top.port, "stamp");
    s.request(job("a"));
    s.request(job("b"));
    await flush();
    t.fire();
    await flush();
    expect(s.state("a")).toEqual({ status: "failed", retry: true });
    expect(top.reloads()).toBe(1);
    expect(low.reloads()).toBe(0);
    expect(low.injected.map((r) => r.scene)).toEqual([job("b").canonical]);
  });

  test("a job in flight on the lower port times out on THAT port, not the top", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const low = fakePort();
    const top = fakePort();
    s.attach(low.port, "stamp");
    s.request(job("a"));
    s.request(job("b"));
    await flush();
    s.attach(top.port, "stamp");
    await flush();
    expect(top.injected).toEqual([]); // one in flight, on the lower
    t.fire();
    await flush();
    expect(low.reloads()).toBe(1);
    expect(top.reloads()).toBe(0);
    expect(top.injected.map((r) => r.scene)).toEqual([job("b").canonical]);
  });

  test("a stale detach (twice, or after a re-attach) is a no-op", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const low = fakePort();
    const top = fakePort();
    s.attach(low.port, "stamp");
    const detachTop = s.attach(top.port, "stamp");
    detachTop();
    const again = fakePort();
    s.attach(again.port, "stamp");
    detachTop();
    s.request(job("a"));
    await flush();
    expect(again.injected).toHaveLength(1);
    expect(low.injected).toEqual([]);
  });
});

/**
 * A mounted renderer, as `Scene3dPosterRenderer` drives its slot: one slot at
 * mount; a reload asked by the service loads a fresh page, which attaches again
 * (`onLoadEnd`) through the SAME slot.
 */
function mounted(s: Scene3dRenderService) {
  const slot = s.open();
  const page = fakePort();
  const port: Scene3dRendererPort = {
    inject: (script) => page.port.inject(script),
    reload() {
      page.port.reload();
      queueMicrotask(() => slot.attach(port, "stamp"));
    },
  };
  slot.attach(port, "stamp");
  return { slot, injected: page.injected, reloads: page.reloads };
}

describe("each renderer keeps its slot: page events touch only that page (fix round 1)", () => {
  const reply = (id: unknown) => JSON.stringify({ t: "poster", id, png: PNG });
  const scenes = (r: { injected: Record<string, unknown>[] }) => r.injected.map((x) => x.scene);

  test("a covered page that times out reloads into ITS slot: the gallery's tiles stay on the gallery's page", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const session = mounted(s);
    s.request(job("row")); // a transcript poster in flight on the session page
    await flush();
    const gallery = mounted(s); // the gallery opens over it
    t.fire(); // the covered session page never answers
    await flush();
    expect(session.reloads()).toBe(1);
    expect(gallery.reloads()).toBe(0);
    s.request(job("tile"));
    await flush();
    expect(scenes(gallery)).toEqual([job("tile").canonical]);
    expect(scenes(session)).toEqual([job("row").canonical]);
    s.receive(reply(gallery.injected[0]?.id));
    await flush();
    expect(s.state("tile")).toEqual({ status: "done", uri: PNG });
    gallery.slot.close(); // back to the session: its reloaded page is asked again
    s.request(job("row"));
    await flush();
    expect(scenes(session)).toEqual([job("row").canonical, job("row").canonical]);
  });

  test("a covered page's webgl failure reloads into ITS slot, under the gallery's", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const session = mounted(s);
    s.request(job("row"));
    await flush();
    const gallery = mounted(s);
    s.receive(JSON.stringify({ t: "failed", id: session.injected[0]?.id, code: "webgl" }));
    await flush();
    expect(session.reloads()).toBe(1);
    s.request(job("tile"));
    await flush();
    expect(scenes(gallery)).toEqual([job("tile").canonical]);
    expect(scenes(session)).toEqual([job("row").canonical]);
  });

  test("the covered page's process killed: THAT page reloads, the gallery's job is untouched", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const session = mounted(s);
    const gallery = mounted(s);
    s.request(job("tile"));
    await flush();
    session.slot.terminated();
    await flush();
    expect(session.reloads()).toBe(1);
    expect(gallery.reloads()).toBe(0);
    expect(s.state("tile")).toEqual({ status: "rendering" });
    s.receive(reply(gallery.injected[0]?.id));
    await flush();
    expect(s.state("tile")).toEqual({ status: "done", uri: PNG });
    gallery.slot.close();
    s.request(job("row"));
    await flush();
    expect(scenes(session)).toEqual([job("row").canonical]);
    expect(t.count()).toBe(1); // in flight on a live page, not waiting out a dead one
  });

  test("the gallery's page unavailable: its job moves to the session page, nothing fails", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const session = mounted(s);
    const gallery = mounted(s);
    s.request(job("tile"));
    await flush();
    gallery.slot.unavailable();
    await flush();
    expect(s.state("tile")).toEqual({ status: "rendering" });
    expect(scenes(session)).toEqual([job("tile").canonical]);
    s.request(job("row"));
    expect(s.state("row")).toEqual({ status: "rendering" });
    s.receive(reply(session.injected[0]?.id));
    await flush();
    expect(scenes(session)).toEqual([job("tile").canonical, job("row").canonical]);
  });

  test("a page that loads after its renderer left is never asked; close twice is a no-op", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    const session = mounted(s);
    const late = s.open();
    late.close();
    late.close();
    const p = fakePort();
    late.attach(p.port, "stamp");
    s.request(job("a"));
    await flush();
    expect(p.injected).toEqual([]);
    expect(scenes(session)).toEqual([job("a").canonical]);
  });
});
