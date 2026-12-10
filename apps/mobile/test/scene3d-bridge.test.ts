/** The scene3d reply acceptor (docs/feat/scene3d-phone-viewer.md): exact shapes, our ids, real bounded PNGs. */
import { describe, expect, test } from "bun:test";
import {
  SCENE3D_POSTER_MAX_BYTES,
  decodeBase64,
  parseScene3dMessage,
  parseScene3dReply,
} from "../src/scene3d-bridge.ts";

/** A PNG's first 33 bytes (signature + IHDR) + `extra` bytes. */
function png(w: number, h: number, extra = 16): Buffer {
  const b = Buffer.alloc(33 + extra);
  b.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
const url = (b: Buffer): string => `data:image/png;base64,${b.toString("base64")}`;
const PENDING = new Set(["p1"]);

describe("parseScene3dReply", () => {
  test("accepts a poster, ready and failed with our id", () => {
    const r = parseScene3dReply({ t: "poster", id: "p1", png: url(png(800, 600)) }, PENDING);
    expect(r?.t).toBe("poster");
    expect(parseScene3dReply({ t: "ready", id: "p1" }, PENDING)).toEqual({ t: "ready", id: "p1" });
    expect(parseScene3dReply({ t: "failed", id: "p1", code: "webgl" }, PENDING)).toEqual({
      t: "failed",
      id: "p1",
      code: "webgl",
    });
  });

  test("drops an extra key, a wrong or stale id, an unknown kind", () => {
    expect(parseScene3dReply({ t: "ready", id: "p1", x: 1 }, PENDING)).toBeNull();
    expect(parseScene3dReply({ t: "ready", id: "p2" }, PENDING)).toBeNull();
    expect(parseScene3dReply({ t: "ready", id: "p1" }, new Set())).toBeNull();
    expect(parseScene3dReply({ t: "svg", id: "p1" }, PENDING)).toBeNull();
    expect(parseScene3dReply(["ready", "p1"], PENDING)).toBeNull();
    expect(parseScene3dReply(null, PENDING)).toBeNull();
  });

  test("accepts moved (a gesture on the live view) only exactly, with our id", () => {
    expect(parseScene3dReply({ t: "moved", id: "p1" }, PENDING)).toEqual({ t: "moved", id: "p1" });
    expect(parseScene3dReply({ t: "moved", id: "p1", dx: 3 }, PENDING)).toBeNull();
    expect(parseScene3dReply({ t: "moved", id: "p2" }, PENDING)).toBeNull();
    expect(parseScene3dReply({ t: "moved" }, PENDING)).toBeNull();
    expect(parseScene3dMessage('{"t":"moved","id":"p1"}', PENDING)?.t).toBe("moved");
  });

  test("drops a code outside the enum", () => {
    expect(parseScene3dReply({ t: "failed", id: "p1", code: "boom" }, PENDING)).toBeNull();
    expect(parseScene3dReply({ t: "failed", id: "p1", code: "<b>x</b>" }, PENDING)).toBeNull();
  });

  test("drops bad base64, another mime, a non-PNG signature", () => {
    expect(
      parseScene3dReply({ t: "poster", id: "p1", png: "data:image/png;base64,@@@=" }, PENDING),
    ).toBeNull();
    expect(
      parseScene3dReply({ t: "poster", id: "p1", png: "data:image/png;base64,abc" }, PENDING),
    ).toBeNull();
    const jpeg = `data:image/jpeg;base64,${png(10, 10).toString("base64")}`;
    expect(parseScene3dReply({ t: "poster", id: "p1", png: jpeg }, PENDING)).toBeNull();
    const notPng = png(10, 10);
    notPng[1] = 0;
    expect(parseScene3dReply({ t: "poster", id: "p1", png: url(notPng) }, PENDING)).toBeNull();
    const html = Buffer.from("<html><script>alert(1)</script></html>".padEnd(48, " "));
    expect(parseScene3dReply({ t: "poster", id: "p1", png: url(html) }, PENDING)).toBeNull();
  });

  test("drops an oversize poster and an IHDR over 4096 per side", () => {
    const big = png(100, 100, SCENE3D_POSTER_MAX_BYTES);
    expect(parseScene3dReply({ t: "poster", id: "p1", png: url(big) }, PENDING)).toBeNull();
    expect(
      parseScene3dReply({ t: "poster", id: "p1", png: url(png(4097, 10)) }, PENDING),
    ).toBeNull();
    expect(
      parseScene3dReply({ t: "poster", id: "p1", png: url(png(10, 4097)) }, PENDING),
    ).toBeNull();
    expect(parseScene3dReply({ t: "poster", id: "p1", png: url(png(0, 10)) }, PENDING)).toBeNull();
    expect(
      parseScene3dReply({ t: "poster", id: "p1", png: url(png(4096, 4096)) }, PENDING)?.t,
    ).toBe("poster");
  });

  test("a message that is not JSON is dropped", () => {
    expect(parseScene3dMessage("{", PENDING)).toBeNull();
    expect(parseScene3dMessage('{"t":"ready","id":"p1"}', PENDING)?.t).toBe("ready");
  });
});

describe("decodeBase64", () => {
  test("round-trips with Buffer at every padding length", () => {
    for (const s of ["", "a", "ab", "abc", "abcd", "ÿ\u0000\u0080"]) {
      const b = Buffer.from(s, "latin1");
      expect([...(decodeBase64(b.toString("base64")) ?? [])]).toEqual([...b]);
    }
    expect(decodeBase64("ab=c")).toBeNull();
    expect(decodeBase64("abc")).toBeNull();
  });
});

describe("physics replies (docs/feat/scene3d-physics.md OD7)", () => {
  const ids = new Set(["l1"]);
  test("exact keys and a known state only", () => {
    for (const state of ["idle", "running", "paused", "unavailable"] as const) {
      expect(parseScene3dReply({ t: "physics", id: "l1", state }, ids)).toEqual({
        t: "physics",
        id: "l1",
        state,
      });
    }
  });
  test("an extra key, an unknown state, an unknown id or a missing state → null", () => {
    expect(parseScene3dReply({ t: "physics", id: "l1", state: "idle", x: 1 }, ids)).toBeNull();
    expect(parseScene3dReply({ t: "physics", id: "l1", state: "flying" }, ids)).toBeNull();
    expect(parseScene3dReply({ t: "physics", id: "l1", state: ["idle"] }, ids)).toBeNull();
    expect(parseScene3dReply({ t: "physics", id: "other", state: "idle" }, ids)).toBeNull();
    expect(parseScene3dReply({ t: "physics", id: "l1" }, ids)).toBeNull();
    expect(parseScene3dMessage('{"t":"physics","id":"l1","state":"running"}', ids)).toEqual({
      t: "physics",
      id: "l1",
      state: "running",
    });
  });
});
