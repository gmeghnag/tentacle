/**
 * A picture `image_view` derives from a memory-only (transient) desktop frame is
 * memory-only too (docs/feat/desktop-act-observe.md D5, owner Q6, review finding 1).
 */
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { type ToolContext, encodePng } from "@tentacle/core";
import { AttachmentStore, UploadBudget } from "../../daemon/src/attachment-store.ts";
import { createImageViewTool } from "../src/image-view.ts";

const W = 200;
const H = 100;
const png = (seed: number): Uint8Array =>
  encodePng(
    W,
    H,
    new Uint8Array(W * H * 3).map((_, i) => (i * 7 + seed) % 256),
    "rgb",
    (b) => new Uint8Array(deflateSync(b)),
  );

function diskStore() {
  const writes: string[] = [];
  const files = new Map<string, Uint8Array>();
  const disk = {
    index: new Map<string, number>(),
    async write(id: string, bytes: Uint8Array): Promise<void> {
      writes.push(id);
      files.set(id, bytes);
    },
    async read(id: string): Promise<Uint8Array | null> {
      return files.get(id) ?? null;
    },
  };
  return { writes, store: new AttachmentStore(new UploadBudget(), { disk }) };
}

async function viewRegion(store: AttachmentStore, transient: boolean) {
  const put = await store.putTool({
    variants: { high: { bytes: png(transient ? 1 : 2), width: W, height: H } },
    mimeType: "image/png",
    label: "desktop window TextEdit",
    ...(transient ? { transient: true as const } : {}),
  });
  if ("refused" in put) throw new Error(put.refused);
  const tool = createImageViewTool();
  const ctx = {
    sessionId: "s1",
    signal: new AbortController().signal,
    env: undefined as unknown as ToolContext["env"],
    images: store,
  } as ToolContext;
  const input = tool.inputSchema.parse({
    ref: put.high.ref.id.slice(0, 12),
    region: { left: 0.5, top: 0, width: 0.5, height: 0.5 },
  });
  const r = await tool.execute(input, ctx);
  return r;
}

describe("image_view of a transient frame", () => {
  test("the derived region is never written to disk", async () => {
    const { writes, store } = diskStore();
    const r = await viewRegion(store, true);
    expect(r.isError).toBeUndefined();
    expect(r.image).toBeDefined();
    expect(writes).toEqual([]);
  });

  test("control: the region of a durable picture IS written", async () => {
    const { writes, store } = diskStore();
    const r = await viewRegion(store, false);
    expect(r.isError).toBeUndefined();
    expect(writes.length).toBeGreaterThan(0);
  });
});
