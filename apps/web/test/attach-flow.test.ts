import { describe, expect, test } from "bun:test";
import { MAX_IMAGE_BYTES } from "@tentacle/core";
import type { Chip } from "../../mobile/src/compose-chips.ts";
import {
  type AttachModes,
  type ImageEffects,
  attachGate,
  bubbleLines,
  chipLine,
  chipRef,
  prepareFile,
} from "../src/attach-flow.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const HEIC = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypheic"), 0, 0, 0, 0]);
const PDF = new TextEncoder().encode("%PDF-1.7\n%âãÏÓ\n1 0 obj\n");

const on: AttachModes = { imagesOff: null, documentsOff: null };
const ctx = (taken = 0, modes = on) => ({ handle: "h1", taken, modes });

/** Fake effects that record every call and answer what the test scripted. */
function fakes(o: {
  dims?: { width: number; height: number } | null;
  convert?: Uint8Array | Error;
  resized?: Uint8Array;
  downscaled?: Uint8Array;
}) {
  const calls: string[] = [];
  const fx: ImageEffects = {
    measure: async () => o.dims ?? null,
    convertToJpeg: async () => {
      calls.push("convert");
      if (o.convert instanceof Error) throw o.convert;
      return o.convert ?? JPEG;
    },
    resize: async (_b, w, h, q) => {
      calls.push(`resize ${w}x${h} q${q}`);
      return o.resized ?? JPEG;
    },
    downscale: async () => {
      calls.push("downscale");
      return o.downscaled ?? JPEG;
    },
  };
  return { fx, calls };
}

describe("prepareFile", () => {
  test("a PNG is ready as it came, typed by its bytes", async () => {
    const { fx, calls } = fakes({});
    const out = await prepareFile({ name: "shot.png", bytes: PNG }, ctx(), fx);
    expect(out.pick).toEqual({
      kind: "ready",
      file: "h1",
      mimeType: "image/png",
      name: "shot.png",
    });
    expect(out.bytes).toBe(PNG);
    expect(calls).toEqual([]);
  });

  test("a PNG named .pdf is an image: the bytes decide", async () => {
    const out = await prepareFile({ name: "x.pdf", bytes: PNG }, ctx(), fakes({}).fx);
    expect(out.pick.kind).toBe("ready");
    expect(out.pick.kind === "ready" ? out.pick.mimeType : "").toBe("image/png");
  });

  test("HEIC is converted once; still HEIC after it is refused", async () => {
    const ok = fakes({});
    const done = await prepareFile({ name: "IMG.heic", bytes: HEIC }, ctx(), ok.fx);
    expect(ok.calls).toEqual(["convert"]);
    expect(done.pick).toMatchObject({ kind: "ready", mimeType: "image/jpeg", name: "IMG.jpg" });

    const stuck = fakes({ convert: HEIC });
    const out = await prepareFile({ name: "IMG.heic", bytes: HEIC }, ctx(), stuck.fx);
    expect(stuck.calls).toEqual(["convert"]);
    expect(out.pick).toMatchObject({ kind: "refused" });
    expect(out.pick.kind === "refused" ? out.pick.detail : "").toContain("after converting");
  });

  test("a browser that cannot decode HEIC gets the step's own refusal", async () => {
    const { fx, calls } = fakes({ convert: new Error("decode failed") });
    const out = await prepareFile({ name: "IMG.heic", bytes: HEIC }, ctx(), fx);
    expect(calls).toEqual(["convert"]);
    expect(out.pick.kind === "refused" ? out.pick.detail : "").toContain("after converting");
  });

  test("a 4000×3000 JPEG is resized once to 2048×1536 at 0.8", async () => {
    const { fx, calls } = fakes({ dims: { width: 4000, height: 3000 } });
    const out = await prepareFile({ name: "big.jpg", bytes: JPEG }, ctx(), fx);
    expect(calls).toEqual(["resize 2048x1536 q0.8"]);
    expect(out.pick.kind).toBe("ready");
  });

  test("over the cap: one downscale, then refused if still over", async () => {
    const huge = new Uint8Array(MAX_IMAGE_BYTES + 1);
    huge.set(JPEG);
    const fits = fakes({ downscaled: JPEG });
    expect((await prepareFile({ name: "a.jpg", bytes: huge }, ctx(), fits.fx)).pick.kind).toBe(
      "ready",
    );
    expect(fits.calls).toEqual(["downscale"]);

    const stays = fakes({ downscaled: huge });
    const out = await prepareFile({ name: "a.jpg", bytes: huge }, ctx(), stays.fx);
    expect(stays.calls).toEqual(["downscale"]);
    expect(out.pick.kind === "refused" ? out.pick.detail : "").toContain("still over");
  });

  test("PDF bytes are a document pick, with the bytes for the upload", async () => {
    const out = await prepareFile({ name: "report.pdf", bytes: PDF }, ctx(), fakes({}).fx);
    expect(out.pick).toEqual({
      kind: "document",
      file: "h1",
      name: "report.pdf",
      size: PDF.length,
      bytes: PDF,
    });
  });

  test("not an image, empty, too many: refused with the phone's sentence", async () => {
    const { fx } = fakes({});
    const text = await prepareFile({ name: "a.png", bytes: new Uint8Array([1, 2, 3]) }, ctx(), fx);
    expect(text.pick.kind === "refused" ? text.pick.detail : "").toContain("not a PNG");
    const empty = await prepareFile({ name: "a.png", bytes: new Uint8Array() }, ctx(), fx);
    expect(empty.pick.kind).toBe("refused");
    const sixth = await prepareFile({ name: "a.png", bytes: PNG }, ctx(5), fx);
    expect(sixth.pick.kind === "refused" ? sixth.pick.detail : "").toContain("at most 5");
  });

  test("images off / documents off: refused with the client's reason", async () => {
    const off = { imagesOff: "no vision", documentsOff: "no docs" };
    const { fx } = fakes({});
    expect((await prepareFile({ name: "a.png", bytes: PNG }, ctx(0, off), fx)).pick).toEqual({
      kind: "refused",
      detail: "no vision",
    });
    expect((await prepareFile({ name: "a.pdf", bytes: PDF }, ctx(0, off), fx)).pick).toEqual({
      kind: "refused",
      detail: "no docs",
    });
  });
});

const uploading: Chip = {
  key: "c1",
  kind: "image",
  state: "uploading",
  file: "h1",
  mimeType: "image/png",
  name: "a.png",
};
const ready: Chip = {
  key: "c2",
  kind: "image",
  state: "ready",
  file: "h2",
  mimeType: "image/png",
  name: "b.png",
  ref: { id: "a".repeat(64), size: 12 },
};

describe("chips", () => {
  test("attachGate: Send waits while a chip uploads; queue/stop untouched", () => {
    const send = { kind: "send", text: "hi" } as const;
    expect(attachGate(send, [uploading, ready])).toEqual({ kind: "none", why: "uploading" });
    expect(attachGate(send, [ready])).toBe(send);
    const stop = { kind: "stop", turnId: "t", own: true } as const;
    expect(attachGate(stop, [uploading])).toBe(stop);
  });

  test("chipLine: the name, or Couldn't attach · <why>", () => {
    expect(chipLine(ready)).toBe("b.png");
    expect(chipLine({ key: "c3", state: "refused", detail: "too big" })).toBe(
      "Couldn't attach · too big",
    );
  });

  test("chipRef: only a ready image names a ref", () => {
    expect(chipRef(ready)).toEqual({
      id: "a".repeat(64),
      mimeType: "image/png",
      size: 12,
      name: "b.png",
    });
    expect(chipRef(uploading)).toBeNull();
  });

  test("bubbleLines: images, then documents", () => {
    expect(
      bubbleLines({
        images: [{ id: "a".repeat(64), mimeType: "image/png", size: 1, name: "p.png" }],
        documents: ["[pdf: r.pdf]"],
      }),
    ).toEqual(["[image: p.png]", "[pdf: r.pdf]"]);
  });
});
