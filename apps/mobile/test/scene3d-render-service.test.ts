/** The scene3d poster service (docs/feat/scene3d-phone-viewer.md): queue, acceptor, timeout, termination, unavailable page. */
import { describe, expect, test } from "bun:test";
import { createScene3dCache, scene3dPosterPath } from "../src/scene3d-cache.ts";
import {
  type Scene3dFileStore,
  type Scene3dPosterJob,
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
    const p1 = fakePort();
    s.attach(p1.port, "stamp");
    s.request(job("a"));
    await flush();
    s.terminated();
    expect(p1.reloads()).toBe(1);
    expect(s.state("a")).toEqual({ status: "rendering" });
    const p2 = fakePort();
    s.attach(p2.port, "stamp");
    await flush();
    expect(p2.injected.map((r) => r.scene)).toEqual([job("a").canonical]);
    s.terminated();
    expect(s.state("a")).toEqual({ status: "failed", retry: true });
    expect(t.count()).toBe(0);
  });

  test("unavailable page: every pending poster fails, and new requests too until a page attaches", async () => {
    const t = fakeTimers();
    const s = createScene3dRenderService({ cache: createScene3dCache(), timers: t.timers });
    s.request(job("a"));
    s.request(job("b"));
    expect(s.state("a")).toEqual({ status: "rendering" });
    s.unavailable();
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
